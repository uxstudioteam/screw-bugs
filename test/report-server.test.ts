import { NodeHttpClient, NodeHttpServer, NodeServices } from '@effect/platform-node';
import { expect, layer } from '@effect/vitest';
import {
  ConfigProvider,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Scope,
} from 'effect';
import { TestClock } from 'effect/testing';
import {
  Headers,
  HttpClient,
  HttpClientRequest,
  HttpServerRequest,
  HttpServerResponse,
} from 'effect/http';
import { createServer } from 'node:http';
import {
  fileUrl,
  folderOf,
  Identity,
  IDENTITY_PATH,
  IDENTITY_TIMEOUT,
  listen,
  loadSecret,
  makeReportApp,
  noProofs,
  proofOf,
  reportHost,
  ReportServer,
  SECRET_FILE,
  serveOnPreferredPort,
  servesSameRoot,
  STABLE_PORTS,
  stablePortOf,
  startReportServer,
  TAKEOVER_INTERVAL,
} from '../src/cli/report-server.js';
import { hex, hmacSha256 } from '../src/report/index.js';
import { Failure } from '../src/cli/failure.js';
import { signInHost } from '../src/cli/sign-in.js';
import { ShareSource } from '../src/cli/share.js';
import { tempRoot } from './fakes.js';

const VIDEO = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A project with one run in `.screw-bugs/runs`, a secret beside the runs and a dotfile in it. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectRoot = yield* tempRoot;
  const runs = path.join(projectRoot, '.screw-bugs', 'runs');
  const run = path.join(runs, 'job-1');
  yield* fs.makeDirectory(path.join(run, 'video'), { recursive: true });
  yield* fs.makeDirectory(path.join(run, 'evidence', '01'), { recursive: true });
  yield* fs.writeFileString(path.join(run, 'report.html'), '<!doctype html><title>r</title>');
  yield* fs.writeFileString(path.join(run, 'ledger.json'), '{"ok":true}');
  yield* fs.writeFile(path.join(run, 'evidence', '01', '01-home.png'), PNG);
  yield* fs.writeFile(path.join(run, 'video', 'session-1.webm'), VIDEO);
  yield* fs.writeFileString(path.join(run, '.hidden.json'), '{}');
  yield* fs.writeFileString(path.join(run, 'notes.txt'), 'not a report file');
  yield* fs.writeFileString(path.join(projectRoot, '.screw-bugs', 'secret.json'), '{"s":1}');
  yield* fs.symlink(
    path.join(projectRoot, '.screw-bugs', 'secret.json'),
    path.join(run, 'link.json'),
  );
  // Inside the runs folder: one to a file we serve, one to a dotfile we do not.
  yield* fs.symlink(path.join(run, 'evidence', '01', '01-home.png'), path.join(run, 'alias.png'));
  yield* fs.symlink(path.join(run, '.hidden.json'), path.join(run, 'sneaky.json'));
  // Names whose "extension" is a key every object inherits.
  for (const name of ['secret.constructor', 'x.__proto__', 'x.toString', 'x.hasOwnProperty']) {
    yield* fs.writeFileString(path.join(run, name), 'secret');
  }
  return { projectRoot, runs, run };
});

/** A real server on a free port, and a client that sends raw paths and any Host header. */
const serving = Effect.gen(function* () {
  const files = yield* project;
  const { base } = yield* startReportServer(files.runs, { port: 0 });
  const client = yield* HttpClient.HttpClient;
  const get = (url: string, headers: Record<string, string> = {}) =>
    client.execute(HttpClientRequest.get(`${base}${url}`, { headers }));
  return { ...files, base, get };
});

/** Calls the app directly, with a path no client would normalize first (such as `/../x`). */
const callApp = (
  root: string,
  url: string,
  host = '127.0.0.1:1',
  serverHost?: string,
  boundAt?: string,
  options: { readonly short?: string; readonly method?: string } = {},
) =>
  Effect.gen(function* () {
    const app = yield* makeReportApp(
      root,
      1,
      undefined,
      undefined,
      serverHost,
      () => boundAt,
      () => false,
      { name: Effect.succeed(options.short), origin: Effect.succeed(`https://${serverHost}:1`) },
    );
    const request = HttpServerRequest.fromWeb(
      new Request('http://127.0.0.1:1/', { method: options.method ?? 'GET' }),
    ).modify({
      url,
      headers: Headers.fromInput({ host }),
    });
    return yield* app.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
  }).pipe(Effect.provide(NodeHttpServer.layerHttpServices));

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))('report server', (it) => {
  it.effect('serves a report, a screenshot and JSON with their content types', () =>
    Effect.gen(function* () {
      const { get } = yield* serving;
      const html = yield* get('/job-1/report.html');
      expect(html.status).toBe(200);
      expect(html.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(html.headers['x-content-type-options']).toBe('nosniff');
      expect(yield* html.text).toContain('<title>r</title>');

      const png = yield* get('/job-1/evidence/01/01-home.png');
      expect(png.status).toBe(200);
      expect(png.headers['content-type']).toBe('image/png');
      expect(new Uint8Array(yield* png.arrayBuffer)).toEqual(PNG);

      const json = yield* get('/job-1/ledger.json');
      expect(json.headers['content-type']).toBe('application/json; charset=utf-8');
    }).pipe(Effect.scoped),
  );

  it.effect('answers video Range requests with 206, and 416 past the end', () =>
    Effect.gen(function* () {
      const { get } = yield* serving;
      const whole = yield* get('/job-1/video/session-1.webm');
      expect(whole.status).toBe(200);
      expect(whole.headers['content-type']).toBe('video/webm');
      expect(whole.headers['accept-ranges']).toBe('bytes');

      const first = yield* get('/job-1/video/session-1.webm', { range: 'bytes=0-99' });
      expect(first.status).toBe(206);
      expect(first.headers['content-range']).toBe('bytes 0-99/1000');
      expect(new Uint8Array(yield* first.arrayBuffer)).toEqual(VIDEO.slice(0, 100));

      const tail = yield* get('/job-1/video/session-1.webm', { range: 'bytes=900-' });
      expect(tail.status).toBe(206);
      expect(tail.headers['content-range']).toBe('bytes 900-999/1000');
      expect((yield* tail.arrayBuffer).byteLength).toBe(100);

      const past = yield* get('/job-1/video/session-1.webm', { range: 'bytes=5000-' });
      expect(past.status).toBe(416);
      expect(past.headers['content-range']).toBe('bytes */1000');

      const suffix = yield* get('/job-1/video/session-1.webm', { range: 'bytes=-100' });
      expect(suffix.status).toBe(206);
      expect(suffix.headers['content-range']).toBe('bytes 900-999/1000');
      expect(new Uint8Array(yield* suffix.arrayBuffer)).toEqual(VIDEO.slice(900));

      const backwards = yield* get('/job-1/video/session-1.webm', { range: 'bytes=99-0' });
      expect(backwards.status).toBe(416);
    }).pipe(Effect.scoped),
  );

  it.effect('answers a malformed or multi-part Range with the whole file', () =>
    Effect.gen(function* () {
      const { get } = yield* serving;
      for (const range of ['bytes=abc', 'items=0-99', 'bytes=0-1,5-6', 'bytes=-', 'bytes=1x-2']) {
        const response = yield* get('/job-1/video/session-1.webm', { range });
        expect([range, response.status, response.headers['content-range']]).toEqual([
          range,
          200,
          undefined,
        ]);
        expect((yield* response.arrayBuffer).byteLength).toBe(1000);
      }
    }).pipe(Effect.scoped),
  );

  it.effect('answers HEAD with the headers of GET and no body', () =>
    Effect.gen(function* () {
      const { base } = yield* serving;
      const client = yield* HttpClient.HttpClient;
      const head = yield* client.execute(
        HttpClientRequest.head(`${base}/job-1/video/session-1.webm`),
      );
      expect(head.status).toBe(200);
      expect(head.headers['content-type']).toBe('video/webm');
      expect(head.headers['content-length']).toBe('1000');
      expect(head.headers['accept-ranges']).toBe('bytes');
      expect((yield* head.arrayBuffer).byteLength).toBe(0);
      const missing = yield* client.execute(HttpClientRequest.head(`${base}/job-1/missing.png`));
      expect(missing.status).toBe(404);
    }).pipe(Effect.scoped),
  );

  it.effect('gives 404 for missing files, folders, dotfiles, other types and symlinks out', () =>
    Effect.gen(function* () {
      const { get } = yield* serving;
      for (const url of [
        '/job-1/missing.png',
        '/job-1/',
        '/job-1',
        '/',
        '/job-1/evidence',
        '/job-1/.hidden.json',
        '/job-1/notes.txt',
        '/job-1/link.json',
        '/job-1/sneaky.json',
        '/job-1/..%2f..%2fsecret.json',
        '/%2e%2e/secret.json',
        '/job-1/secret.constructor',
        '/job-1/x.__proto__',
        '/job-1/x.toString',
        '/job-1/x.hasOwnProperty',
      ]) {
        expect([url, (yield* get(url)).status]).toEqual([url, 404]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect('rejects traversal the client did not normalize', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      for (const url of ['/../secret.json', '/job-1/../../secret.json', '/job-1/..\\..\\x.json']) {
        expect([url, (yield* callApp(runs, url)).status]).toEqual([url, 404]);
      }
      expect((yield* callApp(runs, '/job-1/report.html')).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('rejects a raw # or other odd request targets, so a fragment cannot hide a path', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      for (const url of [
        // Checked as report.html by a guard that drops the fragment; served as link.json, a
        // symlink to a secret outside the runs folder, by a server that keeps it.
        '/job-1/report.html#/../../job-1/link.json',
        '/job-1/report.html#x',
        '/job-1/report.html?a#/../link.json',
        'job-1/report.html',
        'http://127.0.0.1:1/job-1/report.html',
        '/job-1/report .html',
        '/job-1/report.html\t',
        '/job-1//report.html',
        '/job-1/%5c..%5creport.html',
        '/job-1/report%00.html',
        '/job-1/%E0%A4%A.html',
      ]) {
        expect([url, (yield* callApp(runs, url)).status]).toEqual([url, 404]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect(
    'serves the canonical path it checked: a symlink inside the folder, never a dotfile',
    () =>
      Effect.gen(function* () {
        const { runs } = yield* project;
        const alias = yield* callApp(runs, '/job-1/alias.png');
        expect(alias.status).toBe(200);
        expect(alias.headers['content-type']).toBe('image/png');
        expect((yield* callApp(runs, '/job-1/sneaky.json')).status).toBe(404);
        expect((yield* callApp(runs, '/job-1/report.html?v=2')).status).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect('answers only requests addressed to this machine by name, and only reads', () =>
    Effect.gen(function* () {
      const { get, base } = yield* serving;
      const port = new URL(base).port;
      expect((yield* get('/job-1/report.html', { host: 'evil.example' })).status).toBe(403);
      expect((yield* get('/job-1/report.html', { host: `localhost:${port}` })).status).toBe(200);
      const client = yield* HttpClient.HttpClient;
      const post = yield* client.execute(HttpClientRequest.post(`${base}/job-1/report.html`));
      expect(post.status).toBe(405);
    }).pipe(Effect.scoped),
  );

  it.effect('binds 127.0.0.1 only', () =>
    Effect.gen(function* () {
      const { base } = yield* serving;
      expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    }).pipe(Effect.scoped),
  );

  it.effect('reads SCREW_BUGS_REPORT_HOST, refusing every interface', () =>
    Effect.gen(function* () {
      const read = (env: Record<string, string>) =>
        reportHost.pipe(
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
          Effect.result,
        );
      const ok = (env: Record<string, string>) =>
        read(env).pipe(Effect.map((r) => (r._tag === 'Success' ? r.success : r.failure.reason)));
      expect(yield* ok({})).toBe('127.0.0.1');
      expect(yield* ok({ SCREW_BUGS_REPORT_HOST: ' 100.64.0.7 ' })).toBe('100.64.0.7');
      expect(yield* ok({ SCREW_BUGS_REPORT_HOST: '[fd7a::1]' })).toBe('fd7a::1');
      // As a browser writes it, so links and the Host check agree.
      expect(yield* ok({ SCREW_BUGS_REPORT_HOST: 'FD7A:115c:a1e0:0:0:0:0:1' })).toBe(
        'fd7a:115c:a1e0::1',
      );
      expect(yield* ok({ SCREW_BUGS_REPORT_HOST: 'LocalHost' })).toBe('localhost');
      expect(yield* ok({ SCREW_BUGS_REPORT_HOST: '  ' })).toBe('127.0.0.1');
      for (const odd of ['a b', '127.0.0.1/x', '127.0.0.1?x', '127.0.0.1#x', 'u@127.0.0.1']) {
        expect(yield* ok({ SCREW_BUGS_REPORT_HOST: odd })).toBe('report_host');
      }
      expect(yield* ok({ SCREW_BUGS_REPORT_HOST: '100.64.0.7:80' })).toBe('report_host');
      for (const every of ['0.0.0.0', '::', '[::]', '0', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0']) {
        expect(yield* ok({ SCREW_BUGS_REPORT_HOST: every })).toBe('report_host');
      }
    }),
  );

  it.effect('reads SCREW_BUGS_SIGN_IN_HOST the same way', () =>
    Effect.gen(function* () {
      const ok = (value: string) =>
        signInHost.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { SCREW_BUGS_SIGN_IN_HOST: value } }),
            ),
          ),
          Effect.result,
          Effect.map((r) => (r._tag === 'Success' ? r.success : r.failure.reason)),
        );
      expect(yield* ok('Pop-OS')).toBe('pop-os');
      expect(yield* ok('LOCALHOST')).toBe('localhost');
      expect(yield* ok('127.1')).toBe('127.0.0.1');
      expect(yield* ok(' ')).toBe('127.0.0.1');
      for (const every of [
        '0',
        '0.0',
        '0x0',
        '00.0.0.0',
        '::0',
        '0:0:0:0:0:0:0:0',
        '::ffff:0.0.0.0',
      ]) {
        expect(yield* ok(every)).toBe('sign_in_host');
      }
    }),
  );

  it.effect('answers only its own host name off loopback', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const status = (host: string, serverHost: string) =>
        callApp(runs, '/job-1/report.html', host, serverHost).pipe(Effect.map((r) => r.status));
      expect(yield* status('100.64.0.7:1', '100.64.0.7')).toBe(200);
      expect(yield* status('127.0.0.1:1', '100.64.0.7')).toBe(403);
      expect(yield* status('localhost:1', '100.64.0.7')).toBe(403);
      expect(yield* status('pop-os:1', '100.64.0.7')).toBe(403);
      expect(yield* status('[fd7a::1]:1', 'fd7a::1')).toBe(200);
      expect(yield* status('localhost:1', '127.0.0.1')).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('answers a name, and the address it bound, but no loopback name besides', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const status = (host: string, boundAt: string) =>
        callApp(runs, '/job-1/report.html', host, 'pop-os', boundAt).pipe(
          Effect.map((r) => r.status),
        );
      expect(yield* status('pop-os:1', '100.64.0.7')).toBe(200);
      expect(yield* status('100.64.0.7:1', '100.64.0.7')).toBe(200);
      expect(yield* status('100.64.0.8:1', '100.64.0.7')).toBe(403);
      expect(yield* status('127.0.0.1:1', '100.64.0.7')).toBe(403);
      expect(yield* status('localhost:1', '100.64.0.7')).toBe(403);
      expect(yield* status('[fd7a::1]:1', 'fd7a::1')).toBe(200);
      expect(yield* status('fd7a::1:1', 'fd7a::1')).toBe(403);
    }).pipe(Effect.scoped),
  );

  it.effect("sends the machine's short name on to where links go, and answers nothing there", () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const name = 'pop-os.tail1234.ts.net';
      const at = (host: string, url: string, options: { short?: string; method?: string } = {}) =>
        callApp(runs, url, host, name, '100.64.0.7', { short: 'pop-os', ...options });
      const page = '/job-1/report.html';
      for (const method of ['GET', 'HEAD']) {
        const moved = yield* at('pop-os:1', `${page}?v=2`, { method });
        expect(moved.status).toBe(307);
        expect(moved.headers['location']).toBe(`https://${name}:1${page}`);
        expect(moved.headers['cache-control']).toBe('no-store');
      }
      // The page is there; the full name and the address still answer it themselves.
      expect((yield* at(`${name}:1`, page)).status).toBe(200);
      expect((yield* at('100.64.0.7:1', page)).status).toBe(200);
      // Nothing but files we may serve: no post, share, identity or listing.
      expect((yield* at('pop-os:1', page, { method: 'POST' })).status).toBe(403);
      for (const url of [
        '/.screw-bugs/share/ready?origin=x',
        `/.screw-bugs/identity?nonce=${'0'.repeat(64)}`,
        '//evil.example/report.html',
        '/job-1/%0d%0aset-cookie:a.html',
        '/job-1/',
        '/',
      ])
        expect([url, (yield* at('pop-os:1', url)).status]).toEqual([url, 403]);
      // No other name or port.
      for (const host of ['pop-os:2', 'pop-os', 'pop:1', 'tail1234:1', 'pop-os.evil.example:1'])
        expect([host, (yield* at(host, page)).status]).toEqual([host, 403]);
      expect((yield* callApp(runs, page, 'pop-os:1', name)).status).toBe(403);
    }).pipe(Effect.scoped),
  );

  it.effect('refuses a name that resolves to loopback, other than localhost', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      // `localhost.` is a name other than `localhost` that resolves to loopback.
      const failed = yield* listen(runs, 0).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { SCREW_BUGS_REPORT_HOST: 'localhost.' } }),
          ),
        ),
        Effect.flip,
      );
      // Skipped where `localhost.` does not resolve or bind (a `ServeError`); listening fails it.
      if (!(failed instanceof Failure)) return;
      expect(failed.reason).toBe('report_host');
      expect(failed.message).toContain('loopback address');
    }).pipe(Effect.scoped),
  );

  it.effect('binds SCREW_BUGS_REPORT_HOST, and answers only that name there', () =>
    Effect.gen(function* () {
      // 127.0.0.2 is this machine on Linux but not in the loopback names; skipped where it is not.
      const free = yield* NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.2' }).pipe(
        Effect.scoped,
        Effect.option,
      );
      if (Option.isNone(free)) return;
      const { runs } = yield* project;
      const env = { SCREW_BUGS_REPORT_HOST: '127.0.0.2', SCREW_BUGS_CLOUD_URL: 'https://c.test' };
      const base = yield* listen(runs, 0).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ShareSource, { bundle: () => Effect.fail(new Error('no')) }),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
          ),
        ),
      );
      expect(base).toMatch(/^http:\/\/127\.0\.0\.2:\d+$/);
      const client = yield* HttpClient.HttpClient;
      expect((yield* client.get(`${base}/job-1/report.html`)).status).toBe(200);
      const port = new URL(base).port;
      const loopbackName = yield* client.execute(
        HttpClientRequest.get(`${base}/job-1/report.html`, {
          headers: { host: `127.0.0.1:${port}` },
        }),
      );
      expect(loopbackName.status).toBe(403);
    }).pipe(Effect.scoped),
  );

  it.effect('links an IPv6 address as browsers write it, and answers them', () =>
    Effect.gen(function* () {
      const free = yield* NodeHttpServer.make(createServer, { port: 0, host: '::1' }).pipe(
        Effect.scoped,
        Effect.option,
      );
      if (Option.isNone(free)) return; // No IPv6 loopback here.
      const { runs } = yield* project;
      const env = { SCREW_BUGS_REPORT_HOST: '0:0:0:0:0:0:0:1' };
      const base = yield* listen(runs, 0).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      );
      expect(base).toMatch(/^http:\/\/\[::1\]:\d+$/);
      const client = yield* HttpClient.HttpClient;
      expect((yield* client.get(`${base}/job-1/report.html`)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('closes its socket when its scope closes', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const client = yield* HttpClient.HttpClient;
      const base = yield* Effect.scoped(
        Effect.gen(function* () {
          const { base } = yield* startReportServer(runs, { port: 0 });
          expect((yield* client.get(`${base}/job-1/report.html`)).status).toBe(200);
          return base;
        }),
      );
      const after = yield* client.get(`${base}/job-1/report.html`).pipe(Effect.flip);
      expect(after._tag).toBe('HttpClientError');
    }).pipe(Effect.scoped),
  );

  it.effect('fails with serve_failed for a port that is taken', () =>
    Effect.gen(function* () {
      const { runs, base } = yield* serving;
      const taken = Number(new URL(base).port);
      const failure = yield* startReportServer(runs, { port: taken }).pipe(
        Effect.scoped,
        Effect.flip,
      );
      expect(failure.reason).toBe('serve_failed');
      expect(failure.code).toBe(2);
      expect(failure.message).toContain(`127.0.0.1:${taken}`);
      expect(failure.message).toContain('--port');
    }).pipe(Effect.scoped),
  );

  it.effect('names files inside the root only', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const base = 'http://127.0.0.1:9';
      expect(fileUrl(path, base, '/r', '/r/job 1/report.html')).toBe(`${base}/job%201/report.html`);
      expect(fileUrl(path, base, '/r', '/elsewhere/report.html')).toBeUndefined();
      expect(fileUrl(path, base, '/r', '/r')).toBeUndefined();
    }),
  );

  const portOf = (base: string) => Number(new URL(base).port);

  /**
   * A port nothing listens on: one the system just gave out and that was closed again. Lifecycle
   * tests use these instead of a folder's hashed port, which something else may hold.
   */
  const freePort = Effect.scoped(
    NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.1' }).pipe(
      Effect.map((server) => ('port' in server.address ? server.address.port : 0)),
    ),
  );

  /** A server that is not ours on a free port, answering every request with `answer`. */
  const foreignServer = <E, R>(
    answer: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    Effect.gen(function* () {
      const server = yield* NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.1' });
      yield* server.serve(answer);
      return 'port' in server.address ? server.address.port : 0;
    });

  /** Runs `body` with a ReportServer for `projectRoot` that lives as long as `body` does. */
  const withReportServer = <A, E, R>(
    projectRoot: string,
    body: (server: ReportServer['Service']) => Effect.Effect<A, E, R>,
    options: { readonly env?: Record<string, string>; readonly preferredPort?: number } = {},
  ) =>
    Effect.gen(function* () {
      const preferredPort = options.preferredPort ?? (yield* freePort);
      return yield* ReportServer.use(body).pipe(
        Effect.provide(
          ReportServer.layer(projectRoot, { preferredPort }).pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))),
          ),
        ),
      );
    });

  /** A second project, with its own run. */
  const otherProject = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projectRoot = yield* tempRoot;
    const runs = path.join(projectRoot, '.screw-bugs', 'runs');
    yield* fs.makeDirectory(path.join(runs, 'job-2'), { recursive: true });
    yield* fs.writeFileString(path.join(runs, 'job-2', 'report.html'), '<title>other</title>');
    return { projectRoot, runs };
  });

  it.effect('ReportServer starts on first need, on the preferred port, and serves its URL', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const preferredPort = yield* freePort;
      yield* withReportServer(
        projectRoot,
        (server) =>
          Effect.gen(function* () {
            const url = yield* server.urlOf(path.join(run, 'report.html'));
            expect(url).toBe(`http://127.0.0.1:${preferredPort}/job-1/report.html`);
            expect(yield* server.urlOf(path.join(run, 'report.html'))).toBe(url);
            expect((yield* client.get(url!)).status).toBe(200);
            expect(yield* server.urlOf(path.join(projectRoot, 'elsewhere.html'))).toBeUndefined();
          }),
        { preferredPort },
      );
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer starts once for calls that need it at the same time', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const report = path.join(run, 'report.html');
      const urls = yield* withReportServer(projectRoot, (server) =>
        Effect.all(
          Array.from({ length: 8 }, () => server.urlOf(report)),
          { concurrency: 'unbounded' },
        ),
      );
      expect(new Set(urls).size).toBe(1);
      expect(urls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/job-1\/report\.html$/);
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer gives no URL when it cannot start, and stops when its scope closes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      // A file where the runs folder should be: the server cannot start.
      const broken = yield* tempRoot;
      yield* fs.makeDirectory(path.join(broken, '.screw-bugs'));
      yield* fs.writeFileString(path.join(broken, '.screw-bugs', 'runs'), 'not a folder');
      const none = yield* withReportServer(broken, (server) =>
        server.urlOf(path.join(broken, '.screw-bugs', 'runs', 'job-1', 'report.html')),
      );
      expect(none).toBeUndefined();

      const { projectRoot, run } = yield* project;
      const url = yield* withReportServer(projectRoot, (server) =>
        server.urlOf(path.join(run, 'report.html')),
      );
      const after = yield* client.get(url!).pipe(Effect.flip);
      expect(after._tag).toBe('HttpClientError');
    }).pipe(Effect.scoped),
  );

  it.effect('SCREW_BUGS_SERVE=0 turns report URLs off', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const url = yield* withReportServer(
        projectRoot,
        (server) => server.urlOf(path.join(run, 'report.html')),
        { env: { SCREW_BUGS_SERVE: '0' } },
      );
      expect(url).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect('maps a folder hash to a port in the documented range, the same every time', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(stablePortOf('0'.repeat(64))).toBe(STABLE_PORTS.first);
      expect(stablePortOf('000003e7' + '0'.repeat(56))).toBe(41999);
      expect(stablePortOf('000003e8' + '0'.repeat(56))).toBe(41000);
      expect(stablePortOf('ffffffff' + '0'.repeat(56))).toBe(41000 + (0xffffffff % 1000));
      // From the folder's real path: the same folder, also through a symlink, gets the same hash.
      const { runs, projectRoot } = yield* project;
      const first = yield* folderOf(runs);
      expect((yield* folderOf(runs)).rootId).toBe(first.rootId);
      const alias = path.join(projectRoot, 'runs-alias');
      yield* fs.symlink(runs, alias);
      expect((yield* folderOf(alias)).rootId).toBe(first.rootId);
      expect(first.rootId).toMatch(/^[0-9a-f]{64}$/);
      const port = stablePortOf(first.rootId);
      expect(port).toBeGreaterThanOrEqual(STABLE_PORTS.first);
      expect(port).toBeLessThan(STABLE_PORTS.first + STABLE_PORTS.count);
      expect((yield* folderOf((yield* otherProject).runs)).rootId).not.toBe(first.rootId);
    }).pipe(Effect.scoped),
  );

  it.effect('computes HMAC-SHA256 as RFC 4231 does', () =>
    Effect.sync(() => {
      const text = (s: string) => new TextEncoder().encode(s);
      expect(hex(hmacSha256(text('Jefe'), text('what do ya want for nothing?')))).toBe(
        '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
      );
      // A key longer than a block is hashed first (RFC 4231, test case 6).
      expect(
        hex(
          hmacSha256(
            new Uint8Array(131).fill(0xaa),
            text('Test Using Larger Than Block-Size Key - Hash Key First'),
          ),
        ),
      ).toBe('60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54');
    }),
  );

  it.effect('makes one private secret per folder, also for loads at once', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { runs, projectRoot } = yield* project;
      const real = yield* fs.realPath(runs);
      const loads = yield* Effect.all(
        Array.from({ length: 8 }, () => loadSecret(real)),
        { concurrency: 'unbounded' },
      );
      const secrets = loads.map((s) => (s._tag === 'Some' ? hex(s.value) : 'none'));
      expect(new Set(secrets).size).toBe(1);
      expect(secrets[0]).toMatch(/^[0-9a-f]{64}$/);
      const file = path.join(projectRoot, '.screw-bugs', SECRET_FILE);
      expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
      // No temporary files are left behind.
      expect(
        (yield* fs.readDirectory(path.join(projectRoot, '.screw-bugs'))).filter((f) =>
          f.endsWith('.tmp'),
        ),
      ).toEqual([]);
      // A secret others can read, or one that is not 64 hex digits, is no secret.
      yield* fs.chmod(file, 0o644);
      expect((yield* loadSecret(real))._tag).toBe('None');
      yield* fs.chmod(file, 0o600);
      yield* fs.writeFileString(file, 'not hex\n');
      expect((yield* loadSecret(real))._tag).toBe('None');
    }).pipe(Effect.scoped),
  );

  it.effect('answers an identity challenge with a proof, only through the Host check', () =>
    Effect.gen(function* () {
      const { get, base, runs, projectRoot } = yield* serving;
      const folder = yield* folderOf(runs);
      const secret = Option.getOrThrow(folder.secret);
      const nonce = 'ab'.repeat(32);
      const response = yield* get(`${IDENTITY_PATH}?nonce=${nonce}`);
      expect(response.status).toBe(200);
      const body = yield* response.text;
      const identity = Schema.decodeUnknownSync(Schema.fromJsonString(Identity))(body);
      expect(identity.root).toBe(folder.rootId);
      expect(identity.proof).toBe(proofOf(secret, nonce, folder.rootId, portOf(base)));
      expect(Object.keys(JSON.parse(body)).sort()).toEqual(['app', 'https', 'proof', 'root']);
      expect(identity.https).toBe(false);
      for (const leak of [projectRoot, runs, '.screw-bugs', 'runs', '/', hex(secret)]) {
        expect(body).not.toContain(leak);
      }
      const challenge = `${IDENTITY_PATH}?nonce=${nonce}`;
      expect((yield* get(challenge, { host: 'evil.example' })).status).toBe(403);
      const client = yield* HttpClient.HttpClient;
      expect((yield* client.execute(HttpClientRequest.post(`${base}${challenge}`))).status).toBe(
        405,
      );
      for (const url of [
        IDENTITY_PATH,
        `${IDENTITY_PATH}?nonce=abc`,
        `${IDENTITY_PATH}?nonce=${'AB'.repeat(32)}`,
        `${challenge}&x=1`,
        '/.screw-bugs/identity.json',
      ]) {
        expect([url, (yield* get(url)).status]).toEqual([url, 404]);
      }
      // A server without a secret proves nothing.
      expect((yield* callApp(runs, challenge)).status).toBe(404);
    }).pipe(Effect.scoped),
  );

  it.effect('reuses the server for the same folder on the preferred port', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const preferred = yield* freePort;
      const first = yield* startReportServer(runs, { preferred });
      expect(first).toEqual({ base: `http://127.0.0.1:${preferred}`, on: 'preferred' });
      expect(yield* startReportServer(runs, { preferred })).toEqual({
        base: first.base,
        on: 'reused',
      });
    }).pipe(Effect.scoped),
  );

  it.effect('two starters for the same folder at once: one serves, the other reuses it', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const preferred = yield* freePort;
      const both = yield* Effect.all(
        [startReportServer(runs, { preferred }), startReportServer(runs, { preferred })],
        { concurrency: 'unbounded' },
      );
      expect(both.map((s) => s.on).sort()).toEqual(['preferred', 'reused']);
      expect(both.map((s) => s.base)).toEqual([
        `http://127.0.0.1:${preferred}`,
        `http://127.0.0.1:${preferred}`,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect('falls back to a free port when a server for another folder holds the port', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const other = yield* otherProject;
      const taken = portOf((yield* startReportServer(runs, { port: 0 })).base);
      const served = yield* serveOnPreferredPort(other.runs, taken, yield* folderOf(other.runs));
      expect(served.on).toBe('fallback');
      expect(portOf(served.base)).not.toBe(taken);
      const client = yield* HttpClient.HttpClient;
      expect((yield* client.get(`${served.base}/job-2/report.html`)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('falls back when another program holds the port, even one that knows the hash', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const folder = yield* folderOf(runs);
      // Our own server for this folder on another port, whose proofs a relay could pass on.
      const ours = portOf((yield* startReportServer(runs, { port: 0 })).base);
      const relay = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = yield* HttpClient.get(`http://127.0.0.1:${ours}${request.url}`).pipe(
          Effect.flatMap((response) => response.text),
          Effect.provide(NodeHttpClient.layerNodeHttp),
        );
        return HttpServerResponse.text(body, { contentType: 'application/json' });
      }).pipe(Effect.orDie);
      const answers = [
        Effect.succeed(HttpServerResponse.text('<html>someone else</html>')),
        Effect.succeed(HttpServerResponse.text('Not found', { status: 404 })),
        // The right marker and hash, which anyone can compute, but no valid proof.
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({
            app: 'screw-bugs-report-server',
            root: folder.rootId,
            proof: '0'.repeat(64),
          }),
        ),
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({ app: 'screw-bugs-report-server', root: folder.rootId }),
        ),
        // A real proof, relayed from our server on another port: it is for that port.
        relay,
      ];
      for (const answer of answers) {
        const taken = yield* foreignServer(answer);
        const served = yield* serveOnPreferredPort(runs, taken, folder);
        expect(served.on).toBe('fallback');
        expect(portOf(served.base)).not.toBe(taken);
      }
    }).pipe(Effect.scoped),
  );

  it.effect('gives up on an identity answer after IDENTITY_TIMEOUT', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const folder = yield* folderOf(runs);
      // Answers nothing until the test ends; released before the server shuts down, which waits
      // for open requests.
      const release = yield* Deferred.make<void>();
      const silent = yield* foreignServer(
        Deferred.await(release).pipe(Effect.as(HttpServerResponse.text('late'))),
      );
      yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
      const check = yield* Effect.forkChild(
        servesSameRoot(silent, folder.rootId, Option.getOrThrow(folder.secret)),
      );
      // Moves the clock until the check gives up; it may not have started waiting yet.
      while (check.pollUnsafe() === undefined) {
        yield* Effect.yieldNow;
        yield* TestClock.adjust(IDENTITY_TIMEOUT);
      }
      expect(yield* Fiber.join(check)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect('tries the port again when its holder fails the check while shutting down', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const folder = yield* folderOf(runs);
      // The incumbent holds the port, and has closed by the time its check fails.
      const incumbent = yield* Scope.make();
      const preferred = yield* foreignServer(Effect.succeed(HttpServerResponse.text('bye'))).pipe(
        Scope.provide(incumbent),
      );
      const served = yield* serveOnPreferredPort(runs, preferred, folder, {
        probe: Scope.close(incumbent, Exit.void).pipe(Effect.as(false)),
      });
      expect(served).toEqual({ base: `http://127.0.0.1:${preferred}`, on: 'preferred' });
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer uses the server of another process, and takes over once it is gone', () =>
    Effect.gen(function* () {
      const { projectRoot, run, runs } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const report = path.join(run, 'report.html');
      // Another process's server for the same folder, on the preferred port.
      const elsewhere = yield* Scope.make();
      const other = yield* startReportServer(runs, { port: 0 }).pipe(Scope.provide(elsewhere));
      const preferredPort = portOf(other.base);
      yield* withReportServer(
        projectRoot,
        (server) =>
          Effect.gen(function* () {
            const url = yield* server.urlOf(report);
            expect(url).toBe(`${other.base}/job-1/report.html`);
            yield* Scope.close(elsewhere, Exit.void);
            expect((yield* client.get(url!).pipe(Effect.flip))._tag).toBe('HttpClientError');
            // The next call finds the port free and serves on it itself.
            expect(yield* server.urlOf(report)).toBe(url);
            expect((yield* client.get(url!)).status).toBe(200);
          }),
        { preferredPort },
      );
    }).pipe(Effect.scoped),
  );

  /**
   * A ReportServer for `projectRoot` that lives as long as `scope`, standing for an MCP process of
   * the project that ends when the scope closes.
   */
  const reportServerIn = (
    projectRoot: string,
    preferredPort: number,
    scope: Scope.Scope,
    options: { readonly windows?: boolean } = {},
  ) =>
    Layer.buildWithScope(
      ReportServer.layer(projectRoot, { preferredPort, ...options }).pipe(
        Layer.provide(NodeServices.layer),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
      ),
      scope,
    ).pipe(Effect.map(Context.get(ReportServer)));

  /** The status `url` answers with, moving the clock on until it answers (undefined if never). */
  const untilAnswered = (url: string) =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      // Real I/O: each try lets the event loop run while the takeover binds.
      for (let tick = 0; tick < 200; tick++) {
        yield* TestClock.adjust(TAKEOVER_INTERVAL);
        const status = yield* client.get(url).pipe(
          Effect.map((response) => response.status),
          Effect.option,
        );
        if (Option.isSome(status)) return status.value;
      }
      return undefined;
    });

  /** Moves the clock past several takeover tries, letting real I/O run in between. */
  const severalTakeoverTicks = Effect.gen(function* () {
    for (let tick = 0; tick < 10; tick++) {
      yield* TestClock.adjust(TAKEOVER_INTERVAL);
      yield* TestClock.withLive(Effect.sleep('20 millis'));
    }
  });

  it.effect('ReportServer takes over the port in the background once the other process ends', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const report = path.join(run, 'report.html');
      const preferredPort = yield* freePort;
      const first = yield* Scope.make();
      const second = yield* Scope.make();
      const a = yield* reportServerIn(projectRoot, preferredPort, first);
      const b = yield* reportServerIn(projectRoot, preferredPort, second);
      const url = yield* a.urlOf(report);
      expect(url).toBe(`http://127.0.0.1:${preferredPort}/job-1/report.html`);
      // The second process gives the first one's URL and runs no server of its own.
      expect(yield* b.urlOf(report)).toBe(url);
      yield* Scope.close(first, Exit.void);
      expect((yield* client.get(url!).pipe(Effect.flip))._tag).toBe('HttpClientError');
      // With no call to `urlOf`, the second process takes the port: the link works again.
      expect(yield* untilAnswered(url!)).toBe(200);
      expect(yield* b.urlOf(report)).toBe(url);
      yield* Scope.close(second, Exit.void);
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer starts one server for calls made while it takes over', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const report = path.join(run, 'report.html');
      const preferredPort = yield* freePort;
      const first = yield* Scope.make();
      const a = yield* reportServerIn(projectRoot, preferredPort, first);
      const b = yield* reportServerIn(projectRoot, preferredPort, yield* Effect.scope);
      const url = yield* a.urlOf(report);
      expect(yield* b.urlOf(report)).toBe(url);
      yield* Scope.close(first, Exit.void);
      // The takeover wakes while calls to `urlOf` start the server too.
      const [, urls] = yield* Effect.all(
        [
          TestClock.adjust(TAKEOVER_INTERVAL),
          Effect.all(
            Array.from({ length: 8 }, () => b.urlOf(report)),
            { concurrency: 'unbounded' },
          ),
        ],
        { concurrency: 'unbounded' },
      );
      // All on the preferred port: none of them needed a fallback server.
      expect(new Set(urls)).toEqual(new Set([url]));
      expect((yield* client.get(url!)).status).toBe(200);
      yield* severalTakeoverTicks;
      expect(yield* b.urlOf(report)).toBe(url);
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer stops taking over when its scope closes', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const report = path.join(run, 'report.html');
      const preferredPort = yield* freePort;
      const first = yield* Scope.make();
      const second = yield* Scope.make();
      const a = yield* reportServerIn(projectRoot, preferredPort, first);
      const b = yield* reportServerIn(projectRoot, preferredPort, second);
      const url = yield* a.urlOf(report);
      expect(yield* b.urlOf(report)).toBe(url);
      yield* Scope.close(second, Exit.void);
      yield* Scope.close(first, Exit.void);
      yield* severalTakeoverTicks;
      expect((yield* client.get(url!).pipe(Effect.flip))._tag).toBe('HttpClientError');
      // Nothing holds the port: it can be bound again.
      yield* Effect.scoped(
        NodeHttpServer.make(createServer, { port: preferredPort, host: '127.0.0.1' }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer on Windows never takes over the port in the background', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const report = path.join(run, 'report.html');
      const preferredPort = yield* freePort;
      const first = yield* Scope.make();
      const a = yield* reportServerIn(projectRoot, preferredPort, first);
      const b = yield* reportServerIn(projectRoot, preferredPort, yield* Effect.scope, {
        windows: true,
      });
      const url = yield* a.urlOf(report);
      const fallback = yield* b.urlOf(report);
      expect(portOf(fallback!)).not.toBe(preferredPort);
      yield* Scope.close(first, Exit.void);
      yield* severalTakeoverTicks;
      expect((yield* client.get(url!).pipe(Effect.flip))._tag).toBe('HttpClientError');
      expect((yield* client.get(fallback!)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer serves on a fallback, and on the preferred port once it is free', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const report = path.join(run, 'report.html');
      const squatter = yield* Scope.make();
      const preferredPort = yield* foreignServer(
        Effect.succeed(HttpServerResponse.text('not yours')),
      ).pipe(Scope.provide(squatter));
      yield* withReportServer(
        projectRoot,
        (server) =>
          Effect.gen(function* () {
            const fallback = yield* server.urlOf(report);
            expect(portOf(fallback!)).not.toBe(preferredPort);
            expect((yield* client.get(fallback!)).status).toBe(200);
            // Still taken: the same fallback, not another one.
            expect(yield* server.urlOf(report)).toBe(fallback);
            yield* Scope.close(squatter, Exit.void);
            const preferred = yield* server.urlOf(report);
            expect(preferred).toBe(`http://127.0.0.1:${preferredPort}/job-1/report.html`);
            expect((yield* client.get(preferred!)).status).toBe(200);
            // Links given before keep working.
            expect((yield* client.get(fallback!)).status).toBe(200);
            expect(yield* server.urlOf(report)).toBe(preferred);
          }),
        { preferredPort },
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    'answers a request that arrives after the bind but before the handler is attached',
    () =>
      Effect.gen(function* () {
        const { runs } = yield* project;
        const client = yield* HttpClient.HttpClient;
        let early: Fiber.Fiber<number, unknown> | undefined;
        const base = yield* listen(runs, 0, undefined, {
          beforeServe: ({ port, held }) =>
            Effect.gen(function* () {
              // The server listens, its handler is not attached yet: a request arrives now.
              early = yield* Effect.forkDetach(
                client
                  .get(`http://127.0.0.1:${port}/job-1/report.html`)
                  .pipe(Effect.map((response) => response.status)),
              );
              // Real I/O: let the event loop run until the server has the request.
              while (held() === 0) yield* Effect.yieldNow;
            }),
        });
        expect(yield* Fiber.join(early!)).toBe(200);
        expect((yield* client.get(`${base}/job-1/report.html`)).status).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect(
    'closes promptly when setup fails while a request is held, and the port is free again',
    () =>
      Effect.gen(function* () {
        const { runs } = yield* project;
        const client = yield* HttpClient.HttpClient;
        let held: Fiber.Fiber<unknown, unknown> | undefined;
        let boundPort = 0;
        const attempt = yield* Scope.make();
        const exit = yield* listen(runs, 0, undefined, {
          beforeServe: ({ port, held: count }) =>
            Effect.gen(function* () {
              boundPort = port;
              held = yield* Effect.forkDetach(
                client.get(`http://127.0.0.1:${port}/job-1/report.html`),
              );
              // Real I/O: let the event loop run until the server has the request.
              while (count() === 0) yield* Effect.yieldNow;
              return yield* Effect.die('setup failed');
            }),
        }).pipe(Scope.provide(attempt), Effect.exit);
        expect(exit._tag).toBe('Failure');
        // Without dropping the held request, Node's close would wait on it for good.
        yield* Scope.close(attempt, exit).pipe(Effect.timeout(Duration.seconds(5)));
        expect((yield* Fiber.await(held!))._tag).toBe('Failure');
        const again = yield* listen(runs, boundPort);
        expect((yield* client.get(`${again}/job-1/report.html`)).status).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect('reads the platform from the path separator: proofs stay on here', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(yield* noProofs()).toBe(path.sep === '\\');
      expect(yield* noProofs({ windows: true })).toBe(true);
      expect(yield* noProofs({ windows: false })).toBe(false);
    }),
  );

  it.effect('on Windows makes no secret and proves nothing', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { runs, projectRoot } = yield* project;
      const secretFile = path.join(projectRoot, '.screw-bugs', SECRET_FILE);
      expect((yield* loadSecret(yield* fs.realPath(runs), { windows: true }))._tag).toBe('None');
      expect((yield* folderOf(runs, { windows: true })).secret._tag).toBe('None');
      expect(yield* fs.exists(secretFile)).toBe(false);
      // A server started there answers no identity challenge.
      const { base } = yield* startReportServer(runs, { port: 0, windows: true });
      expect(yield* fs.exists(secretFile)).toBe(false);
      const client = yield* HttpClient.HttpClient;
      const challenge = `${base}${IDENTITY_PATH}?nonce=${'ab'.repeat(32)}`;
      expect((yield* client.get(challenge)).status).toBe(404);
      expect((yield* client.get(`${base}/job-1/report.html`)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('on Windows never reuses another server, even this folder’s, and falls back', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      // This folder's server, with a valid secret, on the preferred port.
      const preferred = portOf((yield* startReportServer(runs, { port: 0 })).base);
      expect((yield* startReportServer(runs, { preferred, windows: false })).on).toBe('reused');
      const served = yield* startReportServer(runs, { preferred, windows: true });
      expect(served.on).toBe('fallback');
      expect(portOf(served.base)).not.toBe(preferred);
      const client = yield* HttpClient.HttpClient;
      expect((yield* client.get(`${served.base}/job-1/report.html`)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('ReportServer on Windows gives its own fallback URL, never another server’s', () =>
    Effect.gen(function* () {
      const { projectRoot, run, runs } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const preferredPort = portOf((yield* startReportServer(runs, { port: 0 })).base);
      const url = yield* ReportServer.use((server) =>
        server.urlOf(path.join(run, 'report.html')),
      ).pipe(
        Effect.flatMap((url) =>
          // Checked while the server that made it still runs.
          client.get(url!).pipe(
            Effect.map((response) => {
              expect(response.status).toBe(200);
              return url;
            }),
          ),
        ),
        Effect.provide(
          ReportServer.layer(projectRoot, { preferredPort, windows: true }).pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
          ),
        ),
      );
      expect(portOf(url!)).not.toBe(preferredPort);
    }).pipe(Effect.scoped),
  );
});
