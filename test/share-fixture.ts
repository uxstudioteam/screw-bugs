import { NodeHttpServer } from '@effect/platform-node';
import { expect } from '@effect/vitest';
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect';
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
  HttpServerRequest,
  HttpServerResponse,
} from 'effect/http';
import { TestClock } from 'effect/testing';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { listen } from '../src/cli/report-server.js';
import { SHARE_PATHS, ShareSource } from '../src/cli/share.js';
import {
  type CaseLedger,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
} from '../src/schema/index.js';
import { tempRoot } from './fakes.js';

// What the tests of sharing a run share: a run, a fake screw-bugs Cloud, a report server that
// shares to it, and the steps a person's browser takes.

export const job: JobRecord = {
  jobId: '20261030-100000-aaaaaaaa' as never,
  createdAt: '2026-10-30T10:00:00.000Z',
  spec: {
    version: 1,
    url: 'https://a.dev/?invite_token=s3cr3t&lang=en',
    cases: [
      {
        id: 'login',
        title: 'Login works',
        steps: [
          { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
          { action: 'fill', target: { label: 'Password' }, value: 'hunter2' },
          { action: 'fill', target: { css: 'input[name="otp"]' }, value: '123456' },
          { action: 'click', target: { role: 'button', name: 'Sign in' } },
          { action: 'goto', url: 'https://user:pw@a.dev/reset?code=abc#access_token=xyz' },
        ],
      },
    ],
  },
};

export const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  sessions: [{ number: 1, startedAt: job.createdAt, video: 'video/session-1.webm' }],
  cases: [
    {
      id: 'login',
      title: 'Login works',
      status: 'failed',
      step: 4,
      reason: 'Step 4 (click): HTTP 500 at https://a.dev/api/login?session=s1&x=1.',
      evidence: ['evidence/01/01-step4-failed.png', '../outside.png', 'evidence/01/notes.json'],
      session: 1,
      startMs: 10,
      endMs: 7_000,
      steps: [{ index: 0, startMs: 10, endMs: 400 }],
      shots: [
        {
          id: '01-01',
          path: 'evidence/01/01-step4-failed.png',
          name: 'step4-failed',
          kind: 'failure',
          step: 4,
          fullPage: false,
          width: 1280,
          height: 800,
        },
      ],
    },
  ],
};

export const bundle: ReportBundle = reportBundleOf(job, ledger, {}, '0.1.0');

export const TICKET = 'T'.repeat(43);
export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const VIDEO = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);

export interface Received {
  readonly method: string;
  readonly path: string;
  readonly auth: string | undefined;
  readonly body: unknown;
  readonly size: number;
  readonly type?: string | undefined;
  readonly bytes?: Uint8Array;
}

/**
 * A fake screw-bugs Cloud on a free port, speaking the upload protocol; `mode` makes it refuse the
 * share, ask for files somewhere else, or not answer its start until `release` (`stall`: then with
 * an error; `hold`: then as usual). Everything it got,
 * in order.
 */
export const fakeCloud = (
  mode:
    | 'ok'
    | 'refuse'
    | 'elsewhere'
    | 'stall'
    | 'hold'
    | 'old'
    | 'expire'
    | 'slow-claim'
    | 'hold-claim'
    | 'unknown-ticket'
    | 'used-ticket' = 'ok',
  options: { readonly putMillis?: number; readonly interval?: number } = {},
) =>
  Effect.gen(function* () {
    const server = yield* NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.1' });
    const origin = `http://127.0.0.1:${'port' in server.address ? server.address.port : 0}`;
    const received: Array<Received> = [];
    const stalled = yield* Deferred.make<void>();
    // How many files were going up at once, now and at most.
    const puts = { now: 0, most: 0 };
    // The pairing hand-off: the challenge it was asked with, every claim's secret, and whether
    // the person approved it on Cloud yet.
    const pairing = { challenge: '', claims: [] as Array<string>, approved: false, held: 0 };
    const REQUEST = 'R'.repeat(43);
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = new URL(request.url, origin).pathname;
        const auth = request.headers['authorization'];
        if (path === '/api/share-requests') {
          if (mode === 'old') return HttpServerResponse.text('Not found', { status: 404 });
          pairing.challenge = ((yield* request.json) as { challenge: string }).challenge;
          return HttpServerResponse.jsonUnsafe(
            {
              id: REQUEST,
              code: 'K7QM-4MDX',
              confirmUrl: `${origin}/share/new?request=${REQUEST}`,
              interval: options.interval ?? 1,
              expiresAt: '2026-11-18T00:00:00.000Z',
            },
            { status: 201 },
          );
        }
        if (path === `/api/share-requests/${REQUEST}/claim`) {
          const { secret } = (yield* request.json) as { secret: string };
          pairing.claims.push(secret);
          if (createHash('sha256').update(secret).digest('base64url') !== pairing.challenge)
            return HttpServerResponse.jsonUnsafe(
              { error: 'wrong_secret', message: 'Wrong secret.' },
              { status: 403 },
            );
          if (mode === 'expire')
            return HttpServerResponse.jsonUnsafe(
              { error: 'request_expired', message: 'This code expired.' },
              { status: 410 },
            );
          if (!pairing.approved)
            return HttpServerResponse.jsonUnsafe({ status: 'pending' }, { status: 202 });
          // The first claim that gets the ticket: its body never comes (`slow-claim`), or it waits
          // for `release` (`hold-claim`).
          const first = pairing.claims.length === pairing.held + 1 && pairing.held === 0;
          if (mode === 'slow-claim' && first) {
            pairing.held++;
            return HttpServerResponse.stream(
              Stream.concat(Stream.make(new TextEncoder().encode('{"tick')), Stream.never),
              {
                status: 200,
                contentType: 'application/json',
              },
            );
          }
          if (mode === 'hold-claim') {
            pairing.held++;
            yield* Deferred.await(stalled);
          }
          return HttpServerResponse.jsonUnsafe({ ticket: TICKET, api: origin });
        }
        if (request.method === 'PUT') {
          puts.now++;
          puts.most = Math.max(puts.most, puts.now);
          const bytes = yield* request.arrayBuffer;
          if (options.putMillis !== undefined)
            yield* TestClock.withLive(Effect.sleep(options.putMillis));
          puts.now--;
          received.push({
            method: 'PUT',
            path,
            auth,
            body: undefined,
            size: bytes.byteLength,
            type: request.headers['content-type'],
            bytes: new Uint8Array(bytes),
          });
          return HttpServerResponse.jsonUnsafe({});
        }
        if (path === '/api/shares') {
          const body = (yield* request.json) as { files: Array<{ path: string }> };
          received.push({ method: 'POST', path, auth, body, size: 0 });
          if (mode === 'stall' || mode === 'hold') yield* Deferred.await(stalled);
          if (mode === 'stall') return HttpServerResponse.text('Stopped', { status: 503 });
          if (mode === 'refuse')
            return HttpServerResponse.jsonUnsafe(
              { error: 'daily_limit', message: 'You can share 10 reports a day.' },
              { status: 429 },
            );
          // As Cloud answers a ticket it does not know (expired, or done), and one already used.
          if (mode === 'unknown-ticket')
            return HttpServerResponse.jsonUnsafe(
              {
                error: 'unauthorized',
                message: 'This upload ticket has expired. Click Share in the report again.',
              },
              { status: 401 },
            );
          if (mode === 'used-ticket')
            return HttpServerResponse.jsonUnsafe(
              { error: 'ticket_used', message: 'This upload ticket was already used for a share.' },
              { status: 409 },
            );
          const files = mode === 'elsewhere' ? 'http://elsewhere.invalid' : origin;
          return HttpServerResponse.jsonUnsafe(
            {
              slug: 'abc',
              uploads: body.files.map((f) => ({
                path: f.path,
                url: `${files}/api/shares/abc/files/${f.path}`,
              })),
              completeUrl: `${origin}/api/shares/abc/complete`,
              expiresAt: '2026-11-18T00:00:00.000Z',
            },
            { status: 201 },
          );
        }
        received.push({ method: request.method, path, auth, body: undefined, size: 0 });
        return HttpServerResponse.jsonUnsafe({
          slug: 'abc',
          url: 'https://reports.screwbugs.dev/abc/',
          resultUrl: `${origin}/shares/abc`,
          expiresAt: '2026-11-18T00:00:00.000Z',
        });
      }).pipe(Effect.orDie),
    );
    return { origin, received, pairing, puts, release: Deferred.succeed(stalled, undefined) };
  });

/**
 * A runs folder with the run's files, served with sharing on, to the Cloud at `cloud`. `video`
 * makes the run's video something other than a plain file (by default, a file).
 */
export const sharing = (
  cloud: string,
  run: ReportBundle = bundle,
  video: (place: {
    readonly file: string;
    readonly runs: string;
    readonly dir: string;
  }) => Effect.Effect<void, unknown, FileSystem.FileSystem> = ({ file }) =>
    FileSystem.FileSystem.use((fs) => fs.writeFile(file, VIDEO)),
  env: Record<string, string> = {},
  extra: Readonly<Record<string, Uint8Array>> = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runs = yield* tempRoot;
    const dir = path.join(runs, job.jobId);
    yield* fs.makeDirectory(path.join(dir, 'evidence', '01'), { recursive: true });
    yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
    yield* fs.writeFile(path.join(dir, 'evidence', '01', '01-step4-failed.png'), PNG);
    yield* video({ file: path.join(dir, 'video', 'session-1.webm'), runs, dir });
    for (const [file, bytes] of Object.entries(extra)) {
      yield* fs.makeDirectory(path.dirname(path.join(dir, file)), { recursive: true });
      yield* fs.writeFile(path.join(dir, file), bytes);
    }
    const base = yield* listen(runs, 0).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(ShareSource, {
            bundle: (id) =>
              id === job.jobId ? Effect.succeed(run) : Effect.fail(new Error('no such run')),
          }),
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { SCREW_BUGS_CLOUD_URL: cloud, ...env } }),
          ),
        ),
      ),
    );
    const client = yield* HttpClient.HttpClient;
    const get = (url: string, headers: Record<string, string> = {}) =>
      client.execute(
        HttpClientRequest.get(url.startsWith('http') ? url : `${base}${url}`, { headers }),
      );
    const post = (url: string, headers: Record<string, string> = {}) =>
      client.execute(HttpClientRequest.post(`${base}${url}`, { headers }));
    /** Posts `body` as a page of this server does (its `Origin`, unless `headers` say else). */
    const postBytes = (url: string, body: Uint8Array, headers: Record<string, string> = {}) =>
      client.execute(
        HttpClientRequest.post(`${base}${url}`, { headers: { origin: base, ...headers } }).pipe(
          HttpClientRequest.bodyUint8Array(body, headers['content-type'] ?? 'image/webp'),
        ),
      );
    /**
     * Clicks Share as a browser does on an `http:` tailnet address (no `Sec-Fetch-Site`): the
     * page that asks first, then its form's post, with this server's `Origin`.
     */
    const startAway = () =>
      Effect.gen(function* () {
        const start = `${SHARE_PATHS.start}?run=${job.jobId}`;
        const asked = yield* get(start);
        expect(asked.status).toBe(200);
        expect(yield* asked.text).toContain(`<form method="post" action="${start}">`);
        return yield* post(start, { origin: base });
      });
    return { base, get, post, postBytes, startAway };
  });

export const location = (response: HttpClientResponse.HttpClientResponse) =>
  response.headers['location'] ?? '';

/** Clicks Share and comes back from Cloud with a ticket; where the browser is sent next. */
export const confirm = (
  get: (
    url: string,
    headers?: Record<string, string>,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>,
  base: string,
  cloud: string,
) =>
  Effect.gen(function* () {
    const started = yield* get(`${SHARE_PATHS.start}?run=${job.jobId}`, {
      'sec-fetch-site': 'same-origin',
    });
    expect(started.status).toBe(303);
    const next = new URL(location(started));
    expect(next.origin + next.pathname).toBe(`${cloud}/share/new`);
    expect(next.searchParams.get('callback')).toBe(`${base}${SHARE_PATHS.callback}`);
    const state = next.searchParams.get('state')!;
    expect(state).toMatch(/^[0-9a-f]{64}$/);
    const query = new URLSearchParams({ state, ticket: TICKET, api: cloud });
    return { state, back: yield* get(`${SHARE_PATHS.callback}?${query}`) };
  });

/** Follows the progress page until it stops reloading. */
export const settle = (
  get: (url: string) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>,
  url: string,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < 200; i++) {
      const page = yield* get(url);
      const text = yield* page.text;
      if (!text.includes('http-equiv="refresh"')) return { page, text };
      yield* TestClock.withLive(Effect.sleep('10 millis'));
    }
    throw new Error('The share never settled');
  });

/**
 * The report server's env for an address of this machine that is not a loopback name, as a
 * tailnet address would be: 127.0.0.2 on Linux; undefined (the test is skipped) where it is not.
 */
export const awayFromThisMachine = NodeHttpServer.make(createServer, {
  port: 0,
  host: '127.0.0.2',
}).pipe(
  Effect.scoped,
  Effect.option,
  Effect.map((free) => (Option.isSome(free) ? { SCREW_BUGS_REPORT_HOST: '127.0.0.2' } : undefined)),
);

/** Lets a claim go out: time passes on the test clock, and a little on the real one. */
export const tick = Effect.gen(function* () {
  yield* TestClock.adjust('1 second');
  yield* TestClock.withLive(Effect.sleep('10 millis'));
});

/** Follows the pairing page, claims and all, until it stops reloading. */
export const settleClaims = (
  get: (url: string) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>,
  url: string,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < 200; i++) {
      const page = yield* get(url);
      if (page.status !== 200) return page;
      const text = yield* page.text;
      if (!text.includes('http-equiv="refresh"')) return page;
      yield* tick;
    }
    throw new Error('The share never settled');
  });

/** The first bytes of a PNG of `width` × `height`, padded to `length` bytes. */
export const fakePng = (width: number, height: number, length: number) => {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
  bytes.set(new TextEncoder().encode('IHDR'), 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};

/** A RIFF `WEBP` file of `chunks` (kind and data), each padded to an even length. */
export const riffWebp = (chunks: ReadonlyArray<readonly [string, Uint8Array]>) => {
  const parts: Array<number> = [];
  const text = (value: string) => parts.push(...new TextEncoder().encode(value));
  const u32 = (value: number) =>
    parts.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff);
  for (const [kind, data] of chunks) {
    text(kind);
    u32(data.length);
    parts.push(...data);
    if (data.length % 2 === 1) parts.push(0);
  }
  const body = parts.splice(0);
  text('RIFF');
  u32(body.length + 4);
  text('WEBP');
  return Uint8Array.from([...parts, ...body]);
};

/** The data of a VP8L (lossless) image chunk of `width` × `height`, `length` bytes long. */
export const vp8l = (width: number, height: number, length = 12) => {
  const data = new Uint8Array(length);
  data[0] = 0x2f;
  new DataView(data.buffer).setUint32(1, (width - 1) | ((height - 1) << 14), true);
  return data;
};

/** The data of a VP8 (lossy) key frame chunk of `width` × `height`, `length` bytes long. */
export const vp8 = (width: number, height: number, length = 16) => {
  const data = new Uint8Array(length);
  data.set([0x9d, 0x01, 0x2a], 3);
  new DataView(data.buffer).setUint16(6, width, true);
  new DataView(data.buffer).setUint16(8, height, true);
  return data;
};

/** The data of a VP8X (extended) header chunk with a canvas of `width` × `height`. */
export const vp8x = (width: number, height: number, flags = 0) =>
  Uint8Array.from([
    flags,
    0,
    0,
    0,
    (width - 1) & 0xff,
    ((width - 1) >> 8) & 0xff,
    (width - 1) >> 16,
    (height - 1) & 0xff,
    ((height - 1) >> 8) & 0xff,
    (height - 1) >> 16,
  ]);

/** A whole WebP of `width` × `height` of the given kind, `length` (even) bytes long in all. */
export const fakeWebp = (
  width: number,
  height: number,
  length = 40,
  kind: 'VP8 ' | 'VP8L' | 'VP8X' = 'VP8L',
) => {
  if (kind === 'VP8X')
    return riffWebp([
      ['VP8X', vp8x(width, height)],
      ['VP8L', vp8l(width, height, length - 12 - 18 - 8)],
    ]);
  const data = length - 12 - 8;
  return riffWebp([[kind, kind === 'VP8L' ? vp8l(width, height, data) : vp8(width, height, data)]]);
};

/** A run whose case took `count` screenshots, `evidence/01/0<n>-shot.png`. */
export const withShots = (count: number): ReportBundle => {
  const paths = Array.from({ length: count }, (_, i) => `evidence/01/0${i + 1}-shot.png`);
  return reportBundleOf(
    job,
    {
      ...ledger,
      cases: [
        {
          ...ledger.cases[0]!,
          evidence: paths,
          evidenceNames: Object.fromEntries(paths.map((p) => [p, 'shot'])),
          shots: paths.map((p, i) => ({
            id: `01-0${i + 1}`,
            path: p,
            name: 'shot',
            kind: 'named' as const,
            step: 1,
            fullPage: false,
            width: 4,
            height: 3,
          })),
        },
      ],
    },
    {},
    '0.1.0',
  );
};

/** Follows the progress page until it stops reloading, moving the test clock on as it goes. */
export const settleTicking = (
  get: (url: string) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>,
  url: string,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < 200; i++) {
      const page = yield* get(url);
      const text = yield* page.text;
      if (!text.includes('http-equiv="refresh"')) return { page, text };
      yield* TestClock.adjust('1 second');
      yield* TestClock.withLive(Effect.sleep('10 millis'));
    }
    throw new Error('The share never settled');
  });

/** Asks the share's status, as the progress page does, until it prepares; what it offers. */
export const offered = (
  get: (url: string) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>,
  state: string,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < 200; i++) {
      const answer = yield* get(`${SHARE_PATHS.status}?state=${state}`);
      const status = (yield* answer.json) as {
        phase: string;
        files?: Array<{ path: string; size: number }>;
      };
      if (status.phase === 'preparing') return status.files!;
      yield* TestClock.withLive(Effect.sleep('10 millis'));
    }
    throw new Error('The share never prepared');
  });

export const own = { 'sec-fetch-site': 'same-origin', 'content-type': 'image/webp' };
