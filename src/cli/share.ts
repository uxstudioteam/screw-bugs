import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient';
import {
  Clock,
  Config,
  Context,
  Data,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Result,
  Schema,
  Stream,
} from 'effect';
import { SecureRandom } from 'effect/crypto';
import {
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpIncomingMessage,
  HttpServerResponse,
} from 'effect/http';
import {
  encodableFiles,
  Engine,
  PNG_HEADER_BYTES,
  pngSize,
  renameFiles,
  scrubBundle,
  shareable,
  shareFiles,
  WEBP_MAX_SIDE,
  webpPath,
  webpSize,
} from '../core/index.js';
import {
  base64,
  hex,
  renderSharePage,
  SHARE_READY_PATH,
  SHARE_START_PATH,
  sha256,
  type SharePage,
  sharePageCsp,
} from '../report/index.js';
import {
  CompletedShare,
  CreatedShare,
  JobId,
  type ReportBundle,
  ShareCallback,
  ShareClaimed,
  ShareErrorReply,
  ShareRequestCreated,
  ShareState,
} from '../schema/index.js';

/*
 * The Share button's local side: routes of the report server that put a run on screw-bugs Cloud,
 * following Cloud's upload protocol (see `packages/core/src/schema/share.ts`). Only a person can share: it
 * takes a click in a report this server served, and a confirmation on Cloud.
 *
 *   ready     whether sharing works at the origin the page gives, its own: a page opened over
 *             `https:` shows its Share button only then (see `SHARE_BUTTON_JS`)
 *   start     the report's Share button: remembers a random `state` for the run, and sends the
 *             browser to Cloud's `/share/new` with it and this server's callback
 *   callback  where Cloud sends the browser back, with the `state` and a one-time upload ticket:
 *             starts the upload in the background and sends the browser to `progress`
 *   progress  the page that follows the upload live (`renderSharePage` with `follow`), then
 *             sends the browser to the share's page on Cloud, or says what went wrong; without
 *             script it reloads itself
 *   status    how the share is going, as JSON, for that page's script
 *   source    a screenshot of the share, for the page to encode (only while it prepares)
 *   encoded   where the page hands that screenshot back as WebP (POST; only while it prepares)
 *
 * That is for a report opened on this machine (127.0.0.1, localhost), the only callback Cloud
 * takes. A report opened from another device (`http://pop-os:<port>`, over a tailnet, or the same
 * over `https:`) can only use
 * the pairing hand-off instead (see `ShareRequestCreated`): start asks Cloud for a share request
 * with the SHA-256 of a secret it keeps and sends the browser to `progress`, which shows the pairing
 * code and a link to Cloud's confirm page, which shows the same code for the person to compare
 * before they approve; in the background the server claims the request with
 * the secret until Cloud gives the ticket, and uploads as above.
 *
 * The upload is the run's report bundle with secrets taken out (`scrubBundle`) and the screenshots
 * and videos it links to (`shareFiles`). The ticket only ever goes to the Cloud origin this
 * process was configured with (`cloudOrigin`), and the browser only to pages there.
 *
 * Smaller screenshots: Node has no image encoder, the person's browser does. Before it starts the
 * share on Cloud (whose file list names every file), the upload prepares: it offers its PNG
 * screenshots (`encodableFiles`) to the progress page, which encodes each as WebP at its own size
 * and hands it back. The server takes a WebP only from its own page (the post's `Origin` is this
 * server's, as on a tailnet address that has no `Sec-Fetch-Site`), only when it is one whole file,
 * of the screenshot's exact size in pixels, and smaller than the PNG; it then goes up as
 * `<name>.webp`, and the bundle names it so (`renameFiles`). It waits for the page
 * `ENCODE_FIRST_WAIT` to show up, then `ENCODE_IDLE` after each screenshot it hands back,
 * `ENCODE_WINDOW` in all; whatever the page has not handed back by then (it was closed, has no
 * script, the browser cannot encode WebP) goes up as the original PNG. So the share never depends
 * on the page staying open.
 *
 * Up to `UPLOAD_CONCURRENCY` files upload at a time; the first one that fails stops the rest.
 */

export const SHARE_PATHS = {
  ready: SHARE_READY_PATH,
  start: SHARE_START_PATH,
  callback: '/.screw-bugs/share/callback',
  progress: '/.screw-bugs/share/progress',
  status: '/.screw-bugs/share/status',
  source: '/.screw-bugs/share/source',
  encoded: '/.screw-bugs/share/encoded',
} as const;

/**
 * Where screw-bugs Cloud is: `SCREW_BUGS_CLOUD_URL`, by default `https://screwbugs.dev`. An
 * `https:` origin, or `http:` on this machine for developing Cloud itself.
 */
export const cloudOrigin = Config.String('SCREW_BUGS_CLOUD_URL').pipe(
  Config.withDefault('https://screwbugs.dev'),
  Config.map((text) => originOf(text.trim())),
);

/** The origin of an allowed Cloud URL, or undefined (no sharing) for any other. */
export const originOf = (text: string): string | undefined => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  return url.origin;
};

/** How long a share may wait for the person to confirm it on Cloud (a ticket lives 30 minutes). */
export const SHARE_WAIT_MS = 60 * 60 * 1000;

/** The most shares one server remembers at once; the oldest that is not uploading goes first. */
export const SHARES_KEPT = 32;

/** How long Cloud may take to answer the start or the end of an upload. */
export const CLOUD_ANSWER_TIMEOUT = Duration.seconds(60);

/** How long one file may take to upload (Cloud takes files up to 95 MB). */
export const FILE_UPLOAD_TIMEOUT = Duration.minutes(15);

/** How long a whole upload may take: Cloud refuses files once an upload is an hour old. */
export const UPLOAD_DEADLINE = Duration.hours(1);

/** How often the page with the pairing code reloads itself, to move on once it was approved. */
export const PAIRING_REFRESH_S = 2;

/** The longest and shortest wait between claims of a share request, whatever Cloud asks. */
const CLAIM_INTERVAL_S = { min: 1, max: 10 } as const;

/** Whether the browser reached this server on this machine, the only callback Cloud takes. */
export const onThisMachine = (base: string): boolean => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname);
  } catch {
    return false;
  }
};

/** base64url without padding, as Cloud's tokens and the request's challenge are written. */
export const base64url = (bytes: Uint8Array) =>
  base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The challenge of a share request's `secret`, as PKCE's S256: base64url(SHA-256(ASCII)). */
export const challengeOf = (secret: string) => base64url(sha256(new TextEncoder().encode(secret)));

/** How often the progress page reloads itself while files upload, in seconds. */
export const PROGRESS_REFRESH_S = 1;

/** How many files upload at a time. */
export const UPLOAD_CONCURRENCY = 4;

/** How long the upload waits for the progress page to ask for the screenshots to encode. */
export const ENCODE_FIRST_WAIT = Duration.seconds(5);

/** How long the upload waits for the page's next screenshot once it has started encoding. */
export const ENCODE_IDLE = Duration.seconds(5);

/** The longest the upload waits for the page's screenshots in all. */
export const ENCODE_WINDOW = Duration.minutes(1);

/**
 * What sharing needs from the app: a run's report bundle, as `screw-bugs report` builds it (its
 * `generator` names this screw-bugs' version, which picks the renderer Cloud shows it with).
 */
export class ShareSource extends Context.Service<
  ShareSource,
  { readonly bundle: (jobId: JobId) => Effect.Effect<ReportBundle, unknown> }
>()('screw-bugs/ShareSource') {
  /** From the engine. */
  static readonly layer = Layer.effect(
    ShareSource,
    Engine.use((engine) =>
      Effect.succeed({
        bundle: (jobId: JobId) => engine.bundle(jobId) as Effect.Effect<ReportBundle, unknown>,
      }),
    ),
  );
}

/**
 * How many uploads run in this process, for a server that must not stop in the middle of one (the
 * link service); not counted unless it gives a `Ref`.
 */
export const UploadsRunning = Context.Reference<Ref.Ref<number> | undefined>(
  'screw-bugs/UploadsRunning',
  { defaultValue: () => undefined },
);

/** A screenshot the progress page may make smaller: its path, and its size in bytes and pixels. */
export interface Encodable {
  readonly path: string;
  readonly size: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Waits for smaller copies of `files` (each read with `read`, which gives its checked bytes, or
 * undefined when it changed), and gives the WebP of each one it got, by path.
 */
export type Encoder = (input: {
  readonly files: ReadonlyArray<Encodable>;
  readonly read: (path: string) => Effect.Effect<Uint8Array | undefined>;
}) => Effect.Effect<ReadonlyMap<string, Uint8Array>>;

/** How far an upload is: files up, files in all, and the local paths of those going up now. */
export interface UploadProgress {
  readonly done: number;
  readonly total: number;
  readonly current: ReadonlyArray<string>;
}

/** What the progress page did while the upload prepared: it looked, or handed a screenshot back. */
type PageEvent =
  | { readonly _tag: 'seen' }
  | { readonly _tag: 'handed'; readonly path: string; readonly webp: Uint8Array | undefined };

type Phase =
  | { readonly _tag: 'waiting' }
  | { readonly _tag: 'pairing'; readonly code: string; readonly confirmUrl: string }
  | {
      readonly _tag: 'preparing';
      readonly files: ReadonlyArray<Encodable>;
      readonly settled: number;
      readonly read: (path: string) => Effect.Effect<Uint8Array | undefined>;
      readonly events: Queue.Queue<PageEvent>;
    }
  | ({ readonly _tag: 'uploading' } & UploadProgress)
  | { readonly _tag: 'done'; readonly resultUrl: string }
  | { readonly _tag: 'failed'; readonly message: string };

interface Pending {
  readonly jobId: JobId;
  readonly created: number;
  readonly phase: Phase;
}

/**
 * Why a share failed, in one sentence for the person who clicked Share. When Cloud refused it, its
 * HTTP `status` and error `code` (such as `ticket_used` or `daily_limit`) too.
 */
export class ShareFailed extends Data.TaggedError('ShareFailed')<{
  readonly message: string;
  readonly status?: number | undefined;
  readonly code?: string | undefined;
}> {}

/**
 * A `ShareSource` that cannot read runs at all, as opposed to one without the run asked for: the
 * detached report server whose code for reading runs failed to load (`detachedShareLayer`), as when
 * screw-bugs was updated or rebuilt on disk while it ran. Its page says so, never "No such run".
 */
export class ShareUnavailable extends Data.TaggedError('ShareUnavailable')<{
  readonly cause: unknown;
}> {}

/**
 * A page of these routes (`renderSharePage`: the reports' look, one card), `text` plain text. A
 * status of 400 or more shows as a failure. With `code`, `refresh` is how often it checks whether
 * the share was approved. A page with a form sends its origin as its referrer, so its post carries this
 * server's `Origin` (`no-referrer` would make it `null`), and may follow the post's redirect to
 * `form.cloud`. No page is ever shown in a frame.
 */
export const sharePage = (
  title: string,
  text: string,
  options: {
    readonly status?: number;
    readonly refresh?: number;
    readonly back?: string | undefined;
    /** A pairing code to show large, for the person to compare with Cloud's. */
    readonly code?: string;
    /** A link to open in a new tab, as the main button. */
    readonly link?: { readonly href: string; readonly text: string };
    /** A button that posts to `action` on this server, which may then redirect to `cloud`. */
    readonly form?: {
      readonly action: string;
      readonly label: string;
      readonly cloud: string;
    };
    /** The upload's page: it follows the share `state` of the run `run` live, at `routes`. */
    readonly follow?: SharePage['follow'];
  } = {},
) => {
  const status = options.status ?? 200;
  return HttpServerResponse.text(
    renderSharePage({
      title,
      text,
      failed: status >= 400,
      ...(options.code === undefined
        ? options.refresh === undefined
          ? {}
          : { refresh: options.refresh }
        : {
            code: options.code,
            ...(options.refresh === undefined ? {} : { wait: options.refresh }),
          }),
      ...(options.link === undefined ? {} : { link: options.link }),
      ...(options.form === undefined
        ? {}
        : { form: { action: options.form.action, label: options.form.label } }),
      ...(options.back === undefined ? {} : { back: options.back }),
      ...(options.follow === undefined ? {} : { follow: options.follow }),
    }),
    {
      status,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'content-security-policy': sharePageCsp(options.form?.cloud),
        'cache-control': 'no-store',
        'referrer-policy': options.form === undefined ? 'no-referrer' : 'same-origin',
        'x-frame-options': 'DENY',
        'x-content-type-options': 'nosniff',
      },
    },
  );
};

const redirect = (location: string) =>
  HttpServerResponse.redirect(location, {
    status: 303,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });

/** Whether `url` is on `origin` (so a ticket or the browser may go there). */
const onOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
};

/** The person-facing sentence of a reply Cloud refused, from its error body when it has one. */
const refusal = (response: HttpClientResponse.HttpClientResponse) =>
  HttpIncomingMessage.schemaBodyJson(ShareErrorReply)(response).pipe(
    Effect.map((reply) => ({ message: reply.message, code: reply.error })),
    Effect.orElseSucceed(() => ({
      message: `Screw Bugs Cloud answered ${response.status}.`,
      code: undefined,
    })),
    Effect.flatMap(({ message, code }) =>
      Effect.fail(new ShareFailed({ message, status: response.status, code })),
    ),
  );

/** `response` decoded with `schema` when it is a success; Cloud's own sentence when not. */
const answer = <S extends Schema.Constraint & { readonly DecodingServices: never }>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S,
) =>
  response.status >= 200 && response.status < 300
    ? HttpIncomingMessage.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(
          () =>
            new ShareFailed({
              message: 'Screw Bugs Cloud gave an answer this version cannot read.',
            }),
        ),
      )
    : refusal(response);

/*
 * The pairing hand-off's steps (see `ShareRequestCreated`), shared by the report server's Share
 * button and `screw-bugs share` without a ticket: a secret, a share request made with its
 * challenge, and claims of that request with the secret.
 */

/** A new secret for a share request: 32 random bytes, as base64url. */
export const pairingSecret = SecureRandom.SecureRandom.use((random) => random.randomBytes(32)).pipe(
  Effect.map(base64url),
  Effect.provide(SecureRandom.layerWebCrypto),
);

/**
 * A share request on the Cloud at `cloud` for the pairing hand-off, made with the challenge of
 * `secret`, whose confirm page is on that Cloud. `unsupported` is the sentence for a Cloud that has
 * no share requests yet (a 404 or 405).
 */
export const requestShare = (cloud: string, secret: string, unsupported: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        HttpClientRequest.post(`${cloud}/api/share-requests`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ challenge: challengeOf(secret) }),
        ),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new ShareFailed({
              message: `Could not reach Screw Bugs Cloud at ${cloud}: ${String(error)}.`,
            }),
        ),
        Effect.flatMap((response) =>
          response.status === 404 || response.status === 405
            ? Effect.fail(new ShareFailed({ message: unsupported, status: response.status }))
            : answer(response, ShareRequestCreated),
        ),
        Effect.timeoutOrElse({
          duration: CLOUD_ANSWER_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new ShareFailed({ message: `Screw Bugs Cloud at ${cloud} did not answer.` }),
            ),
        }),
      );
    if (!onOrigin(response.confirmUrl, cloud))
      return yield* new ShareFailed({
        message: 'Screw Bugs Cloud gave a confirm page somewhere else; nothing was shared.',
      });
    return response;
  });

/** The seconds to wait between claims of `request`: Cloud's `interval`, within our bounds. */
export const claimInterval = (request: ShareRequestCreated): number =>
  Number.isFinite(request.interval)
    ? Math.min(Math.max(request.interval, CLAIM_INTERVAL_S.min), CLAIM_INTERVAL_S.max)
    : CLAIM_INTERVAL_S.min;

/** What one claim of a share request came to. */
export type ClaimOutcome =
  /** Approved: the ticket, for the Cloud at `cloud` (its `api` checked to be that origin). */
  | { readonly _tag: 'claimed'; readonly ticket: string }
  /** Cloud refused it (a 4xx: expired, cancelled, a limit), or gave a ticket for another Cloud. */
  | { readonly _tag: 'refused'; readonly message: string }
  /** Nothing yet: not approved, unreachable, a 5xx, or too slow. Try again. */
  | { readonly _tag: 'pending' };

/**
 * One claim of the share request `request` on the Cloud at `cloud` with `secret`, its answer read
 * whole within `CLOUD_ANSWER_TIMEOUT`.
 */
export const claimShare = (
  cloud: string,
  request: ShareRequestCreated,
  secret: string,
): Effect.Effect<ClaimOutcome, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const pending: ClaimOutcome = { _tag: 'pending' };
    return yield* client
      .execute(
        HttpClientRequest.post(`${cloud}/api/share-requests/${request.id}/claim`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ secret }),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.status === 202 || response.status >= 500
            ? Effect.succeed(undefined)
            : answer(response, ShareClaimed),
        ),
        Effect.map((claimed): ClaimOutcome => {
          if (claimed === undefined) return pending;
          if (originOf(claimed.api) !== cloud)
            return {
              _tag: 'refused',
              message: `The ticket is for another Screw Bugs Cloud than ${cloud}; nothing was sent.`,
            };
          return { _tag: 'claimed', ticket: claimed.ticket };
        }),
        Effect.catchTag('ShareFailed', (error) =>
          Effect.succeed<ClaimOutcome>({ _tag: 'refused', message: error.message }),
        ),
        Effect.orElseSucceed(() => pending),
        Effect.timeoutOrElse({
          duration: CLOUD_ANSWER_TIMEOUT,
          orElse: () => Effect.succeed(pending),
        }),
      );
  });

/** How much of a file is read at a time while it uploads. */
const CHUNK = 64 * 1024;

/**
 * A handle on the file at `path`, opened here (without following a symlink at its end), but only
 * when it is the very file `checked` described: the same device, inode and size. Otherwise
 * undefined: something replaced it, or a folder on its way, since it was checked. The handle
 * closes with the scope.
 */
const openChecked = (fs: FileSystem.FileSystem, path: string, checked: FileSystem.File.Info) =>
  Effect.gen(function* () {
    const handle = yield* fs.open(path, { flag: 'r', noFollow: true });
    const info = yield* handle.stat;
    const same =
      info.type === 'File' &&
      info.dev === checked.dev &&
      Option.isSome(info.ino) &&
      Option.isSome(checked.ino) &&
      info.ino.value === checked.ino.value &&
      info.size === checked.size;
    return same ? handle : undefined;
  });

/** The first `size` bytes of `handle`, as a stream; it fails when the file is shorter. */
const bytesOf = (handle: FileSystem.File, size: number) =>
  Stream.unfold(size, (left) =>
    left <= 0
      ? Effect.succeed(undefined)
      : handle.readAlloc(Math.min(CHUNK, left)).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new Error('The file got shorter while it was read')),
              onSome: (chunk) => Effect.succeed([chunk, left - chunk.length] as const),
            }),
          ),
        ),
  );

/** All of the checked file at `path` (see `openChecked`), or undefined when it changed. */
const readChecked = (fs: FileSystem.FileSystem, path: string, checked: FileSystem.File.Info) =>
  Effect.gen(function* () {
    const handle = yield* openChecked(fs, path, checked);
    if (handle === undefined) return undefined;
    const size = Number(checked.size);
    const bytes = new Uint8Array(size);
    let at = 0;
    yield* Stream.runForEach(bytesOf(handle, size), (chunk) =>
      Effect.sync(() => {
        bytes.set(chunk, at);
        at += chunk.length;
      }),
    );
    return bytes;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );

/** A file of the share as it goes up: the checked file itself, or a smaller copy made of it. */
type Upload =
  | {
      readonly _tag: 'file';
      readonly local: string;
      readonly path: string;
      readonly info: FileSystem.File.Info;
    }
  | { readonly _tag: 'bytes'; readonly local: string; readonly bytes: Uint8Array };

/**
 * Uploads the run `jobId` of the runs folder `root` with `ticket`: the scrubbed bundle, then its
 * files, then completes it; the share's page on Cloud. With `encode`, its PNG screenshots may go
 * up as the WebP copies that gives back first. `progress` hears how far it is.
 */
export const uploadShare = (input: {
  readonly root: string;
  readonly jobId: JobId;
  readonly ticket: string;
  readonly cloud: string;
  readonly progress: (progress: UploadProgress) => Effect.Effect<void>;
  readonly encode?: Encoder | undefined;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const client = yield* HttpClient.HttpClient;
    const source = yield* ShareSource;
    const unreachable = (error: unknown) =>
      new ShareFailed({
        message: `Could not reach Screw Bugs Cloud at ${input.cloud}: ${String(error)}.`,
      });
    /** `effect`, failing as Cloud not answering after `duration`. */
    const answeredWithin =
      (duration: Duration.Input) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration,
            orElse: () =>
              Effect.fail(
                new ShareFailed({
                  message: `Screw Bugs Cloud at ${input.cloud} stopped answering; the share was not made.`,
                }),
              ),
          }),
        );
    const scrubbed = scrubBundle(
      yield* source
        .bundle(input.jobId)
        .pipe(
          Effect.mapError(
            () => new ShareFailed({ message: `Could not read the run ${input.jobId}.` }),
          ),
        ),
    );
    if (scrubbed.generator === undefined)
      return yield* new ShareFailed({
        message:
          'This screw-bugs build does not know its version, which Screw Bugs Cloud needs to show the report.',
      });
    const generator = scrubbed.generator;
    // Each file by its real path, and only one that really is a file Cloud takes inside the run
    // folder, itself inside the runs folder: a symlink never brings in a file from elsewhere. Its
    // identity (device and inode) is taken from a handle opened there (not following a symlink at
    // its end), and its real path checked again once it is open; the upload then reads from a
    // handle proven to be that same file (`openChecked`), so a symlink swapped in later uploads
    // nothing. The page encodes a screenshot from bytes read the same way (`readChecked`). What
    // this cannot stop: another process of the same user that swaps a folder on the path back and
    // forth in the moment between those checks. Such a process can already read and send anything
    // the user can; Node has no `openat` to walk the path by handles.
    const unreadable = new ShareFailed({ message: `Could not read the run ${input.jobId}.` });
    const realRoot = yield* fs.realPath(input.root).pipe(Effect.mapError(() => unreadable));
    const runDir = yield* fs
      .realPath(path.join(input.root, input.jobId))
      .pipe(Effect.mapError(() => unreadable));
    if (!runDir.startsWith(realRoot + path.sep)) return yield* unreadable;
    const encodable = encodableFiles(scrubbed);
    /** Each file to upload, by its path in the bundle: its real path and what it was. */
    const real = new Map<string, { readonly path: string; readonly info: FileSystem.File.Info }>();
    const screenshots: Array<Encodable> = [];
    const realInside = (file: string) =>
      fs.realPath(path.join(runDir, ...file.split('/'))).pipe(
        Effect.option,
        Effect.map(
          Option.filter((found) => {
            const inside = path.relative(runDir, found);
            return !path.isAbsolute(inside) && shareable(inside.split(path.sep).join('/'));
          }),
        ),
      );
    for (const file of shareFiles(scrubbed)) {
      const found = yield* realInside(file);
      if (Option.isNone(found)) continue;
      const checked = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* fs.open(found.value, { flag: 'r', noFollow: true });
          const info = yield* handle.stat;
          // Still the same place once open: nothing on the way was swapped meanwhile.
          const again = yield* realInside(file);
          if (Option.isNone(again) || again.value !== found.value || info.type !== 'File')
            return Option.none();
          // A screenshot's size in pixels, which its WebP copy must have too.
          const pixels = encodable.has(file)
            ? pngSize(
                Option.getOrElse(yield* handle.readAlloc(PNG_HEADER_BYTES), () => new Uint8Array()),
              )
            : undefined;
          return Option.some({ info, pixels });
        }),
      ).pipe(
        Effect.orElseSucceed(() =>
          Option.none<{ info: FileSystem.File.Info; pixels: ReturnType<typeof pngSize> }>(),
        ),
      );
      if (Option.isNone(checked)) continue;
      const { info, pixels } = checked.value;
      real.set(file, { path: found.value, info });
      if (pixels !== undefined && Math.max(pixels.width, pixels.height) <= WEBP_MAX_SIDE)
        screenshots.push({ path: file, size: Number(info.size), ...pixels });
    }
    // Smaller copies of the screenshots, from the page while it is there; a copy's path must be
    // one no other file of the share has.
    const copies =
      input.encode === undefined || screenshots.length === 0
        ? new Map<string, Uint8Array>()
        : yield* input.encode({
            files: screenshots,
            read: (file) => {
              const checked = real.get(file);
              return checked === undefined
                ? Effect.succeed(undefined)
                : readChecked(fs, checked.path, checked.info);
            },
          });
    const renames = new Map<string, string>();
    const uploads = new Map<string, Upload>();
    for (const [file, checked] of real) {
      const copy = copies.get(file);
      const renamed = webpPath(file);
      if (copy !== undefined && renamed !== file && !real.has(renamed) && !uploads.has(renamed)) {
        renames.set(file, renamed);
        uploads.set(renamed, { _tag: 'bytes', local: file, bytes: copy });
      } else uploads.set(file, { _tag: 'file', local: file, ...checked });
    }
    const bundle = renameFiles(scrubbed, renames);
    const files = [...uploads].map(([file, upload]) => ({
      path: file,
      size: upload._tag === 'bytes' ? upload.bytes.length : Number(upload.info.size),
    }));
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const current = new Set<string>();
    let done = 0;
    const report = Effect.suspend(() =>
      input.progress({ done, total: files.length, current: [...current] }),
    );
    yield* report;
    const authorized = HttpClientRequest.bearerToken(input.ticket);
    const created = yield* client
      .execute(
        HttpClientRequest.post(`${input.cloud}/api/shares`).pipe(
          authorized,
          HttpClientRequest.bodyJsonUnsafe({
            generator,
            bundle,
            files,
          }),
        ),
      )
      .pipe(
        Effect.mapError(unreachable),
        Effect.flatMap((response) => answer(response, CreatedShare)),
        answeredWithin(CLOUD_ANSWER_TIMEOUT),
      );
    const wrongPlace = new ShareFailed({
      message: 'Screw Bugs Cloud asked for an upload somewhere else; nothing more was sent.',
    });
    // Every place is checked before anything goes up.
    const places: Array<{ readonly url: string; readonly upload: Upload }> = [];
    for (const place of created.uploads) {
      const upload = uploads.get(place.path);
      if (upload === undefined || !onOrigin(place.url, input.cloud)) return yield* wrongPlace;
      places.push({ url: place.url, upload });
    }
    if (!onOrigin(created.completeUrl, input.cloud)) return yield* wrongPlace;
    yield* Effect.forEach(
      places,
      ({ url, upload }) =>
        Effect.gen(function* () {
          const changed = new ShareFailed({
            message: `${upload.local} changed while it was being shared; the share was not made.`,
          });
          const body =
            upload._tag === 'bytes'
              ? HttpBody.uint8Array(upload.bytes, 'image/webp')
              : yield* openChecked(fs, upload.path, upload.info).pipe(
                  Effect.mapError(() => changed),
                  Effect.flatMap((handle) =>
                    handle === undefined
                      ? Effect.fail(changed)
                      : Effect.succeed(
                          HttpBody.stream(
                            bytesOf(handle, Number(upload.info.size)),
                            'application/octet-stream',
                            Number(upload.info.size),
                          ),
                        ),
                  ),
                );
          yield* client
            .execute(HttpClientRequest.put(url).pipe(authorized, HttpClientRequest.setBody(body)))
            .pipe(
              Effect.mapError(unreachable),
              Effect.flatMap((response) =>
                response.status >= 200 && response.status < 300 ? Effect.void : refusal(response),
              ),
              answeredWithin(FILE_UPLOAD_TIMEOUT),
            );
        }).pipe(
          Effect.scoped,
          Effect.onExit((exit) =>
            Effect.suspend(() => {
              current.delete(upload.local);
              if (exit._tag === 'Success') done++;
              return report;
            }),
          ),
          (send) =>
            Effect.suspend(() => {
              current.add(upload.local);
              return report;
            }).pipe(Effect.andThen(send)),
        ),
      { concurrency: UPLOAD_CONCURRENCY, discard: true },
    );
    const completed = yield* client
      .execute(HttpClientRequest.post(created.completeUrl).pipe(authorized))
      .pipe(
        Effect.mapError(unreachable),
        Effect.flatMap((response) => answer(response, CompletedShare)),
        answeredWithin(CLOUD_ANSWER_TIMEOUT),
      );
    if (!onOrigin(completed.resultUrl, input.cloud)) return yield* wrongPlace;
    return completed;
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: UPLOAD_DEADLINE,
      orElse: () =>
        Effect.fail(
          new ShareFailed({
            message: 'The upload took longer than Screw Bugs Cloud allows; the share was not made.',
          }),
        ),
    }),
  );

/** A route's answer, or none for a request that is not one of them. */
export type ShareRoutes = (request: {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /**
   * This server's origin as the browser reached it, such as `http://127.0.0.1:41234`, or
   * `https:` when it came that way: every check of an `Origin` compares with it.
   */
  readonly base: string;
  /** The request's body, read only when asked for, failing when it is longer than `max` bytes. */
  readonly body: (max: number) => Effect.Effect<Uint8Array, unknown>;
}) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined>;

/** A small answer of a share route, never cached. */
const reply = (status: number, body: unknown = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { 'cache-control': 'no-store' } });

/**
 * The share routes of a report server for the runs folder `root`, while `scope` is open (uploads
 * run in it); none when sharing is off (no `ShareSource`, or no usable Cloud URL).
 */
export const makeShareRoutes = (root: string) =>
  Effect.gen(function* () {
    const source = yield* Effect.serviceOption(ShareSource);
    const cloud = yield* cloudOrigin.pipe(Effect.orElseSucceed(() => undefined));
    if (Option.isNone(source) || cloud === undefined) return undefined;
    const scope = yield* Effect.scope;
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const shares = yield* Ref.make(new Map<string, Pending>());
    // One upload at a time: a stalled one cannot pile up others behind it, and its entry is never
    // dropped while it runs (it ends by its deadlines, or with the server's scope).
    const uploading = yield* Ref.make(false);
    const running = yield* UploadsRunning;
    const count = (by: number) =>
      running === undefined ? Effect.void : Ref.update(running, (n) => n + by);
    const set = (state: string, phase: Phase) =>
      Ref.update(shares, (map) => {
        const entry = map.get(state);
        return entry === undefined ? map : new Map(map).set(state, { ...entry, phase });
      });
    const back = (jobId: string) => `/${encodeURIComponent(jobId)}/report.html`;

    const start = (
      method: 'GET' | 'POST',
      query: URLSearchParams,
      headers: Record<string, string | undefined>,
      base: string,
    ) =>
      Effect.gen(function* () {
        // Only a click in a page of this server starts a share; another site cannot start one
        // in its name. A browser tells where a click came from (`Sec-Fetch-Site`) only to a
        // trustworthy origin, such as 127.0.0.1 or localhost; on an `http:` tailnet address it
        // says nothing. Then the link only asks first ("Share this run?"), and the share starts
        // from that page's form, whose post must carry this server's own `Origin`.
        const site = headers['sec-fetch-site'];
        const refused = sharePage('Share from the report', 'Click Share in a report to share it.', {
          status: 403,
        });
        if (
          method === 'POST'
            ? headers['origin'] !== base
            : site !== undefined && site !== 'same-origin' && site !== 'none'
        )
          return refused;
        const ask = method === 'GET' && site === undefined;
        const jobId = Schema.decodeUnknownOption(JobId)(query.get('run'));
        if (Option.isNone(jobId))
          return sharePage('No such run', 'This link does not name a run.', { status: 404 });
        const bundle = yield* source.value.bundle(jobId.value).pipe(Effect.result);
        if (Result.isFailure(bundle))
          return bundle.failure instanceof ShareUnavailable
            ? sharePage(
                'Share is not available here',
                'screw-bugs changed on this computer since this report server started, so it cannot read runs to share them. The server stops now: open the report again from a new link (`screw-bugs status` prints one) and share from there.',
                { status: 503 },
              )
            : sharePage('No such run', `There is no run ${jobId.value} here.`, { status: 404 });
        const ended = ['finished', 'errored'].includes(bundle.success.ledger.state);
        if (!ended)
          return sharePage(
            'The run has not ended',
            'A run can be shared once it has ended. Try again when it has.',
            { status: 409, back: back(jobId.value) },
          );
        if (ask)
          return sharePage(
            'Share this run on Screw Bugs Cloud?',
            `Run ${jobId.value} goes to Screw Bugs Cloud: a link anyone can open for 7 days, after you confirm there.`,
            {
              form: {
                action: `${SHARE_PATHS.start}?run=${encodeURIComponent(jobId.value)}`,
                label: 'Share',
                cloud,
              },
              back: back(jobId.value),
            },
          );
        const random = (bytes: number) =>
          SecureRandom.SecureRandom.use((random) => random.randomBytes(bytes)).pipe(
            Effect.provide(SecureRandom.layerWebCrypto),
          );
        const state = hex(yield* random(32));
        const pairing = onThisMachine(base)
          ? undefined
          : yield* requestPairing(yield* pairingSecret);
        if (pairing !== undefined && pairing._tag === 'refused')
          return sharePage('Share not started', pairing.message, {
            status: 502,
            back: back(jobId.value),
          });
        const now = yield* Clock.currentTimeMillis;
        const phase: Phase =
          pairing === undefined
            ? { _tag: 'waiting' }
            : {
                _tag: 'pairing',
                code: pairing.request.code,
                confirmUrl: pairing.request.confirmUrl,
              };
        yield* Ref.update(shares, (map) => {
          const running = (entry: Pending) =>
            entry.phase._tag === 'uploading' || entry.phase._tag === 'preparing';
          const kept = [...map].filter(
            ([, entry]) => running(entry) || now - entry.created < SHARE_WAIT_MS,
          );
          const others = kept.filter(([, entry]) => !running(entry));
          return new Map([
            ...kept.filter(([, entry]) => running(entry)),
            ...others.slice(-(SHARES_KEPT - 2)),
            [state, { jobId: jobId.value, created: now, phase }],
          ]);
        });
        if (pairing !== undefined) {
          yield* claim(state, jobId.value, pairing.secret, pairing.request).pipe(
            Effect.provide(NodeHttpClient.layerNodeHttp),
            Effect.forkIn(scope),
          );
          return redirect(`${SHARE_PATHS.progress}?state=${state}`);
        }
        const target = new URL('/share/new', cloud);
        target.searchParams.set('callback', `${base}${SHARE_PATHS.callback}`);
        target.searchParams.set('state', state);
        return redirect(target.href);
      });

    /**
     * A share request on Cloud for the pairing hand-off, made with the challenge of `secret`; or
     * the sentence for the person when Cloud cannot make one.
     */
    const requestPairing = (secret: string) =>
      requestShare(
        cloud,
        secret,
        `Screw Bugs Cloud at ${cloud} cannot take a share from a report opened on another device yet. Open the report on this computer (127.0.0.1) to share it.`,
      ).pipe(
        Effect.map((request) => ({ _tag: 'requested' as const, secret, request })),
        Effect.catchTag('ShareFailed', (error) =>
          Effect.succeed({ _tag: 'refused' as const, message: error.message }),
        ),
        Effect.provide(NodeHttpClient.layerNodeHttp),
      );

    /**
     * Claims the share request `request` with `secret` every `interval` seconds while its entry
     * `state` waits for the person to approve it on Cloud, then uploads with the ticket Cloud gives.
     * Stops when the entry is gone (dropped for newer shares) or no longer pairing, and fails the
     * share on Cloud's refusal (a 4xx: expired, cancelled, a limit). An unreachable Cloud or a
     * 5xx is tried again, until the share has waited `SHARE_WAIT_MS`.
     */
    const claim = (state: string, jobId: JobId, secret: string, request: ShareRequestCreated) =>
      Effect.gen(function* () {
        const interval = claimInterval(request);
        const fail = (message: string) => set(state, { _tag: 'failed', message });
        while (true) {
          yield* Effect.sleep(Duration.seconds(interval));
          const entry = (yield* Ref.get(shares)).get(state);
          if (entry === undefined || entry.phase._tag !== 'pairing') return;
          if ((yield* Clock.currentTimeMillis) - entry.created >= SHARE_WAIT_MS)
            return yield* fail(
              'The share was not approved on Screw Bugs Cloud in time. Click Share in the report again.',
            );
          const outcome = yield* claimShare(cloud, request, secret);
          if (outcome._tag === 'pending') continue;
          if (outcome._tag === 'refused') return yield* fail(outcome.message);
          const started = yield* beginUpload(state, 'pairing', outcome.ticket);
          if (started === 'busy')
            return yield* fail(
              'Another share was uploading, and this server uploads one at a time. Click Share in the report again once it is done.',
            );
          return;
        }
      });

    /**
     * Starts uploading the share `state` with `ticket` in the background, only while it is still
     * remembered, in phase `from` and not too old (checked and moved to uploading in one step, so
     * a share dropped meanwhile never uploads unseen): `gone` when it is not; `busy` when another
     * upload is running (one at a time).
     */
    const beginUpload = (state: string, from: 'waiting' | 'pairing', ticket: string) =>
      Effect.gen(function* () {
        const free = yield* Ref.modify(uploading, (busy) => [!busy, true] as const);
        if (!free) return 'busy' as const;
        const now = yield* Clock.currentTimeMillis;
        const jobId = yield* Ref.modify(shares, (map) => {
          const entry = map.get(state);
          if (
            entry === undefined ||
            entry.phase._tag !== from ||
            now - entry.created >= SHARE_WAIT_MS
          )
            return [undefined, map] as const;
          const phase: Phase = { _tag: 'uploading', done: 0, total: 0, current: [] };
          return [entry.jobId, new Map(map).set(state, { ...entry, phase })] as const;
        });
        if (jobId === undefined) {
          yield* Ref.set(uploading, false);
          return 'gone' as const;
        }
        yield* count(1);
        yield* uploadShare({
          root,
          jobId,
          ticket,
          cloud,
          progress: (progress) => set(state, { _tag: 'uploading', ...progress }),
          encode: encoder(state),
        }).pipe(
          Effect.matchEffect({
            onSuccess: (completed) => set(state, { _tag: 'done', resultUrl: completed.resultUrl }),
            onFailure: (error) =>
              set(state, {
                _tag: 'failed',
                message: error instanceof ShareFailed ? error.message : 'The upload failed.',
              }),
          }),
          Effect.ensuring(Effect.andThen(Ref.set(uploading, false), count(-1))),
          Effect.provideService(ShareSource, source.value),
          Effect.provide(NodeHttpClient.layerNodeHttp),
          Effect.provide(services),
          Effect.forkIn(scope),
        );
        return 'started' as const;
      });

    const callback = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const params = Schema.decodeUnknownOption(ShareCallback)(Object.fromEntries(query));
        if (Option.isNone(params))
          return sharePage('Share not started', 'This link is not from Screw Bugs Cloud.', {
            status: 400,
          });
        const { state, ticket, api } = params.value;
        const now = yield* Clock.currentTimeMillis;
        const entry = (yield* Ref.get(shares)).get(state);
        if (
          entry === undefined ||
          entry.phase._tag !== 'waiting' ||
          now - entry.created >= SHARE_WAIT_MS
        )
          return sharePage(
            'Share not started',
            'This share was not started here, was already used, or waited too long. Click Share in the report again.',
            { status: 410 },
          );
        if (originOf(api) !== cloud)
          return sharePage(
            'Share not started',
            `The ticket is for another Screw Bugs Cloud than ${cloud}; nothing was sent.`,
            { status: 400, back: back(entry.jobId) },
          );
        const started = yield* beginUpload(state, 'waiting', ticket);
        if (started === 'gone')
          return sharePage(
            'Share not started',
            'This share was not started here, was already used, or waited too long. Click Share in the report again.',
            { status: 410 },
          );
        if (started === 'busy')
          return sharePage(
            'Another share is uploading',
            'This server uploads one share at a time. Reload this page once the other one is done.',
            { status: 409, back: back(entry.jobId) },
          );
        return redirect(`${SHARE_PATHS.progress}?state=${state}`);
      });

    /**
     * The encoder of the share `state`: it offers the screenshots to the progress page and takes
     * what the page hands back, while the page keeps at it (see the top of this file).
     */
    const encoder =
      (state: string): Encoder =>
      ({ files, read }) =>
        Effect.gen(function* () {
          const events = yield* Queue.unbounded<PageEvent>();
          const copies = new Map<string, Uint8Array>();
          const settled = new Set<string>();
          yield* set(state, { _tag: 'preparing', files, settled: 0, read, events });
          const start = yield* Clock.currentTimeMillis;
          const window = Duration.toMillis(ENCODE_WINDOW);
          /** When it stops waiting unless the page hands something back first. */
          let until = start + Duration.toMillis(ENCODE_FIRST_WAIT);
          let seen = false;
          while (settled.size < files.length) {
            const now = yield* Clock.currentTimeMillis;
            const left = Math.min(until, start + window) - now;
            if (left <= 0) break;
            const event = yield* Queue.take(events).pipe(Effect.timeoutOption(left));
            if (Option.isNone(event)) break;
            const at = yield* Clock.currentTimeMillis;
            if (event.value._tag === 'seen') {
              if (!seen) until = at + Duration.toMillis(ENCODE_IDLE);
              seen = true;
              continue;
            }
            seen = true;
            until = at + Duration.toMillis(ENCODE_IDLE);
            settled.add(event.value.path);
            if (event.value.webp !== undefined) copies.set(event.value.path, event.value.webp);
            yield* set(state, { _tag: 'preparing', files, settled: settled.size, read, events });
          }
          // Whatever the page sends from now on is refused (410): the phase moves on.
          yield* set(state, { _tag: 'uploading', done: 0, total: 0, current: [] });
          return copies;
        });

    /** The share a request's `state` names, while it prepares, and its screenshot `path`. */
    const preparing = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const state = Schema.decodeUnknownOption(ShareState)(query.get('state'));
        if (Option.isNone(state)) return undefined;
        const entry = (yield* Ref.get(shares)).get(state.value);
        if (entry === undefined) return undefined;
        const phase = entry.phase;
        return { entry, phase, file: query.get('path') };
      });

    const status = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const found = yield* preparing(query);
        if (found === undefined || found.phase._tag === 'waiting') return reply(404);
        const phase = found.phase;
        switch (phase._tag) {
          case 'preparing':
            yield* Queue.offer(phase.events, { _tag: 'seen' });
            return reply(200, {
              phase: 'preparing',
              settled: phase.settled,
              files: phase.files.map((file) => ({ path: file.path, size: file.size })),
            });
          case 'uploading':
            return reply(200, {
              phase: 'uploading',
              done: phase.done,
              total: phase.total,
              current: phase.current,
            });
          default:
            return reply(200, { phase: phase._tag });
        }
      });

    /**
     * A request from a page of this server. A browser says where a request came from
     * (`Sec-Fetch-Site`) only to a trustworthy origin, never on an `http:` tailnet address; a post
     * always carries its `Origin`, which must then be this server's own.
     */
    const fromOwnPage = (
      headers: Record<string, string | undefined>,
      base: string,
      post: boolean,
    ) => {
      const site = headers['sec-fetch-site'];
      if (site !== undefined && site !== 'same-origin') return false;
      return !post || headers['origin'] === base;
    };

    /**
     * Whether a page at `origin` can share: only at the origin the browser reached this server by,
     * as this server knows it (`base`), which every post of a share is checked against. An image,
     * for the page to load (its policy allows nothing else); never for another site's page.
     */
    const ready = (
      query: URLSearchParams,
      headers: Record<string, string | undefined>,
      base: string,
    ) =>
      !fromOwnPage(headers, base, false)
        ? reply(403)
        : query.get('origin') !== base
          ? reply(404)
          : HttpServerResponse.text(
              '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
              { contentType: 'image/svg+xml', headers: { 'cache-control': 'no-store' } },
            );

    const screenshot = (
      query: URLSearchParams,
      headers: Record<string, string | undefined>,
      base: string,
    ) =>
      Effect.gen(function* () {
        if (!fromOwnPage(headers, base, false)) return reply(403);
        const found = yield* preparing(query);
        if (found === undefined) return reply(404);
        if (found.phase._tag !== 'preparing') return reply(410);
        const file = found.phase.files.find((f) => f.path === found.file);
        if (file === undefined) return reply(404);
        const bytes = yield* found.phase.read(file.path);
        if (bytes === undefined) return reply(410);
        return HttpServerResponse.uint8Array(bytes, {
          contentType: 'image/png',
          headers: { 'cache-control': 'no-store' },
        });
      });

    const encoded = (
      query: URLSearchParams,
      headers: Record<string, string | undefined>,
      base: string,
      body: (max: number) => Effect.Effect<Uint8Array, unknown>,
    ) =>
      Effect.gen(function* () {
        // Only the progress page: a fetch from this origin, as WebP (which no form can send).
        if (!fromOwnPage(headers, base, true)) return reply(403);
        if (headers['content-type'] !== 'image/webp') return reply(415);
        const found = yield* preparing(query);
        if (found === undefined) return reply(404);
        const phase = found.phase;
        if (phase._tag !== 'preparing') return reply(410);
        const file = phase.files.find((f) => f.path === found.file);
        if (file === undefined) return reply(404);
        // A copy must be smaller than the screenshot; nothing longer is read.
        const declared = Number(headers['content-length'] ?? '0');
        const bytes =
          declared >= file.size ? undefined : yield* body(file.size - 1).pipe(Effect.option);
        if (bytes === undefined || Option.isNone(bytes)) {
          yield* Queue.offer(phase.events, { _tag: 'handed', path: file.path, webp: undefined });
          return reply(413);
        }
        if (bytes.value.length === 0) {
          yield* Queue.offer(phase.events, { _tag: 'handed', path: file.path, webp: undefined });
          return reply(204);
        }
        const size = webpSize(bytes.value);
        const fits =
          size !== undefined &&
          size.width === file.width &&
          size.height === file.height &&
          bytes.value.length < file.size;
        yield* Queue.offer(phase.events, {
          _tag: 'handed',
          path: file.path,
          webp: fits ? bytes.value : undefined,
        });
        return reply(fits ? 204 : 422);
      });

    const progress = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const state = Schema.decodeUnknownOption(ShareState)(query.get('state'));
        const entry = Option.isSome(state) ? (yield* Ref.get(shares)).get(state.value) : undefined;
        if (entry === undefined || entry.phase._tag === 'waiting' || Option.isNone(state))
          return sharePage('No such share', 'There is no share in progress here.', { status: 404 });
        const phase = entry.phase;
        switch (phase._tag) {
          case 'pairing':
            return sharePage(
              'Check this code on Screw Bugs Cloud',
              'Open Screw Bugs Cloud and sign in. Share the report there only if it shows this same code. This page moves on by itself once you do.',
              {
                code: phase.code,
                link: { href: phase.confirmUrl, text: 'Open Screw Bugs Cloud' },
                refresh: PAIRING_REFRESH_S,
                back: back(entry.jobId),
              },
            );
          case 'preparing':
          case 'uploading':
            return sharePage(
              'Sharing on Screw Bugs Cloud',
              phase._tag === 'preparing' || phase.total === 0
                ? 'Uploading the report…'
                : `Uploading screenshots and videos: ${phase.done} of ${phase.total}.`,
              {
                refresh: PROGRESS_REFRESH_S,
                follow: { state: state.value, run: entry.jobId, routes: SHARE_PATHS },
              },
            );
          case 'done':
            return redirect(phase.resultUrl);
          case 'failed':
            return sharePage('The share failed', phase.message, {
              status: 502,
              back: back(entry.jobId),
            });
        }
      });

    const routes: ShareRoutes = ({ method, url, headers, base, body }) => {
      const parsed = new URL(url, base);
      if (method === 'POST' && parsed.pathname === SHARE_PATHS.encoded)
        return encoded(parsed.searchParams, headers, base, body);
      if (method === 'POST' && parsed.pathname !== SHARE_PATHS.start)
        return Effect.succeed(undefined);
      switch (parsed.pathname) {
        case SHARE_PATHS.ready:
          return Effect.succeed(ready(parsed.searchParams, headers, base));
        case SHARE_PATHS.start:
          return start(method, parsed.searchParams, headers, base);
        case SHARE_PATHS.callback:
          return callback(parsed.searchParams);
        case SHARE_PATHS.progress:
          return progress(parsed.searchParams);
        case SHARE_PATHS.status:
          return status(parsed.searchParams);
        case SHARE_PATHS.source:
          return screenshot(parsed.searchParams, headers, base);
        default:
          return Effect.succeed(undefined);
      }
    };
    return routes;
  });
