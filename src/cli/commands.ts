import { Console, Data, Effect, Option } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import type { DoctorReport } from '../schema/index.js';
import { analyticsEnabled, isNonInteractive } from './environment.js';
import { ExitCode } from './exit-codes.js';
import { Failure, notImplemented } from './failure.js';
import { formatLedger, serveMcp } from './mcp.js';
import { Operations } from './operations.js';

/** Ends the command with this exit code; anything worth saying has already been printed. */
export class ExitWith extends Data.TaggedError('ExitWith')<{ readonly code: ExitCode }> {}

const json = Flag.Boolean('json').pipe(
  Flag.withDescription('Print machine-readable JSON to stdout'),
  Flag.withDefault(false),
);

const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));

/** Prints a failure (to stderr, or as JSON on stdout with --json) and exits with its code. */
const handle =
  (asJson: boolean) =>
  <A, R>(effect: Effect.Effect<A, Failure | ExitWith, R>): Effect.Effect<A, ExitWith, R> =>
    effect.pipe(
      Effect.catchTag('Failure', (failure) =>
        (asJson
          ? printJson({
              ok: false,
              error: { reason: failure.reason, message: failure.message, exitCode: failure.code },
            })
          : Console.error(`screw-bugs: ${failure.message}`)
        ).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: failure.code })))),
      ),
    );

const stub = (name: string, description: string) =>
  Command.make(name, { json }, (flags) =>
    handle(flags.json)(Effect.fail(notImplemented(name))),
  ).pipe(Command.withDescription(description));

const formatDoctorHuman = (report: DoctorReport): string =>
  report.checks
    .flatMap((check) => [
      `${check.ok ? '✓' : '✗'} ${check.id.padEnd(8)} ${check.detail}`,
      ...(check.fix
        ? [
            `           Fix: ${check.fix.action}`,
            ...(check.fix.command ? [`           Run: ${check.fix.command}`] : []),
            `           Why: ${check.fix.why}`,
          ]
        : []),
    ])
    .join('\n');

const doctor = Command.make('doctor', { json }, (flags) =>
  Effect.gen(function* () {
    const report = yield* (yield* Operations).doctor;
    yield* flags.json ? printJson(report) : Console.log(formatDoctorHuman(report));
    if (!report.ok) return yield* new ExitWith({ code: ExitCode.NotReady });
  }),
).pipe(
  Command.withDescription(
    'Check that this machine can run screw-bugs. Reports what is missing and how to fix it; installs nothing.',
  ),
);

const run = Command.make(
  'run',
  {
    json,
    url: Flag.String('url').pipe(Flag.withDescription('URL of the app to test'), Flag.optional),
    instructions: Flag.String('instructions').pipe(
      Flag.withDescription('What to test, in plain language'),
      Flag.optional,
    ),
    device: Flag.ChoiceWithValue('device', [
      ['desktop', 'desktop'],
      ['mobile', 'mobile'],
    ] as const).pipe(Flag.optional),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const ops = yield* Operations;
        const { jobId, runDir } = yield* ops.startRun(
          {
            url: Option.getOrUndefined(flags.url),
            instructions: Option.getOrUndefined(flags.instructions),
            device: Option.getOrUndefined(flags.device),
          },
          { requireConfig: isNonInteractive() },
        );
        yield* flags.json
          ? printJson({ ok: true, jobId, runDir })
          : Console.log(`Started job ${jobId}\n${runDir}`);
      }),
    ),
).pipe(Command.withDescription('Start a QA run against a URL'));

const status = Command.make('status', { json, jobId: Argument.String('job-id') }, (flags) =>
  handle(flags.json)(
    Effect.gen(function* () {
      const { ledger, runDir } = yield* (yield* Operations).runStatus(flags.jobId);
      yield* flags.json
        ? printJson({ ok: true, ledger, runDir })
        : Console.log(`${formatLedger(ledger)}\n${runDir}`);
    }),
  ),
).pipe(Command.withDescription('Show the state and case results of a run'));

const answer = Command.make(
  'answer',
  {
    json,
    jobId: Argument.String('job-id'),
    questionId: Argument.String('question-id'),
    text: Argument.String('answer'),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        yield* (yield* Operations).answer(flags);
        yield* flags.json ? printJson({ ok: true }) : Console.log('Answer sent.');
      }),
    ),
).pipe(Command.withDescription('Answer a question a waiting run has asked'));

const mcp = Command.make('mcp', {}, () => serveMcp).pipe(
  Command.withDescription('Serve the screw-bugs MCP server over stdio, for coding agents'),
);

const analytics = Command.make(
  'analytics',
  { json, setting: Argument.String('on|off').pipe(Argument.optional) },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        if (Option.isSome(flags.setting))
          return yield* notImplemented(`analytics ${flags.setting.value}`);
        const enabled = analyticsEnabled();
        yield* flags.json
          ? printJson({ ok: true, enabled, envVar: 'SCREW_BUGS_ANALYTICS' })
          : Console.log(
              `Analytics are ${enabled ? 'on' : 'off'}. They are opt-in: set SCREW_BUGS_ANALYTICS=1 to turn them on. DO_NOT_TRACK=1 always turns them off.`,
            );
      }),
    ),
).pipe(Command.withDescription('Show whether anonymous usage analytics are on (off by default)'));

export const root = Command.make('screw-bugs').pipe(
  Command.withDescription('Local browser QA for coding agents, people and CI.'),
  Command.withSubcommands([
    doctor,
    run,
    status,
    answer,
    mcp,
    stub('init', 'Set up screw-bugs in this project (writes screw-bugs.json)'),
    stub('accounts', 'Manage the test accounts runs can log in with'),
    stub('report', 'Open or export the report of a run'),
    stub('share', 'Share a report through screw-bugs Cloud'),
    stub('runs', 'List recent runs in this project'),
    analytics,
  ]),
);
