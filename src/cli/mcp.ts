import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Duration, Effect, Option, Path, Schedule, Schema } from 'effect';
import { describeOnScreen } from '../core/index.js';
import { LEDGER_FILE } from '../store-local/index.js';
import {
  CaseSpec,
  Device,
  type CaseEntry,
  type CaseLedger,
  type CaseStatus,
  type DoctorCheck,
  type DoctorReport,
  type EvidenceCase,
  type EvidencePack,
  Findings,
  JobAccount,
  JobTrigger,
  type JudgedCase,
  type JudgedLedger,
  type PlacedMark,
  progressText,
  REASON_MAX,
} from '../schema/index.js';
import type { Failure } from './failure.js';
import {
  type FindingsResult,
  MAX_SIGN_IN_WAIT_SECONDS,
  MAX_WAIT_SECONDS,
  Operations,
  type SignInWait,
} from './operations.js';
import { PackageInfo } from './package-info.js';
import { ReportServer } from './report-server.js';
import { ServeAgain } from './serve-again.js';
import { UpdateCheck } from './update-check.js';

/*
 * Replies are one or two plain sentences plus file paths. Never page snapshots, DOM or logs: the
 * caller is a coding agent with a limited context window, and the details live in the run folder.
 * Two exceptions. run_status for an ended run gives a compact evidence pack: per case its status
 * and reason, screenshot IDs, timecodes, a few page facts and the steps whose element did not show
 * on the screen (see `formatEvidence`), each field capped; the full pack is evidence.json. start_run whose upload files are missing or
 * unusable starts nothing and lists the files needed, one line each (`formatFilesNeeded`), then
 * one sentence asking the agent to create them, then the project folder. start_run whose test
 * account has no session to start from starts nothing either: one sentence, then the link of the
 * sign-in it opened for the user, then `accounts.json`; with `waitSeconds` it first waits for the
 * user to save that sign-in, then starts the run (a normal reply), or says it was cancelled.
 * Wherever the report is given, it is its URL on the report server (127.0.0.1, the tailnet or
 * `SCREW_BUGS_REPORT_HOST`'s host, see `reportHost`) in place of
 * its path, for browsers built into coding tools, which cannot open file:// pages and whose file
 * viewers do not play its video; the path only when there is no URL. Then the run's walkthrough
 * (`walkthrough.html`), when it has one, the same way, and the reply's sentence names it as the
 * place to watch the run.
 */

const input = <S extends Schema.Top & Schema.Codec<unknown, unknown, never, never>>(schema: S) =>
  Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));

const reply = (text: string, paths: ReadonlyArray<string> = []): CallToolResult => ({
  content: [{ type: 'text', text: [text, ...paths].join('\n') }],
});

const replyFailure = (failure: Failure): CallToolResult => ({
  ...reply(failure.message, failure.paths),
  isError: true,
});

const trimPeriod = (text: string) => text.replace(/\.$/, '');

const fixesOf = (checks: ReadonlyArray<DoctorCheck>) =>
  checks
    .flatMap((c) => (c.fix ? [c.fix] : []))
    .map(
      (f) => `${f.command ? `run \`${f.command}\`` : trimPeriod(f.action)} (${trimPeriod(f.why)})`,
    )
    .join('; ');

const problemsOf = (checks: ReadonlyArray<DoctorCheck>) =>
  checks.map((c) => trimPeriod(c.detail)).join('; ');

export const formatDoctor = (report: DoctorReport): string => {
  const failing = report.checks.filter((c) => !c.ok);
  if (!report.ok) return `Not ready: ${problemsOf(failing)}. To fix: ${fixesOf(failing)}.`;
  const ready = `Ready: ${report.checks
    .filter((c) => c.ok)
    .map((c) => c.detail)
    .join(', ')}.`;
  // Only warnings are left: say what is missing and how to fix it, in one more sentence.
  return failing.length === 0
    ? ready
    : `${ready} Warning: ${problemsOf(failing)}; to fix, ${fixesOf(failing)}.`;
};

/** A ledger as a reply reads it: the code's, or with the agent's findings (`judgedLedger`). */
export type ShownLedger = CaseLedger | JudgedLedger;

/** What is wrong with a case its agent's findings mark failed; undefined for any other. */
const failedByAgent = (c: CaseEntry | JudgedCase): string | undefined =>
  'agentFailed' in c ? c.agentFailed : undefined;

/** Why the agent's findings mark a case passed that the code failed; undefined for any other. */
const passedByAgent = (c: CaseEntry | JudgedCase): string | undefined =>
  'agentPassed' in c ? c.agentPassed : undefined;

/**
 * `Job … is finished: 3 passed, 2 failed (1 by the agent's review), 0 blocked, 0 not verified.`
 * The counts are the statuses results show: a case the agent's findings mark failed is failed,
 * one they mark passed is passed (`3 passed (1 by the agent's review), …`).
 * A running job also says where it is (`progressText`): `Job … is running case 2 of 3
 * (reply-maya), step 4 (click): …`.
 */
export const formatLedger = (ledger: ShownLedger): string => {
  const where = progressText(ledger);
  return (
    `Job ${ledger.jobId} is ${ledger.state.replaceAll('_', ' ')}` +
    `${where === undefined ? '' : ` ${where}`}: ${countsText(ledger)}.`
  );
};

/** `3 passed, 2 failed (1 by the agent's review), 0 blocked, 0 not verified`. */
const countsText = (ledger: ShownLedger): string => {
  const count = (status: string) => ledger.cases.filter((c) => c.status === status).length;
  const byAgent = ledger.cases.filter((c) => failedByAgent(c) !== undefined).length;
  const passedBy = ledger.cases.filter((c) => passedByAgent(c) !== undefined).length;
  return (
    `${count('passed')} passed${passedBy > 0 ? ` (${passedBy} by the agent's review)` : ''}, ` +
    `${count('failed')} failed${byAgent > 0 ? ` (${byAgent} by the agent's review)` : ''}, ` +
    `${count('blocked')} blocked, ${count('not_verified')} not verified`
  );
};

/** A run counts as passed only when it finished and every case passed. */
export const allPassed = (ledger: ShownLedger): boolean =>
  ledger.state === 'finished' && ledger.cases.every((c) => c.status === 'passed');

/** Screenshot IDs and timecodes listed per case; evidence.json has them all. */
export const SHOTS_LISTED = 8;
export const TIMECODES_LISTED = 12;

/** Free text on one line, cut to `max` characters. */
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

const capped = (values: ReadonlyArray<string | number>, max: number) =>
  values.length > max
    ? `${values.slice(0, max).join(' ')} +${values.length - max}`
    : values.join(' ');

const isOver = (ledger: ShownLedger) => ledger.state === 'finished' || ledger.state === 'errored';

/**
 * The first line of a listed case: `- <id> (<status>): <reason>`. A case the agent's findings
 * mark failed or passed gives the agent's verdict and the code's result as its reason, then the
 * code's own; any other passed case has none.
 */
const caseLine = (c: {
  readonly id: string;
  readonly status: string;
  readonly reason?: string;
  readonly agentFailed?: string;
  readonly agentPassed?: string;
  readonly checkStatus?: CaseStatus;
}) => {
  const verdict = c.agentFailed ?? c.agentPassed;
  const reason =
    verdict !== undefined
      ? `agent's review: ${verdict} (${checksNote(c.checkStatus ?? 'passed')})` +
        (c.reason?.trim() ? `; ${c.reason}` : '')
      : c.reason;
  return (
    `- ${c.id} (${c.status.replace('_', ' ')})` +
    ((c.status !== 'passed' || c.agentPassed !== undefined) && reason?.trim()
      ? `: ${oneLine(reason, REASON_MAX)}`
      : '')
  );
};

/** The checks' result beside the agent's verdict: `checks passed`, `checks: blocked`. */
const checksNote = (status: CaseStatus) =>
  status === 'passed' ? 'checks passed' : `checks: ${status.replace('_', ' ')}`;

/**
 * The second line of a listed case: what an agent needs to write it up and the IDs its findings
 * may use. Short fields, each capped: the deciding step and when, screenshot IDs, timecodes (ms
 * into the session video), where the page was, HTTP errors and (for a case that did not pass)
 * visible text near where it stopped and the start of the first visible frame's text, and how
 * many images and links the page showed (evidence.json lists them).
 */
const detailLine = (c: EvidenceCase): string | undefined => {
  const decided = c.steps.find((s) => s.state === 'decided');
  const facts = c.facts;
  const fields = [
    decided?.startMs !== undefined ? `step ${decided.index} at ${decided.startMs} ms` : undefined,
    c.shots.length > 0
      ? `shots ${capped(
          c.shots.map((s) => s.id),
          SHOTS_LISTED,
        )}`
      : undefined,
    c.timecodes.length > 0 ? `timecodes ${capped(c.timecodes, TIMECODES_LISTED)}` : undefined,
    facts ? `url ${oneLine(facts.url, 100)}` : undefined,
    facts && facts.httpErrors.length > 0
      ? `http ${facts.httpErrors
          .slice(0, 2)
          .map((e) => `${e.status} ${oneLine(e.url, 60)}`)
          .join(', ')}`
      : undefined,
    facts?.text && c.status !== 'passed' ? `text "${oneLine(facts.text, 100)}"` : undefined,
    facts?.frames?.[0]?.text && c.status !== 'passed'
      ? `frame "${oneLine(facts.frames[0].text, 100)}"`
      : undefined,
    facts?.images !== undefined || facts?.links !== undefined
      ? `${facts.images?.length ?? 0} images, ${facts.links?.length ?? 0} links in evidence.json`
      : undefined,
  ].filter((field): field is string => field !== undefined);
  return fields.length > 0 ? `  ${fields.join('; ')}` : undefined;
};

/**
 * One line per step whose element code measured as not showing on the screen (see `OnScreen`):
 * data, not a verdict, for the agent to compare with that step's screenshot.
 */
const flagLines = (c: EvidenceCase): ReadonlyArray<string> =>
  c.steps.flatMap((step) => {
    const seen = step.onScreen === undefined ? undefined : describeOnScreen(step.onScreen);
    return seen === undefined
      ? []
      : [
          `  step ${step.index} (${oneLine(step.text, 100)}): ${oneLine(seen, 150)}` +
            (step.shot !== undefined ? `; shot ${step.shot}` : ''),
        ];
  });

/**
 * After the counts of an ended run, the compact evidence pack: every case, two lines each and a
 * line per flagged step (see `flagLines`), cases that did not pass first, then passed ones with
 * flags, then the rest; and a line for a video that is missing or incomplete.
 */
export const formatEvidence = (ledger: ShownLedger, pack: EvidencePack): ReadonlyArray<string> => {
  if (!isOver(ledger)) return [];
  const flagged = (c: EvidenceCase) => flagLines(c).length > 0;
  // Statuses as results show them: a case the agent's findings mark failed sorts with failures,
  // one they mark passed with the passed cases that have something to say (before the rest).
  const judged = new Map(ledger.cases.map((c) => [c.id, c]));
  const cases = pack.cases.map((c) => {
    const shown = judged.get(c.id);
    const agentFailed = shown && failedByAgent(shown);
    const agentPassed = shown && passedByAgent(shown);
    return agentFailed !== undefined
      ? { ...c, status: 'failed' as const, checkStatus: c.status, agentFailed }
      : agentPassed !== undefined
        ? { ...c, status: 'passed' as const, checkStatus: c.status, agentPassed }
        : c;
  });
  const noted = (c: (typeof cases)[number]) => flagged(c) || 'agentPassed' in c;
  const ordered = [
    ...cases.filter((c) => c.status !== 'passed'),
    ...cases.filter((c) => c.status === 'passed' && noted(c)),
    ...cases.filter((c) => c.status === 'passed' && !noted(c)),
  ];
  const lines = ordered
    .flatMap((c) => [caseLine(c), detailLine(c), ...flagLines(c)])
    .filter((line): line is string => line !== undefined);
  const videos = pack.videos.flatMap((v) =>
    v.problem ? [`Video missing or incomplete: ${oneLine(v.problem, REASON_MAX)}`] : [],
  );
  return [...lines, ...videos];
};

/**
 * One line per case that did not pass, and per case the agent's findings passed, for a run without
 * an evidence pack.
 */
export const formatNotPassing = (ledger: ShownLedger): ReadonlyArray<string> =>
  isOver(ledger)
    ? ledger.cases
        .filter((c) => c.status !== 'passed' || passedByAgent(c) !== undefined)
        .map(caseLine)
    : [];

/** How a reply gives the walkthrough: its URL, or its path when there is no URL. */
export type WalkthroughLink = 'url' | 'path';

/**
 * The counts sentence, saying where to watch the run: in its walkthrough, when it has one, or
 * while it is going, in its `live.html` (`live`).
 */
export const countsSentence = (
  ledger: ShownLedger,
  walkthrough: WalkthroughLink | undefined,
  live?: WalkthroughLink,
): string => {
  const counts = formatLedger(ledger);
  const below = (link: WalkthroughLink) => `(the ${link === 'url' ? 'URL' : 'path'} below)`;
  return walkthrough !== undefined
    ? `${trimPeriod(counts)}; watch it step by step in walkthrough.html ${below(walkthrough)}.`
    : live !== undefined
      ? `${trimPeriod(counts)}; follow it as it runs in live.html ${below(live)}.`
      : counts;
};

/**
 * A status reply: the counts (and where to watch the run, when it has a walkthrough), then the
 * evidence pack (see `formatEvidence`).
 */
export const formatStatus = (
  ledger: ShownLedger,
  pack?: EvidencePack,
  walkthrough?: WalkthroughLink,
  live?: WalkthroughLink,
): string =>
  [
    countsSentence(ledger, walkthrough, live),
    ...(pack ? formatEvidence(ledger, pack) : formatNotPassing(ledger)),
  ].join('\n');

/** Highlights that could not be drawn, for the agent to name better and submit again. */
const unplacedLine = (marks: FindingsResult['marks']): string | undefined => {
  const all = Object.entries(marks).flatMap(([shot, placed]) =>
    placed.map((mark: PlacedMark) => ({ shot, mark })),
  );
  const missed = all.filter(({ mark }) => mark.box === undefined);
  if (missed.length === 0) return undefined;
  const listed = missed
    .slice(0, 3)
    .map(({ shot, mark }) => `${shot} ${mark.target}: ${mark.problem ?? 'not found'}`)
    .join('; ');
  return (
    `${missed.length} of ${all.length} highlights could not be drawn (${oneLine(listed, 300)}` +
    `${missed.length > 3 ? '; …' : ''}); the report says so in words.`
  );
};

/**
 * When the findings mark cases failed or passed, the counts they make: `with them it is 3 passed,
 * 2 failed (1 by the agent's review), 0 blocked, 0 not verified; `. Empty otherwise.
 */
const agentCounts = (judged: JudgedLedger): string => {
  if (!judged.cases.some((c) => c.agentFailed !== undefined || c.agentPassed !== undefined))
    return '';
  return `with them it is ${countsText(judged)}; `;
};

/**
 * The reply to saved findings: one sentence (naming the walkthrough as the place to watch the run,
 * when the reply gives it), maybe one about highlights, then the paths.
 */
export const formatFindings = (result: FindingsResult, walkthrough?: WalkthroughLink): string =>
  [
    `Findings saved for job ${result.jobId}; ${agentCounts(result.judged)}${
      !result.reportPath
        ? 'the report shows them once it is written.'
        : walkthrough === undefined
          ? 'the report now shows them.'
          : // "links": the report's and the walkthrough's may each be a URL or a path.
            'the report now shows them, and walkthrough.html plays the run step by step (the links below).'
    }`,
    unplacedLine(result.marks),
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n');

const StartRunInput = Schema.Struct({
  url: Schema.NonEmptyString.annotate({
    description: 'http or https URL of the app to test; relative goto URLs resolve against it.',
  }),
  summary: Schema.String.annotate({
    description:
      'Your high-level summary of what these cases test and why, for a human reader; not steps. ' +
      'Example: "New users can sign up, and a taken email gets a clear error."',
  }).check(Schema.makeFilter((text) => (text.trim() ? undefined : 'Must not be blank'))),
  title: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'A short name for this run, one line of at most 80 characters, shown as the report heading. ' +
        'Example: "Checkout on mobile".',
    }),
  ),
  trigger: JobTrigger.annotate({
    description:
      'What started this run: where the request came from and the request itself, verbatim. ' +
      'Examples: {"source":"local-agent","prompt":"make sure signup still works after my refactor"} ' +
      '(the user asked you directly); {"source":"slack","prompt":"<the message>","url":"<link to ' +
      'the message>"}; {"source":"github","prompt":"<the comment>","url":"<link to the comment>"}.',
  }),
  cases: Schema.optionalKey(
    Schema.Array(CaseSpec).annotate({
      description:
        'Cases to run in order, one after another in one browser session (cookies and storage ' +
        'carry over), recorded as one video. Give each a "success" sentence saying what success ' +
        'looks like. Every case starts at the job URL (or its first goto), unless it has ' +
        '"continue":true: then it starts on the page the case before it ended on, such as a page ' +
        'an earlier case generated, so each check can be a case of its own (not on the first case). ' +
        'Omit for one "page loads" case ' +
        '(loads the URL, passes without an HTTP error, takes a screenshot). Step examples: ' +
        '{"action":"goto","url":"/login"}, ' +
        '{"action":"goto","url":"/no-such-page","status":404} (for a page that must answer with ' +
        'an error status, such as a not-found page: that exact status passes, any other fails, ' +
        '200 included; without status an HTTP error fails the case), ' +
        '{"action":"fill","target":{"label":"Email"},"value":"a@b.co"}, ' +
        '{"action":"click","target":{"role":"button","name":"Sign in"}}, ' +
        '{"action":"hover","target":{"text":"Hi there"}} (moves the pointer over it, for controls ' +
        "that only show on hover, such as a message's Reply button; it stays there), " +
        '{"action":"press","key":"Enter"}, {"action":"expectText","text":"Welcome"}, ' +
        '{"action":"expectNoText","text":"Acme"} (passes when it does not show as text, image ' +
        'alt text or ARIA label, in the page and its frames, or with frame or target only there), ' +
        '{"action":"expectUrl","includes":"/dashboard"}, {"action":"screenshot","name":"home"}, ' +
        '{"action":"reload"} (also takes status), ' +
        '{"action":"upload","target":{"role":"button","name":"Upload"},"files":[{"path":"fixtures/resume.pdf","about":"A 2-page PDF résumé of a fictional designer"}]}, ' +
        '{"action":"waitFor","target":{"css":".restyling"},"state":"detached"} (state visible, ' +
        'hidden, attached or detached; default visible), ' +
        '{"action":"scroll","to":"bottom"} (exactly one of target, to "top"/"bottom", or by ' +
        'pixels; then a screenshot of what is in view), ' +
        '{"action":"expectLink","target":{"role":"link","name":"LinkedIn"},"href":"linkedin.com/in/"} ' +
        '(match contains, the default, or exact; the link is not followed). Targets: role (with ' +
        'name), text, label, alt (an image\'s alt text, such as {"alt":"Acme logo"}) or css. ' +
        'Inside an <iframe>, give the frame like a target: ' +
        '{"action":"click","target":{"frame":{"css":"iframe.preview"},"text":"Contact"}}, ' +
        '{"action":"expectText","frame":{"css":"iframe.preview"},"text":"Hi, I\'m Nadia"}, ' +
        '{"action":"scroll","frame":{"css":"iframe.preview"},"by":800}; frames inside frames ' +
        'as a list, outermost first. ' +
        'Steps that wait (all but screenshot) take ' +
        'timeoutMs (100-180000; default 5000 for elements and text, 15000 for page loads), such as ' +
        '{"action":"expectText","text":"Your portfolio is ready","timeoutMs":120000} for slow work. ' +
        'Upload paths are relative to the project this server runs in; you create those files ' +
        'yourself (such as in fixtures/), with synthetic content and no real personal data, and ' +
        'they are sent to the site under test. Each must match its extension (a real PDF for ' +
        '.pdf); to test an invalid file on purpose, give {"path":"fixtures/fake.pdf",' +
        '"allowMismatch":true}. ' +
        'A case is failed when an expectation does not hold, blocked when a step cannot run. ' +
        'Expectations must prove the behavior: assert what only shows when it worked (or failed), ' +
        'such as the exact success or error message or a URL change, never text that is always ' +
        'on the page. Good, after clicking "Create account": ' +
        '{"action":"expectText","text":"Welcome, Ada! Your account is ready."}. ' +
        'Bad: {"action":"expectText","text":"Email"} (a field label, there before and after).',
    }),
  ),
  device: Schema.optionalKey(Device),
  account: Schema.optionalKey(
    JobAccount.annotate({
      description:
        'Leave it out to run signed out: a fresh browser with no cookies or storage, even when ' +
        'accounts are saved (for public pages, the sign-up or sign-in flow itself, or what a ' +
        'visitor sees). Give it to run signed in as a test account: ' +
        'the label of one in .screw-bugs/accounts.json (in the ' +
        'project; read it first, to pick the one whose about fits, such as a user on a trial or a ' +
        'paying one), or {"label":"paid-user","about":"Pro plan, paying monthly"} for one the ' +
        'user signs in to first. Every case starts signed in. When it has no saved session for ' +
        "this URL's origin, nothing starts and the reply gives a link: show it to the user, who " +
        'signs in there, then start the same job again (with waitSeconds to wait for the save). ' +
        'The sign-in opens the app at once, so when the account the cases need is not in ' +
        'accounts.json, get the app running and that user in place first, then start the job ' +
        'before the rest of your preparation, and the user signs in while you prepare. If its ' +
        'session stopped working (the run lands on a sign-in page), give ' +
        '{"label":…,"renew":true} once to have the user sign in again.',
    }),
  ),
  waitSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_SIGN_IN_WAIT_SECONDS })).annotate({
      description:
        `0-${MAX_SIGN_IN_WAIT_SECONDS}, default 0. If the account still needs the user to sign ` +
        'in, wait up to this many seconds for them to press Save sign-in, then start the run. ' +
        'The link reaches the user only in a reply, so first call with 0 to get it and show it, ' +
        'then call again with waitSeconds.',
    }),
  ),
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

const SubmitFindingsInput = Schema.Struct({
  jobId: Schema.NonEmptyString,
  findings: Findings.annotate({
    description:
      'Your write-up, from run_status: a one-sentence headline, fixes (most important first, by ' +
      'case ID), per case what you did, what worked and what did not, highlights (an element on ' +
      'one of its screenshot IDs, named like a step target, red for a problem, green for as ' +
      'expected; region marks only a part of it, such as text in a picture) and key moments (its ' +
      'timecodes), per fix its evidence (marks on screenshots of any case, shown side by side ' +
      'under the fix: give every mismatch both sides). Look at the screenshots: every fix must ' +
      'say what shows it, by evidence, else video (a moment only the video shows), else notShown ' +
      '(how you saw it, when nothing in this run shows it), or the findings are refused; never ' +
      'give a screenshot that does not show the problem. Also what you did not test and why (notTested: ' +
      'what and why, and the caseId of a case that did not finish and left it untested; a ' +
      'passing run covers only what its cases did), and next tests. Short ' +
      'texts and capped lists; see the field limits. Use only IDs and timecodes ' +
      "from run_status. The run's checks decide statuses; you can mark a case failed (its " +
      'failed: what is wrong), whenever your own evidence (a database, logs, the screenshots) ' +
      'shows it did not do what its success says, even if its checks passed. A case passed ' +
      '(its passed) only when the project allows it: see that field.',
  }),
});

const AnswerQuestionInput = Schema.Struct({
  jobId: Schema.NonEmptyString,
  questionId: Schema.NonEmptyString,
  answer: Schema.String,
});

/** How often `start_run` sends progress while it waits for a sign-in. */
export const SIGN_IN_PROGRESS_INTERVAL = Duration.seconds(15);

/**
 * While `start_run` waits for a sign-in, a progress notification with the link every
 * `SIGN_IN_PROGRESS_INTERVAL`, when the client asked for progress (`progressToken`). Clients that
 * time a call out unless it makes progress keep waiting; Claude Code shows the message as the
 * tool's one-line status, which may cut the link, so the reply that gives it stays the way to
 * reach the user.
 */
const signInProgress =
  (request: {
    readonly _meta?: { readonly progressToken?: string | number | undefined } | undefined;
    readonly notify: (notification: {
      method: 'notifications/progress';
      params: { progressToken: string | number; progress: number; message: string };
    }) => Promise<void>;
  }) =>
  (wait: SignInWait): Effect.Effect<void> => {
    const token = request._meta?.progressToken;
    if (token === undefined) return Effect.void;
    let progress = 0;
    // Boundary: the MCP SDK sends notifications through promises.
    const send = Effect.promise(() =>
      request
        .notify({
          method: 'notifications/progress',
          params: {
            progressToken: token,
            progress: ++progress,
            message:
              `Waiting for the user to sign in to test account "${wait.label}" and press ` +
              `Save sign-in: ${wait.link}`,
          },
        })
        .catch(() => undefined),
    );
    return send.pipe(Effect.repeat(Schedule.spaced(SIGN_IN_PROGRESS_INTERVAL)), Effect.asVoid);
  };

/** The MCP server: exactly five tools, each a thin call into `Operations`. */
export const makeMcpServer = Effect.gen(function* () {
  const ops = yield* Operations;
  const path = yield* Path.Path;
  const { name, version } = yield* PackageInfo;
  const reportServer = yield* Effect.serviceOption(ReportServer);
  const updateCheck = yield* Effect.serviceOption(UpdateCheck);
  const serveAgain = yield* ServeAgain;
  // Sent once, when a session connects: a newer version already known from the cache, and how to
  // serve report links again when they stop answering.
  const notice = Option.isSome(updateCheck) ? yield* updateCheck.value.notice : undefined;
  const instructions =
    [notice, yield* serveAgain.instruction].filter((s) => s !== undefined).join(' ') || undefined;
  /**
   * A page's URL on the local report server (for in-tool browsers, which cannot open file://
   * pages, and whose file viewers do not play the page's video), or its path when there is none.
   */
  const pageLink = (
    file: string | undefined,
  ): Effect.Effect<{ readonly link: string; readonly kind: WalkthroughLink } | undefined> =>
    file === undefined
      ? Effect.succeed(undefined)
      : Option.match(reportServer, {
          onNone: () => Effect.succeed({ link: file, kind: 'path' as const }),
          onSome: (server) =>
            server
              .urlOf(file)
              .pipe(
                Effect.map((url) =>
                  url ? { link: url, kind: 'url' as const } : { link: file, kind: 'path' as const },
                ),
              ),
        });
  /**
   * Whether the links just given are not on the detached report server (it serves in this process:
   * in CI, on Windows, or the stable port is someone else's), so serving them again needs
   * `report --serve`.
   */
  const foregroundLinks = Option.match(reportServer, {
    onNone: () => Effect.succeed(false),
    onSome: (server) => Effect.map(server.detached ?? Effect.succeed(true), (on) => !on),
  });
  /** The report's link, then the walkthrough's, and how the walkthrough is given. */
  const reportLinks = (paths: {
    readonly reportPath: string | undefined;
    readonly walkthroughPath: string | undefined;
  }) =>
    Effect.all([pageLink(paths.reportPath), pageLink(paths.walkthroughPath)]).pipe(
      Effect.map(([report, walkthrough]) => ({
        links: [report, walkthrough].flatMap((page) => (page ? [page.link] : [])),
        walkthrough: walkthrough?.kind,
        anyUrl: report?.kind === 'url' || walkthrough?.kind === 'url',
      })),
    );
  // Boundary: the MCP SDK calls tools through promises. Each call runs with the services this
  // server was made with (clock, config, logger), not a fresh default runtime.
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const run = <A>(
    effect: Effect.Effect<A, Failure>,
    onSuccess: (a: A) => CallToolResult,
    // Interrupts the call when the client cancels it (or times it out), so nothing starts unseen.
    signal?: AbortSignal,
  ) =>
    runPromise(
      effect.pipe(Effect.match({ onFailure: replyFailure, onSuccess })),
      signal ? { signal } : undefined,
    );

  const server = new McpServer({ name, version }, instructions ? { instructions } : undefined);

  server.registerTool(
    'doctor',
    {
      description:
        'Check this machine can run screw-bugs: Node, a browser, disk space and updates.',
    },
    () => run(ops.doctor, (report) => reply(formatDoctor(report))),
  );

  server.registerTool(
    'start_run',
    {
      description:
        'Run your QA cases (structured steps) in a headless browser; returns a job ID immediately. Upload files are yours to create in the project (such as fixtures/), with synthetic content.',
      inputSchema: input(StartRunInput),
    },
    ({ waitSeconds, ...spec }, ctx) =>
      run(
        ops.startRun(
          { spec },
          {
            requireConfig: false,
            signIn: 'serve',
            waitSeconds,
            onSignInWait: signInProgress(ctx.mcpReq),
          },
        ),
        ({ jobId, runDir }) => reply(`Started job ${jobId}; check it with run_status.`, [runDir]),
        ctx.mcpReq.signal,
      ),
  );

  server.registerTool(
    'run_status',
    {
      description:
        'Get the state and case results of a run by job ID; a running run gives a live page URL, an ended run its report and video walkthrough URLs.',
      inputSchema: input(RunStatusInput),
    },
    ({ jobId, waitSeconds }) =>
      run(
        ops.runStatus(jobId, { waitSeconds }).pipe(
          Effect.flatMap((status) =>
            Effect.all({ report: reportLinks(status), live: pageLink(status.livePath) }).pipe(
              Effect.bind('foreground', () => foregroundLinks),
              Effect.map(({ report, live, foreground }) => ({
                ...status,
                report,
                live,
                foreground,
              })),
            ),
          ),
        ),
        ({ ledger, judged, runDir, report, live, evidence, evidencePath, foreground }) =>
          reply(formatStatus(judged, evidence, report.walkthrough, live?.kind), [
            runDir,
            path.join(runDir, LEDGER_FILE),
            ...(evidencePath ? [evidencePath] : []),
            // The raw video only when there is no walkthrough: the walkthrough plays it, with its
            // steps, and a bare .webm is what agents otherwise show users in its place.
            ...(report.walkthrough === undefined
              ? evidence.videos.flatMap((v) =>
                  v.path !== undefined && isOver(ledger) ? [path.join(runDir, v.path)] : [],
                )
              : []),
            ...report.links,
            // While the run is going: the page to follow it on.
            ...(live ? [live.link] : []),
            // How to bring the links back when they stop answering. `report --serve` (links not
            // on the detached server) cannot serve a running run, so none for live.html alone.
            ...(report.anyUrl || (live?.kind === 'url' && !foreground)
              ? [serveAgain.line(ledger.jobId, foreground)]
              : []),
          ]),
      ),
  );

  server.registerTool(
    'submit_findings',
    {
      description:
        'Submit your write-up of an ended run; screw-bugs checks it and re-renders the report.',
      inputSchema: input(SubmitFindingsInput),
    },
    ({ jobId, findings }) =>
      run(
        ops
          .submitFindings(jobId, findings)
          .pipe(
            Effect.flatMap((result) =>
              Effect.all({ report: reportLinks(result), foreground: foregroundLinks }).pipe(
                Effect.map(({ report, foreground }) => ({ result, report, foreground })),
              ),
            ),
          ),
        ({ result, report, foreground }) =>
          reply(formatFindings(result, report.walkthrough), [
            result.path,
            ...report.links,
            ...result.annotated,
            ...(report.anyUrl ? [serveAgain.line(result.jobId, foreground)] : []),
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
  // In the background for as long as the server runs: a check now if one is due, then daily.
  // Not started at all when the check is off or has no cache folder.
  const updateCheck = yield* Effect.serviceOption(UpdateCheck);
  if (Option.isSome(updateCheck) && updateCheck.value.active) {
    yield* Effect.forkChild(updateCheck.value.serverLoop);
  }
  // In the background: the links earlier MCP servers of this project gave work again at once,
  // also when the host ended their report server with them (see `ReportServer`'s `restore`).
  const reportServer = yield* Effect.serviceOption(ReportServer);
  if (Option.isSome(reportServer) && reportServer.value.restore !== undefined) {
    yield* Effect.forkChild(reportServer.value.restore);
  }
  // Boundary: the SDK's connect and close are promises; this waits for the client to hang up,
  // and closes the server when interrupted (Ctrl+C, SIGTERM).
  yield* Effect.callback<void>((resume) => {
    server.server.onclose = () => resume(Effect.void);
    server.connect(new StdioServerTransport()).catch((error) => resume(Effect.die(error)));
    return Effect.promise(() => server.close());
  });
});
