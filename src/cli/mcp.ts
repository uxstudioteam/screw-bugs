import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Effect, Path, Schema } from 'effect';
import { LEDGER_FILE } from '../store-local/index.js';
import { CaseSpec, Device, type CaseLedger, type DoctorReport } from '../schema/index.js';
import type { Failure } from './failure.js';
import { MAX_WAIT_SECONDS, Operations } from './operations.js';
import { PackageInfo } from './package-info.js';

/*
 * Replies are one or two plain sentences plus file paths. Never page snapshots, DOM or logs: the
 * caller is a coding agent with a limited context window, and the details live in the run folder.
 * The one exception is run_status for an ended run, which lists the cases that did not pass with
 * their reasons (see `formatNotPassing`).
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

/** A run counts as passed only when it finished and every case passed. */
export const allPassed = (ledger: CaseLedger): boolean =>
  ledger.state === 'finished' && ledger.cases.every((c) => c.status === 'passed');

/** A status reply lists at most this many cases that did not pass; the rest are counted. */
export const LISTED_CASES = 5;

/** Each listed reason is cut to this many characters. */
export const REASON_MAX = 150;

/** Free text on one line, cut to `max` characters. */
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

/**
 * After the counts of an ended run, one line per case that did not pass, with its reason, since
 * many agents cannot open ledger.json. At most `LISTED_CASES`; the rest are counted.
 */
export const formatNotPassing = (ledger: CaseLedger): ReadonlyArray<string> => {
  if (ledger.state !== 'finished' && ledger.state !== 'errored') return [];
  const notPassing = ledger.cases.filter((c) => c.status !== 'passed');
  const lines = notPassing
    .slice(0, LISTED_CASES)
    .map(
      (c) =>
        `- ${c.id} (${c.status.replace('_', ' ')})` +
        (c.reason?.trim() ? `: ${oneLine(c.reason, REASON_MAX)}` : ''),
    );
  const more = notPassing.length - LISTED_CASES;
  return more > 0 ? [...lines, `- and ${more} more; see ledger.json.`] : lines;
};

/** A status reply: the counts, then the cases that did not pass (see `formatNotPassing`). */
export const formatStatus = (ledger: CaseLedger): string =>
  [formatLedger(ledger), ...formatNotPassing(ledger)].join('\n');

const StartRunInput = Schema.Struct({
  url: Schema.NonEmptyString.annotate({
    description: 'http or https URL of the app to test; relative goto URLs resolve against it.',
  }),
  summary: Schema.String.annotate({
    description:
      'Your high-level summary of what these cases test and why, for a human reader; not steps. ' +
      'Example: "New users can sign up, and a taken email gets a clear error."',
  }).check(Schema.makeFilter((text) => (text.trim() ? undefined : 'Must not be blank'))),
  instructions: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The user's request in their own words; pass it verbatim if there was one. " +
        'Example: "make sure signup still works after my refactor".',
    }),
  ),
  cases: Schema.optionalKey(
    Schema.Array(CaseSpec).annotate({
      description:
        'Cases to run in order, each in a fresh browser context. Omit for one "page loads" case ' +
        '(loads the URL, passes without an HTTP error, takes a screenshot). Step examples: ' +
        '{"action":"goto","url":"/login"}, ' +
        '{"action":"fill","target":{"label":"Email"},"value":"a@b.co"}, ' +
        '{"action":"click","target":{"role":"button","name":"Sign in"}}, ' +
        '{"action":"press","key":"Enter"}, {"action":"expectText","text":"Welcome"}, ' +
        '{"action":"expectUrl","includes":"/dashboard"}, {"action":"screenshot","name":"home"}. ' +
        'A case is failed when an expectation does not hold, blocked when a step cannot run. ' +
        'Expectations must prove the behavior: assert what only shows when it worked (or failed), ' +
        'such as the exact success or error message or a URL change, never text that is always ' +
        'on the page. Good, after clicking "Create account": ' +
        '{"action":"expectText","text":"Welcome, Ada! Your account is ready."}. ' +
        'Bad: {"action":"expectText","text":"Email"} (a field label, there before and after).',
    }),
  ),
  device: Schema.optionalKey(Device),
});

const RunStatusInput = Schema.Struct({
  jobId: Schema.NonEmptyString,
  waitSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_WAIT_SECONDS })).annotate({
      description:
        `0-${MAX_WAIT_SECONDS}, default 0. If the run is still queued or running, wait up to this ` +
        'many seconds for it to end before replying, instead of polling run_status yourself.',
    }),
  ),
});

const AnswerQuestionInput = Schema.Struct({
  jobId: Schema.NonEmptyString,
  questionId: Schema.NonEmptyString,
  answer: Schema.String,
});

/** The MCP server: exactly four tools, each a thin call into `Operations`. */
export const makeMcpServer = Effect.gen(function* () {
  const ops = yield* Operations;
  const path = yield* Path.Path;
  const { name, version } = yield* PackageInfo;
  // Boundary: the MCP SDK calls tools through promises. Each call runs with the services this
  // server was made with (clock, config, logger), not a fresh default runtime.
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const run = <A>(effect: Effect.Effect<A, Failure>, onSuccess: (a: A) => CallToolResult) =>
    runPromise(effect.pipe(Effect.match({ onFailure: replyFailure, onSuccess })));

  const server = new McpServer({ name, version });

  server.registerTool(
    'doctor',
    { description: 'Check this machine can run screw-bugs: Node, a browser and disk space.' },
    () => run(ops.doctor, (report) => reply(formatDoctor(report))),
  );

  server.registerTool(
    'start_run',
    {
      description:
        'Run your QA cases (structured steps) in a headless browser; returns a job ID immediately.',
      inputSchema: input(StartRunInput),
    },
    (args) =>
      run(ops.startRun({ spec: args }, { requireConfig: false }), ({ jobId, runDir }) =>
        reply(`Started job ${jobId}; check it with run_status.`, [runDir]),
      ),
  );

  server.registerTool(
    'run_status',
    {
      description: 'Get the state and case results of a run by job ID.',
      inputSchema: input(RunStatusInput),
    },
    ({ jobId, waitSeconds }) =>
      run(ops.runStatus(jobId, { waitSeconds }), ({ ledger, runDir, reportPath }) =>
        reply(formatStatus(ledger), [
          runDir,
          path.join(runDir, LEDGER_FILE),
          ...(reportPath ? [reportPath] : []),
        ]),
      ),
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
});

/** Serves MCP over stdio until the client disconnects. Nothing else may write to stdout. */
export const serveMcp = Effect.gen(function* () {
  const server = yield* makeMcpServer;
  // Boundary: the SDK's connect and close are promises; this waits for the client to hang up,
  // and closes the server when interrupted (Ctrl+C, SIGTERM).
  yield* Effect.callback<void>((resume) => {
    server.server.onclose = () => resume(Effect.void);
    server.connect(new StdioServerTransport()).catch((error) => resume(Effect.die(error)));
    return Effect.promise(() => server.close());
  });
});
