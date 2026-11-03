import { NodeHttpClient, NodeHttpServer } from '@effect/platform-node';
// Boundary: NodeHttpServer serves a Node `http.Server`; this is the only thing taken from node:http.
import { createServer } from 'node:http';
import {
  Config,
  Context,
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
  HttpStaticServer,
} from 'effect/http';
import { sha256 } from '../report/index.js';
import { runsDir } from '../store-local/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';

/**
 * A local HTTP server for reports, for browsers that cannot open `file://` (the ones built into
 * coding tools). It binds 127.0.0.1 only and serves the runs folder read-only: only files with
 * the extensions a report uses, never a directory listing, a dotfile, or anything outside the
 * folder (also through symlinks). Range requests (206, 416) come from `HttpStaticServer`, so
 * videos seek and play.
 */

export const REPORT_HOST = '127.0.0.1';

/**
 * Without `--port`, a project's report server takes a port from this range, the same one every
 * time: a hash of the runs folder's real path picks it, so report links keep working across
 * processes and sessions.
 */
export const STABLE_PORTS = { first: 41000, count: 1000 } as const;

/**
 * Says which runs folder a report server serves, so another process for the same folder can use
 * it instead of starting its own. Answered after the same Host and method checks as files.
 */
export const IDENTITY_PATH = '/.screw-bugs/identity';

/** What `IDENTITY_PATH` answers: a fixed marker, and a hash of the served folder, never its path. */
export const Identity = Schema.Struct({
  app: Schema.Literal('screw-bugs-report-server'),
  root: Schema.String,
});

/** The hash that identifies a served folder (its real absolute path), as hex. */
export const rootIdOf = (realRoot: string): string =>
  Array.from(sha256(new TextEncoder().encode(`screw-bugs report root\0${realRoot}`)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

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
 * The request handler for `root`, answering only requests addressed to `port` on this machine by
 * name (a Host check, so a web page cannot reach it through DNS rebinding).
 */
export const makeReportApp = Effect.fnUntraced(function* (root: string, port: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realRoot = yield* fs.realPath(root);
  const identity = HttpServerResponse.jsonUnsafe({
    app: 'screw-bugs-report-server',
    root: rootIdOf(realRoot),
  } satisfies typeof Identity.Type);
  const hosts = new Set([`${REPORT_HOST}:${port}`, `localhost:${port}`]);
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
    if (!hosts.has(request.headers['host'] ?? '')) {
      return HttpServerResponse.text('Forbidden', { status: 403 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return HttpServerResponse.text('Method not allowed', {
        status: 405,
        headers: { allow: 'GET, HEAD' },
      });
    }
    if (request.url === IDENTITY_PATH) return identity;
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

/** Listens for `root` on `port` (0 picks a free one) while the scope is open; the base URL. */
const listen = (root: string, port: number) =>
  Effect.gen(function* () {
    const server = yield* NodeHttpServer.make(createServer, { port, host: REPORT_HOST });
    const bound = 'port' in server.address ? server.address.port : port;
    yield* server.serve(yield* makeReportApp(root, bound));
    return `http://${REPORT_HOST}:${bound}`;
  }).pipe(Effect.provide(NodeHttpServer.layerHttpServices));

/** How long to wait for whatever holds a port to say what it is. */
const IDENTITY_TIMEOUT = Duration.seconds(2);

/**
 * Whether a screw-bugs report server for the folder with `rootId` answers on `port`. Anything else
 * there (another program, a server for another folder, no answer in time) is false.
 */
export const servesSameRoot = (port: number, rootId: string) =>
  HttpClient.get(`http://${REPORT_HOST}:${port}${IDENTITY_PATH}`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpIncomingMessage.schemaBodyJson(Identity)),
    Effect.map((identity) => identity.root === rootId),
    Effect.timeout(IDENTITY_TIMEOUT),
    Effect.scoped,
    Effect.provide(NodeHttpClient.layerNodeHttp),
    Effect.catch(() => Effect.succeed(false)),
  );

export interface Served {
  /** Such as `http://127.0.0.1:41234`. */
  readonly base: string;
  /** Another process serves this folder there; this one holds nothing. */
  readonly reused: boolean;
}

/**
 * Serves `root` on `preferred` if it is free; uses the server already there if it serves the same
 * folder; otherwise serves on a free port. Exported for tests, which pick `preferred`.
 */
export const serveOnPreferredPort = (root: string, preferred: number, rootId: string) =>
  Effect.gen(function* () {
    const own = yield* listen(root, preferred).pipe(
      Effect.map(Option.some),
      Effect.catchTag('ServeError', () => Effect.succeed(Option.none<string>())),
    );
    if (Option.isSome(own)) return { base: own.value, reused: false } satisfies Served;
    if (yield* servesSameRoot(preferred, rootId)) {
      return { base: `http://${REPORT_HOST}:${preferred}`, reused: true } satisfies Served;
    }
    return { base: yield* listen(root, 0), reused: false } satisfies Served;
  });

/**
 * Serves `root` while the scope is open. With `port`, exactly there (0 picks a free one), failing
 * if it is taken. Without, on the folder's stable port (see `STABLE_PORTS`), or the server for the
 * same folder already on it, or else a free port.
 */
export const startReportServer = (root: string, port?: number) =>
  Effect.gen(function* () {
    if (port !== undefined) return { base: yield* listen(root, port), reused: false } as Served;
    const fs = yield* FileSystem.FileSystem;
    const rootId = rootIdOf(yield* fs.realPath(root));
    return yield* serveOnPreferredPort(root, stablePortOf(rootId), rootId);
  }).pipe(
    Effect.catchTag('ServeError', (error) =>
      Effect.fail(
        new Failure({
          code: ExitCode.Usage,
          reason: 'serve_failed',
          message:
            `Could not serve reports on ${REPORT_HOST}:${port ?? 0}` +
            (port ? ' (is the port in use? Try another --port, or leave it out)' : '') +
            `: ${String(error.cause)}`,
        }),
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

/** `SCREW_BUGS_SERVE=0` (or false, no, off) turns the MCP server's report URLs off. */
export const serveEnabled = Config.String('SCREW_BUGS_SERVE').pipe(
  Config.map((value) => !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase())),
  Config.withDefault(true),
  Effect.orDie,
);

/**
 * Report URLs for a long-lived process (the MCP server). The server starts on first need, on the
 * project's stable port, and lives as long as the process. While another process serves the same
 * folder there, its URL is given instead, and each later call checks again, so this process takes
 * the port over once that one has gone. Without a server, or when none can start, there is no URL
 * and callers give the file path alone.
 */
export class ReportServer extends Context.Service<
  ReportServer,
  {
    /** The URL of a file in the runs folder, starting the server if needed. */
    readonly urlOf: (file: string) => Effect.Effect<string | undefined>;
  }
>()('screw-bugs/ReportServer') {
  static readonly layer = (projectRoot: string) =>
    Layer.effect(
      ReportServer,
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* runsDir(projectRoot);
        if (!(yield* serveEnabled)) return { urlOf: () => Effect.succeed(undefined) };
        const scope = yield* Scope.Scope;
        const fs = yield* FileSystem.FileSystem;
        const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
        const lock = yield* Semaphore.make(1);
        /** The base URL of the server this process runs, once it runs one. */
        let owned: string | undefined;

        /** Starts or finds a server; one attempt at a time, so calls at once start one. */
        const base = Effect.gen(function* () {
          if (owned !== undefined) return Option.some(owned);
          // A scope per attempt, kept only when this process ends up serving.
          const attempt = yield* Scope.fork(scope);
          const served = yield* fs
            .makeDirectory(root, { recursive: true })
            .pipe(Effect.andThen(startReportServer(root)), Scope.provide(attempt), Effect.option);
          if (Option.isSome(served) && !served.value.reused) owned = served.value.base;
          else yield* Scope.close(attempt, Exit.void);
          return Option.map(served, (s) => s.base);
        }).pipe(Semaphore.withPermit(lock), Effect.provide(services));

        return {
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
