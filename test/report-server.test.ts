import { NodeHttpClient, NodeHttpServer, NodeServices } from '@effect/platform-node';
import { expect, layer } from '@effect/vitest';
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect';
import { Headers, HttpClient, HttpClientRequest, HttpServerRequest } from 'effect/http';
import {
  fileUrl,
  makeReportApp,
  ReportServer,
  startReportServer,
} from '../src/cli/report-server.js';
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
  const base = yield* startReportServer(files.runs, 0);
  const client = yield* HttpClient.HttpClient;
  const get = (url: string, headers: Record<string, string> = {}) =>
    client.execute(HttpClientRequest.get(`${base}${url}`, { headers }));
  return { ...files, base, get };
});

/** Calls the app directly, with a path no client would normalize first (such as `/../x`). */
const callApp = (root: string, url: string, host = '127.0.0.1:1') =>
  Effect.gen(function* () {
    const app = yield* makeReportApp(root, 1);
    const request = HttpServerRequest.fromWeb(new Request('http://127.0.0.1:1/')).modify({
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

  it.effect('closes its socket when its scope closes', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const client = yield* HttpClient.HttpClient;
      const base = yield* Effect.scoped(
        Effect.gen(function* () {
          const base = yield* startReportServer(runs, 0);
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
      const failure = yield* startReportServer(runs, taken).pipe(Effect.scoped, Effect.flip);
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

  /** Runs `body` with a ReportServer for `projectRoot` that lives as long as `body` does. */
  const withReportServer = <A, E, R>(
    projectRoot: string,
    body: (server: ReportServer['Service']) => Effect.Effect<A, E, R>,
    env: Record<string, string> = {},
  ) =>
    ReportServer.use(body).pipe(
      Effect.provide(
        ReportServer.layer(projectRoot).pipe(
          Layer.provide(NodeServices.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        ),
      ),
    );

  it.effect('ReportServer starts on first need and serves the URL it gives', () =>
    Effect.gen(function* () {
      const { projectRoot, run } = yield* project;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      yield* withReportServer(projectRoot, (server) =>
        Effect.gen(function* () {
          const url = yield* server.urlOf(path.join(run, 'report.html'));
          expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/job-1\/report\.html$/);
          expect(yield* server.urlOf(path.join(run, 'report.html'))).toBe(url);
          expect((yield* client.get(url!)).status).toBe(200);
          expect(yield* server.urlOf(path.join(projectRoot, 'elsewhere.html'))).toBeUndefined();
        }),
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
          {
            concurrency: 'unbounded',
          },
        ),
      );
      // Two servers would be on two free ports.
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
        { SCREW_BUGS_SERVE: '0' },
      );
      expect(url).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
