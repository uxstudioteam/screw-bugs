import { NodeServices } from '@effect/platform-node';
import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { describe, expect, it, layer } from '@effect/vitest';
import {
  Clock,
  ConfigProvider,
  DateTime,
  Deferred,
  type Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Queue,
} from 'effect';
import { TestClock } from 'effect/testing';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Failure } from '../src/cli/failure.js';
import { formatDoctor, formatStatus, makeMcpServer } from '../src/cli/mcp.js';
import {
  MAX_SIGN_IN_WAIT_SECONDS,
  Operations,
  SAVE_SETTLE,
  STATUS_POLL_MS,
} from '../src/cli/operations.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { ReportServer } from '../src/cli/report-server.js';
import { type SignInOutcome, SignIns } from '../src/cli/sign-in.js';
import { UpdateCheck } from '../src/cli/update-check.js';
import {
  Browser,
  Engine,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_STALE_MS,
  PROCESS_GONE,
  Storage,
} from '../src/core/index.js';
import {
  type CaseLedger,
  type EvidencePack,
  type JobId,
  judgedLedger,
  REASON_MAX,
} from '../src/schema/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBook } from '../src/core/index.js';
import { AccountBookLocal } from '../src/store-local/index.js';
import {
  AccountBookEmpty,
  browserHangingAfterFirstPage,
  BrowserWithoutVideo,
  NotifierSilent,
  storageAt,
  storageInMemory,
  tempRoot,
} from './fakes.js';

/** What started a job, as every start_run gives it. */
const asked = { source: 'local-agent', prompt: 'Check the home page.' } as const;

const started: Array<unknown> = [];

const statusLedger: CaseLedger = {
  jobId: 'job-1' as never,
  state: 'finished',
  cases: [
    { id: 'home', title: 'Home', status: 'passed', evidence: [] },
    {
      id: 'login',
      title: 'Login',
      status: 'failed',
      reason: 'Step 2 (click link "Blog"): The page it opened returned HTTP 404.',
      evidence: [],
    },
  ],
};

const ops: Operations['Service'] = {
  doctor: Effect.succeed({
    ok: true,
    checks: [{ id: 'node', ok: true, detail: 'Node 24.0.0' }],
  }),
  init: () => Effect.succeed({ path: '/p/screw-bugs.json' }),
  startRun: (input) => {
    started.push(input.spec);
    return Effect.succeed({ jobId: 'job-1' as never, runDir: '/p/.screw-bugs/runs/job-1' });
  },
  accounts: Effect.succeed({ file: '/p/.screw-bugs/accounts.json', accounts: [] }),
  signIn: () => Effect.die('MCP never signs in by itself'),
  removeAccount: () => Effect.die('MCP never removes an account'),
  awaitRun: () => Effect.die('MCP never waits for a run'),
  stopRun: () => Effect.die('MCP never stops a run'),
  runStatus: (jobId) =>
    jobId === 'job-1'
      ? Effect.succeed({
          ledger: statusLedger,
          judged: judgedLedger(statusLedger, undefined),
          job: {
            jobId: 'job-1' as never,
            spec: {
              version: 1,
              url: 'https://a.dev',
              instructions: 'check that login works',
              summary: 'Signing in reaches the dashboard.',
            },
            createdAt: '2026-10-29T10:00:00.000Z',
          },
          runDir: '/p/.screw-bugs/runs/job-1',
          reportPath: '/p/.screw-bugs/runs/job-1/report.html',
          walkthroughPath: '/p/.screw-bugs/runs/job-1/walkthrough.html',
          livePath: undefined,
          evidence: {
            version: 1,
            jobId: 'job-1',
            state: 'finished',
            sessionNote: 'Cases ran in one session.',
            videos: [{ session: 1, path: 'video/session-1.webm', durationMs: 4000 }],
            cases: [
              {
                id: 'home',
                title: 'Home',
                status: 'passed',
                steps: [],
                timecodes: [0, 1200],
                shots: [{ id: '01-01', name: 'home', kind: 'named', step: 1, path: 'x.png' }],
              },
              {
                id: 'login',
                title: 'Login',
                status: 'failed',
                reason: 'Step 2 (click link "Blog"): The page it opened returned HTTP 404.',
                step: 2,
                steps: [
                  { index: 1, text: 'goto /', state: 'ran', startMs: 1300, endMs: 1500 },
                  {
                    index: 2,
                    text: 'click link "Blog"',
                    state: 'decided',
                    startMs: 1500,
                    endMs: 2100,
                  },
                ],
                timecodes: [1300, 1500, 2200],
                shots: [
                  { id: '02-01', name: 'step2-failed', kind: 'failure', step: 2, path: 'y.png' },
                ],
                facts: {
                  url: 'https://a.dev/blog',
                  title: 'Not found',
                  text: 'Page not found',
                  httpErrors: [{ url: 'https://a.dev/blog', status: 404 }],
                },
              },
            ],
          },
          evidencePath: '/p/.screw-bugs/runs/job-1/evidence.json',
        })
      : Effect.fail(
          new Failure({ code: ExitCode.Usage, reason: 'run_not_found', message: 'No run.' }),
        ),
  report: () => Effect.die('MCP has no report tool'),
  walkthrough: () => Effect.die('MCP has no walkthrough tool'),
  submitFindings: (jobId) =>
    Effect.succeed({
      jobId: jobId as never,
      path: `/p/.screw-bugs/runs/${jobId}/findings.json`,
      reportPath: `/p/.screw-bugs/runs/${jobId}/report.html`,
      walkthroughPath: `/p/.screw-bugs/runs/${jobId}/walkthrough.html`,
      marks: {
        '01-01': [
          { mark: 'green', target: 'button "Go"', box: { x: 1, y: 2, width: 3, height: 4 } },
          { mark: 'red', target: 'text "Gone"', problem: 'element not found on this screenshot' },
        ],
      },
      annotated: [`/p/.screw-bugs/runs/${jobId}/annotated/01-01.png`],
      judged: judgedLedger(statusLedger, undefined),
    }),
  listRuns: () => Effect.succeed([]),
  answer: () => Effect.void,
};

/** Speaks raw JSON-RPC to the server, so the test needs no MCP client package. */
const connect = (
  with_: Operations['Service'] = ops,
  reportServer?: ReportServer['Service'],
  options: {
    readonly updateCheck?: UpdateCheck['Service'];
    /** Gets the reply to `initialize`. */
    readonly onInitialize?: (response: any) => void;
    /** Gets every notification the server sends. */
    readonly onNotification?: (notification: any) => void;
    /** Exactly these environment variables, whatever the test process's (CI sets `CI`). */
    readonly env?: Record<string, string>;
  } = {},
) =>
  Effect.gen(function* () {
    const server = yield* makeMcpServer.pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))),
      Effect.provideService(Operations, with_),
      reportServer ? Effect.provideService(ReportServer, reportServer) : (self) => self,
      options.updateCheck
        ? Effect.provideService(UpdateCheck, options.updateCheck)
        : (self) => self,
    );
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    yield* Effect.promise(() => server.connect(serverSide));
    const pending = new Map<number, (message: any) => void>();
    client.onmessage = (message: any) =>
      message.id === undefined
        ? options.onNotification?.(message)
        : pending.get(message.id)?.(message);
    yield* Effect.promise(() => client.start());
    let id = 0;
    const request = (method: string, params: object = {}) =>
      Effect.callback<any>((resume) => {
        const current = ++id;
        pending.set(current, (message) => resume(Effect.succeed(message)));
        void client.send({ jsonrpc: '2.0', id: current, method, params } as JSONRPCMessage);
      });
    const initialized = yield* request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    options.onInitialize?.(initialized);
    yield* Effect.promise(() =>
      client.send({ jsonrpc: '2.0', method: 'notifications/initialized' } as JSONRPCMessage),
    );
    return request;
  });

const text = (response: any): string => response.result.content[0].text;

const platform = PackageInfo.layer.pipe(Layer.provideMerge(NodeServices.layer));

/** An update check that knows `notice` and never fetches anything. */
const updateCheckKnowing = (notice: string | undefined): UpdateCheck['Service'] => ({
  enabled: true,
  active: true,
  install: { kind: 'unknown' },
  read: Effect.succeed({}),
  checkIfDue: () => Effect.succeed({}),
  serverLoop: Effect.never,
  startCliCheck: Effect.succeed(Effect.void),
  notice: Effect.succeed(notice),
  doctorCheck: Effect.succeed({ id: 'update', ok: true, detail: 'screw-bugs 0.3.2' }),
  cliNotice: () => Effect.void,
});

/** The instructions' sentence on serving links again, for a copy whose install is unknown. */
const SERVE_AGAIN =
  'Report, walkthrough and live page links are served by screw-bugs over http; if one does not ' +
  'open, run `npx -y screw-bugs@latest status <job-id>` in the project folder, which serves the ' +
  'run again and prints its links, rather than starting a file server of your own.';

/** The line after a reply's links, on serving them again. */
const againFor = (jobId: string) =>
  `If a link doesn't open, run \`npx -y screw-bugs@latest status ${jobId}\`: it serves the run ` +
  'again and prints its links.';

layer(platform)('MCP server', (it) => {
  it.effect('says a newer version is known in its instructions, and nowhere else', () =>
    Effect.gen(function* () {
      const sentence =
        'screw-bugs 0.4.0 is available (you have 0.3.2). To update, run ' +
        '`npm i -g screw-bugs@latest` (ask the user first), then restart the MCP server.';
      let initialized: any;
      const request = yield* connect(ops, undefined, {
        updateCheck: updateCheckKnowing(sentence),
        onInitialize: (response) => (initialized = response),
      });
      expect(initialized.result.instructions).toBe(`${sentence} ${SERVE_AGAIN}`);
      const response = yield* request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', summary: 'The home page loads.', trigger: asked },
      });
      expect(text(response)).toBe(
        'Started job job-1; check it with run_status.\n/p/.screw-bugs/runs/job-1',
      );

      let plain: any;
      yield* connect(ops, undefined, {
        updateCheck: updateCheckKnowing(undefined),
        onInitialize: (response) => (plain = response),
      });
      expect(plain.result.instructions).toBe(SERVE_AGAIN);
    }),
  );

  it.effect(
    'says how to serve links again in its instructions, unless reports are not served',
    () =>
      Effect.gen(function* () {
        let served: any;
        yield* connect(ops, undefined, { onInitialize: (response) => (served = response) });
        expect(served.result.instructions).toBe(SERVE_AGAIN);
        // In CI there is no detached report server: the run is served in the foreground.
        let ci: any;
        yield* connect(ops, undefined, {
          onInitialize: (response) => (ci = response),
          env: { CI: 'true' },
        });
        expect(ci.result.instructions).toContain(
          'run `npx -y screw-bugs@latest report <job-id> --serve` in the project folder',
        );
        let off: any;
        yield* connect(ops, undefined, {
          onInitialize: (response) => (off = response),
          env: { SCREW_BUGS_SERVE: '0' },
        });
        expect(off.result.instructions).toBeUndefined();
      }),
  );

  it.effect('exposes exactly five tools with one-line descriptions', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const { result } = yield* request('tools/list');
      expect(result.tools.map((t: any) => t.name)).toEqual([
        'doctor',
        'start_run',
        'run_status',
        'submit_findings',
        'answer_question',
      ]);
      for (const tool of result.tools) expect(tool.description).not.toContain('\n');
      expect(result.tools.find((t: any) => t.name === 'start_run').description).toContain(
        'Upload files are yours to create in the project (such as fixtures/), with synthetic content.',
      );
    }),
  );

  it.effect('start_run replies with the job ID and the run folder', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const response = yield* request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', summary: 'The home page loads.', trigger: asked },
      });
      expect(text(response)).toBe(
        'Started job job-1; check it with run_status.\n/p/.screw-bugs/runs/job-1',
      );
    }),
  );

  it.effect('start_run passes the whole job, cases and steps included, to the run', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const job = {
        url: 'https://a.dev',
        summary: 'The home page greets visitors.',
        trigger: asked,
        cases: [{ id: 'home', title: 'Home', steps: [{ action: 'expectText', text: 'Hello' }] }],
      };
      yield* request('tools/call', { name: 'start_run', arguments: job });
      expect(started.at(-1)).toEqual(job);
    }),
  );

  it.effect('start_run records summary and trigger without echoing them in the reply', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const trigger = {
        source: 'slack',
        prompt: 'make sure a new user can sign up',
        url: 'https://acme.slack.com/archives/C1/p1',
      };
      const summary = 'A new user can sign up and lands on the dashboard.';
      const response = yield* request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', summary, trigger },
      });
      expect(response.result.isError).toBeFalsy();
      expect(started.at(-1)).toEqual({ url: 'https://a.dev', summary, trigger });
      expect(text(response)).not.toContain(trigger.prompt);
      expect(text(response)).not.toContain(summary);
    }),
  );

  it.effect('start_run needs a summary and a trigger', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const count = started.length;
      for (const [summary, problem] of [
        [undefined, 'Missing key'],
        [' ', 'Must not be blank'],
      ] as const) {
        const response = yield* request('tools/call', {
          name: 'start_run',
          arguments: {
            url: 'https://a.dev',
            trigger: asked,
            ...(summary === undefined ? {} : { summary }),
          },
        });
        expect(response.result.isError).toBe(true);
        expect(text(response)).toBe(
          `Input validation error: Invalid arguments for tool start_run: summary: ${problem}`,
        );
      }
      for (const trigger of [
        undefined,
        { source: 'email', prompt: 'Check it.' },
        { source: 'slack', prompt: ' ' },
        { source: 'github', prompt: 'Check it.', url: 'file:///etc/passwd' },
      ]) {
        const response = yield* request('tools/call', {
          name: 'start_run',
          arguments: {
            url: 'https://a.dev',
            summary: 'Loads.',
            ...(trigger === undefined ? {} : { trigger }),
          },
        });
        expect(response.result.isError).toBe(true);
        expect(text(response)).toContain('trigger');
      }
      expect(started.length).toBe(count);
      const response = yield* request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', summary: 'The home page loads.', trigger: asked },
      });
      expect(response.result.isError).toBeFalsy();
    }),
  );

  it.effect('tells the agent what to pass as summary, trigger and title', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const { result } = yield* request('tools/list');
      const schema = result.tools.find((t: any) => t.name === 'start_run').inputSchema;
      expect(schema.properties.summary.type).toBe('string');
      expect(schema.properties.summary.description).toContain('high-level summary');
      expect(schema.properties.trigger.description).toContain('What started this run');
      expect(schema.properties.trigger.properties.source.enum).toEqual([
        'github',
        'slack',
        'local-agent',
      ]);
      expect(schema.properties.trigger.required).toEqual(['source', 'prompt']);
      expect(schema.properties.instructions).toBeUndefined();
      expect(schema.required).toContain('summary');
      expect(schema.required).toContain('trigger');
      expect(schema.properties.title.type).toBe('string');
      expect(schema.properties.title.description).toContain('report heading');
      expect(schema.required).not.toContain('title');
    }),
  );

  it.effect('documents the step vocabulary in the start_run input schema', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const { result } = yield* request('tools/list');
      const schema = JSON.stringify(
        result.tools.find((t: any) => t.name === 'start_run').inputSchema,
      );
      for (const action of [
        'goto',
        'click',
        'fill',
        'press',
        'expectText',
        'expectUrl',
        'screenshot',
        'reload',
        'upload',
        'waitFor',
        'scroll',
      ])
        expect(schema).toContain(`"${action}"`);
      // Frames, wait states, scrolling and deliberately invalid upload files.
      for (const word of ['"frame"', '"detached"', '"bottom"', '"by"', '"allowMismatch"'])
        expect(schema).toContain(word);
      expect(schema).toContain('frames inside frames');
      // Long waits, and where upload files come from.
      expect(schema).toContain('timeoutMs (100-180000');
      expect(schema).toContain('relative to the project this server runs in');
      expect(schema).toContain('synthetic content');
      // How to write expectations that prove something, with one good and one bad example.
      expect(schema).toContain('Expectations must prove the behavior');
      expect(schema).toContain('Good, after clicking');
      expect(schema).toContain('Bad: {');
    }),
  );

  it.effect('run_status gives the compact evidence pack, cases that did not pass first', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const response = yield* request('tools/call', {
        name: 'run_status',
        arguments: { jobId: 'job-1' },
      });
      expect(text(response)).toBe(
        'Job job-1 is finished: 1 passed, 1 failed, 0 blocked, 0 not verified; watch it step by ' +
          'step in walkthrough.html (the path below).\n' +
          '- login (failed): Step 2 (click link "Blog"): The page it opened returned HTTP 404.\n' +
          '  step 2 at 1500 ms; shots 02-01; timecodes 1300 1500 2200; url https://a.dev/blog; ' +
          'http 404 https://a.dev/blog; text "Page not found"\n' +
          '- home (passed)\n' +
          '  shots 01-01; timecodes 0 1200\n' +
          '/p/.screw-bugs/runs/job-1\n/p/.screw-bugs/runs/job-1/ledger.json\n' +
          '/p/.screw-bugs/runs/job-1/evidence.json\n' +
          '/p/.screw-bugs/runs/job-1/report.html\n' +
          '/p/.screw-bugs/runs/job-1/walkthrough.html',
      );
      // Never what was asked: instructions and summary stay in the run folder.
      expect(text(response)).not.toContain('login works');
      expect(text(response)).not.toContain('dashboard');
    }),
  );

  it('lists every case, each field on one capped line', () => {
    const ledger = (count: number, reason?: string): CaseLedger => ({
      jobId: 'job-1' as never,
      state: 'errored',
      cases: Array.from({ length: count }, (_, i) => ({
        id: `case-${i + 1}`,
        title: `Case ${i + 1}`,
        status: i === 0 ? 'passed' : 'not_verified',
        ...(reason === undefined ? {} : { reason }),
        evidence: [],
      })),
    });
    // Without an evidence pack, the cases that did not pass.
    expect(formatStatus(ledger(3))).toBe(
      'Job job-1 is errored: 1 passed, 0 failed, 0 blocked, 2 not verified.\n' +
        '- case-2 (not verified)\n- case-3 (not verified)',
    );
    const long = `Step 1 (expectText "x"):\n${'word '.repeat(60)}`;
    const many = ledger(14, long);
    const pack: EvidencePack = {
      version: 1,
      jobId: 'job-1',
      state: 'errored',
      sessionNote: '',
      videos: [{ session: 1, problem: 'The video file is empty.' }],
      cases: many.cases.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        ...(c.reason ? { reason: c.reason } : {}),
        steps: [],
        timecodes: Array.from({ length: 20 }, (_, i) => i * 100),
        shots: Array.from({ length: 10 }, (_, i) => ({
          id: `01-${String(i + 1).padStart(2, '0')}`,
          name: 'x',
          kind: 'step' as const,
          step: 1,
          path: 'x.png',
        })),
        facts: {
          url: `https://a.dev/${'x'.repeat(200)}`,
          text: 'y'.repeat(300),
          httpErrors: [],
          frames: [
            { url: 'https://a.dev/preview', text: `Hi, I'm Nadia ${'z'.repeat(300)}` },
            { url: 'about:srcdoc', text: 'Second frame' },
          ],
        },
      })),
    };
    const lines = formatStatus(many, pack).split('\n');
    // The counts, two lines for every case, and the video problem: no case is left out.
    expect(lines).toHaveLength(1 + 2 * 14 + 1);
    expect(lines.some((line) => line.includes('more; see'))).toBe(false);
    expect(lines.at(-1)).toBe('Video missing or incomplete: The video file is empty.');
    const first = lines[1]!;
    expect(first.startsWith('- case-2 (not verified): Step 1 (expectText "x"): word word')).toBe(
      true,
    );
    expect(first.endsWith('…')).toBe(true);
    expect(first.length).toBe('- case-2 (not verified): '.length + REASON_MAX);
    const detail = lines[2]!;
    expect(detail).toContain('shots 01-01 01-02 01-03 01-04 01-05 01-06 01-07 01-08 +2');
    expect(detail).toContain('timecodes 0 100 200 300 400 500 600 700 800 900 1000 1100 +8');
    // The first visible frame's text, capped like the page's.
    expect(detail).toMatch(/; frame "Hi, I'm Nadia z+…"$/);
    expect(detail).not.toContain('Second frame');
    expect(detail.length).toBeLessThan(600);
    // The passed case comes after the ones that did not pass, and has no page text.
    expect(lines.at(-3)).toBe('- case-1 (passed)');
    expect(lines.at(-2)).not.toContain('text "');
    // A run still going lists nothing yet.
    expect(formatStatus({ ...ledger(3), state: 'running' }, pack).split('\n')).toHaveLength(1);
  });

  it('lists a passed case whose elements did not show right after those that did not pass', () => {
    const entry = (id: string, status: 'passed' | 'failed') => ({
      id,
      title: id,
      status,
      ...(status === 'failed' ? { reason: 'Step 1 (click button "Go"): gone.' } : {}),
      evidence: [],
    });
    const ledger: CaseLedger = {
      jobId: 'job-1' as never,
      state: 'finished',
      cases: [entry('plain', 'passed'), entry('menu', 'passed'), entry('broken', 'failed')],
    };
    const step = (index: number, text: string) => ({ index, text, state: 'ran' as const });
    const pack: EvidencePack = {
      version: 1,
      jobId: 'job-1',
      state: 'finished',
      sessionNote: '',
      videos: [],
      cases: ledger.cases.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        ...(c.reason ? { reason: c.reason } : {}),
        steps:
          c.id === 'menu'
            ? [
                { ...step(1, 'waitFor menuitem "Note" to be visible'), onScreen: { shown: 1 } },
                {
                  ...step(2, 'waitFor menuitem "Recipes" to be visible'),
                  onScreen: {
                    shown: 0,
                    problem: 'clipped' as const,
                    by: 'div[role="menu"]',
                    scrolls: true,
                  },
                  shot: '02-05',
                },
                {
                  ...step(3, 'click button "Save"'),
                  onScreen: { shown: 1, problem: 'covered' as const, by: 'div.dialog' },
                },
              ]
            : [step(1, 'click button "Go"')],
        timecodes: [],
        shots: [],
      })),
    };
    expect(formatStatus(ledger, pack)).toBe(
      'Job job-1 is finished: 2 passed, 1 failed, 0 blocked, 0 not verified.\n' +
        '- broken (failed): Step 1 (click button "Go"): gone.\n' +
        '- menu (passed)\n' +
        '  step 2 (waitFor menuitem "Recipes" to be visible): 0% on screen: clipped by div[role="menu"], which scrolls; shot 02-05\n' +
        '  step 3 (click button "Save"): covered by div.dialog\n' +
        '- plain (passed)',
    );
  });

  it("counts and sorts a case the agent's findings mark failed as failed, with its verdict", () => {
    const ledger: CaseLedger = {
      jobId: 'job-1' as never,
      state: 'finished',
      cases: [
        { id: 'plain', title: 'plain', status: 'passed', evidence: [] },
        { id: 'reply-maya', title: 'Maya replies', status: 'passed', evidence: [] },
      ],
    };
    const pack: EvidencePack = {
      version: 1,
      jobId: 'job-1',
      state: 'finished',
      sessionNote: '',
      videos: [],
      cases: ledger.cases.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        steps: [],
        timecodes: [],
        shots: [],
        facts: { url: 'https://a.dev/chat', text: 'My name is Maya', httpErrors: [] },
      })),
    };
    const judged = judgedLedger(ledger, {
      headline: 'The wrong persona answers.',
      fixes: [],
      cases: [{ id: 'reply-maya', failed: 'Arlo answered, claiming to be Maya (messages table).' }],
    });
    expect(formatStatus(judged, pack)).toBe(
      "Job job-1 is finished: 1 passed, 1 failed (1 by the agent's review), 0 blocked, 0 not verified.\n" +
        "- reply-maya (failed): agent's review: Arlo answered, claiming to be Maya (messages table). (checks passed)\n" +
        '  url https://a.dev/chat; text "My name is Maya"\n' +
        '- plain (passed)\n' +
        '  url https://a.dev/chat',
    );
    // The code's own ledger reads as before.
    expect(formatStatus(ledger, pack).split('\n')[0]).toBe(
      'Job job-1 is finished: 2 passed, 0 failed, 0 blocked, 0 not verified.',
    );
  });

  it("counts a case the agent's findings mark passed as passed, listed after the failures with its verdict", () => {
    const ledger: CaseLedger = {
      jobId: 'job-1' as never,
      state: 'finished',
      cases: [
        { id: 'plain', title: 'plain', status: 'passed', evidence: [] },
        {
          id: 'not-found',
          title: 'Unknown paths show a not-found page',
          status: 'failed',
          reason: 'Step 1 (goto /reports): The page returned HTTP 404.',
          evidence: [],
        },
        { id: 'broken', title: 'broken', status: 'failed', reason: 'No button.', evidence: [] },
      ],
    };
    const pack: EvidencePack = {
      version: 1,
      jobId: 'job-1',
      state: 'finished',
      sessionNote: '',
      videos: [],
      cases: ledger.cases.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        ...(c.reason !== undefined ? { reason: c.reason } : {}),
        steps: [],
        timecodes: [],
        shots: [],
      })),
    };
    const judged = judgedLedger(ledger, {
      headline: 'Not-found works.',
      fixes: [],
      cases: [{ id: 'not-found', passed: 'The step did not expect the 404 the page should give.' }],
    });
    expect(formatStatus(judged, pack)).toBe(
      "Job job-1 is finished: 2 passed (1 by the agent's review), 1 failed, 0 blocked, 0 not verified.\n" +
        '- broken (failed): No button.\n' +
        "- not-found (passed): agent's review: The step did not expect the 404 the page should " +
        'give. (checks: failed); Step 1 (goto /reports): The page returned HTTP 404.\n' +
        '- plain (passed)',
    );
  });

  it.effect('submit_findings gives the counts its findings make when they mark cases failed', () =>
    Effect.gen(function* () {
      const request = yield* connect({
        ...ops,
        submitFindings: (jobId) =>
          Effect.succeed({
            jobId: jobId as never,
            path: `/p/.screw-bugs/runs/${jobId}/findings.json`,
            reportPath: `/p/.screw-bugs/runs/${jobId}/report.html`,
            walkthroughPath: undefined,
            marks: {},
            annotated: [],
            judged: judgedLedger(statusLedger, {
              headline: 'Home is wrong.',
              fixes: [],
              cases: [{ id: 'home', failed: 'Shows another user.' }],
            }),
          }),
      });
      const response = yield* request('tools/call', {
        name: 'submit_findings',
        arguments: {
          jobId: 'job-1',
          findings: { headline: 'Home is wrong.', fixes: [], cases: [] },
        },
      });
      expect(text(response).split('\n')[0]).toBe(
        "Findings saved for job job-1; with them it is 0 passed, 2 failed (1 by the agent's " +
          'review), 0 blocked, 0 not verified; the report now shows them.',
      );
      const { result } = yield* request('tools/list');
      const schema = JSON.stringify(
        result.tools.find((t: any) => t.name === 'submit_findings').inputSchema,
      );
      expect(schema).toContain('you can mark a case failed');
      expect(schema).toContain('Only works when the project allows it');
      expect(schema).toContain('review.agentMayPass');
    }),
  );

  it.effect('submit_findings saves findings and says which highlights were not drawn', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const { result } = yield* request('tools/list');
      const schema = result.tools.find((t: any) => t.name === 'submit_findings').inputSchema;
      expect(schema.required).toEqual(['jobId', 'findings']);
      expect(JSON.stringify(schema)).toContain('headline');
      // An agent reads here that every fix says what shows it, and how to say the run does not.
      expect(schema.properties.findings.description).toContain('every fix must say what shows it');
      expect(JSON.stringify(schema)).toContain('Only when nothing in this run shows it');
      const response = yield* request('tools/call', {
        name: 'submit_findings',
        arguments: {
          jobId: 'job-1',
          findings: { headline: 'Login is broken.', fixes: [], cases: [] },
        },
      });
      expect(response.result.isError).toBeFalsy();
      expect(text(response)).toBe(
        'Findings saved for job job-1; the report now shows them, and walkthrough.html plays ' +
          'the run step by step (the links below).\n' +
          '1 of 2 highlights could not be drawn (01-01 text "Gone": element not found on this ' +
          'screenshot); the report says so in words.\n' +
          '/p/.screw-bugs/runs/job-1/findings.json\n' +
          '/p/.screw-bugs/runs/job-1/report.html\n' +
          '/p/.screw-bugs/runs/job-1/walkthrough.html\n' +
          '/p/.screw-bugs/runs/job-1/annotated/01-01.png',
      );
      // Findings that are not even the right shape never reach the run.
      const bad = yield* request('tools/call', {
        name: 'submit_findings',
        arguments: { jobId: 'job-1', findings: { headline: '', fixes: [], cases: [] } },
      });
      expect(bad.result.isError).toBe(true);
      expect(text(bad)).toContain('findings.headline');
    }),
  );

  /** A report server that gives a URL for files under the runs folder, as the real one does. */
  const reportServer: ReportServer['Service'] = {
    urlOf: (file) =>
      Effect.succeed(
        file.startsWith('/p/.screw-bugs/runs/')
          ? `http://127.0.0.1:4321/${file.slice('/p/.screw-bugs/runs/'.length)}`
          : undefined,
      ),
  };

  it.effect(
    'run_status and submit_findings give the report and walkthrough URLs in place of their paths',
    () =>
      Effect.gen(function* () {
        const request = yield* connect(ops, reportServer);
        const status = text(
          yield* request('tools/call', { name: 'run_status', arguments: { jobId: 'job-1' } }),
        );
        const lines = status.split('\n');
        expect(lines[0]).toBe(
          'Job job-1 is finished: 1 passed, 1 failed, 0 blocked, 0 not verified; watch it step ' +
            'by step in walkthrough.html (the URL below).',
        );
        expect(lines.slice(-6)).toEqual([
          '/p/.screw-bugs/runs/job-1',
          '/p/.screw-bugs/runs/job-1/ledger.json',
          '/p/.screw-bugs/runs/job-1/evidence.json',
          'http://127.0.0.1:4321/job-1/report.html',
          'http://127.0.0.1:4321/job-1/walkthrough.html',
          againFor('job-1'),
        ]);
        expect(status).not.toContain('/p/.screw-bugs/runs/job-1/report.html');
        expect(status).not.toContain('/p/.screw-bugs/runs/job-1/walkthrough.html');
        // The walkthrough plays the video; the bare .webm is not given beside it.
        expect(status).not.toContain('.webm');
        const saved = text(
          yield* request('tools/call', {
            name: 'submit_findings',
            arguments: {
              jobId: 'job-1',
              findings: { headline: 'Login is broken.', fixes: [], cases: [] },
            },
          }),
        );
        expect(saved.split('\n')[0]).toBe(
          'Findings saved for job job-1; the report now shows them, and walkthrough.html plays ' +
            'the run step by step (the links below).',
        );
        expect(saved).toContain(
          '/p/.screw-bugs/runs/job-1/findings.json\n' +
            'http://127.0.0.1:4321/job-1/report.html\n' +
            'http://127.0.0.1:4321/job-1/walkthrough.html\n' +
            '/p/.screw-bugs/runs/job-1/annotated/01-01.png\n' +
            againFor('job-1'),
        );
      }),
  );

  it.effect('run_status of a running run says its case and step, and gives the live page', () =>
    Effect.gen(function* () {
      const running: CaseLedger = {
        jobId: 'job-1' as never,
        state: 'running',
        cases: [
          { id: 'home', title: 'Home', status: 'failed', reason: 'Step 1: no.', evidence: [] },
          { id: 'reply-maya', title: 'Reply', status: 'not_verified', evidence: [] },
          { id: 'logout', title: 'Logout', status: 'not_verified', evidence: [] },
        ],
        progress: { case: 2, step: 4, kind: 'click' },
      };
      const going: Operations['Service'] = {
        ...ops,
        runStatus: (jobId, options) =>
          ops.runStatus(jobId, options).pipe(
            Effect.map((status) => ({
              ...status,
              ledger: running,
              judged: judgedLedger(running, undefined),
              reportPath: undefined,
              walkthroughPath: undefined,
              livePath: '/p/.screw-bugs/runs/job-1/live.html',
              evidencePath: undefined,
            })),
          ),
      };
      const reply = (server: ReportServer['Service']) =>
        connect(going, server).pipe(
          Effect.flatMap((request) =>
            request('tools/call', { name: 'run_status', arguments: { jobId: 'job-1' } }),
          ),
          Effect.map(text),
        );
      expect(yield* reply(reportServer)).toBe(
        'Job job-1 is running case 2 of 3 (reply-maya), step 4 (click): 0 passed, 1 failed, ' +
          '0 blocked, 2 not verified; follow it as it runs in live.html (the URL below).\n' +
          '/p/.screw-bugs/runs/job-1\n' +
          '/p/.screw-bugs/runs/job-1/ledger.json\n' +
          'http://127.0.0.1:4321/job-1/live.html\n' +
          againFor('job-1'),
      );
      // Served by this process (not the detached server): `report --serve` cannot serve a running
      // run, so no line for live.html alone.
      expect(yield* reply({ ...reportServer, detached: Effect.succeed(false) })).not.toContain(
        "If a link doesn't open",
      );
      const noUrl = yield* reply({ urlOf: () => Effect.succeed(undefined) });
      expect(noUrl.split('\n')[0]).toContain('in live.html (the path below).');
      expect(noUrl.split('\n').at(-1)).toBe('/p/.screw-bugs/runs/job-1/live.html');
    }),
  );

  it.effect('links served by the MCP process itself are served again with report --serve', () =>
    Effect.gen(function* () {
      const request = yield* connect(ops, { ...reportServer, detached: Effect.succeed(false) });
      const status = text(
        yield* request('tools/call', { name: 'run_status', arguments: { jobId: 'job-1' } }),
      );
      expect(status.split('\n').at(-1)).toBe(
        "If a link doesn't open, run `npx -y screw-bugs@latest report job-1 --serve`: it serves " +
          'the run again and prints its links.',
      );
    }),
  );

  it.effect('run_status gives the report and walkthrough paths when the server gives no URL', () =>
    Effect.gen(function* () {
      const request = yield* connect(ops, { urlOf: () => Effect.succeed(undefined) });
      const status = text(
        yield* request('tools/call', { name: 'run_status', arguments: { jobId: 'job-1' } }),
      );
      expect(
        status.endsWith(
          '\n/p/.screw-bugs/runs/job-1/report.html\n/p/.screw-bugs/runs/job-1/walkthrough.html',
        ),
      ).toBe(true);
      expect(status).not.toContain('http://');
      // No URL, so nothing to serve again.
      expect(status).not.toContain("If a link doesn't open");
      expect(status.split('\n')[0]).toContain('in walkthrough.html (the path below).');
    }),
  );

  it.effect('without a walkthrough, run_status names none and gives the video path', () =>
    Effect.gen(function* () {
      const noWalkthrough: Operations['Service'] = {
        ...ops,
        runStatus: (jobId, options) =>
          ops
            .runStatus(jobId, options)
            .pipe(Effect.map((status) => ({ ...status, walkthroughPath: undefined }))),
        submitFindings: (jobId, findings) =>
          ops
            .submitFindings(jobId, findings)
            .pipe(Effect.map((result) => ({ ...result, walkthroughPath: undefined }))),
      };
      const request = yield* connect(noWalkthrough, reportServer);
      const status = text(
        yield* request('tools/call', { name: 'run_status', arguments: { jobId: 'job-1' } }),
      );
      expect(status.split('\n')[0]).toBe(
        'Job job-1 is finished: 1 passed, 1 failed, 0 blocked, 0 not verified.',
      );
      expect(status).not.toContain('walkthrough');
      expect(status.split('\n').slice(-3)).toEqual([
        '/p/.screw-bugs/runs/job-1/video/session-1.webm',
        'http://127.0.0.1:4321/job-1/report.html',
        againFor('job-1'),
      ]);
      const saved = text(
        yield* request('tools/call', {
          name: 'submit_findings',
          arguments: {
            jobId: 'job-1',
            findings: { headline: 'Login is broken.', fixes: [], cases: [] },
          },
        }),
      );
      expect(saved.split('\n')[0]).toBe('Findings saved for job job-1; the report now shows them.');
      expect(saved).not.toContain('walkthrough');
    }),
  );

  it.effect('start_run gives no report URL, and starts no server, before there is a report', () =>
    Effect.gen(function* () {
      let asked = 0;
      const request = yield* connect(ops, {
        urlOf: () =>
          Effect.sync(() => {
            asked++;
            return undefined;
          }),
      });
      const response = yield* request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', summary: 'The home page loads.', trigger: asked },
      });
      expect(text(response)).not.toContain('http://127.0.0.1');
      expect(asked).toBe(0);
    }),
  );

  it.effect('run_status takes waitSeconds from 0 to 60, explained in its schema', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const { result } = yield* request('tools/list');
      const schema = result.tools.find((t: any) => t.name === 'run_status').inputSchema;
      expect(schema.properties.waitSeconds).toMatchObject({ minimum: 0, maximum: 60 });
      expect(schema.properties.waitSeconds.description).toContain('wait up to');
      expect(schema.required).toEqual(['jobId']);
      for (const waitSeconds of [-1, 61, 1.5]) {
        const response = yield* request('tools/call', {
          name: 'run_status',
          arguments: { jobId: 'job-1', waitSeconds },
        });
        expect(response.result.isError).toBe(true);
      }
      const response = yield* request('tools/call', {
        name: 'run_status',
        arguments: { jobId: 'job-1', waitSeconds: 60 },
      });
      expect(response.result.isError).toBeFalsy();
    }),
  );

  it.effect('run_status waits for a run of another process to end, up to waitSeconds', () =>
    Effect.gen(function* () {
      const memory = yield* storageInMemory;
      const app = Layer.merge(
        Operations.layer('/p').pipe(
          Layer.provide(Engine.layer),
          Layer.provide(
            Layer.mergeAll(
              browserHangingAfterFirstPage({}),
              memory.layer,
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
          Layer.provideMerge(platform),
        ),
        memory.layer,
      );
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const storage = yield* Storage;
        /** A run as another process leaves it, its heartbeat written now. */
        const runningElsewhere = Effect.gen(function* () {
          const jobId = yield* storage.createRun({ version: 1, url: 'https://a.dev/' });
          yield* beat(jobId);
          return jobId;
        });
        const beat = (jobId: JobId, state: 'running' | 'finished' = 'running') =>
          Effect.gen(function* () {
            yield* storage.writeLedger({
              jobId,
              state,
              heartbeatAt: DateTime.formatIso(yield* DateTime.now),
              cases: [{ id: 'page-loads', title: 'Page loads', status: 'passed', evidence: [] }],
            });
          });
        /** Starts a status call and lets it make its first read. */
        const status = (jobId: JobId, waitSeconds?: number) =>
          Effect.gen(function* () {
            yield* Queue.clear(memory.reads);
            const fiber = yield* ops
              .runStatus(jobId, waitSeconds === undefined ? {} : { waitSeconds })
              .pipe(Effect.forkChild);
            yield* Queue.take(memory.reads);
            return fiber;
          });
        /**
         * Moves the test clock on a poll at a time until the wait is over. Each step waits for the
         * poll it woke to have read the ledger. Storage is in memory, so that poll is asleep again
         * (or done) before `adjust` returns, and the next step never races it.
         */
        const waited = <E>(fiber: Fiber.Fiber<{ readonly ledger: CaseLedger }, E>) =>
          Effect.gen(function* () {
            const start = yield* Clock.currentTimeMillis;
            while (fiber.pollUnsafe() === undefined) {
              yield* Queue.clear(memory.reads);
              yield* TestClock.adjust(STATUS_POLL_MS);
              if (fiber.pollUnsafe() === undefined) yield* Queue.take(memory.reads);
            }
            const { ledger } = yield* Fiber.join(fiber);
            return { ledger, seconds: ((yield* Clock.currentTimeMillis) - start) / 1000 };
          });

        // Ends during the wait: the reply comes with the first poll that sees it.
        const ends = yield* runningElsewhere;
        const waiting = yield* status(ends, 60);
        yield* TestClock.adjust(2 * STATUS_POLL_MS);
        yield* beat(ends, 'finished');
        const ended = yield* waited(waiting);
        expect(ended.ledger.state).toBe('finished');
        expect(ended.seconds).toBe(STATUS_POLL_MS / 1000);

        // Still going after waitSeconds (its process keeps its heartbeat fresh): running.
        const going = yield* runningElsewhere;
        const keepsBeating = yield* Effect.forever(
          Effect.sleep(HEARTBEAT_INTERVAL_MS).pipe(Effect.andThen(beat(going))),
        ).pipe(Effect.forkChild);
        const timedOut = yield* waited(yield* status(going, 10));
        expect(timedOut.ledger.state).toBe('running');
        expect(timedOut.seconds).toBe(10);
        yield* Fiber.interrupt(keepsBeating);

        // Its process died: the run ends when its heartbeat goes stale, before waitSeconds.
        const dies = yield* runningElsewhere;
        const died = yield* waited(yield* status(dies, 60));
        expect(died.ledger).toMatchObject({ state: 'errored', error: PROCESS_GONE });
        expect(died.seconds).toBeGreaterThan(HEARTBEAT_STALE_MS / 1000);
        expect(died.seconds).toBeLessThanOrEqual(HEARTBEAT_STALE_MS / 1000 + STATUS_POLL_MS / 1000);

        // Without waitSeconds, no wait at all.
        expect((yield* ops.runStatus(yield* runningElsewhere)).ledger.state).toBe('running');
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('turns failures into short error replies', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const response = yield* request('tools/call', {
        name: 'run_status',
        arguments: { jobId: 'nope' },
      });
      expect(response.result.isError).toBe(true);
      expect(text(response)).toBe('No run.');
    }),
  );

  it.effect('start_run lists the upload files it needs instead of starting', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const app = Operations.layer(root).pipe(
        Layer.provide(Engine.layer),
        Layer.provide(
          Layer.mergeAll(
            browserHangingAfterFirstPage({}),
            storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            ReportRendererHtml,
          ),
        ),
        Layer.provideMerge(platform),
      );
      yield* Effect.gen(function* () {
        const request = yield* connect(yield* Operations);
        const response = yield* request('tools/call', {
          name: 'start_run',
          arguments: {
            url: 'https://a.dev/',
            summary: 'A résumé upload generates a portfolio.',
            trigger: asked,
            cases: [
              {
                id: 'upload',
                title: 'Upload a résumé',
                steps: [
                  {
                    action: 'upload',
                    target: { role: 'button', name: 'Upload' },
                    files: [
                      {
                        path: 'fixtures/resume.pdf',
                        about: 'A 2-page PDF résumé of a fictional product designer',
                      },
                    ],
                    timeoutMs: 10_000,
                  },
                  { action: 'expectText', text: 'Your portfolio is ready', timeoutMs: 120_000 },
                ],
              },
            ],
          },
        });
        expect(response.result.isError).toBe(true);
        expect(text(response)).toBe(
          [
            'Nothing was started: 1 upload file is missing or unusable.',
            '- fixtures/resume.pdf (PDF): missing. About: A 2-page PDF résumé of a fictional product designer',
            'Create it at that path in the project with synthetic test content (no real personal data), then start the run again.',
            root,
          ].join('\n'),
        );
        // An absolute path is the job's mistake, not a missing file: a plain validation error.
        const absolute = yield* request('tools/call', {
          name: 'start_run',
          arguments: {
            url: 'https://a.dev/',
            summary: 'Uploads work.',
            trigger: asked,
            cases: [
              {
                id: 'up',
                title: 'Up',
                steps: [{ action: 'upload', target: { text: 'Up' }, files: ['/etc/passwd'] }],
              },
            ],
          },
        });
        expect(absolute.result.isError).toBe(true);
        expect(text(absolute)).toContain(
          '"/etc/passwd" is absolute; give a path relative to the project',
        );
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run opens a sign-in for an account with no session, and gives its link', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const begun: Array<unknown> = [];
      const signIns = Layer.succeed(SignIns, {
        begin: (request) =>
          Effect.sync(() => {
            begun.push(request);
            return {
              link: 'http://127.0.0.1:43210/tok/',
              done: Effect.never,
              outcome: Effect.succeed(undefined),
            };
          }),
      });
      const app = Operations.layer(root).pipe(
        Layer.provide(signIns),
        Layer.provide(Engine.layer),
        Layer.provide(
          Layer.mergeAll(
            browserHangingAfterFirstPage({}),
            storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            ReportRendererHtml,
          ),
        ),
        Layer.provideMerge(platform),
      );
      yield* Effect.gen(function* () {
        const request = yield* connect(yield* Operations);
        const response = yield* request('tools/call', {
          name: 'start_run',
          arguments: {
            url: 'http://localhost:3000/billing',
            summary: 'A trial user sees the upgrade banner.',
            trigger: asked,
            account: { label: 'trial-user', about: 'On a 14-day trial, no card' },
          },
        });
        expect(response.result.isError).toBe(true);
        const accounts = (yield* Path.Path).join(root, '.screw-bugs', 'accounts.json');
        expect(text(response)).toBe(
          [
            'Nothing was started: test account "trial-user" (On a 14-day trial, no card) has no ' +
              'saved sign-in yet. Ask the user to open the link below, sign in there as that user ' +
              'and press Save sign-in, then start the same job again.',
            'http://127.0.0.1:43210/tok/',
            accounts,
          ].join('\n'),
        );
        expect(begun).toEqual([
          {
            label: 'trial-user',
            about: 'On a 14-day trial, no card',
            origin: 'http://localhost:3000',
            url: 'http://localhost:3000/billing',
          },
        ]);
        // Nothing was recorded for the run that did not start.
        expect(yield* (yield* Operations).listRuns(10)).toEqual([]);
      }).pipe(Effect.provide(app));
    }),
  );

  /**
   * Operations at a temporary project with a sign-in the test controls: `begun` resolves with the
   * link once a sign-in is opened (`asked` once it is asked for, then after `opening` on the test
   * clock), its wait ends with
   * whatever the test puts in `outcome`, and `begins` lists every sign-in asked for. With
   * `saving`, the sign-in has a save in progress until the test completes it: how it ended is
   * known only then. With `preflight`, the checks before the sign-in (video support) take that
   * long on the test clock.
   */
  const withSignIn = (
    options: {
      readonly opening?: Duration.Input;
      readonly saving?: Deferred.Deferred<void>;
      readonly preflight?: Duration.Input;
    } = {},
  ) =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const asked = yield* Deferred.make<void>();
      const begun = yield* Deferred.make<string>();
      const checking = yield* Deferred.make<void>();
      const outcome = yield* Deferred.make<SignInOutcome>();
      const begins: Array<string> = [];
      const link = 'http://127.0.0.1:43210/tok/';
      const signIns = Layer.succeed(SignIns, {
        begin: (request) =>
          Effect.gen(function* () {
            begins.push(request.label);
            const opening =
              options.opening === undefined ? Effect.void : Effect.sleep(options.opening);
            // Asleep before the test hears it was asked, so the test clock can move it on.
            yield* Effect.forkChild(opening).pipe(
              Effect.tap(() => Effect.yieldNow),
              Effect.tap(() => Deferred.succeed(asked, undefined)),
              Effect.flatMap(Fiber.join),
            );
            yield* Deferred.succeed(begun, link);
            return {
              link,
              done: Deferred.await(outcome),
              outcome: (options.saving ? Deferred.await(options.saving) : Effect.void).pipe(
                Effect.andThen(Deferred.isDone(outcome)),
                Effect.flatMap((done) => (done ? Deferred.await(outcome) : Effect.undefined)),
              ),
            };
          }),
      });
      const app = Operations.layer(root).pipe(
        Layer.provide(signIns),
        Layer.provide(Engine.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            options.preflight === undefined
              ? browserHangingAfterFirstPage({})
              : Layer.effect(
                  Browser,
                  Effect.gen(function* () {
                    const browser = yield* Browser;
                    return {
                      ...browser,
                      // Asleep before the test hears the checks began, so it can move the clock.
                      videoSupport: Effect.forkChild(Effect.sleep(options.preflight!)).pipe(
                        Effect.tap(() => Effect.yieldNow),
                        Effect.tap(() => Deferred.succeed(checking, undefined)),
                        Effect.flatMap(Fiber.join),
                        Effect.andThen(browser.videoSupport),
                      ),
                    };
                  }),
                ).pipe(Layer.provide(browserHangingAfterFirstPage({}))),
            storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            ReportRendererHtml,
          ),
        ),
        Layer.provideMerge(platform),
      );
      const accounts = (yield* Path.Path).join(root, '.screw-bugs', 'accounts.json');
      return { root, asked, begun, checking, outcome, begins, app, accounts };
    });

  const trialJob = {
    url: 'http://localhost:3000/billing',
    summary: 'A trial user sees the upgrade banner.',
    trigger: asked,
    account: { label: 'trial-user', about: 'On a 14-day trial, no card' },
  };

  /** What pressing Save sign-in leaves behind: the account's session, saved for the app. */
  const saveTrialUser = Effect.gen(function* () {
    const book = yield* AccountBook;
    yield* book.save(
      {
        label: 'trial-user',
        about: 'On a 14-day trial, no card',
        origin: 'http://localhost:3000',
        savedAt: DateTime.formatIso(yield* DateTime.now),
      },
      JSON.stringify({ cookies: [], origins: [] }),
    );
  });

  it.effect('start_run takes waitSeconds from 0 to 600, explained in its schema', () =>
    Effect.gen(function* () {
      const request = yield* connect();
      const { result } = yield* request('tools/list');
      const schema = result.tools.find((t: any) => t.name === 'start_run').inputSchema;
      expect(MAX_SIGN_IN_WAIT_SECONDS).toBe(600);
      expect(schema.properties.waitSeconds).toMatchObject({ minimum: 0, maximum: 600 });
      expect(schema.properties.waitSeconds.description).toContain('Save sign-in');
      expect(schema.properties.account.description).toContain(
        'get the app running and that user in place first',
      );
      for (const waitSeconds of [-1, 601, 1.5]) {
        const response = yield* request('tools/call', {
          name: 'start_run',
          arguments: { url: 'https://a.dev', summary: 'Loads.', trigger: asked, waitSeconds },
        });
        expect(response.result.isError).toBe(true);
      }
      // waitSeconds is the call's, never part of the job.
      started.length = 0;
      yield* request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', summary: 'Loads.', trigger: asked, waitSeconds: 30 },
      });
      expect(started).toEqual([{ url: 'https://a.dev', summary: 'Loads.', trigger: asked }]);
    }),
  );

  it.effect('start_run with waitSeconds starts the run once the user saves the sign-in', () =>
    Effect.gen(function* () {
      const { begun, outcome, begins, app } = yield* withSignIn();
      yield* Effect.gen(function* () {
        const progress: Array<any> = [];
        const request = yield* connect(yield* Operations, undefined, {
          onNotification: (n) => {
            if (n.method === 'notifications/progress') progress.push(n.params);
          },
        });
        const call = yield* request('tools/call', {
          name: 'start_run',
          arguments: { ...trialJob, waitSeconds: 300 },
          _meta: { progressToken: 'p1' },
        }).pipe(Effect.forkChild);
        yield* Deferred.await(begun);
        yield* saveTrialUser;
        yield* Deferred.succeed(outcome, 'saved');
        const response = yield* Fiber.join(call);
        expect(response.result.isError).toBeFalsy();
        expect(text(response)).toMatch(/^Started job \S+; check it with run_status\.\n/);
        expect(begins).toEqual(['trial-user']);
        // While it waited, the client that asked for progress got the link.
        expect(progress[0]).toMatchObject({
          progressToken: 'p1',
          progress: 1,
          message:
            'Waiting for the user to sign in to test account "trial-user" and press Save ' +
            'sign-in: http://127.0.0.1:43210/tok/',
        });
        const runs = yield* (yield* Operations).listRuns(10);
        expect(runs).toHaveLength(1);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run with waitSeconds says so when the user cancels the sign-in', () =>
    Effect.gen(function* () {
      const { begun, outcome, app, accounts } = yield* withSignIn();
      yield* Effect.gen(function* () {
        const request = yield* connect(yield* Operations);
        const call = yield* request('tools/call', {
          name: 'start_run',
          arguments: { ...trialJob, waitSeconds: 300 },
        }).pipe(Effect.forkChild);
        yield* Deferred.await(begun);
        yield* Deferred.succeed(outcome, 'cancelled');
        const response = yield* Fiber.join(call);
        expect(response.result.isError).toBe(true);
        expect(text(response)).toBe(
          [
            'Nothing was started: the sign-in to test account "trial-user" (On a 14-day trial, ' +
              'no card) was cancelled. Start the same job again only if the user wants to sign ' +
              'in; it gives a new link.',
            accounts,
          ].join('\n'),
        );
        expect(yield* (yield* Operations).listRuns(10)).toEqual([]);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run with waitSeconds gives the link again when the time runs out', () =>
    Effect.gen(function* () {
      const { begun, begins, app, accounts } = yield* withSignIn();
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const waiting = yield* ops
          .startRun({ spec: trialJob }, { requireConfig: false, signIn: 'serve', waitSeconds: 120 })
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(begun);
        yield* TestClock.adjust('119 seconds');
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust('1 second');
        const failure = yield* Fiber.join(waiting);
        expect(failure.code).toBe(ExitCode.SignInNeeded);
        expect(failure.message).toBe(
          'Nothing was started: test account "trial-user" (On a 14-day trial, no card) has no ' +
            'saved sign-in yet, and the user did not save one within 120 seconds. Ask the user ' +
            'to open the link below, sign in there as that user and press Save sign-in, then ' +
            'start the same job again, with waitSeconds to wait for the save.',
        );
        expect(failure.paths).toEqual(['http://127.0.0.1:43210/tok/', accounts]);
        // The reply gives the link of the sign-in it waited on; it opens no other.
        expect(begins).toEqual(['trial-user']);
        expect(yield* ops.listRuns(10)).toEqual([]);
      }).pipe(Effect.provide(app));
    }),
  );

  const waitFor = (seconds: number) => ({
    requireConfig: false,
    signIn: 'serve' as const,
    waitSeconds: seconds,
  });

  it.effect(
    'start_run with waitSeconds starts the run when a save lands as the time runs out',
    () =>
      Effect.gen(function* () {
        const saving = yield* Deferred.make<void>();
        const { begun, outcome, begins, app } = yield* withSignIn({ saving });
        yield* Effect.gen(function* () {
          const ops = yield* Operations;
          const call = yield* ops.startRun({ spec: trialJob }, waitFor(60)).pipe(Effect.forkChild);
          yield* Deferred.await(begun);
          // The time runs out while the save is in progress: the session is written, but the
          // sign-in has not said so yet.
          yield* saveTrialUser;
          yield* TestClock.adjust('60 seconds');
          expect(call.pollUnsafe()).toBeUndefined();
          yield* Deferred.succeed(outcome, 'saved');
          yield* Deferred.succeed(saving, undefined);
          const { jobId } = yield* Fiber.join(call);
          expect(jobId).toBeTruthy();
          expect(begins).toEqual(['trial-user']);
          expect(yield* ops.listRuns(10)).toHaveLength(1);
        }).pipe(Effect.provide(app));
      }),
  );

  it.effect('start_run with waitSeconds does not wait past the deadline for a stalled save', () =>
    Effect.gen(function* () {
      // A save that never finishes: the session is not written and the sign-in never says so.
      const saving = yield* Deferred.make<void>();
      const { begun, begins, app, accounts } = yield* withSignIn({ saving });
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const call = yield* ops
          .startRun({ spec: trialJob }, waitFor(60))
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(begun);
        yield* TestClock.adjust('60 seconds');
        expect(call.pollUnsafe()).toBeUndefined();
        // The save in progress gets SAVE_SETTLE to finish, and no longer.
        yield* TestClock.adjust(SAVE_SETTLE);
        const failure = yield* Fiber.join(call);
        expect(failure.reason).toBe('sign_in_needed');
        expect(failure.paths).toEqual(['http://127.0.0.1:43210/tok/', accounts]);
        expect(begins).toEqual(['trial-user']);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run with waitSeconds counts its checks before the sign-in in its wait', () =>
    Effect.gen(function* () {
      const { begun, checking, begins, app } = yield* withSignIn({ preflight: '30 seconds' });
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const call = yield* ops
          .startRun({ spec: trialJob }, waitFor(60))
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(checking);
        yield* TestClock.adjust('30 seconds');
        yield* Deferred.await(begun);
        yield* TestClock.adjust('29 seconds');
        expect(call.pollUnsafe()).toBeUndefined();
        // Sixty seconds after the call, the checks included, not sixty after the sign-in opened.
        yield* TestClock.adjust('1 second');
        const failure = yield* Fiber.join(call);
        expect(failure.reason).toBe('sign_in_needed');
        expect(begins).toEqual(['trial-user']);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run with waitSeconds looks for a session once more when the time runs out', () =>
    Effect.gen(function* () {
      const { begun, begins, app } = yield* withSignIn();
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const call = yield* ops.startRun({ spec: trialJob }, waitFor(60)).pipe(Effect.forkChild);
        yield* Deferred.await(begun);
        // Saved, but the sign-in's own signal never came before the deadline.
        yield* saveTrialUser;
        yield* TestClock.adjust('60 seconds');
        const { jobId } = yield* Fiber.join(call);
        expect(jobId).toBeTruthy();
        expect(begins).toEqual(['trial-user']);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run with waitSeconds counts opening the sign-in in its wait', () =>
    Effect.gen(function* () {
      const { asked, begun, begins, app, accounts } = yield* withSignIn({ opening: '4 seconds' });
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const call = yield* ops
          .startRun({ spec: trialJob }, waitFor(10))
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(asked);
        yield* TestClock.adjust('4 seconds');
        yield* Deferred.await(begun);
        yield* TestClock.adjust('5 seconds');
        expect(call.pollUnsafe()).toBeUndefined();
        // Ten seconds after the call, opening included, not ten after the sign-in opened.
        yield* TestClock.adjust('1 second');
        const failure = yield* Fiber.join(call);
        expect(failure.reason).toBe('sign_in_needed');
        expect(failure.paths).toEqual(['http://127.0.0.1:43210/tok/', accounts]);
        expect(begins).toEqual(['trial-user']);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run with waitSeconds shorter than the opening replies once it is open', () =>
    Effect.gen(function* () {
      const { asked, begins, app, accounts } = yield* withSignIn({ opening: '5 seconds' });
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const call = yield* ops
          .startRun({ spec: trialJob }, waitFor(1))
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(asked);
        yield* TestClock.adjust('5 seconds');
        const failure = yield* Fiber.join(call);
        expect(failure.message).toContain('the user did not save one within 1 seconds');
        expect(failure.paths).toEqual(['http://127.0.0.1:43210/tok/', accounts]);
        // Its link, not a second sign-in's.
        expect(begins).toEqual(['trial-user']);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('start_run without waitSeconds gives the link at once and does not wait', () =>
    Effect.gen(function* () {
      const { begins, app, accounts } = yield* withSignIn();
      yield* Effect.gen(function* () {
        const request = yield* connect(yield* Operations);
        for (const waitSeconds of [undefined, 0]) {
          const response = yield* request('tools/call', {
            name: 'start_run',
            arguments: { ...trialJob, ...(waitSeconds === undefined ? {} : { waitSeconds }) },
          });
          expect(text(response)).toBe(
            [
              'Nothing was started: test account "trial-user" (On a 14-day trial, no card) has ' +
                'no saved sign-in yet. Ask the user to open the link below, sign in there as ' +
                'that user and press Save sign-in, then start the same job again.',
              'http://127.0.0.1:43210/tok/',
              accounts,
            ].join('\n'),
          );
        }
        // One sign-in asked for per call, and no wait.
        expect(begins).toEqual(['trial-user', 'trial-user']);
        // Saved since: the same call starts the run.
        yield* saveTrialUser;
        const response = yield* request('tools/call', { name: 'start_run', arguments: trialJob });
        expect(text(response)).toMatch(/^Started job /);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('the CLI says which command signs in to an account', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const app = Operations.layer(root).pipe(
        Layer.provide(Engine.layer),
        Layer.provide(
          Layer.mergeAll(
            browserHangingAfterFirstPage({}),
            storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            ReportRendererHtml,
          ),
        ),
        Layer.provideMerge(platform),
      );
      const failure = yield* Operations.use((ops) =>
        ops.startRun(
          {
            spec: {
              url: "http://localhost:3000/it's",
              trigger: asked,
              account: { label: 'trial-user', about: 'On a trial' },
            },
          },
          { requireConfig: false },
        ),
      ).pipe(Effect.flip, Effect.provide(app));
      expect(failure.code).toBe(ExitCode.SignInNeeded);
      expect(failure.message).toContain(
        "Run `npx screw-bugs accounts sign-in trial-user --url 'http://localhost:3000/it'\\''s' --about 'On a trial'`",
      );
    }),
  );

  it.effect('start_run starts nothing when video cannot be recorded, and says how to fix it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const app = Operations.layer(root).pipe(
        Layer.provide(Engine.layer),
        Layer.provide(
          Layer.mergeAll(
            BrowserWithoutVideo,
            storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            ReportRendererHtml,
          ),
        ),
        Layer.provideMerge(platform),
      );
      yield* Effect.gen(function* () {
        const request = yield* connect(yield* Operations);
        const response = yield* request('tools/call', {
          name: 'start_run',
          arguments: { url: 'https://a.dev/', summary: 'The home page loads.', trigger: asked },
        });
        expect(response.result.isError).toBe(true);
        expect(text(response)).toBe(
          "Nothing was started: Playwright's ffmpeg is missing (looked for /cache/ffmpeg-1/ffmpeg), " +
            'and screw-bugs records every run as a video with it. Run ' +
            '`npx -y playwright-core@1.0.0 install ffmpeg` to download it, then start the run again.',
        );
        expect(yield* fs.exists(path.join(root, '.screw-bugs', 'runs'))).toBe(false);
      }).pipe(Effect.provide(app));
    }),
  );

  it.effect('run_status adds the report path once a run has ended', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      // The first run ends; the second never gets a page, so it is still running.
      const app = Operations.layer(root).pipe(
        Layer.provide(Engine.layer),
        Layer.provide(
          Layer.mergeAll(
            browserHangingAfterFirstPage({}),
            storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            ReportRendererHtml,
          ),
        ),
        Layer.provideMerge(platform),
      );
      yield* Effect.gen(function* () {
        const real = yield* Operations;
        const request = yield* connect(real);
        const status = (jobId: string) =>
          request('tools/call', { name: 'run_status', arguments: { jobId } }).pipe(
            Effect.map(text),
          );
        const start = { spec: { url: 'https://a.dev/', trigger: asked } };

        const done = yield* real.startRun(start, { requireConfig: false });
        yield* real.awaitRun(done.jobId);
        const lines = (yield* status(done.jobId)).split('\n');
        expect(lines[0]).toBe(
          `Job ${done.jobId} is finished: 1 passed, 0 failed, 0 blocked, 0 not verified; ` +
            'watch it step by step in walkthrough.html (the path below).',
        );
        expect(lines[1]).toBe('- page-loads (passed)');
        expect(lines[2]).toMatch(/^ {2}shots 01-01; timecodes /);
        // Fake browsers record no video, and the reply says so.
        expect(lines[3]).toBe('Video missing or incomplete: Fake browsers record no video.');
        expect(lines.slice(4)).toEqual([
          done.runDir,
          path.join(done.runDir, 'ledger.json'),
          path.join(done.runDir, 'evidence.json'),
          path.join(done.runDir, 'report.html'),
          path.join(done.runDir, 'walkthrough.html'),
        ]);

        const going = yield* real.startRun(start, { requireConfig: false });
        const reply = yield* status(going.jobId).pipe(
          Effect.repeat({ until: (text) => text.includes('is running') }),
        );
        expect(reply).not.toContain('report.html');
        expect(reply).not.toContain('walkthrough.html');
        // While it runs: the page to follow it on, written by the run, on its own line.
        expect(reply.split('\n')[0]).toMatch(
          /: 0 passed, 0 failed, 0 blocked, 1 not verified; follow it as it runs in live\.html \(the path below\)\.$/,
        );
        expect(reply.split('\n').at(-1)).toBe(path.join(going.runDir, 'live.html'));
      }).pipe(Effect.provide(app));
    }),
  );
});

describe('doctor reply', () => {
  const node = { id: 'node', ok: true, detail: 'Node 24.0.0' } as const;
  const browser = { id: 'browser', ok: true, detail: 'Google Chrome 140' } as const;
  const noVideo = {
    id: 'video',
    ok: false,
    detail:
      "Playwright's ffmpeg is missing (looked for /c/ffmpeg), so screw-bugs cannot record runs and will not start one.",
    fix: {
      action: "Download Playwright's ffmpeg with the command.",
      command: 'npx -y playwright-core@1.0.0 install ffmpeg',
      why: 'screw-bugs records every browser session as a video with it; runs need that video.',
    },
  } as const;
  const update = {
    id: 'update',
    ok: false,
    severity: 'warning',
    detail: 'screw-bugs 0.2.0 is available (you have 0.1.0).',
    fix: {
      action: 'Update screw-bugs.',
      command: 'npm i -g screw-bugs@latest',
      why: 'It has fixes.',
    },
  } as const;

  it('is not ready, with the download command, when ffmpeg is missing', () => {
    expect(formatDoctor({ ok: false, checks: [node, browser, noVideo] })).toBe(
      'Not ready: ' +
        "Playwright's ffmpeg is missing (looked for /c/ffmpeg), so screw-bugs cannot record runs and will not start one. " +
        'To fix: run `npx -y playwright-core@1.0.0 install ffmpeg` (screw-bugs records every ' +
        'browser session as a video with it; runs need that video).',
    );
  });

  it('is ready with a warning and its fix when only a warning fails', () => {
    expect(formatDoctor({ ok: true, checks: [node, browser, update] })).toBe(
      'Ready: Node 24.0.0, Google Chrome 140. Warning: ' +
        'screw-bugs 0.2.0 is available (you have 0.1.0); ' +
        'to fix, run `npm i -g screw-bugs@latest` (It has fixes).',
    );
  });

  it('is plainly ready when video recording is available', () => {
    const video = { id: 'video', ok: true, detail: 'Video recording available' } as const;
    expect(formatDoctor({ ok: true, checks: [node, video] })).toBe(
      'Ready: Node 24.0.0, Video recording available.',
    );
  });
});
