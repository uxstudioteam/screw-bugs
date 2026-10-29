import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { Effect } from 'effect';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Failure } from '../src/cli/failure.js';
import { makeMcpServer } from '../src/cli/mcp.js';
import type { Operations } from '../src/cli/operations.js';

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
            spec: { version: 1, url: 'https://a.dev', instructions: 'Check that login works.' },
            createdAt: '2026-10-29T10:00:00.000Z',
          },
          runDir: '/p/.screw-bugs/runs/job-1',
        })
      : Effect.fail(
          new Failure({ code: ExitCode.Usage, reason: 'run_not_found', message: 'No run.' }),
        ),
  listRuns: () => Effect.succeed([]),
  answer: () => Effect.void,
};

/** Speaks raw JSON-RPC to the server, so the test needs no MCP client package. */
const connect = async () => {
  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  await makeMcpServer(ops).connect(serverSide);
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
      arguments: { url: 'https://a.dev' },
    });
    expect(text(response)).toBe(
      'Started job job-1; check it with run_status.\n/p/.screw-bugs/runs/job-1',
    );
  });

  it('start_run passes the whole job, cases and steps included, to the run', async () => {
    const request = await connect();
    const job = {
      url: 'https://a.dev',
      cases: [{ id: 'home', title: 'Home', steps: [{ action: 'expectText', text: 'Hello' }] }],
    };
    await request('tools/call', { name: 'start_run', arguments: job });
    expect(started.at(-1)).toEqual(job);
  });

  it('start_run records instructions without echoing them in the reply', async () => {
    const request = await connect();
    const instructions = 'Make sure a new user can sign up and lands on the dashboard.';
    const response = await request('tools/call', {
      name: 'start_run',
      arguments: { url: 'https://a.dev', instructions },
    });
    expect(response.result.isError).toBeFalsy();
    expect(started.at(-1)).toEqual({ url: 'https://a.dev', instructions });
    expect(text(response)).not.toContain(instructions);
  });

  it('tells the agent what to pass as instructions', async () => {
    const request = await connect();
    const { result } = await request('tools/list');
    const schema = result.tools.find((t: any) => t.name === 'start_run').inputSchema;
    expect(schema.properties.instructions.type).toBe('string');
    expect(schema.properties.instructions.description).toContain("user's original request");
    expect(schema.required ?? []).not.toContain('instructions');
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
        '/p/.screw-bugs/runs/job-1\n/p/.screw-bugs/runs/job-1/ledger.json',
    );
    expect(text(response)).not.toContain('login works');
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
});
