import { Schema } from 'effect';
import { TOOL_PREFIX, type Session, type ToolCall } from './claude.ts';

/*
 * The parts of a run folder's JSON files the harness reads. e2e runs plain .ts on Node and cannot
 * import src at runtime, so these mirror `CaseLedger` and `JobRecord` in src/schema.
 */

export const CaseStatus = Schema.Literals(['passed', 'failed', 'blocked', 'not_verified']);
export type CaseStatus = typeof CaseStatus.Type;

export const CaseOnDisk = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: CaseStatus,
  reason: Schema.optionalKey(Schema.String),
  step: Schema.optionalKey(Schema.Number),
  evidence: Schema.Array(Schema.String),
});
export type CaseOnDisk = typeof CaseOnDisk.Type;

export const LedgerOnDisk = Schema.Struct({
  jobId: Schema.String,
  state: Schema.String,
  cases: Schema.Array(CaseOnDisk),
  error: Schema.optionalKey(Schema.String),
});
export type LedgerOnDisk = typeof LedgerOnDisk.Type;

export const JobOnDisk = Schema.Struct({
  jobId: Schema.String,
  createdAt: Schema.String,
  spec: Schema.Struct({ url: Schema.String }),
});
export type JobOnDisk = typeof JobOnDisk.Type;

/** A run folder found in the scenario's project after the session. */
export interface RunOnDisk {
  readonly jobId: string;
  /** Absolute path of `.screw-bugs/runs/<jobId>/` in the scenario's project. */
  readonly dir: string;
  readonly job: JobOnDisk | undefined;
  readonly ledger: LedgerOnDisk | undefined;
  /** Whether the run folder has `report.html`, which every ended run writes. */
  readonly hasReport: boolean;
}

/** The report file name in a run folder (`runFiles.html` in src/schema; e2e runs plain .ts). */
export const REPORT_FILE = 'report.html';

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface Scenario {
  readonly name: string;
  readonly prompt: (siteUrl: string) => string;
  /** Outcome checks for this scenario, on top of the ones every scenario gets. */
  readonly expect: (runs: ReadonlyArray<RunOnDisk>) => ReadonlyArray<Check>;
}

/*
 * Prompts read like something a user would type. They name the pages and controls, as a user
 * who knows their app would, because Claude has no way to look at the site other than through
 * screw-bugs (no browser, no file or web tools). Checks are about outcomes, never wording or
 * step counts: Claude may split cases differently or retry after a mistake.
 */

const cases = (runs: ReadonlyArray<RunOnDisk>) => runs.flatMap((run) => run.ledger?.cases ?? []);

const statusCount = (runs: ReadonlyArray<RunOnDisk>, status: CaseStatus) =>
  cases(runs).filter((c) => c.status === status).length;

const summary = (runs: ReadonlyArray<RunOnDisk>) =>
  cases(runs)
    .map((c) => `${c.id}: ${c.status}`)
    .join(', ') || 'no cases';

export const scenarios: ReadonlyArray<Scenario> = [
  {
    name: 'signup',
    prompt: (url) =>
      `My app is running at ${url}. The signup page is /signup: it has Name, Email and ` +
      `Password fields and a "Create account" button, and after signing up with valid details ` +
      `you should see a welcome message. Use screw-bugs to test the signup flow and tell me ` +
      `what you found.`,
    expect: (runs) => [
      {
        name: 'The planted signup bug is caught (at least one failed case)',
        ok: statusCount(runs, 'failed') > 0,
        detail: summary(runs),
      },
    ],
  },
  {
    name: 'navigation',
    prompt: (url) =>
      `Can you use screw-bugs to check that the main pages of my site at ${url} load and that ` +
      `the navigation works? The header has links to Home, Pricing, Blog, Contact and ` +
      `Sign up. Report what you found.`,
    expect: (runs) => [
      {
        name: 'The broken Blog link is caught (at least one failed or blocked case)',
        ok: statusCount(runs, 'failed') + statusCount(runs, 'blocked') > 0,
        detail: summary(runs),
      },
      {
        name: 'Working pages pass (at least one passed case)',
        ok: statusCount(runs, 'passed') > 0,
        detail: summary(runs),
      },
    ],
  },
  {
    name: 'contact',
    prompt: (url) =>
      `Please make sure the contact form on ${url}/contact works. You fill in "Your email" ` +
      `and "Message", press "Send message", and a thank-you note should appear. Use ` +
      `screw-bugs and let me know how it went.`,
    expect: (runs) => {
      // The last run is the one that counts: Claude may fix its own cases and run again.
      const last = runs.at(-1);
      const lastCases = last?.ledger?.cases ?? [];
      return [
        {
          name: 'The working contact flow passes (every case in the last run passed)',
          ok: lastCases.length > 0 && lastCases.every((c) => c.status === 'passed'),
          detail: last ? summary([last]) : 'no runs',
        },
      ];
    },
  },
];

const toolName = (call: ToolCall) => call.name.slice(TOOL_PREFIX.length);

/** Absolute paths (POSIX or Windows) on their own line are allowed on top of the sentences. */
const isPath = (line: string) => /^(\/|[A-Za-z]:\\)\S*$/.test(line.trim());

/** Sentences end in . ! or ? followed by a space or the end, so `ledger.json` is not two. */
const sentences = (text: string) => text.split(/[.!?](?=\s|$)/).filter((s) => s.trim()).length;

/**
 * run_status lists the cases that did not pass, one `- ` line each: at most 5 plus an
 * "and N more" line, each reason cut to 150 characters (`formatNotPassing` in src/cli/mcp.ts).
 */
const isCaseLine = (line: string) => line.startsWith('- ');
const MAX_CASE_LINES = 6;
const MAX_CASE_LINE = 220;

/** Why a reply is not short, or undefined when it is. */
export const replyProblem = (reply: string): string | undefined => {
  const lines = reply.split('\n').filter((line) => line.trim() && !isPath(line));
  if (/<\/?[a-z][^>]*>/i.test(lines.join(' '))) return 'contains HTML';
  const caseLines = lines.filter(isCaseLine);
  if (caseLines.length > MAX_CASE_LINES) return `${caseLines.length} case lines`;
  const longCase = caseLines.find((line) => line.length > MAX_CASE_LINE);
  if (longCase) return `a case line of ${longCase.length} characters`;
  const text = lines.filter((line) => !isCaseLine(line)).join(' ');
  if (text.length > 400) return `${text.length} characters`;
  const count = sentences(text);
  if (count > 3) return `${count} sentences`;
  return undefined;
};

/** Checks every scenario gets: how Claude used the tools and whether the runs finished. */
export const commonChecks = (
  session: Session,
  runs: ReadonlyArray<RunOnDisk>,
): ReadonlyArray<Check> => {
  const calls = session.toolCalls.filter((call) => call.name.startsWith(TOOL_PREFIX));
  const names = calls.map(toolName);
  const firstStart = names.indexOf('start_run');
  const long = calls.flatMap((call) => {
    const problem = call.reply === undefined ? undefined : replyProblem(call.reply);
    return problem ? [`${toolName(call)}: ${problem}`] : [];
  });
  const unfinished = runs.filter((run) => !run.ledger || run.ledger.state !== 'finished');
  const unreported = runs.filter((run) => !run.hasReport);
  return [
    {
      name: 'Claude finished and answered',
      ok:
        session.exitCode === 0 &&
        !session.timedOut &&
        session.result?.is_error === false &&
        Boolean(session.result.result?.trim()),
      detail: session.timedOut
        ? 'timed out'
        : `exit code ${session.exitCode}${session.result?.is_error ? ', result is an error' : ''}`,
    },
    {
      name: 'Claude called start_run, then run_status',
      ok: firstStart >= 0 && names.indexOf('run_status', firstStart) > firstStart,
      detail: names.join(' → ') || 'no screw-bugs calls',
    },
    {
      name: 'Every screw-bugs reply is short (≤ ~2 sentences plus paths and case lines, no HTML)',
      ok: long.length === 0,
      detail: long.length ? long.join('; ') : `${calls.length} replies checked`,
    },
    {
      name: 'Every started run finished, with ledger.json on disk',
      ok: runs.length > 0 && unfinished.length === 0,
      detail:
        runs.length === 0
          ? 'no run folders'
          : runs.map((run) => `${run.jobId}: ${run.ledger?.state ?? 'no ledger.json'}`).join(', '),
    },
    {
      name: `Every run wrote ${REPORT_FILE}`,
      ok: runs.length > 0 && unreported.length === 0,
      detail:
        runs.length === 0
          ? 'no run folders'
          : unreported.length
            ? `missing in ${unreported.map((run) => run.jobId).join(', ')}`
            : `${runs.length} reports`,
    },
  ];
};
