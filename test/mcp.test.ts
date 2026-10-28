import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { Effect } from 'effect';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Failure } from '../src/cli/failure.js';
import { makeMcpServer } from '../src/cli/mcp.js';
import type { Operations } from '../src/cli/operations.js';

const ops: Operations['Service'] = {
  doctor: Effect.succeed({
    ok: true,
    checks: [{ id: 'node', ok: true, detail: 'Node 24.0.0' }],
  }),
  startRun: () => Effect.succeed({ jobId: 'job-1' as never, runDir: '/p/.screw-bugs/runs/job-1' }),
  runStatus: () =>
    Effect.fail(new Failure({ code: ExitCode.Usage, reason: 'run_not_found', message: 'No run.' })),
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
