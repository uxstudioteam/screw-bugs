import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer';
import {
  Clock,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from 'effect';
import { Base64 } from 'effect/encoding';
import { HttpClient, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { SecureRandom } from 'effect/crypto';
import {
  AccountBook,
  Browser,
  SITE_ICON_BYTES_MAX,
  siteIconType,
  type SignInBrowser,
} from '../core/index.js';
import { hex, renderSignInPage, SIGN_IN_CSP } from '../report/index.js';
import { SignInInputs } from '../schema/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';
import { dualServer, httpsFor, keepSecure, linkOrigin, schemeOf, urlHost } from './https.js';
import { boundAddress, hostSettingOf, isLoopback } from './report-server.js';

/*
 * Signing in to a test account: a headless browser at the app, which a person drives from a web
 * page (the live view, `renderSignInPage`) in whatever browser reaches this machine: the one built
 * into their coding tool, or a phone on their tailnet. Each sign-in gets a server of its own on a
 * free port, bound to `SCREW_BUGS_SIGN_IN_HOST` (else `SCREW_BUGS_REPORT_HOST`'s host, see `hostSetting`), answering only under a
 * random token and only to its own Host; it ends when the person saves or cancels, after
 * `SIGN_IN_IDLE` without a request, or with the process. On this machine's tailnet name it answers
 * https too, as the report server does (`src/cli/https.ts`). Only the session is kept: the cookies
 * the browser sends to the app and its origin's storage, in the account book. Nothing typed is
 * recorded.
 */

/** How long a sign-in waits without a request from its page before it ends. */
export const SIGN_IN_IDLE = Duration.minutes(15);

/** How long a request for the next frame waits for one (the page asks again right away). */
export const FRAME_WAIT_MS = 15_000;

/** How long fetching the app's icon may take in all; the sign-in opens without it after. */
export const SIGN_IN_ICON_TIMEOUT = Duration.seconds(3);

/** The largest input request taken: a few hundred inputs. */
const INPUT_BYTES_MAX = 256 * 1024;

/**
 * `SCREW_BUGS_SIGN_IN_HOST`: where the sign-in server listens, and the host in its link. When
 * unset, `SCREW_BUGS_REPORT_HOST`'s value (so one variable covers both); with both unset, this
 * machine's tailnet host when Tailscale runs (not in CI), else 127.0.0.1. Set it to `127.0.0.1` to
 * keep sign-ins on this machine, or to a MagicDNS name, tailnet IP or `tailnet`. Read as `SCREW_BUGS_REPORT_HOST` is (`hostSetting`): never every interface.
 */
export const signInHostOf = Effect.suspend(() =>
  hostSettingOf('SCREW_BUGS_SIGN_IN_HOST', 'sign_in_host', 'SCREW_BUGS_REPORT_HOST'),
);

/** The host of `signInHostOf` alone. */
export const signInHost = signInHostOf.pipe(Effect.map(({ host }) => host));

/** How a sign-in ended. */
export type SignInOutcome = 'saved' | 'cancelled' | 'idle';

export interface SignInRequest {
  readonly label: string;
  readonly about: string | undefined;
  /** Where the session is saved for, and the site whose cookies are kept. */
  readonly origin: string;
  /** Where the browser opens. */
  readonly url: string;
}

interface Pending {
  readonly origin: string;
  readonly link: string;
  readonly done: Deferred.Deferred<SignInOutcome>;
  /** Ends it, after any input or save in progress (see `makeSignInApp`'s `lock`). */
  readonly end: (outcome: SignInOutcome) => Effect.Effect<void>;
  /** Held while an input or a save is in progress (`makeSignInApp`'s `lock`). */
  readonly steps: Semaphore.Semaphore;
}

/**
 * One open sign-in, as `SignIns.begin` gave it: bound to that sign-in, never to whichever one its
 * label has later (another origin's replaces it).
 */
export interface SignInHandle {
  readonly link: string;
  /** Waits for this sign-in to end. */
  readonly done: Effect.Effect<SignInOutcome>;
  /**
   * How this sign-in ended, once any input or save in progress is over (a session that was
   * written is then also reported saved); undefined while it is still open.
   */
  readonly outcome: Effect.Effect<SignInOutcome | undefined>;
}

/** The handle for an open sign-in. */
const handleOf = (entry: Pending): SignInHandle => ({
  link: entry.link,
  done: Deferred.await(entry.done),
  outcome: Effect.gen(function* () {
    if (!(yield* Deferred.isDone(entry.done))) return undefined;
    return yield* Deferred.await(entry.done);
  }).pipe(Semaphore.withPermit(entry.steps)),
});

const randomToken = SecureRandom.SecureRandom.use((random) => random.randomBytes(32)).pipe(
  Effect.map(hex),
  Effect.provide(SecureRandom.layerWebCrypto),
);

/** Compares in time that does not depend on where the strings differ. */
const sameText = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

const decodeInputs = Schema.decodeUnknownEffect(SignInInputs);

/** The app as the live view shows it: its title and its icon as an image data URL. */
export interface SignInSiteView {
  readonly title: string | undefined;
  readonly icon: string | undefined;
}

/**
 * The app's icon as a `data:image/…` URL: the first of `urls` on `origin` that answers 200 with a
 * shown image type (`siteIconType`), unencoded, of 1 to `SITE_ICON_BYTES_MAX` bytes. Fetched
 * without cookies and without following redirects, reading no further than the chunk that crosses
 * the limit, and given up after `SIGN_IN_ICON_TIMEOUT` in all; undefined when none.
 */
export const fetchSiteIcon = (origin: string, urls: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    // Each request ends with its attempt's scope, also one whose body was never read.
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    for (const url of urls) {
      if (URL.parse(url)?.origin !== origin) continue;
      const icon = yield* client
        .get(url, { headers: { accept: 'image/*', 'accept-encoding': 'identity' } })
        .pipe(
          Effect.flatMap((response) => {
            const type = siteIconType(response.headers['content-type']);
            const encoding = response.headers['content-encoding'];
            if (
              response.status !== 200 ||
              type === undefined ||
              (encoding !== undefined && encoding.toLowerCase() !== 'identity')
            )
              return Effect.succeed(undefined);
            const chunks: Array<Uint8Array> = [];
            let size = 0;
            return Stream.runForEachWhile(response.stream, (chunk) =>
              Effect.sync(() => {
                size += chunk.length;
                if (size <= SITE_ICON_BYTES_MAX) chunks.push(chunk);
                return size <= SITE_ICON_BYTES_MAX;
              }),
            ).pipe(
              Effect.map(() => {
                if (size === 0 || size > SITE_ICON_BYTES_MAX) return undefined;
                const bytes = new Uint8Array(size);
                let at = 0;
                for (const chunk of chunks) {
                  bytes.set(chunk, at);
                  at += chunk.length;
                }
                return `data:${type};base64,${Base64.encode(bytes)}`;
              }),
            );
          }),
          Effect.scoped,
          Effect.orElseSucceed(() => undefined),
        );
      if (icon !== undefined) return icon;
    }
    return undefined;
  }).pipe(Effect.timeoutOption(SIGN_IN_ICON_TIMEOUT), Effect.map(Option.getOrUndefined));

const noStore = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

const text = (body: string, status: number) =>
  HttpServerResponse.text(body, { status, headers: noStore });

/**
 * The live view's routes, under `/<token>/`: the page, `frame?after=<seq>` (the next frame, long
 * polled; 204 when none came), and the posts `input`, `save` and `cancel`. Posts must be JSON
 * (so another site's page cannot send one without a preflight, which is never answered) and come
 * from the page itself (`Sec-Fetch-Site`, `Origin`). Every route answers 410 once the sign-in
 * ended. Inputs, the save and the cancel run one at a time under `lock` (which whatever else ends
 * the sign-in takes too), each checking first that it has not ended: a save sees every input
 * played before it, and nothing is saved once it was cancelled, replaced or left idle.
 */
export const makeSignInApp = (options: {
  readonly token: string;
  readonly hosts: ReadonlySet<string>;
  readonly request: SignInRequest;
  readonly live: SignInBrowser;
  /** The app's title and icon, shown on the page. */
  readonly site: SignInSiteView;
  readonly done: Deferred.Deferred<SignInOutcome>;
  readonly lock: Semaphore.Semaphore;
  /** Called on every request with the token, for the idle timer. */
  readonly seen: Effect.Effect<void>;
  readonly save: (session: string) => Effect.Effect<void, Failure>;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const host = request.headers['host'] ?? '';
    if (!options.hosts.has(host)) return text('Forbidden', 403);
    const [pathname = '', query = ''] = request.url.split('?', 2);
    const prefix = `/${options.token}`;
    const token = pathname.slice(1, 1 + options.token.length);
    if (!sameText(token, options.token)) return text('Not found', 404);
    const route = pathname.slice(prefix.length);
    yield* options.seen;
    if (route === '' && request.method === 'GET')
      return HttpServerResponse.redirect(`${prefix}/`, { status: 302, headers: noStore });
    if (yield* Deferred.isDone(options.done)) return text('This sign-in has ended.', 410);
    if (request.method === 'GET') {
      if (route === '/')
        return HttpServerResponse.text(
          renderSignInPage({
            ...options.request,
            site: options.site,
          }),
          {
            contentType: 'text/html; charset=utf-8',
            headers: { ...noStore, 'content-security-policy': SIGN_IN_CSP },
          },
        );
      // For the page to tell, before it starts, that the sign-in is still open (410 if not).
      if (route === '/status') return HttpServerResponse.empty({ status: 204, headers: noStore });
      if (route === '/frame') {
        const after = Number.parseInt(new URLSearchParams(query).get('after') ?? '0', 10);
        const frame = yield* options.live.frame(Number.isFinite(after) ? after : 0, FRAME_WAIT_MS);
        if (frame === undefined) return HttpServerResponse.empty({ status: 204, headers: noStore });
        return HttpServerResponse.jsonUnsafe(frame, { headers: noStore });
      }
      return text('Not found', 404);
    }
    if (request.method !== 'POST') return text('Method not allowed', 405);
    const site = request.headers['sec-fetch-site'];
    const origin = request.headers['origin'];
    const json = (request.headers['content-type'] ?? '').startsWith('application/json');
    if (!json || (site !== undefined && site !== 'same-origin')) return text('Forbidden', 403);
    if (origin !== undefined && origin !== `${schemeOf(request)}://${host}`)
      return text('Forbidden', 403);
    const length = Number(request.headers['content-length'] ?? '0');
    if (!(length <= INPUT_BYTES_MAX)) return text('Too large', 413);
    /** Runs `act` alone, unless the sign-in ended meanwhile. */
    const alone = (act: Effect.Effect<HttpServerResponse.HttpServerResponse>) =>
      Effect.gen(function* () {
        if (yield* Deferred.isDone(options.done)) return text('This sign-in has ended.', 410);
        return yield* act;
      }).pipe(Semaphore.withPermit(options.lock));
    if (route === '/input') {
      const body = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
      const inputs = yield* decodeInputs(body).pipe(Effect.option);
      if (inputs._tag === 'None') return text('Not a list of inputs', 400);
      return yield* alone(
        Effect.forEach(inputs.value, options.live.input).pipe(
          Effect.map((played) =>
            played.every(Boolean)
              ? HttpServerResponse.empty({ status: 204, headers: noStore })
              : text('Some input could not be played in the browser.', 502),
          ),
        ),
      );
    }
    if (route === '/save')
      return yield* alone(
        Effect.gen(function* () {
          const session = yield* options.live.save(options.request.origin).pipe(Effect.option);
          if (session._tag === 'None') return text('The browser could not give its session.', 500);
          const saved = yield* options.save(session.value).pipe(Effect.result);
          if (saved._tag === 'Failure') return text(saved.failure.message, 500);
          yield* Deferred.succeed(options.done, 'saved');
          return HttpServerResponse.jsonUnsafe({ ok: true }, { headers: noStore });
        }),
      );
    if (route === '/cancel')
      return yield* alone(
        Deferred.succeed(options.done, 'cancelled').pipe(
          Effect.as(HttpServerResponse.jsonUnsafe({ ok: true }, { headers: noStore })),
        ),
      );
    return text('Not found', 404);
  }).pipe(Effect.catchCause(() => Effect.succeed(text('Error', 500))));

/**
 * The sign-ins this process holds open, one per account label. A long-lived process (the MCP
 * server) gives the link in its reply and keeps the sign-in open until the person is done; the
 * CLI waits for it (`screw-bugs accounts sign-in`).
 */
export class SignIns extends Context.Service<
  SignIns,
  {
    /**
     * Opens a sign-in for the account, or gives the one already open for it at the same origin
     * (another origin's is ended first). Resolves at once with a handle bound to that sign-in, so
     * a wait on it never moves to one that replaces it later.
     */
    readonly begin: (request: SignInRequest) => Effect.Effect<SignInHandle, Failure>;
  }
>()('screw-bugs/SignIns') {
  static readonly layer = Layer.effect(
    SignIns,
    Effect.gen(function* () {
      const browser = yield* Browser;
      const accounts = yield* AccountBook;
      const http = yield* HttpClient.HttpClient;
      const scope = yield* Scope.Scope;
      const lock = yield* Semaphore.make(1);
      const pending = new Map<string, Pending>();

      const open = (request: SignInRequest) =>
        Effect.gen(function* () {
          const setting = yield* signInHostOf;
          const { host, variable } = setting;
          const own = yield* Scope.fork(scope);
          const opened = yield* Effect.gen(function* () {
            const live = yield* browser.signIn(request.url).pipe(
              Effect.mapError(
                (error) =>
                  new Failure({
                    code: ExitCode.NotReady,
                    reason: 'sign_in_browser',
                    message:
                      error._tag === 'BrowserNotFound'
                        ? 'No browser could be started to sign in with; run `npx screw-bugs doctor` to see what is missing.'
                        : `The browser to sign in with could not open: ${error.message}`,
                  }),
              ),
            );
            const icon = yield* fetchSiteIcon(request.origin, live.site.icons).pipe(
              Effect.provideService(HttpClient.HttpClient, http),
            );
            const done = yield* Deferred.make<SignInOutcome>();
            const steps = yield* Semaphore.make(1);
            /** Ends it once whatever input or save is in progress is over. */
            const end = (outcome: SignInOutcome) =>
              Deferred.succeed(done, outcome).pipe(Effect.asVoid, Semaphore.withPermit(steps));
            const token = yield* randomToken;
            let lastSeen = yield* Clock.currentTimeMillis;
            const seen = Clock.currentTimeMillis.pipe(
              Effect.map((now) => {
                lastSeen = now;
              }),
            );
            let port = 0;
            const hosts = new Set<string>();
            const save = (session: string) =>
              DateTime.now.pipe(
                Effect.flatMap((now) =>
                  accounts.save(
                    {
                      label: request.label,
                      ...(request.about !== undefined ? { about: request.about } : {}),
                      origin: request.origin,
                      savedAt: DateTime.formatIso(now),
                    },
                    session,
                  ),
                ),
                Effect.mapError(
                  (error) =>
                    new Failure({
                      code: ExitCode.Internal,
                      reason: 'storage_failed',
                      message: error.message,
                    }),
                ),
              );
            const app = makeSignInApp({
              token,
              hosts,
              request,
              live,
              site: { title: live.site.title, icon },
              done,
              lock: steps,
              seen,
              save,
            });
            const dual = dualServer();
            const server = yield* NodeHttpServer.make(() => dual.server, { port: 0, host }).pipe(
              Effect.mapError(
                (error) =>
                  new Failure({
                    code: ExitCode.Usage,
                    reason: 'sign_in_serve',
                    message:
                      `Could not serve the sign-in page on ${host} (check ${variable}): ` +
                      String(error.cause),
                  }),
              ),
            );
            if ('port' in server.address) port = server.address.port;
            const bound = yield* boundAddress(server.address, host, variable, 'sign_in_host');
            // The host it was set to, and the address that is (a name's IP): both can be opened.
            hosts.add(`${urlHost(host)}:${port}`);
            hosts.add(`${urlHost(bound)}:${port}`);
            if (isLoopback(host))
              for (const name of ['127.0.0.1', 'localhost', '[::1]']) hosts.add(`${name}:${port}`);
            if ((yield* httpsFor(setting)) !== undefined) yield* keepSecure(dual, host);
            yield* server.serve(app).pipe(Effect.provide(NodeHttpServer.layerHttpServices));
            // Ends a sign-in nobody looks at any more.
            yield* Effect.gen(function* () {
              while (true) {
                yield* Effect.sleep(Duration.seconds(30));
                const idle = (yield* Clock.currentTimeMillis) - lastSeen;
                if (idle >= Duration.toMillis(SIGN_IN_IDLE)) yield* end('idle');
              }
            }).pipe(Effect.forkIn(own));
            const origin = yield* linkOrigin(setting, port, dual.secure(), (address) =>
              Effect.succeed(address === bound),
            );
            return { link: `${origin}/${token}/`, done, end, steps };
          }).pipe(
            Scope.provide(own),
            Effect.onError(() => Scope.close(own, Exit.void)),
          );
          const entry: Pending = { origin: request.origin, ...opened };
          pending.set(request.label, entry);
          // Once it ended, the browser and server go, a moment later so the last answer gets out.
          yield* Deferred.await(opened.done).pipe(
            Effect.andThen(Effect.sleep(Duration.seconds(1))),
            Effect.andThen(Scope.close(own, Exit.void)),
            Effect.andThen(
              Effect.sync(() => {
                if (pending.get(request.label) === entry) pending.delete(request.label);
              }),
            ),
            Effect.forkIn(scope),
          );
          return entry;
        });

      return SignIns.of({
        begin: (request) =>
          Effect.gen(function* () {
            const open_ = pending.get(request.label);
            if (open_ !== undefined && !(yield* Deferred.isDone(open_.done))) {
              if (open_.origin === request.origin) return handleOf(open_);
              // After a save in progress, which then stands until this one saves.
              yield* open_.end('cancelled');
            }
            return handleOf(yield* open(request));
          }).pipe(Semaphore.withPermit(lock)),
      });
    }),
  );
}
