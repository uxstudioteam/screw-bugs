import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Effect, Schema } from 'effect';
import { Device, type CaseLedger, type DoctorReport } from '../schema/index.js';
import type { Failure } from './failure.js';
import { Operations } from './operations.js';
import { packageInfo } from './package-info.js';

/*
 * Replies are one or two plain sentences plus file paths. Never page snapshots, DOM or logs: the
 * caller is a coding agent with a limited context window, and the details live in the run folder.
 */

const input = <S extends Schema.Top & Schema.Codec<unknown, unknown, never, never>>(schema: S) =>
  Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));

const reply = (text: string, paths: ReadonlyArray<string> = []): CallToolResult => ({
  content: [{ type: 'text', text: [text, ...paths].join('\n') }],
});

const replyFailure = (failure: Failure): CallToolResult => ({
  ...reply(failure.message),
  isError: true,
});

const run = <A>(effect: Effect.Effect<A, Failure>, onSuccess: (a: A) => CallToolResult) =>
  Effect.runPromise(effect.pipe(Effect.match({ onFailure: replyFailure, onSuccess })));

const trimPeriod = (text: string) => text.replace(/\.$/, '');

export const formatDoctor = (report: DoctorReport): string => {
  if (report.ok) return `Ready: ${report.checks.map((c) => c.detail).join(', ')}.`;
  const failing = report.checks.filter((c) => !c.ok);
  const problems = failing.map((c) => trimPeriod(c.detail)).join('; ');
  const fixes = failing
    .flatMap((c) => (c.fix ? [c.fix] : []))
    .map(
      (f) => `${f.command ? `run \`${f.command}\`` : trimPeriod(f.action)} (${trimPeriod(f.why)})`,
    )
    .join('; ');
  return `Not ready: ${problems}. To fix: ${fixes}.`;
};

export const formatLedger = (ledger: CaseLedger): string => {
  const count = (status: string) => ledger.cases.filter((c) => c.status === status).length;
  return (
    `Job ${ledger.jobId} is ${ledger.state.replaceAll('_', ' ')}: ${count('passed')} passed, ` +
    `${count('failed')} failed, ${count('blocked')} blocked, ${count('not_verified')} not verified.`
  );
};

const StartRunInput = Schema.Struct({
  url: Schema.NonEmptyString.annotate({ description: 'URL of the app to test.' }),
  instructions: Schema.optionalKey(
    Schema.String.annotate({ description: 'What to test, in plain language.' }),
  ),
  device: Schema.optionalKey(Device),
});

const RunStatusInput = Schema.Struct({ jobId: Schema.NonEmptyString });

const AnswerQuestionInput = Schema.Struct({
  jobId: Schema.NonEmptyString,
  questionId: Schema.NonEmptyString,
  answer: Schema.String,
});

/** The MCP server: exactly four tools, each a thin call into `Operations`. */
export const makeMcpServer = (ops: Operations['Service']): McpServer => {
  const server = new McpServer({ name: packageInfo.name, version: packageInfo.version });

  server.registerTool(
    'doctor',
    { description: 'Check this machine can run screw-bugs: Node, a browser and disk space.' },
    () => run(ops.doctor, (report) => reply(formatDoctor(report))),
  );

  server.registerTool(
    'start_run',
    {
      description: 'Start a browser QA run against a URL; returns a job ID immediately.',
      inputSchema: input(StartRunInput),
    },
    (args) =>
      run(ops.startRun(args, { requireConfig: false }), ({ jobId, runDir }) =>
        reply(`Started job ${jobId}; check it with run_status.`, [runDir]),
      ),
  );

  server.registerTool(
    'run_status',
    {
      description: 'Get the state and case results of a run by job ID.',
      inputSchema: input(RunStatusInput),
    },
    ({ jobId }) =>
      run(ops.runStatus(jobId), ({ ledger, runDir }) => reply(formatLedger(ledger), [runDir])),
  );

  server.registerTool(
    'answer_question',
    {
      description: 'Answer a question a waiting run has asked.',
      inputSchema: input(AnswerQuestionInput),
    },
    ({ jobId, questionId, answer }) =>
      run(ops.answer({ jobId, questionId, text: answer }), () =>
        reply(`Answer sent; job ${jobId} will continue.`),
      ),
  );

  return server;
};

/** Serves MCP over stdio until the client disconnects. Nothing else may write to stdout. */
export const serveMcp = Effect.gen(function* () {
  const ops = yield* Operations;
  const server = makeMcpServer(ops);
  yield* Effect.callback<void>((resume) => {
    server.server.onclose = () => resume(Effect.void);
    server.connect(new StdioServerTransport()).catch((error) => resume(Effect.die(error)));
    return Effect.promise(() => server.close());
  });
});
