import { NodeHttpClient, NodeHttpServer, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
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
import {
  HIDDEN,
  scrubBundle,
  scrubText,
  scrubUrl,
  shareable,
  shareFiles,
  typesSecret,
} from '../src/core/index.js';
import { listen } from '../src/cli/report-server.js';
import {
  challengeOf,
  CLOUD_ANSWER_TIMEOUT,
  onThisMachine,
  originOf,
  SHARE_PATHS,
  SHARES_KEPT,
  ShareSource,
} from '../src/cli/share.js';
import {
  cspHash,
  renderHtmlReport,
  renderWalkthrough,
  SHARE_PAGE_SCRIPT,
} from '../src/report/index.js';
import {
  type CaseLedger,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
} from '../src/schema/index.js';
import { tempRoot } from './fakes.js';

const job: JobRecord = {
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

const ledger: CaseLedger = {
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

const bundle: ReportBundle = reportBundleOf(job, ledger, {}, '0.1.0');

describe('what a share holds', () => {
  it('hides credentials and secret-looking parameters in URLs, and leaves others byte for byte', () => {
    expect(scrubUrl('https://a.dev/x?lang=en&page=2')).toBe('https://a.dev/x?lang=en&page=2');
    expect(scrubUrl('https://A.dev/x')).toBe('https://A.dev/x');
    expect(scrubUrl('https://user:pw@a.dev/')).toBe('https://a.dev/');
    expect(scrubUrl('https://a.dev/?token=1&lang=en&api_key=2')).toBe(
      `https://a.dev/?token=${HIDDEN}&lang=en&api_key=${HIDDEN}`,
    );
    expect(scrubUrl('https://a.dev/cb#access_token=t&state=s&scope=read')).toBe(
      `https://a.dev/cb#access_token=${HIDDEN}&state=${HIDDEN}&scope=read`,
    );
    expect(scrubUrl('not a url')).toBe('not a url');
    // A secret holding characters that end a URL in prose is hidden whole.
    expect(scrubText('https://example.test/?token=abc)def')).toBe(
      `https://example.test/?token=${HIDDEN}`,
    );
    expect(scrubText('See https://example.test/?token=abc)def]ghi" now.')).toBe(
      `See https://example.test/?token=${HIDDEN} now.`,
    );
    expect(scrubText('https://us)er:p]w@a.dev/x')).toBe('https://a.dev/x');
    // Ending in such characters, or made of them: hidden whole, with the punctuation after it.
    expect(scrubText('See https://example.test/?token=abc)]}! now')).toBe(
      `See https://example.test/?token=${HIDDEN} now`,
    );
    expect(scrubText('See https://example.test/?token=)]}. now')).toBe(
      `See https://example.test/?token=${HIDDEN} now`,
    );
    // With nothing to hide, the sentence keeps its punctuation.
    expect(scrubText('See (https://a.dev/x?lang=en).')).toBe('See (https://a.dev/x?lang=en).');
    expect(scrubText('Open <https://a.dev/?key=k1>, "https://a.dev/?key=k2".')).toBe(
      `Open <https://a.dev/?key=${HIDDEN} "https://a.dev/?key=${HIDDEN}`,
    );
    // Punctuation after a URL that ends with a secret may be the secret's: it goes with it.
    expect(scrubText('Failed at https://a.dev/?sig=abc, then (https://b.dev/?code=1).')).toBe(
      `Failed at https://a.dev/?sig=${HIDDEN} then (https://b.dev/?code=${HIDDEN}`,
    );
    // After one that ends otherwise, it stays.
    expect(scrubText('HTTP 500 at https://a.dev/?session=s1&x=1. Then https://u:p@a.dev/.')).toBe(
      `HTTP 500 at https://a.dev/?session=${HIDDEN}&x=1. Then https://a.dev/.`,
    );
  });

  it('hides what was typed into fields that take secrets, and nothing else', () => {
    const steps = scrubBundle(bundle).spec.cases![0]!.steps;
    expect(steps.map((s) => (s.action === 'fill' ? s.value : undefined))).toEqual([
      'a@b.co',
      HIDDEN,
      HIDDEN,
      undefined,
      undefined,
    ]);
    expect(job.spec.cases![0]!.steps.map(typesSecret)).toEqual([false, true, true, false, false]);
  });

  it('scrubs URLs wherever they are in the bundle, and keeps everything else', () => {
    const scrubbed = scrubBundle(bundle);
    expect(scrubbed.spec.url).toBe(`https://a.dev/?invite_token=${HIDDEN}&lang=en`);
    const goto = scrubbed.spec.cases![0]!.steps[4]!;
    expect(goto.action === 'goto' && goto.url).toBe(
      `https://a.dev/reset?code=${HIDDEN}#access_token=${HIDDEN}`,
    );
    expect(scrubbed.ledger.cases[0]!.reason).toBe(
      `Step 4 (click): HTTP 500 at https://a.dev/api/login?session=${HIDDEN}&x=1.`,
    );
    expect({ ...scrubbed, spec: bundle.spec, ledger: bundle.ledger }).toEqual(bundle);
    // The bundle given is left as it was.
    expect(bundle.spec.url).toBe('https://a.dev/?invite_token=s3cr3t&lang=en');
  });

  it('holds only the screenshots and videos the bundle links to, under the run', () => {
    expect(shareFiles(bundle)).toEqual(['evidence/01/01-step4-failed.png', 'video/session-1.webm']);
    expect(shareable('annotated/01-01-abc.png')).toBe(true);
    expect(shareable('evidence/../x.png')).toBe(false);
    expect(shareable('evidence/.x.png')).toBe(false);
    expect(shareable('report.html')).toBe(false);
    expect(shareable('evidence/01/a.json')).toBe(false);
  });

  it('takes Cloud only over https, or http on this machine', () => {
    expect(originOf('https://screwbugs.dev/')).toBe('https://screwbugs.dev');
    expect(originOf('http://localhost:3000')).toBe('http://localhost:3000');
    expect(originOf('http://screwbugs.dev')).toBeUndefined();
    expect(originOf('https://u:p@screwbugs.dev')).toBeUndefined();
    expect(originOf('nope')).toBeUndefined();
  });
});

describe('the Share button', () => {
  it('links both pages to the report server, hidden until the page finds it was served there', () => {
    const href = `${SHARE_PATHS.start}?run=${job.jobId}`;
    for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
      expect(page).toMatch(
        new RegExp(`<a\\s+class="share-btn"\\s+href="${href.replace(/[?.]/g, '\\$&')}"`),
      );
      expect(page).toMatch(/class="share-btn"[^>]*\shidden/);
    }
  });
});

const TICKET = 'T'.repeat(43);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VIDEO = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);

interface Received {
  readonly method: string;
  readonly path: string;
  readonly auth: string | undefined;
  readonly body: unknown;
  readonly size: number;
}

/**
 * A fake screw-bugs Cloud on a free port, speaking the upload protocol; `mode` makes it refuse the
 * share, ask for files somewhere else, or not answer its start until `release` (`stall`: then with
 * an error; `hold`: then as usual). Everything it got,
 * in order.
 */
const fakeCloud = (
  mode:
    | 'ok'
    | 'refuse'
    | 'elsewhere'
    | 'stall'
    | 'hold'
    | 'old'
    | 'expire'
    | 'slow-claim'
    | 'hold-claim' = 'ok',
) =>
  Effect.gen(function* () {
    const server = yield* NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.1' });
    const origin = `http://127.0.0.1:${'port' in server.address ? server.address.port : 0}`;
    const received: Array<Received> = [];
    const stalled = yield* Deferred.make<void>();
    // The pairing hand-off: the challenge it was asked with, every claim's secret, and whether
    // the person typed the code yet.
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
              interval: 1,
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
          const bytes = yield* request.arrayBuffer;
          received.push({ method: 'PUT', path, auth, body: undefined, size: bytes.byteLength });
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
    return { origin, received, pairing, release: Deferred.succeed(stalled, undefined) };
  });

/**
 * A runs folder with the run's files, served with sharing on, to the Cloud at `cloud`. `video`
 * makes the run's video something other than a plain file (by default, a file).
 */
const sharing = (
  cloud: string,
  run: ReportBundle = bundle,
  video: (place: {
    readonly file: string;
    readonly runs: string;
    readonly dir: string;
  }) => Effect.Effect<void, unknown, FileSystem.FileSystem> = ({ file }) =>
    FileSystem.FileSystem.use((fs) => fs.writeFile(file, VIDEO)),
  env: Record<string, string> = {},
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
    return { base, get, post, startAway };
  });

const location = (response: HttpClientResponse.HttpClientResponse) =>
  response.headers['location'] ?? '';

/** Clicks Share and comes back from Cloud with a ticket; where the browser is sent next. */
const confirm = (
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
const settle = (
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
const awayFromThisMachine = NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.2' }).pipe(
  Effect.scoped,
  Effect.option,
  Effect.map((free) => (Option.isSome(free) ? { SCREW_BUGS_REPORT_HOST: '127.0.0.2' } : undefined)),
);

/** Lets a claim go out: time passes on the test clock, and a little on the real one. */
const tick = Effect.gen(function* () {
  yield* TestClock.adjust('1 second');
  yield* TestClock.withLive(Effect.sleep('10 millis'));
});

/** Follows the pairing page, claims and all, until it stops reloading. */
const settleClaims = (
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

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))('sharing a run', (it) => {
  it.effect(
    'uploads the scrubbed bundle and its files with the ticket, then goes to the share',
    () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { base, get } = yield* sharing(cloud.origin);
        const { back } = yield* confirm(get, base, cloud.origin);
        expect(back.status).toBe(303);
        const progress = location(back);
        expect(progress).toMatch(new RegExp(`^${SHARE_PATHS.progress}\\?state=[0-9a-f]{64}$`));
        const { page } = yield* settle(get, progress);
        expect(page.status).toBe(303);
        expect(location(page)).toBe(`${cloud.origin}/shares/abc`);

        expect(cloud.received.map((r) => `${r.method} ${r.path} ${r.size}`)).toEqual([
          'POST /api/shares 0',
          'PUT /api/shares/abc/files/evidence/01/01-step4-failed.png 8',
          'PUT /api/shares/abc/files/video/session-1.webm 1000',
          'POST /api/shares/abc/complete 0',
        ]);
        expect(cloud.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);
        const sent = cloud.received[0]!.body as {
          generator: unknown;
          bundle: ReportBundle;
          files: unknown;
        };
        expect(sent.generator).toEqual({ name: 'screw-bugs', version: '0.1.0' });
        expect(sent.bundle).toEqual(JSON.parse(JSON.stringify(scrubBundle(bundle))));
        expect(JSON.stringify(sent.bundle)).not.toMatch(/hunter2|123456|s3cr3t/);
        expect(sent.files).toEqual([
          { path: 'evidence/01/01-step4-failed.png', size: 8 },
          { path: 'video/session-1.webm', size: 1000 },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect('takes a ticket once, only for a share it started, and only from its own Cloud', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const { base, get } = yield* sharing(cloud.origin);
      const { state, back } = yield* confirm(get, base, cloud.origin);
      yield* settle(get, location(back));
      // Used already.
      const again = new URLSearchParams({ state, ticket: TICKET, api: cloud.origin });
      expect((yield* get(`${SHARE_PATHS.callback}?${again}`)).status).toBe(410);
      // Never started here.
      const made = new URLSearchParams({
        state: 'a'.repeat(64),
        ticket: TICKET,
        api: cloud.origin,
      });
      expect((yield* get(`${SHARE_PATHS.callback}?${made}`)).status).toBe(410);
      // A ticket from another Cloud.
      const started = yield* get(`${SHARE_PATHS.start}?run=${job.jobId}`, {
        'sec-fetch-site': 'same-origin',
      });
      const other = new URLSearchParams({
        state: new URL(location(started)).searchParams.get('state')!,
        ticket: TICKET,
        api: 'https://elsewhere.invalid',
      });
      expect((yield* get(`${SHARE_PATHS.callback}?${other}`)).status).toBe(400);
      // A broken ticket.
      expect(
        (yield* get(`${SHARE_PATHS.callback}?state=${'a'.repeat(64)}&ticket=x&api=y`)).status,
      ).toBe(400);
      expect(cloud.received).toHaveLength(4);
    }).pipe(Effect.scoped),
  );

  it.effect('starts only from a click in a page of its own, for a run that has ended', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const { get } = yield* sharing(cloud.origin);
      const start = `${SHARE_PATHS.start}?run=${job.jobId}`;
      expect((yield* get(start, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
      expect((yield* get(start, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
      expect((yield* get(`${SHARE_PATHS.start}?run=20261030-100000-bbbbbbbb`)).status).toBe(404);
      expect((yield* get(`${SHARE_PATHS.start}?run=../x`)).status).toBe(404);
      const running = yield* sharing(cloud.origin, {
        ...bundle,
        ledger: { ...ledger, state: 'running' },
      });
      expect((yield* running.get(start)).status).toBe(409);
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("says Cloud's own sentence when it refuses the share", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('refuse');
      const { base, get } = yield* sharing(cloud.origin);
      const { back } = yield* confirm(get, base, cloud.origin);
      const { page, text } = yield* settle(get, location(back));
      expect(page.status).toBe(502);
      expect(text).toContain('You can share 10 reports a day.');
      expect(text).toContain(`href="/${job.jobId}/report.html"`);
    }).pipe(Effect.scoped),
  );

  it.effect('sends no file anywhere but its own Cloud', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('elsewhere');
      const { base, get } = yield* sharing(cloud.origin);
      const { back } = yield* confirm(get, base, cloud.origin);
      const { page, text } = yield* settle(get, location(back));
      expect(page.status).toBe(502);
      expect(text).toContain('asked for an upload somewhere else');
      expect(cloud.received.map((r) => r.method)).toEqual(['POST']);
    }).pipe(Effect.scoped),
  );

  it.effect(
    'never uploads a file a symlink brings in from outside the run, or that Cloud would not take',
    () =>
      Effect.gen(function* () {
        const cases = [
          // A file of the user's, outside the runs folder.
          ({ file, runs }: { file: string; runs: string; dir: string }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const secret = `${runs}-private.webm`;
              yield* fs.writeFileString(secret, 'private');
              yield* fs.symlink(secret, file);
            }),
          // A file inside the run that Cloud does not take (JSON), under a name it does.
          ({ file, dir }: { file: string; runs: string; dir: string }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              yield* fs.writeFileString(`${dir}/ledger.json`, '{"private":true}');
              yield* fs.symlink(`${dir}/ledger.json`, file);
            }),
          // The video's folder, a link to a folder outside the run.
          ({ runs, dir }: { file: string; runs: string; dir: string }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const elsewhere = `${runs}-elsewhere`;
              yield* fs.makeDirectory(elsewhere);
              yield* fs.writeFileString(`${elsewhere}/session-1.webm`, 'private');
              yield* fs.remove(`${dir}/video`, { recursive: true });
              yield* fs.symlink(elsewhere, `${dir}/video`);
            }),
        ];
        for (const plant of cases) {
          const cloud = yield* fakeCloud();
          const { base, get } = yield* sharing(cloud.origin, bundle, plant);
          const { back } = yield* confirm(get, base, cloud.origin);
          expect(location((yield* settle(get, location(back))).page)).toBe(
            `${cloud.origin}/shares/abc`,
          );
          expect((cloud.received[0]!.body as { files: unknown }).files).toEqual([
            { path: 'evidence/01/01-step4-failed.png', size: 8 },
          ]);
          expect(cloud.received.filter((r) => r.method === 'PUT').map((r) => r.path)).toEqual([
            '/api/shares/abc/files/evidence/01/01-step4-failed.png',
          ]);
        }
      }).pipe(Effect.scoped),
  );

  it.effect('uploads nothing a file was swapped for after it was checked', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cloud = yield* fakeCloud('hold');
      let place = { file: '', runs: '' };
      const { base, get } = yield* sharing(cloud.origin, bundle, ({ file, runs }) => {
        place = { file, runs };
        return fs.writeFile(file, VIDEO);
      });
      const { back } = yield* confirm(get, base, cloud.origin);
      // Checked and declared; now, while Cloud thinks, the video turns into a link elsewhere.
      while (cloud.received.length === 0) yield* TestClock.withLive(Effect.sleep('10 millis'));
      const secret = `${place.runs}-private.webm`;
      yield* fs.writeFile(
        secret,
        VIDEO.map(() => 7),
      );
      yield* fs.remove(place.file);
      yield* fs.symlink(secret, place.file);
      yield* cloud.release;
      const { page, text } = yield* settle(get, location(back));
      expect(page.status).toBe(502);
      expect(text).toContain('video/session-1.webm changed while it was being shared');
      expect(cloud.received.filter((r) => r.method === 'PUT').map((r) => r.path)).toEqual([
        '/api/shares/abc/files/evidence/01/01-step4-failed.png',
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect('gives up on a Cloud that stops answering, and uploads one share at a time', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('stall');
      const { base, get } = yield* sharing(cloud.origin);
      const { back } = yield* confirm(get, base, cloud.origin);
      const progress = location(back);
      // Wait until the upload has asked Cloud to start.
      while (cloud.received.length === 0) yield* TestClock.withLive(Effect.sleep('10 millis'));
      // A second share waits for the first; its ticket stays good until then.
      const second = yield* confirm(get, base, cloud.origin);
      expect(second.back.status).toBe(409);
      expect(yield* (yield* get(progress)).text).toContain('http-equiv="refresh"');
      yield* TestClock.adjust(CLOUD_ANSWER_TIMEOUT);
      const { page, text } = yield* settle(get, progress);
      expect(page.status).toBe(502);
      expect(text).toContain('stopped answering');
      // Now the second one can go ahead.
      const again = new URLSearchParams({ state: second.state, ticket: TICKET, api: cloud.origin });
      expect((yield* get(`${SHARE_PATHS.callback}?${again}`)).status).toBe(303);
      // Let the fake Cloud's held requests end, so its server can close.
      yield* cloud.release;
    }).pipe(Effect.scoped),
  );

  it.effect(
    'from another device, shows a pairing code, claims the ticket with its secret, and uploads',
    () =>
      Effect.gen(function* () {
        const away = yield* awayFromThisMachine;
        if (away === undefined) return;
        const cloud = yield* fakeCloud();
        const { base, get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
        expect(onThisMachine(base)).toBe(false);
        const started = yield* startAway();
        expect(started.status).toBe(303);
        const progress = location(started);
        expect(progress).toMatch(new RegExp(`^${SHARE_PATHS.progress}\\?state=[0-9a-f]{64}$`));
        const codePage = yield* get(progress);
        const waiting = yield* codePage.text;
        expect(waiting).toMatch(/<output[^>]*>K7QM-4MDX<\/output>/);
        expect(waiting).toMatch(/<button[^>]*id="copy"[^>]*data-code="K7QM-4MDX"/);
        expect(waiting).toMatch(
          new RegExp(
            `href="${cloud.origin}/share/new\\?request=${'R'.repeat(43)}"\\s+target="_blank"`,
          ),
        );
        expect(waiting).toMatch(/<body[^>]*\sdata-phase="pairing"/);
        expect(waiting).toContain('http-equiv="refresh"');
        // Its one script, allowed by its hash; never in a frame.
        const csp = codePage.headers['content-security-policy'] ?? '';
        expect(csp).toContain(`script-src ${cspHash(SHARE_PAGE_SCRIPT)};`);
        expect(csp).toContain("frame-ancestors 'none'");
        // Claims while the code is not typed yet, with the secret behind its challenge.
        while (cloud.pairing.claims.length < 2) yield* tick;
        expect(cloud.pairing.claims[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(challengeOf(cloud.pairing.claims[0]!)).toBe(cloud.pairing.challenge);
        expect(cloud.received).toEqual([]);
        cloud.pairing.approved = true;
        // The script moves on once the body's own phase is no longer the code's.
        while (cloud.received.length === 0) yield* tick;
        expect(yield* (yield* get(progress)).text).not.toMatch(/<body[^>]*\sdata-phase=/);
        const page = yield* settleClaims(get, progress);
        expect(page.status).toBe(303);
        expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
        expect(cloud.received.map((r) => `${r.method} ${r.path}`)).toEqual([
          'POST /api/shares',
          'PUT /api/shares/abc/files/evidence/01/01-step4-failed.png',
          'PUT /api/shares/abc/files/video/session-1.webm',
          'POST /api/shares/abc/complete',
        ]);
        expect(cloud.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    'without Sec-Fetch-Site, asks first, and starts only from a post with its own Origin',
    () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { base, get, post } = yield* sharing(cloud.origin);
        const start = `${SHARE_PATHS.start}?run=${job.jobId}`;
        // A link from anywhere (a browser that says nothing about where it came from).
        const asked = yield* get(start);
        expect(asked.status).toBe(200);
        expect(yield* asked.text).toContain('Share this run on Screw Bugs Cloud?');
        const csp = asked.headers['content-security-policy'] ?? '';
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain(`form-action 'self' ${cloud.origin}`);
        expect(asked.headers['referrer-policy']).toBe('same-origin');
        expect(asked.headers['x-frame-options']).toBe('DENY');
        // Another site's post, or one that hides where it came from.
        expect((yield* post(start, { origin: 'http://evil.test' })).status).toBe(403);
        expect((yield* post(start, { origin: 'null' })).status).toBe(403);
        expect((yield* post(start)).status).toBe(403);
        // Only the start takes a post.
        const other = yield* post(`${SHARE_PATHS.progress}?state=${'a'.repeat(64)}`, {
          origin: base,
        });
        expect(other.status).toBe(405);
        expect((yield* post(`/${job.jobId}/report.html`, { origin: base })).status).toBe(405);
        expect(cloud.received).toEqual([]);
        // The page's own post starts it.
        const started = yield* post(start, { origin: base });
        expect(started.status).toBe(303);
        expect(new URL(location(started)).pathname).toBe('/share/new');
      }).pipe(Effect.scoped),
  );

  it.effect("from another device, says Cloud's sentence when the code expires", () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('expire');
      const { get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const started = yield* startAway();
      const page = yield* settleClaims(get, location(started));
      expect(page.status).toBe(502);
      expect(yield* page.text).toContain('This code expired.');
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect('from another device, claims again when an answer stops halfway', () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('slow-claim');
      const { get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const progress = location(yield* startAway());
      cloud.pairing.approved = true;
      while (cloud.pairing.held === 0) yield* tick;
      yield* TestClock.adjust(CLOUD_ANSWER_TIMEOUT);
      const page = yield* settleClaims(get, progress);
      expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
      expect(cloud.pairing.claims.length).toBeGreaterThan(1);
    }).pipe(Effect.scoped),
  );

  it.effect('from another device, never uploads a share it dropped while it claimed', () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('hold-claim');
      const { get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const progress = location(yield* startAway());
      cloud.pairing.approved = true;
      while (cloud.pairing.held === 0) yield* tick;
      // Newer shares push it out while Cloud holds its ticket; they themselves stay pending.
      cloud.pairing.approved = false;
      for (let i = 0; i < SHARES_KEPT; i++) yield* startAway();
      expect((yield* get(progress)).status).toBe(404);
      yield* cloud.release;
      for (let i = 0; i < 5; i++) yield* tick;
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect('from another device, says when Cloud cannot take a share that way yet', () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('old');
      const { startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const started = yield* startAway();
      expect(started.status).toBe(502);
      expect(yield* started.text).toContain('Open the report on this computer (127.0.0.1)');
    }).pipe(Effect.scoped),
  );

  it.effect('has no share routes without a share source', () =>
    Effect.gen(function* () {
      const runs = yield* tempRoot;
      const base = yield* listen(runs, 0);
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.execute(
        HttpClientRequest.get(`${base}${SHARE_PATHS.start}?run=${job.jobId}`),
      );
      expect(response.status).toBe(404);
    }).pipe(Effect.scoped),
  );
});
