import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient';
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
// Boundary: NodeHttpServer serves a Node `http.Server`, made here (see `holdingServer`).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  ByteSize,
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Scope,
  Semaphore,
} from 'effect';
import {
  HttpClient,
  HttpIncomingMessage,
  HttpClientResponse,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpServer,
  type HttpServerError,
  HttpStaticServer,
} from 'effect/http';
import { SecureRandom } from 'effect/crypto';
import { hex, hmacSha256, sha256 } from '../report/index.js';
import { ProcessId } from '../core/index.js';
import { runsDir } from '../store-local/index.js';
import { ExitCode } from './exit-codes.js';
import { makeShareRoutes, type ShareRoutes, ShareSource } from './share.js';
import { Failure } from './failure.js';
import { isCi } from './environment.js';
import { TAILNET, Tailnet } from './tailnet.js';

/**
 * A local HTTP server for reports, for browsers that cannot open `file://` (the ones built into
 * coding tools). It binds one address: `SCREW_BUGS_REPORT_HOST`'s, or unset this machine's on
 * the tailnet when Tailscale runs, else 127.0.0.1 (see `reportHost`), and serves the runs folder read-only: only files with
 * the extensions a report uses, never a directory listing, a dotfile, or anything outside the
 * folder (also through symlinks). Range requests (206, 416) come from `HttpStaticServer`, so
 * videos seek and play. In a process that can share (see `ShareSource`), it also answers the
 * Share button's routes (`src/cli/share.ts`), which put a run on screw-bugs Cloud after the person
 * confirms it there.
 */

export const REPORT_HOST = '127.0.0.1';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** Whether `host` (as `reportHost` gives it) is this machine's loopback. */
export const isLoopback = (host: string) => LOOPBACK.has(host);

/** A host without the brackets of an IPv6 address in a URL. */
const unbracketed = (host: string) => host.replace(/^\[(.*)\]$/, '$1');

/** A host as it goes in a URL: an IPv6 address in brackets. */
export const urlHost = (host: string) => (host.includes(':') ? `[${host}]` : host);

/**
 * `SCREW_BUGS_REPORT_HOST`: where the report server listens, and the host in its links. Unset,
 * this machine's name on the tailnet when Tailscale is running (see `Tailnet`; never in CI), else
 * 127.0.0.1; `127.0.0.1` keeps reports on this machine. A MagicDNS name, tailnet IP or `tailnet`
 * opens reports from another device (a name binds the one address it resolves to). Never every
 * interface: `0.0.0.0` or `::` is a `Failure` (an empty value is unset).
 */
export const reportHost = Effect.suspend(() =>
  hostSetting('SCREW_BUGS_REPORT_HOST', 'report_host'),
);

/**
 * A server's host setting (`SCREW_BUGS_REPORT_HOST`, `SCREW_BUGS_SIGN_IN_HOST`): one address or
 * name of this machine, canonical (`canonicalHost`). When `variable` is unset or empty,
 * `follows` (another variable) is read in its place. Unset or empty, and `tailnet` (any case), are
 * this machine's host on the tailnet, or 127.0.0.1 when Tailscale is not running (see `Tailnet`;
 * only `tailnet` says so on stderr); unset is 127.0.0.1 in CI. Every spelling of every interface (`0.0.0.0`, `0`, `::`, …) is a `Failure` with
 * `reason`.
 */
export const hostSetting = (variable: string, reason: string, follows?: string) =>
  hostSettingOf(variable, reason, follows).pipe(Effect.map(({ host }) => host));

/** `hostSetting`, with the variable it was read from (`variable`, or `follows` in its place). */
export const hostSettingOf = (variable: string, reason: string, follows?: string) =>
  Effect.gen(function* () {
    const read = (name: string) =>
      Config.String(name).pipe(
        Config.withDefault(''),
        Effect.orDie,
        Effect.map((v) => v.trim()),
      );
    let from = variable;
    let value = yield* read(variable);
    if (value === '' && follows !== undefined) {
      from = follows;
      value = yield* read(follows);
    }
    // Unset: on the tailnet when Tailscale is running (never in CI), else 127.0.0.1, silently.
    if (value === '') {
      if (yield* isCi) return { host: REPORT_HOST, variable: from };
      const status = yield* (yield* Tailnet).status;
      return { host: status.running ? status.host : REPORT_HOST, variable: from };
    }
    if (value.toLowerCase() === TAILNET) {
      const tailnet = yield* Tailnet;
      return { host: (yield* tailnet.host) ?? REPORT_HOST, variable: from };
    }
    const host = canonicalHost(unbracketed(value));
    if (host === undefined || isUnspecified(host))
      return yield* new Failure({
        code: ExitCode.Usage,
        reason,
        message:
          `${from} is "${value}"; give one address or name of this machine, ` +
          `such as its MagicDNS name or tailnet IP, or "${TAILNET}", or 127.0.0.1 for this machine only.`,
      });
    return { host, variable: from };
  });

/**
 * The address a server set to `host` (from `variable`) listens on, as a URL writes it without
 * brackets; a `Failure` with `reason` when that is every interface (a name that resolved to an
 * unspecified address), or loopback for a name other than localhost (many Linux systems map the
 * machine's own name to 127.0.1.1): its links would not open on another device.
 */
export const boundAddress = (
  address: Parameters<typeof HttpServer.formatAddress>[0],
  host: string,
  variable: string,
  reason: string,
) => {
  // A URL's hostname is already canonical.
  const bound = Option.liftThrowable(
    () => new URL(HttpServer.formatAddress(address)).hostname,
  )().pipe(Option.map(unbracketed));
  if (Option.isNone(bound) || isUnspecified(bound.value))
    return Effect.fail(
      new Failure({
        code: ExitCode.Usage,
        reason,
        message: `${variable} "${host}" is not one address of this machine; give one.`,
      }),
    );
  if (!isIpLiteral(host) && host !== 'localhost' && isLoopbackAddress(bound.value))
    return Effect.fail(
      new Failure({
        code: ExitCode.Usage,
        reason,
        message:
          `${variable} "${host}" resolves to ${bound.value}, a loopback address ` +
          'other devices cannot reach; give the tailnet IP or the full MagicDNS name instead.',
      }),
    );
  return Effect.succeed(bound.value);
};

/**
 * `host` as a browser writes it in a URL (lowercase, IPv4 shorthand such as `0` expanded, IPv6
 * compressed), without IPv6 brackets; undefined for what is not a host. Links, the Host check and
 * the address bound all use this one spelling, so a browser's Host header matches it.
 */
export const canonicalHost = (host: string): string | undefined => {
  // Only a host: nothing a URL would read as a path, query, fragment, user or port.
  if (host === '' || /[/?#@\\\s]/.test(host)) return undefined;
  try {
    const url = new URL(`http://${urlHost(host)}/`);
    if (url.port !== '' || url.username !== '' || url.password !== '') return undefined;
    return unbracketed(url.hostname);
  } catch {
    return undefined;
  }
};

/** Whether a canonical host is an unspecified address, which listens on every interface. */
/** Whether `host` (canonical, unbracketed) is an IP address rather than a name. */
const isIpLiteral = (host: string) => host.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(host);

/** Whether `address` (canonical, unbracketed) is on the loopback interface. */
const isLoopbackAddress = (address: string) =>
  address === '::1' || address.startsWith('127.') || /^::ffff:7f[0-9a-f]{2}:/.test(address);

const isUnspecified = (host: string) => ['0.0.0.0', '::', '::ffff:0:0'].includes(host);

/**
 * Without `--port`, a project's report server takes a port from this range, the same one every
 * time: a hash of the runs folder's real path picks it, so report links keep working across
 * processes and sessions.
 */
export const STABLE_PORTS = { first: 41000, count: 1000 } as const;

/**
 * Proves that a report server serves a given runs folder, so another process for the same folder
 * can use it instead of starting its own. A challenge: the caller sends a fresh random `nonce`
 * (64 hex digits), and the server answers with an HMAC of it, the folder's hash and the port it
 * listens on, under the folder's secret (see `SECRET_FILE`). Only a process that can read the
 * secret (the same user) can answer, and an answer relayed from that user's server on another port
 * does not fit. Answered after the same Host and method checks as files; 404 without a secret.
 */
export const IDENTITY_PATH = '/.screw-bugs/identity';

/** What `IDENTITY_PATH` answers: a fixed marker, the folder's hash (never its path) and the proof. */
export const Identity = Schema.Struct({
  app: Schema.Literal('screw-bugs-report-server'),
  root: Schema.String,
  proof: Schema.String,
});

/**
 * The secret behind identity proofs, beside the runs folder (in `.screw-bugs/`): 32 random bytes
 * as hex, made once per folder, readable by its owner only (mode 0600). On Windows, where modes do
 * not apply, it gets whatever access `FileSystem` gives new files there.
 */
export const SECRET_FILE = 'report-server.secret';

const SecretText = Schema.String.check(
  Schema.makeFilter((text) =>
    /^[0-9a-f]{64}\n?$/.test(text) ? undefined : 'Must be 64 hex digits',
  ),
);

const randomHex = (size: number) =>
  SecureRandom.SecureRandom.use((random) => random.randomBytes(size)).pipe(
    Effect.map(hex),
    Effect.provide(SecureRandom.layerWebCrypto),
  );

const fromHex = (text: string) =>
  Uint8Array.from(text.match(/[0-9a-f]{2}/g) ?? [], (pair) => Number.parseInt(pair, 16));

/**
 * Whether proofs are off on this platform: on Windows, where mode 0600 does not make a file
 * private (a folder's inherited ACL may let other users read it), so a secret there could be read
 * and proofs forged. There, no secret is made, no server is reused, and a taken stable port means
 * a free port of our own. Read from the path separator; tests give it instead.
 */
export const noProofs = (options: { readonly windows?: boolean | undefined } = {}) =>
  options.windows === undefined
    ? Path.Path.useSync((path) => path.sep === '\\')
    : Effect.succeed(options.windows);

/**
 * The secret for the runs folder at `realRoot`, made on first use: written to a temporary file
 * with mode 0600, then linked into place, which fails if another process got there first (its
 * secret is then the one used). None when it cannot be made or read, or when others could read it,
 * and always on Windows (see `noProofs`), where it is not made at all.
 */
export const loadSecret = (realRoot: string, options: { readonly windows?: boolean } = {}) =>
  Effect.gen(function* () {
    if (yield* noProofs(options)) return Option.none<Uint8Array>();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(realRoot);
    const file = path.join(dir, SECRET_FILE);
    const read = Effect.gen(function* () {
      const info = yield* fs.stat(file);
      // A secret others can read proves nothing.
      if ((info.mode & 0o077) !== 0) return Option.none<Uint8Array>();
      const text = yield* fs.readFileString(file);
      const secret = yield* Schema.decodeUnknownEffect(SecretText)(text);
      return Option.some(fromHex(secret.trim()));
    });
    const create = Effect.gen(function* () {
      const temporary = path.join(dir, `${SECRET_FILE}.${yield* randomHex(8)}.tmp`);
      yield* fs.writeFileString(temporary, `${yield* randomHex(32)}\n`, {
        flag: 'wx',
        mode: 0o600,
      });
      const linked = yield* fs.link(temporary, file).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === 'AlreadyExists',
          () => Effect.void,
        ),
        Effect.exit,
      );
      // Not `Effect.ensuring`, whose cleanup is uninterruptible: a stalled filesystem must never
      // hold up an interruption (a CLI command's `LINK_WAIT`, a server's shutdown). When this is
      // interrupted the temporary file may stay; nothing reads it.
      yield* fs.remove(temporary).pipe(Effect.ignore);
      return yield* linked;
    });
    if (!(yield* fs.exists(file))) yield* create;
    return yield* read;
  }).pipe(Effect.catch(() => Effect.succeed(Option.none<Uint8Array>())));

/** The report servers' log, beside the runs folder: when one starts and stops, and why. */
export const LOG_FILE = 'report-server.log';

/** How large the log grows before it is moved to `<LOG_FILE>.1` (replacing the one before). */
export const LOG_LIMIT = 256 * 1024;

/**
 * Adds a line to the report servers' log of the runs folder `root` (`LOG_FILE`): the time, this
 * process's ID when known, and `text`. Never fails, and never holds anything up for long: a log
 * that cannot be written is skipped. A server killed outright (SIGKILL) writes nothing, so a
 * start with no stop after it tells that.
 */
export const logServer = (root: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(path.dirname(root), LOG_FILE);
    const size = yield* fs.stat(file).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.catch(() => Effect.succeed(0)),
    );
    if (size > LOG_LIMIT) yield* fs.rename(file, `${file}.1`);
    const now = DateTime.formatIso(yield* DateTime.now);
    const pid = yield* ProcessId;
    yield* fs.writeFileString(file, `${now}${pid === undefined ? '' : ` [${pid}]`} ${text}\n`, {
      flag: 'a',
      mode: 0o600,
    });
  }).pipe(Effect.timeoutOption(Duration.seconds(1)), Effect.ignore);

/** The proof a server for `rootId` on `port` gives for `nonce`. */
export const proofOf = (secret: Uint8Array, nonce: string, rootId: string, port: number) =>
  hex(hmacSha256(secret, new TextEncoder().encode(`${nonce}\n${rootId}\n${port}`)));

/** The hash that identifies a served folder (its real absolute path), as hex. */
export const rootIdOf = (realRoot: string): string =>
  hex(sha256(new TextEncoder().encode(`screw-bugs report root\0${realRoot}`)));

/** The stable port for a served folder, from its `rootIdOf` hash. */
export const stablePortOf = (rootId: string): number =>
  STABLE_PORTS.first + (Number.parseInt(rootId.slice(0, 8), 16) % STABLE_PORTS.count);

/** What a report links to; anything else is a 404. */
export const SERVED_TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webm: 'video/webm',
  json: 'application/json; charset=utf-8',
};

const notFound = HttpServerResponse.text('Not found', { status: 404 });

/** The extension of a file name we may serve (an own key of `SERVED_TYPES`), or undefined. */
const servedExtension = (name: string): string | undefined => {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return Object.hasOwn(SERVED_TYPES, extension) ? extension : undefined;
};

/**
 * Whether these path segments name a file we may serve: no empty segment, `..`, dotfile or dot
 * folder, and an allowed extension.
 */
const servable = (segments: ReadonlyArray<string>): boolean =>
  segments.length > 0 &&
  segments.every((s) => s !== '' && !s.startsWith('.')) &&
  servedExtension(segments.at(-1)!) !== undefined;

/** Whether `text` has a control character (C0 or DEL) or a backslash. */
const hasControlOrBackslash = (text: string): boolean =>
  [...text].some((c) => c === '\\' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

/**
 * The path a request target names under the root, as decoded segments; undefined for anything
 * odd. A target is an absolute path, maybe with a query (dropped); no raw fragment (`#` is never
 * sent by a browser), whitespace, control characters or backslashes, and none of the last two
 * once decoded.
 */
const requestSegments = (url: string): ReadonlyArray<string> | undefined => {
  if (!url.startsWith('/') || /[#\s]/.test(url) || hasControlOrBackslash(url)) return undefined;
  const query = url.indexOf('?');
  const pathname = query === -1 ? url : url.slice(0, query);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  // Decoded, only what no file name here has; `#`, `?` and spaces are re-encoded when served.
  if (hasControlOrBackslash(decoded)) return undefined;
  const segments = decoded.slice(1).split('/');
  return servable(segments) ? segments : undefined;
};

/**
 * The request handler for `root`, answering only requests addressed to `port` on `host` (and, for
 * a loopback host, on 127.0.0.1 or localhost) by name: a Host check, so a web page cannot reach it
 * through DNS rebinding. `port` may be a function, read per request, so the handler can be made
 * before the server knows its port.
 */
export const makeReportApp = Effect.fnUntraced(function* (
  root: string,
  port: number | (() => number),
  secret?: Uint8Array,
  share?: ShareRoutes,
  host: string = REPORT_HOST,
  boundAt: () => string | undefined = () => undefined,
) {
  const portNow = typeof port === 'number' ? () => port : port;
  const names = isLoopback(host) ? [urlHost(host), REPORT_HOST, 'localhost'] : [urlHost(host)];
  // Also the address the server listens on, as it is written in a URL: when `host` is a name,
  // the IP it resolved to. A browser sends an IP as the Host only for that very address, so DNS
  // rebinding cannot reach it.
  const addressed = (header: string | undefined) => {
    const bound = boundAt();
    return [...names, ...(bound === undefined ? [] : [urlHost(bound)])].some(
      (name) => header === `${name}:${portNow()}`,
    );
  };
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realRoot = yield* fs.realPath(root);
  const rootId = rootIdOf(realRoot);
  /** The answer to an identity challenge, or undefined for any other request. */
  const identity = (url: string) => {
    const nonce = /^\/\.screw-bugs\/identity\?nonce=([0-9a-f]{64})$/.exec(url)?.[1];
    if (nonce === undefined || secret === undefined) return undefined;
    return HttpServerResponse.jsonUnsafe({
      app: 'screw-bugs-report-server',
      root: rootId,
      proof: proofOf(secret, nonce, rootId, portNow()),
    } satisfies typeof Identity.Type);
  };
  const serveStatic = yield* HttpStaticServer.make({
    root: realRoot,
    index: undefined,
    cacheControl: 'no-store',
    mimeTypes: SERVED_TYPES,
  });

  /**
   * The file a request names, resolved once to its real path and checked there, as segments
   * under the real root; undefined unless it is a file we may serve. Only this canonical path is
   * served, so what is checked is what is sent.
   */
  const canonical = (url: string) =>
    Effect.gen(function* () {
      const segments = requestSegments(url);
      if (!segments) return undefined;
      const resolved = path.resolveWithin(realRoot, segments.join('/'));
      if (Option.isNone(resolved)) return undefined;
      const real = yield* fs.realPath(resolved.value).pipe(Effect.option);
      if (Option.isNone(real) || !real.value.startsWith(realRoot + path.sep)) return undefined;
      const relative = path.relative(realRoot, real.value).split(path.sep);
      return servable(relative) ? relative : undefined;
    });

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const host = request.headers['host'];
    if (!addressed(host)) {
      return HttpServerResponse.text('Forbidden', { status: 403 });
    }
    const notAllowed = HttpServerResponse.text('Method not allowed', {
      status: 405,
      headers: { allow: 'GET, HEAD' },
    });
    // POST only for the Share routes that take one: the Share button's start, which its page
    // posts, and the screenshots the upload's page hands back (see `ShareRoutes`).
    if (request.method === 'POST') {
      const shared = share
        ? yield* share({
            method: 'POST',
            url: request.url,
            headers: request.headers,
            base: `http://${host}`,
            body: (max) =>
              request.arrayBuffer.pipe(
                Effect.map((buffer) => new Uint8Array(buffer)),
                Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(max)),
              ),
          })
        : undefined;
      return shared ?? notAllowed;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return notAllowed;
    const proof = identity(request.url);
    if (proof) return proof;
    if (share && request.method === 'GET') {
      const shared = yield* share({
        method: 'GET',
        url: request.url,
        headers: request.headers,
        base: `http://${host}`,
        body: () => Effect.succeed(new Uint8Array()),
      });
      if (shared) return shared;
    }
    const file = yield* canonical(request.url);
    if (!file) return notFound;
    // The static server gets the canonical path alone, encoded so it decodes back to exactly it.
    const exact = request.modify({ url: `/${file.map(encodeURIComponent).join('/')}` });
    return yield* serveStatic.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, exact),
      Effect.catch(HttpServerRespondable.toResponse),
    );
  }).pipe(
    Effect.map(HttpServerResponse.setHeader('x-content-type-options', 'nosniff')),
    Effect.catchCause(() => Effect.succeed(HttpServerResponse.text('Error', { status: 500 }))),
  );
});

/** The URL of `file` (an absolute path inside `root`) on a server at `base`, or undefined. */
export const fileUrl = (path: Path.Path, base: string, root: string, file: string) => {
  const relative = path.relative(root, file);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  return `${base}/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
};

/**
 * Boundary: a Node `http.Server` that holds the requests it gets until `release`. `NodeHttpServer`
 * starts listening before its handler is attached, and Node drops nothing but answers nothing to a
 * request with no listener, so one that arrives in between (such as another process's identity
 * check) would wait for good. This listener is there from the start; `release` takes it away once
 * the handler is attached, and hands that handler what it held.
 */
const holdingServer = () => {
  const server = createServer();
  const held: Array<[IncomingMessage, ServerResponse]> = [];
  const hold = (request: IncomingMessage, response: ServerResponse) => {
    held.push([request, response]);
  };
  server.on('request', hold);
  return {
    server,
    held: () => held.length,
    release: () => {
      server.off('request', hold);
      for (const [request, response] of held.splice(0)) server.emit('request', request, response);
    },
    /**
     * Drops what it holds and any request still to come, for a server that will never get its
     * handler (setup failed or was interrupted): Node's `close` waits for every open request, so
     * one held for good would keep the scope from ever closing.
     */
    drop: () => {
      server.off('request', hold);
      server.on('request', (_request: IncomingMessage, response: ServerResponse) =>
        response.destroy(),
      );
      for (const [, response] of held.splice(0)) response.destroy();
    },
  };
};

/**
 * Listens for `root` on `port` (0 picks a free one) while the scope is open; the base URL.
 * `onRequest` runs before every request is answered (the detached server's idle timer).
 * `beforeServe` runs between listening and attaching the handler, for tests of that moment.
 */
export const listen = (
  root: string,
  port: number,
  secret?: Uint8Array,
  options: {
    readonly onRequest?: Effect.Effect<void>;
    readonly beforeServe?: (state: {
      readonly port: number;
      readonly held: () => number;
    }) => Effect.Effect<void>;
  } = {},
) =>
  Effect.gen(function* () {
    let bound = port;
    let boundAt: string | undefined;
    const host = yield* reportHost;
    // The Share button's routes, when this process can share (see `ShareSource`): on loopback
    // with Cloud's callback, elsewhere (a tailnet address) with its pairing code.
    const share = yield* makeShareRoutes(root);
    const app = yield* makeReportApp(
      root,
      () => bound,
      secret,
      share,
      host,
      () => boundAt,
    );
    // Requests that arrive before the handler is attached are held.
    const holding = holdingServer();
    const server = yield* NodeHttpServer.make(() => holding.server, { port, host });
    // Runs before the server's own close (finalizers run in reverse): when the handler never got
    // attached, held requests would keep that close waiting for good.
    let released = false;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (!released) holding.drop();
      }),
    );
    if ('port' in server.address) bound = server.address.port;
    boundAt = yield* boundAddress(server.address, host, 'SCREW_BUGS_REPORT_HOST', 'report_host');
    if (options.beforeServe) yield* options.beforeServe({ port: bound, held: holding.held });
    yield* server.serve(options.onRequest ? Effect.andThen(options.onRequest, app) : app);
    yield* Effect.sync(() => {
      released = true;
      holding.release();
    });
    return `http://${urlHost(host)}:${bound}`;
  }).pipe(Effect.provide(NodeHttpServer.layerHttpServices));

/** How long to wait for whatever holds a port to answer the identity challenge. */
export const IDENTITY_TIMEOUT = Duration.seconds(2);

/**
 * Whether the report server of this folder (the one that can read `secret`) answers on `port`.
 * Anything else there (another program, a server for another folder or user, a wrong or late
 * answer) is false. Nothing stops a process from taking the port after this check; links would
 * then reach it until this process takes the port back (see `ReportServer`).
 */
export const servesSameRoot = (port: number, rootId: string, secret: Uint8Array) =>
  Effect.gen(function* () {
    const nonce = yield* randomHex(32);
    const host = yield* reportHost;
    const answer = yield* HttpClient.get(
      `http://${urlHost(host)}:${port}${IDENTITY_PATH}?nonce=${nonce}`,
    ).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpIncomingMessage.schemaBodyJson(Identity)),
      Effect.scoped,
    );
    return answer.root === rootId && answer.proof === proofOf(secret, nonce, rootId, port);
  }).pipe(
    Effect.timeout(IDENTITY_TIMEOUT),
    Effect.provide(NodeHttpClient.layerNodeHttp),
    Effect.catch(() => Effect.succeed(false)),
  );

/** How often to try the preferred port again after its holder failed the challenge. */
export const BIND_RETRIES = 2;

export interface Served {
  /** Such as `http://127.0.0.1:41234`. */
  readonly base: string;
  /**
   * `preferred`: this process serves on the preferred port. `reused`: this folder's server in
   * another process does, and this one holds nothing. `fallback`: this process serves on another
   * port, because something else holds the preferred one.
   */
  readonly on: 'preferred' | 'reused' | 'fallback';
}

/** What `serveOnPreferredPort` needs to know about the folder. */
export interface Folder {
  readonly rootId: string;
  readonly secret: Option.Option<Uint8Array>;
}

/** The hash and secret of the runs folder at `root` (no secret on Windows, see `noProofs`). */
export const folderOf = (root: string, options: { readonly windows?: boolean } = {}) =>
  Effect.gen(function* () {
    const realRoot = yield* FileSystem.FileSystem.use((fs) => fs.realPath(root));
    const secret = yield* loadSecret(realRoot, options);
    return { rootId: rootIdOf(realRoot), secret } satisfies Folder;
  });

/**
 * Serves `root` on `preferred` if it is free; else uses this folder's server already there, if it
 * proves it is one; else tries the port again (`BIND_RETRIES`; its holder may have been shutting
 * down); else serves with `fallback` (by default on a free port). `probe` is for tests.
 */
export const serveOnPreferredPort = (
  root: string,
  preferred: number,
  folder: Folder,
  options: {
    readonly fallback?: Effect.Effect<
      string,
      HttpServerError.ServeError | Failure,
      Scope.Scope | FileSystem.FileSystem | Path.Path
    >;
    readonly probe?: Effect.Effect<boolean>;
  } = {},
) =>
  Effect.gen(function* () {
    const secret = Option.getOrUndefined(folder.secret);
    const bind = listen(root, preferred, secret).pipe(
      Effect.map(Option.some),
      Effect.catchTag('ServeError', () => Effect.succeed(Option.none<string>())),
    );
    const first = yield* bind;
    if (Option.isSome(first)) return { base: first.value, on: 'preferred' } satisfies Served;
    const probe =
      options.probe ??
      (secret === undefined
        ? Effect.succeed(false)
        : servesSameRoot(preferred, folder.rootId, secret));
    if (yield* probe) {
      const host = yield* reportHost;
      return { base: `http://${urlHost(host)}:${preferred}`, on: 'reused' } satisfies Served;
    }
    for (let retry = 0; retry < BIND_RETRIES; retry++) {
      const again = yield* bind;
      if (Option.isSome(again)) return { base: again.value, on: 'preferred' } satisfies Served;
    }
    const base = yield* options.fallback ?? listen(root, 0, secret);
    return { base, on: 'fallback' } satisfies Served;
  });

/**
 * Serves `root` while the scope is open. With `port`, exactly there (0 picks a free one), failing
 * if it is taken. Without, on `preferred` (by default the folder's stable port, see
 * `STABLE_PORTS`) as `serveOnPreferredPort` does.
 */
export const startReportServer = (
  root: string,
  options: {
    readonly port?: number | undefined;
    readonly preferred?: number | undefined;
    /** For tests: the platform, instead of reading it (see `noProofs`). */
    readonly windows?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const folder = yield* folderOf(root, options);
    if (options.port !== undefined) {
      const secret = Option.getOrUndefined(folder.secret);
      return { base: yield* listen(root, options.port, secret), on: 'preferred' } as Served;
    }
    return yield* serveOnPreferredPort(
      root,
      options.preferred ?? stablePortOf(folder.rootId),
      folder,
    );
  }).pipe(
    Effect.catchTag('ServeError', (error) =>
      reportHost.pipe(
        Effect.flatMap((host) =>
          Effect.fail(
            new Failure({
              code: ExitCode.Usage,
              reason: 'serve_failed',
              message:
                `Could not serve reports on ${urlHost(host)}:${options.port ?? 0}` +
                (options.port
                  ? ' (is the port in use? Try another --port, or leave it out)'
                  : host === REPORT_HOST
                    ? ''
                    : ' (check SCREW_BUGS_REPORT_HOST)') +
                `: ${String(error.cause)}`,
            }),
          ),
        ),
      ),
    ),
    Effect.catchTag('PlatformError', (error) =>
      Effect.fail(
        new Failure({
          code: ExitCode.Usage,
          reason: 'serve_failed',
          message: `Could not serve reports from ${root}: ${error.message}`,
        }),
      ),
    ),
  );

/** `SCREW_BUGS_SERVE=0` (or false, no, off) turns report URLs off, in MCP replies and CLI output. */
export const serveEnabled = Config.String('SCREW_BUGS_SERVE').pipe(
  Config.map((value) => !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase())),
  Config.withDefault(true),
  Effect.orDie,
);

/**
 * How often a process that gave out another process's report server URL tries to take the stable
 * port over (see `ReportServer`). A try on a taken port reads the runs folder's real path and
 * fails to bind; no request is sent.
 */
export const TAKEOVER_INTERVAL = Duration.seconds(2);

/** A detached report server just launched: how (for the log), and its process ID when known. */
export interface Launched {
  /** Such as `systemd unit screw-bugs-reports-1a2b3c4d` or `process 1234`. */
  readonly description: string;
  readonly pid?: number;
}

/** How long `systemd-run` may take to start the report server's unit before a plain spawn. */
export const SYSTEMD_RUN_WAIT = Duration.seconds(1);

/**
 * Environment variables never handed to the report server's systemd unit: the ones systemd sets
 * for the unit it runs (or that would tell the server it is one, when this process is a unit).
 */
const SYSTEMD_OWN_ENV = new Set([
  'INVOCATION_ID',
  'JOURNAL_STREAM',
  'LISTEN_FDNAMES',
  'LISTEN_FDS',
  'LISTEN_PID',
  'MAINPID',
  'MANAGERPID',
  'NOTIFY_SOCKET',
  'SYSTEMD_EXEC_PID',
  'WATCHDOG_PID',
  'WATCHDOG_USEC',
]);

/** The names among `names` to pass to the unit (`--setenv=NAME`, which copies the value). */
export const unitEnvNames = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  names.filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !SYSTEMD_OWN_ENV.has(name));

/**
 * The arguments of `systemd-run` that run `command` with `args` as a transient service of the
 * user's service manager, named `unit`, in `root`, with the variables `env` (names; `systemd-run`
 * copies their values from its own environment, so none is on a command line).
 */
export const systemdRunArgs = (options: {
  readonly unit: string;
  readonly root: string;
  readonly env: ReadonlyArray<string>;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}): ReadonlyArray<string> => [
  '--user',
  '--quiet',
  '--collect',
  // Arguments as they are: a `$` in a folder's name is not a variable (systemd 254 and later;
  // an older systemd-run refuses the option, and the launcher then spawns the server).
  '--expand-environment=no',
  `--unit=${options.unit}`,
  `--description=screw-bugs report server for ${options.root}`,
  `--working-directory=${options.root}`,
  ...unitEnvNames(options.env).map((name) => `--setenv=${name}`),
  '--',
  options.command,
  ...options.args,
  options.root,
];

/** Starts a detached report server for a runs folder. */
export class ReportServerLauncher extends Context.Service<
  ReportServerLauncher,
  { readonly launch: (root: string) => Effect.Effect<Launched, unknown> }
>()('screw-bugs/ReportServerLauncher') {
  /**
   * Runs `command` with `args`, then the runs folder, so that it outlives this process.
   *
   * With `systemdRun` (Linux), first as a transient service of the user's systemd (`systemd-run
   * --user`, given the names of this process's environment variables, `env`): its parent is then
   * the service manager, not this process. A host that ends whatever its session started, after
   * it ends, never sees it: T3 Code remembers every process under a Claude session, also once
   * reparented to init, and kills those left when the session's CLI exits, which took the links
   * an MCP server gave with them. When `systemd-run` is missing, fails or takes longer than
   * `SYSTEMD_RUN_WAIT`, and without `systemdRun`, as a plain detached process with no stdio,
   * unreferenced, so it outlives this one and does not keep it running: the spawner leaves an
   * unreferenced child alone when its scope closes.
   */
  static readonly layer = (
    command: string,
    args: ReadonlyArray<string>,
    options: {
      readonly systemdRun?: { readonly command: string; readonly env: ReadonlyArray<string> };
    } = {},
  ) =>
    Layer.effect(
      ReportServerLauncher,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawn = (root: string) =>
          spawner
            .spawn(
              ChildProcess.make(command, [...args, root], {
                cwd: root,
                detached: true,
                stdin: 'ignore',
                stdout: 'ignore',
                stderr: 'ignore',
              }),
            )
            .pipe(
              Effect.flatMap((handle) =>
                handle.unref.pipe(
                  Effect.as({
                    description: `process ${Number(handle.pid)}`,
                    pid: Number(handle.pid),
                  } satisfies Launched),
                ),
              ),
              Effect.scoped,
            );
        const systemdRun = options.systemdRun;
        const unit = (root: string) =>
          Effect.gen(function* () {
            if (systemdRun === undefined) return Option.none<Launched>();
            const name = `screw-bugs-reports-${yield* randomHex(4)}`;
            const code = yield* spawner
              .exitCode(
                ChildProcess.make(
                  systemdRun.command,
                  systemdRunArgs({ unit: name, root, env: systemdRun.env, command, args }),
                  { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
                ),
              )
              .pipe(Effect.timeoutOption(SYSTEMD_RUN_WAIT));
            return Option.isSome(code) && Number(code.value) === 0
              ? Option.some<Launched>({ description: `systemd unit ${name}` })
              : Option.none<Launched>();
          }).pipe(Effect.catch(() => Effect.succeed(Option.none<Launched>())));
        return {
          launch: (root: string) =>
            unit(root).pipe(
              Effect.flatMap(
                Option.match({
                  onSome: Effect.succeed,
                  onNone: () =>
                    systemdRun === undefined
                      ? spawn(root)
                      : spawn(root).pipe(
                          Effect.map((launched) => ({
                            ...launched,
                            description: `${launched.description} (systemd-run could not start it)`,
                          })),
                        ),
                }),
              ),
            ),
        };
      }),
    );
}

/** The longest to wait for the detached report server, for its check and its start. */
export const LINK_WAIT = Duration.seconds(2);

/** How often to check whether a detached server just started answers yet. */
export const LINK_POLL = Duration.millis(100);

/**
 * The project's detached report server for the runs folder `root` (see `serveDetached`): the one
 * on the stable port when it passes the identity check, else one `launcher` starts, once it
 * answers. Its base URL with the port and secret it proved itself with; undefined, starting
 * nothing, with `SCREW_BUGS_SERVE=0`, in CI, on Windows (no secret, so it could never be reused)
 * or without the folder; and undefined when none answers within `wait` (`LINK_WAIT`) in all.
 * `preferredPort` and `windows` are for tests.
 */
export const detachedServer = (
  root: string,
  launcher: ReportServerLauncher['Service'],
  options: {
    readonly preferredPort?: number | undefined;
    readonly windows?: boolean | undefined;
    readonly wait?: Duration.Duration | undefined;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* serveEnabled) || (yield* isCi)) return undefined;
    if (!(yield* fs.exists(root))) return undefined;
    const folder = yield* folderOf(
      root,
      options.windows === undefined ? {} : { windows: options.windows },
    );
    if (Option.isNone(folder.secret)) return undefined;
    const secret = folder.secret.value;
    const port = options.preferredPort ?? stablePortOf(folder.rootId);
    const base = `http://${urlHost(yield* reportHost)}:${port}`;
    const answers = servesSameRoot(port, folder.rootId, secret);
    if (!(yield* answers)) {
      const launched = yield* launcher.launch(root);
      yield* logServer(
        root,
        `launched a report server for port ${port} (${launched.description}): none answered there`,
      );
      while (!(yield* answers)) yield* Effect.sleep(LINK_POLL);
    }
    return { base, port, secret };
  }).pipe(
    Effect.timeoutOption(options.wait ?? LINK_WAIT),
    // Logged in the background, so the wait stays within `LINK_WAIT` whatever the disk does.
    Effect.tap((found) =>
      Option.isNone(found)
        ? Effect.forkDetach(
            logServer(
              root,
              `no report server answered within ${Duration.format(options.wait ?? LINK_WAIT)}`,
            ),
          )
        : Effect.void,
    ),
    Effect.map(Option.getOrUndefined),
    Effect.catch(() =>
      Effect.forkDetach(logServer(root, 'could not find or launch a report server')).pipe(
        Effect.as(undefined),
      ),
    ),
  );

/**
 * Report URLs for a long-lived process (the MCP server). With a `ReportServerLauncher` (as in
 * production), they are on the project's detached report server, the one CLI commands use (see
 * `detachedServer`): found on the stable port or started there on first need, it outlives this
 * process, so the links given keep working after the MCP server stops or restarts, until the
 * server's idle time runs out (`IDLE_TIMEOUT`); on Linux it is a systemd user unit, so a host that
 * ends what a session started does not end it (see `ReportServerLauncher`). An MCP server calls
 * `restore` as it starts, so the links an earlier one gave work again without waiting for a call
 * that gives a link. While this process runs it checks the port every
 * `TAKEOVER_INTERVAL` (by trying to bind it, sending no request) and starts the detached server
 * again when nothing holds it (the server it reused belonged to a process that ended, or stopped
 * idling), so it lives at least as long as this process. Where there can be no detached server
 * (`SCREW_BUGS_SERVE=0` aside: in CI and on Windows), or none answers in time, or something else
 * holds the stable port, it serves in this process, as follows.
 *
 * The in-process server starts on first need, on the
 * project's stable port, and lives as long as the process. While this folder's server in another
 * process holds that port, its URL is given instead, and from then on this process tries to take
 * the port over in the background (every `TAKEOVER_INTERVAL`), so when that process ends, this one
 * serves there and the links given keep working: the server lives as long as any of the project's
 * MCP servers that gave links to it. While anything else holds the port, this process serves on a
 * free port. Either way each later call tries the stable port again, and once it is free this
 * process serves there too and gives that URL from then on; a fallback server stays up, so links
 * already given keep working. Without a server, or when none can start, there is no URL and callers
 * give the file path alone. On Windows it never uses another process's server (see `noProofs`), so
 * it never takes one over either. `preferredPort` and `windows` are for tests.
 */
export class ReportServer extends Context.Service<
  ReportServer,
  {
    /** The URL of a file in the runs folder, starting the server if needed. */
    readonly urlOf: (file: string) => Effect.Effect<string | undefined>;
    /**
     * Whether the URLs `urlOf` gave last are on the detached report server (so `status` brings
     * them back once it stopped), not this process's own; missing means they are.
     */
    readonly detached?: Effect.Effect<boolean>;
    /**
     * Brings the project's earlier links back (see the layer's `restore`); for an MCP server's
     * start. Missing means there is nothing to restore.
     */
    readonly restore?: Effect.Effect<void>;
  }
>()('screw-bugs/ReportServer') {
  static readonly layer = (
    projectRoot: string,
    options: {
      readonly preferredPort?: number | undefined;
      readonly windows?: boolean;
      /** For tests: how long to wait for the detached server (`LINK_WAIT`). */
      readonly wait?: Duration.Duration;
    } = {},
  ) =>
    Layer.effect(
      ReportServer,
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* runsDir(projectRoot);
        if (!(yield* serveEnabled)) return { urlOf: () => Effect.succeed(undefined) };
        const scope = yield* Scope.Scope;
        const fs = yield* FileSystem.FileSystem;
        // The share source too, when the app has one, so its servers answer the Share button.
        const share = yield* Effect.serviceOption(ShareSource);
        const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
        const services = Option.isSome(share)
          ? Context.add(platform, ShareSource, share.value)
          : platform;
        const launcher = yield* Effect.serviceOption(ReportServerLauncher);
        const lock = yield* Semaphore.make(1);
        /** This process's server on the preferred port, once it has one. */
        let preferred: string | undefined;
        /** This process's server on a free port, once it needed one; kept for links given. */
        let fallback: string | undefined;

        const fallbackServer = Effect.suspend(() =>
          fallback !== undefined
            ? Effect.succeed(fallback)
            : folderOf(root, options).pipe(
                Effect.flatMap((folder) => listen(root, 0, Option.getOrUndefined(folder.secret))),
                Effect.catchTag('PlatformError', (error) => Effect.die(error)),
                Scope.provide(scope),
                Effect.tap((base) =>
                  Effect.sync(() => {
                    fallback = base;
                  }),
                ),
              ),
        );

        /** Whether the takeover loop runs; it starts once, when another process's URL is given. */
        let takingOver = false;

        /**
         * Tries once to serve on `port`, in a scope of its own kept only if it binds. Under the
         * lock, so it never starts a server while a call to `urlOf` does.
         */
        const bindPreferred = (port: number, secret: Uint8Array | undefined) =>
          Effect.gen(function* () {
            if (preferred !== undefined) return;
            const attempt = yield* Scope.fork(scope);
            const bound = yield* listen(root, port, secret).pipe(
              Scope.provide(attempt),
              Effect.option,
            );
            if (Option.isSome(bound)) preferred = bound.value;
            else yield* Scope.close(attempt, Exit.void);
          }).pipe(Semaphore.withPermit(lock), Effect.provide(services));

        /**
         * Takes `port` over from the other process once it lets go, so the links given to its
         * server keep working; ends when this process serves there, or with the layer's scope.
         */
        const takeOver = (port: number, secret: Uint8Array | undefined) =>
          Effect.gen(function* () {
            while (preferred === undefined) {
              yield* Effect.sleep(TAKEOVER_INTERVAL);
              yield* bindPreferred(port, secret);
            }
          }).pipe(Effect.forkIn(scope));

        /** Whether the watch over the detached server's port runs; it starts with its first URL. */
        let watching = false;
        /** Whether the last URL given is the detached server's. */
        let onDetached = false;
        /** This process's own servers already in the log. */
        const logged = new Set<string>();

        /**
         * Starts the detached server again whenever its port is free, so the links given keep
         * working while this process runs; ends when this process serves there itself, or with
         * the layer's scope. A free port is found by binding it for a moment.
         */
        const watch = (start: ReportServerLauncher['Service'], port: number, secret: Uint8Array) =>
          Effect.gen(function* () {
            while (preferred === undefined) {
              yield* Effect.sleep(TAKEOVER_INTERVAL);
              const free = yield* Effect.scoped(listen(root, port, secret)).pipe(
                Effect.as(true),
                Effect.catch(() => Effect.succeed(false)),
              );
              if (free && preferred === undefined) {
                const launched = yield* start.launch(root).pipe(Effect.option);
                yield* logServer(
                  root,
                  Option.isSome(launched)
                    ? `launched a report server for port ${port} (${launched.value.description}): the port was free`
                    : `could not launch a report server for port ${port}`,
                );
              }
            }
          }).pipe(Effect.provide(services), Effect.forkIn(scope));

        /** Starts or finds a server; one attempt at a time, so calls at once start one. */
        const base = Effect.gen(function* () {
          onDetached = false;
          if (preferred !== undefined) return Option.some(preferred);
          if (Option.isSome(launcher)) {
            const detached = yield* detachedServer(root, launcher.value, options);
            if (detached !== undefined) {
              if (!watching) {
                watching = true;
                yield* watch(launcher.value, detached.port, detached.secret);
              }
              onDetached = true;
              return Option.some(detached.base);
            }
          }
          // A scope per attempt, kept only when this process ends up serving on the preferred port.
          const attempt = yield* Scope.fork(scope);
          const served = yield* Effect.gen(function* () {
            yield* fs.makeDirectory(root, { recursive: true });
            const folder = yield* folderOf(root, options);
            const port = options.preferredPort ?? stablePortOf(folder.rootId);
            const served = yield* serveOnPreferredPort(root, port, folder, {
              fallback: fallbackServer,
            });
            if (served.on === 'reused' && !takingOver) {
              takingOver = true;
              yield* takeOver(port, Option.getOrUndefined(folder.secret));
            }
            return served;
          }).pipe(Scope.provide(attempt), Effect.option);
          if (Option.isSome(served) && served.value.on === 'preferred') {
            preferred = served.value.base;
          } else yield* Scope.close(attempt, Exit.void);
          if (
            Option.isSome(served) &&
            served.value.on !== 'reused' &&
            !logged.has(served.value.base)
          ) {
            logged.add(served.value.base);
            yield* logServer(
              root,
              `serving links in this process at ${served.value.base}; they end with it`,
            );
          }
          return Option.map(served, (s) => s.base);
        }).pipe(Semaphore.withPermit(lock), Effect.provide(services));

        /**
         * At an MCP server's start, in the background: when the project's report server has
         * given links before (its secret is there), finds it or starts it again and watches its
         * port, so links given before this process (by an MCP server that ended, with whatever
         * its host ended with it) work again without waiting for a call that gives a link.
         */
        const restore = Effect.gen(function* () {
          if (Option.isNone(launcher) || (yield* isCi) || !(yield* fs.exists(root))) return;
          const secretFile = path.join(path.dirname(yield* fs.realPath(root)), SECRET_FILE);
          if (!(yield* fs.exists(secretFile))) return;
          const folder = yield* folderOf(root, options);
          if (Option.isNone(folder.secret)) return;
          yield* detachedServer(root, launcher.value, options);
          // Watched also when that start failed (the watch starts it again once it can).
          if (watching || preferred !== undefined) return;
          watching = true;
          yield* watch(
            launcher.value,
            options.preferredPort ?? stablePortOf(folder.rootId),
            folder.secret.value,
          );
        }).pipe(
          Semaphore.withPermit(lock),
          Effect.provide(services),
          Effect.catch(() => Effect.void),
        );

        return {
          restore,
          detached: Effect.sync(() => onDetached),
          urlOf: (file: string) =>
            base.pipe(
              Effect.map(
                Option.flatMap((url) => Option.fromUndefinedOr(fileUrl(path, url, root, file))),
              ),
              Effect.map(Option.getOrUndefined),
            ),
        };
      }),
    );
}
