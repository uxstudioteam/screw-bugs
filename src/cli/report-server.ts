import { NodeHttpServer } from '@effect/platform-node';
// Boundary: NodeHttpServer serves a Node `http.Server`; this is the only thing taken from node:http.
import { createServer } from 'node:http';
import { Config, Context, Effect, FileSystem, Layer, Option, Path, Scope } from 'effect';
import {
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpStaticServer,
} from 'effect/http';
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
 * Starts the server for `root` on `port` (0 picks a free one) for as long as the scope is open,
 * and returns its base URL, such as `http://127.0.0.1:41234`.
 */
export const startReportServer = (root: string, port: number) =>
  Effect.gen(function* () {
    const server = yield* NodeHttpServer.make(createServer, { port, host: REPORT_HOST });
    const bound = 'port' in server.address ? server.address.port : port;
    yield* server.serve(yield* makeReportApp(root, bound));
    return `http://${REPORT_HOST}:${bound}`;
  }).pipe(
    Effect.provide(NodeHttpServer.layerHttpServices),
    Effect.catchTag('ServeError', (error) =>
      Effect.fail(
        new Failure({
          code: ExitCode.Usage,
          reason: 'serve_failed',
          message:
            `Could not serve reports on ${REPORT_HOST}:${port}` +
            (port === 0 ? '' : ' (is the port in use? Try another --port, or leave it out)') +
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
 * Report URLs for a long-lived process (the MCP server): the server starts on first need, on a
 * free port, and lives as long as the process. Without it, or when it cannot start, there is no
 * URL and callers give the file path alone.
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
        const base = yield* Effect.cached(
          fs
            .makeDirectory(root, { recursive: true })
            .pipe(Effect.andThen(startReportServer(root, 0)), Scope.provide(scope), Effect.option),
        );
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
