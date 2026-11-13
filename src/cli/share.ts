import { NodeHttpClient } from '@effect/platform-node';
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
  Ref,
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
import { Engine, scrubBundle, shareable, shareFiles } from '../core/index.js';
import { hex, SHARE_START_PATH } from '../report/index.js';
import {
  CompletedShare,
  CreatedShare,
  JobId,
  type ReportBundle,
  ShareCallback,
  ShareErrorReply,
  ShareState,
} from '../schema/index.js';

/*
 * The Share button's local side: routes of the report server that put a run on screw-bugs Cloud,
 * following Cloud's upload protocol (see `src/schema/share.ts`). Only a person can share: it
 * takes a click in a report this server served, and a confirmation on Cloud.
 *
 *   start     the report's Share button: remembers a random `state` for the run, and sends the
 *             browser to Cloud's `/share/new` with it and this server's callback
 *   callback  where Cloud sends the browser back, with the `state` and a one-time upload ticket:
 *             starts the upload in the background and sends the browser to `progress`
 *   progress  a page that reloads itself while the files upload, then sends the browser to the
 *             share's page on Cloud, or says what went wrong
 *
 * The upload is the run's report bundle with secrets taken out (`scrubBundle`) and the screenshots
 * and videos it links to (`shareFiles`). The ticket only ever goes to the Cloud origin this
 * process was configured with (`cloudOrigin`), and the browser only to pages there.
 */

export const SHARE_PATHS = {
  start: SHARE_START_PATH,
  callback: '/.screw-bugs/share/callback',
  progress: '/.screw-bugs/share/progress',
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

/** How often the progress page reloads itself while files upload, in seconds. */
export const PROGRESS_REFRESH_S = 1;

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

type Phase =
  | { readonly _tag: 'waiting' }
  | { readonly _tag: 'uploading'; readonly done: number; readonly total: number }
  | { readonly _tag: 'done'; readonly resultUrl: string }
  | { readonly _tag: 'failed'; readonly message: string };

interface Pending {
  readonly jobId: JobId;
  readonly created: number;
  readonly phase: Phase;
}

/** Why a share failed, in one sentence for the person who clicked Share. */
class ShareFailed extends Data.TaggedError('ShareFailed')<{ readonly message: string }> {}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** The pages these routes answer with: no script, nothing loaded, inline styles only. */
const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** A small page of its own (`text` is plain text), reloading itself every `refresh` seconds. */
export const sharePage = (
  title: string,
  text: string,
  options: {
    readonly status?: number;
    readonly refresh?: number;
    readonly back?: string | undefined;
  } = {},
) =>
  HttpServerResponse.text(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">` +
      (options.refresh === undefined
        ? ''
        : `<meta http-equiv="refresh" content="${options.refresh}">`) +
      `<title>${escapeHtml(title)}</title><style>` +
      'body{font:16px/1.5 system-ui,sans-serif;max-width:36em;margin:15vh auto;padding:0 16px;' +
      'color:#1d211c;background:#fff}h1{font-size:20px}a{color:inherit}' +
      '@media (prefers-color-scheme: dark){body{color:#eceeec;background:#111210}}' +
      `</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>` +
      (options.back === undefined
        ? ''
        : `<p><a href="${escapeHtml(options.back)}">Back to the report</a></p>`) +
      '</body></html>',
    {
      status: options.status ?? 200,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'content-security-policy': PAGE_CSP,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    },
  );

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
    Effect.map((reply) => reply.message),
    Effect.orElseSucceed(() => `Screw Bugs Cloud answered ${response.status}.`),
    Effect.flatMap((message) => Effect.fail(new ShareFailed({ message }))),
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

/** How much of a file is read at a time while it uploads. */
const CHUNK = 64 * 1024;

/**
 * A request body of the file at `path`, read from a handle opened here (without following a
 * symlink at its end), but only when that handle is the very file `checked` described: the same
 * device, inode and size. Otherwise undefined: something replaced it, or a folder on its way,
 * since it was checked. Reads exactly its checked size; the handle closes with the scope.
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
    if (!same) return undefined;
    const size = Number(info.size);
    const bytes = Stream.unfold(size, (left) =>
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
    return HttpBody.stream(bytes, 'application/octet-stream', size);
  });

/**
 * Uploads the run `jobId` of the runs folder `root` with `ticket`: the scrubbed bundle, then each
 * file, then completes it; the share's page on Cloud. `progress` hears how many files are up.
 */
export const uploadShare = (input: {
  readonly root: string;
  readonly jobId: JobId;
  readonly ticket: string;
  readonly cloud: string;
  readonly progress: (done: number, total: number) => Effect.Effect<void>;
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
    const bundle = scrubBundle(
      yield* source
        .bundle(input.jobId)
        .pipe(
          Effect.mapError(
            () => new ShareFailed({ message: `Could not read the run ${input.jobId}.` }),
          ),
        ),
    );
    if (bundle.generator === undefined)
      return yield* new ShareFailed({
        message:
          'This screw-bugs build does not know its version, which Screw Bugs Cloud needs to show the report.',
      });
    const generator = bundle.generator;
    // Each file by its real path, and only one that really is a file Cloud takes inside the run
    // folder, itself inside the runs folder: a symlink never brings in a file from elsewhere. Its
    // identity (device and inode) is taken from a handle opened there (not following a symlink at
    // its end), and its real path checked again once it is open; the upload then reads from a
    // handle proven to be that same file (`openChecked`), so a symlink swapped in later uploads
    // nothing. What this cannot stop: another process of the same user that swaps a folder on the
    // path back and forth in the moment between those checks. Such a process can already read
    // and send anything the user can; Node has no `openat` to walk the path by handles.
    const unreadable = new ShareFailed({ message: `Could not read the run ${input.jobId}.` });
    const realRoot = yield* fs.realPath(input.root).pipe(Effect.mapError(() => unreadable));
    const runDir = yield* fs
      .realPath(path.join(input.root, input.jobId))
      .pipe(Effect.mapError(() => unreadable));
    if (!runDir.startsWith(realRoot + path.sep)) return yield* unreadable;
    const files: Array<{ readonly path: string; readonly size: number }> = [];
    /** Each file to upload, by its path in the bundle: its real path and what it was. */
    const real = new Map<string, { readonly path: string; readonly info: FileSystem.File.Info }>();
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
    for (const file of shareFiles(bundle)) {
      const found = yield* realInside(file);
      if (Option.isNone(found)) continue;
      const info = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* fs.open(found.value, { flag: 'r', noFollow: true });
          const info = yield* handle.stat;
          // Still the same place once open: nothing on the way was swapped meanwhile.
          const again = yield* realInside(file);
          return Option.isSome(again) && again.value === found.value && info.type === 'File'
            ? Option.some(info)
            : Option.none<FileSystem.File.Info>();
        }),
      ).pipe(Effect.orElseSucceed(() => Option.none<FileSystem.File.Info>()));
      if (Option.isNone(info)) continue;
      files.push({ path: file, size: Number(info.value.size) });
      real.set(file, { path: found.value, info: info.value });
    }
    yield* input.progress(0, files.length);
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
    let done = 0;
    for (const upload of created.uploads) {
      const file = real.get(upload.path);
      if (file === undefined || !onOrigin(upload.url, input.cloud)) return yield* wrongPlace;
      const changed = new ShareFailed({
        message: `${upload.path} changed while it was being shared; the share was not made.`,
      });
      yield* Effect.gen(function* () {
        const body = yield* openChecked(fs, file.path, file.info).pipe(
          Effect.mapError(() => changed),
          Effect.flatMap((body) =>
            body === undefined ? Effect.fail(changed) : Effect.succeed(body),
          ),
        );
        yield* client
          .execute(
            HttpClientRequest.put(upload.url).pipe(authorized, HttpClientRequest.setBody(body)),
          )
          .pipe(
            Effect.mapError(unreachable),
            Effect.flatMap((response) =>
              response.status >= 200 && response.status < 300 ? Effect.void : refusal(response),
            ),
            answeredWithin(FILE_UPLOAD_TIMEOUT),
          );
      }).pipe(Effect.scoped);
      done++;
      yield* input.progress(done, files.length);
    }
    if (!onOrigin(created.completeUrl, input.cloud)) return yield* wrongPlace;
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
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** This server's origin as the browser reached it, such as `http://127.0.0.1:41234`. */
  readonly base: string;
}) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined>;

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
    const set = (state: string, phase: Phase) =>
      Ref.update(shares, (map) => {
        const entry = map.get(state);
        return entry === undefined ? map : new Map(map).set(state, { ...entry, phase });
      });
    const back = (jobId: string) => `/${encodeURIComponent(jobId)}/report.html`;

    const start = (
      query: URLSearchParams,
      headers: Record<string, string | undefined>,
      base: string,
    ) =>
      Effect.gen(function* () {
        // A click in a page of this server; another site cannot start a share in its name.
        const site = headers['sec-fetch-site'];
        if (site !== undefined && site !== 'same-origin' && site !== 'none')
          return sharePage('Share from the report', 'Click Share in a report to share it.', {
            status: 403,
          });
        const jobId = Schema.decodeUnknownOption(JobId)(query.get('run'));
        if (Option.isNone(jobId))
          return sharePage('No such run', 'This link does not name a run.', { status: 404 });
        const bundle = yield* source.value.bundle(jobId.value).pipe(Effect.option);
        if (Option.isNone(bundle))
          return sharePage('No such run', `There is no run ${jobId.value} here.`, { status: 404 });
        const ended = ['finished', 'errored'].includes(bundle.value.ledger.state);
        if (!ended)
          return sharePage(
            'The run has not ended',
            'A run can be shared once it has ended. Try again when it has.',
            { status: 409, back: back(jobId.value) },
          );
        const state = hex(
          yield* SecureRandom.SecureRandom.use((random) => random.randomBytes(32)).pipe(
            Effect.provide(SecureRandom.layerWebCrypto),
          ),
        );
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.update(shares, (map) => {
          const running = (entry: Pending) => entry.phase._tag === 'uploading';
          const kept = [...map].filter(
            ([, entry]) => running(entry) || now - entry.created < SHARE_WAIT_MS,
          );
          const others = kept.filter(([, entry]) => !running(entry));
          return new Map([
            ...kept.filter(([, entry]) => running(entry)),
            ...others.slice(-(SHARES_KEPT - 2)),
            [state, { jobId: jobId.value, created: now, phase: { _tag: 'waiting' } }],
          ]);
        });
        const target = new URL('/share/new', cloud);
        target.searchParams.set('callback', `${base}${SHARE_PATHS.callback}`);
        target.searchParams.set('state', state);
        return redirect(target.href);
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
        const free = yield* Ref.modify(uploading, (busy) => [!busy, true] as const);
        if (!free)
          return sharePage(
            'Another share is uploading',
            'This server uploads one share at a time. Reload this page once the other one is done.',
            { status: 409, back: back(entry.jobId) },
          );
        yield* set(state, { _tag: 'uploading', done: 0, total: 0 });
        yield* uploadShare({
          root,
          jobId: entry.jobId,
          ticket,
          cloud,
          progress: (done, total) => set(state, { _tag: 'uploading', done, total }),
        }).pipe(
          Effect.matchEffect({
            onSuccess: (completed) => set(state, { _tag: 'done', resultUrl: completed.resultUrl }),
            onFailure: (error) =>
              set(state, {
                _tag: 'failed',
                message: error instanceof ShareFailed ? error.message : 'The upload failed.',
              }),
          }),
          Effect.ensuring(Ref.set(uploading, false)),
          Effect.provideService(ShareSource, source.value),
          Effect.provide(NodeHttpClient.layerNodeHttp),
          Effect.provide(services),
          Effect.forkIn(scope),
        );
        return redirect(`${SHARE_PATHS.progress}?state=${state}`);
      });

    const progress = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const state = Schema.decodeUnknownOption(ShareState)(query.get('state'));
        const entry = Option.isSome(state) ? (yield* Ref.get(shares)).get(state.value) : undefined;
        if (entry === undefined || entry.phase._tag === 'waiting')
          return sharePage('No such share', 'There is no share in progress here.', { status: 404 });
        const phase = entry.phase;
        switch (phase._tag) {
          case 'uploading':
            return sharePage(
              'Sharing on Screw Bugs Cloud',
              phase.total === 0
                ? 'Uploading the report…'
                : `Uploading screenshots and videos: ${phase.done} of ${phase.total}.`,
              { refresh: PROGRESS_REFRESH_S },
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

    const routes: ShareRoutes = ({ url, headers, base }) => {
      const parsed = new URL(url, base);
      switch (parsed.pathname) {
        case SHARE_PATHS.start:
          return start(parsed.searchParams, headers, base);
        case SHARE_PATHS.callback:
          return callback(parsed.searchParams);
        case SHARE_PATHS.progress:
          return progress(parsed.searchParams);
        default:
          return Effect.succeed(undefined);
      }
    };
    return routes;
  });
