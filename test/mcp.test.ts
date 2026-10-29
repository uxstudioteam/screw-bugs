import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Layer } from 'effect';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Failure } from '../src/cli/failure.js';
import { makeMcpServer } from '../src/cli/mcp.js';
import { Operations } from '../src/cli/operations.js';
import { Browser, Engine } from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookLocal, StorageLocal } from '../src/store-local/index.js';
import { fakeDeviceLabel, fakePage, NotifierSilent } from './fakes.js';

const started: Array<unknown> = [];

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
  awaitRun: () => Effect.die('MCP never waits for a run'),
  runStatus: (jobId) =>
    jobId === 'job-1'
      ? Effect.succeed({
          ledger: {
            jobId: 'job-1' as never,
            state: 'finished',
            cases: [
              { id: 'home', title: 'Home', status: 'passed', evidence: [] },
              { id: 'login', title: 'Login', status: 'failed', reason: 'Step 2 ...', evidence: [] },
            ],
          },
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
        })
      : Effect.fail(
          new Failure({ code: ExitCode.Usage, reason: 'run_not_found', message: 'No run.' }),
        ),
  report: () => Effect.die('MCP has no report tool'),
  listRuns: () => Effect.succeed([]),
  answer: () => Effect.void,
};

/** Speaks raw JSON-RPC to the server, so the test needs no MCP client package. */
const connect = async (with_: Operations['Service'] = ops) => {
  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  await makeMcpServer(with_).connect(serverSide);
  const pending = new Map<number, (message: any) => void>();
  client.onmessage = (message: any) => pending.get(message.id)?.(message);
  await client.start();
  let id = 0;
  const request = (method: string, params: object = {}) =>
    new Promise<any>((resolve) => {
      pending.set(++id, resolve);
      void client.send({ jsonrpc: '2.0', id, method, params } as JSONRPCMessage);
    });
  await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' } as JSONRPCMessage);
  return request;
};

const text = (response: any): string => response.result.content[0].text;

describe('MCP server', () => {
  it('exposes exactly four tools with one-line descriptions', async () => {
    const request = await connect();
    const { result } = await request('tools/list');
    expect(result.tools.map((t: any) => t.name)).toEqual([
      'doctor',
      'start_run',
      'run_status',
      'answer_question',
    ]);
    for (const tool of result.tools) expect(tool.description).not.toContain('\n');
  });

  it('start_run replies with the job ID and the run folder', async () => {
    const request = await connect();
    const response = await request('tools/call', {
      name: 'start_run',
      arguments: { url: 'https://a.dev', summary: 'The home page loads.' },
    });
    expect(text(response)).toBe(
      'Started job job-1; check it with run_status.\n/p/.screw-bugs/runs/job-1',
    );
  });

  it('start_run passes the whole job, cases and steps included, to the run', async () => {
    const request = await connect();
    const job = {
      url: 'https://a.dev',
      summary: 'The home page greets visitors.',
      cases: [{ id: 'home', title: 'Home', steps: [{ action: 'expectText', text: 'Hello' }] }],
    };
    await request('tools/call', { name: 'start_run', arguments: job });
    expect(started.at(-1)).toEqual(job);
  });

  it('start_run records summary and instructions without echoing them in the reply', async () => {
    const request = await connect();
    const instructions = 'make sure a new user can sign up';
    const summary = 'A new user can sign up and lands on the dashboard.';
    const response = await request('tools/call', {
      name: 'start_run',
      arguments: { url: 'https://a.dev', summary, instructions },
    });
    expect(response.result.isError).toBeFalsy();
    expect(started.at(-1)).toEqual({ url: 'https://a.dev', summary, instructions });
    expect(text(response)).not.toContain(instructions);
    expect(text(response)).not.toContain(summary);
  });

  it('start_run needs a summary but not instructions', async () => {
    const request = await connect();
    const count = started.length;
    for (const [summary, problem] of [
      [undefined, 'Missing key'],
      [' ', 'Must not be blank'],
    ] as const) {
      const response = await request('tools/call', {
        name: 'start_run',
        arguments: { url: 'https://a.dev', ...(summary === undefined ? {} : { summary }) },
      });
      expect(response.result.isError).toBe(true);
      expect(text(response)).toBe(
        `Input validation error: Invalid arguments for tool start_run: summary: ${problem}`,
      );
    }
    expect(started.length).toBe(count);
    const response = await request('tools/call', {
      name: 'start_run',
      arguments: { url: 'https://a.dev', summary: 'The home page loads.' },
    });
    expect(response.result.isError).toBeFalsy();
  });

  it('tells the agent what to pass as summary and instructions', async () => {
    const request = await connect();
    const { result } = await request('tools/list');
    const schema = result.tools.find((t: any) => t.name === 'start_run').inputSchema;
    expect(schema.properties.summary.type).toBe('string');
    expect(schema.properties.summary.description).toContain('high-level summary');
    expect(schema.properties.instructions.type).toBe('string');
    expect(schema.properties.instructions.description).toContain("user's request");
    expect(schema.required).toContain('summary');
    expect(schema.required).not.toContain('instructions');
  });

  it('documents the step vocabulary in the start_run input schema', async () => {
    const request = await connect();
    const { result } = await request('tools/list');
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
    ])
      expect(schema).toContain(`"${action}"`);
  });

  it('run_status names the cases that did not pass, without their details', async () => {
    const request = await connect();
    const response = await request('tools/call', {
      name: 'run_status',
      arguments: { jobId: 'job-1' },
    });
    expect(text(response)).toBe(
      'Job job-1 is finished: 1 passed, 1 failed, 0 blocked, 0 not verified. ' +
        'Not passing: login (failed); reasons and evidence are in ledger.json.\n' +
        '/p/.screw-bugs/runs/job-1\n/p/.screw-bugs/runs/job-1/ledger.json\n' +
        '/p/.screw-bugs/runs/job-1/report.html',
    );
    expect(text(response)).not.toContain('login works');
    expect(text(response)).not.toContain('dashboard');
  });

  it('turns failures into short error replies', async () => {
    const request = await connect();
    const response = await request('tools/call', {
      name: 'run_status',
      arguments: { jobId: 'nope' },
    });
    expect(response.result.isError).toBe(true);
    expect(text(response)).toBe('No run.');
  });

  it('run_status adds the report path once a run has ended', async () => {
    const root = await mkdtemp(join(tmpdir(), 'screw-bugs-'));
    let pages = 0;
    // The first run ends; the second never gets a page, so it is still running.
    const stallsAfterFirstRun = Layer.succeed(Browser, {
      detect: Effect.die('unused'),
      open: () =>
        Effect.succeed({
          info: { kind: 'chrome' as const, version: '1' },
          newPage: () => (++pages === 1 ? Effect.succeed(fakePage({})) : Effect.never),
        }),
      deviceLabel: fakeDeviceLabel,
    });
    const app = Operations.layer(root).pipe(
      Layer.provide(Engine.layer),
      Layer.provide(
        Layer.mergeAll(
          stallsAfterFirstRun,
          StorageLocal(root),
          AccountBookLocal(root),
          NotifierSilent,
          ReportRendererHtml,
        ),
      ),
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const real = yield* Operations;
          const request = yield* Effect.promise(() => connect(real));
          const status = (jobId: string) =>
            Effect.promise(() =>
              request('tools/call', { name: 'run_status', arguments: { jobId } }),
            ).pipe(Effect.map(text));
          const start = { spec: { url: 'https://a.dev/' } };

          const done = yield* real.startRun(start, { requireConfig: false });
          yield* real.awaitRun(done.jobId);
          expect((yield* status(done.jobId)).split('\n')).toEqual([
            `Job ${done.jobId} is finished: 1 passed, 0 failed, 0 blocked, 0 not verified.`,
            done.runDir,
            join(done.runDir, 'ledger.json'),
            join(done.runDir, 'report.html'),
          ]);

          const going = yield* real.startRun(start, { requireConfig: false });
          const reply = yield* status(going.jobId).pipe(
            Effect.repeat({ until: (text) => text.includes('is running') }),
          );
          expect(reply).not.toContain('report.html');
        }),
      ).pipe(Effect.provide(app)),
    );
  });
});
