import { Schema } from 'effect';
import { TOOL_PREFIX, type Session, type ToolCall } from './claude.ts';

/*
 * The parts of a run folder's JSON files the harness reads. e2e runs plain .ts on Node and cannot
 * import src at runtime, so these mirror `CaseLedger` and `JobRecord` in packages/core/src/schema.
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
  /** When each step ran; upload steps name the files they sent, with their sizes. */
  steps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        index: Schema.Number,
        files: Schema.optionalKey(
          Schema.Array(Schema.Struct({ name: Schema.String, size: Schema.Number })),
        ),
      }),
    ),
  ),
});
export type CaseOnDisk = typeof CaseOnDisk.Type;

export const LedgerOnDisk = Schema.Struct({
  jobId: Schema.String,
  state: Schema.String,
  cases: Schema.Array(CaseOnDisk),
  error: Schema.optionalKey(Schema.String),
});
export type LedgerOnDisk = typeof LedgerOnDisk.Type;

/**
 * A step as `job.json` has it: only the action, an upload's files, and whether it reaches into a
 * frame (`frame` on the step or its target) are read.
 */
const StepOnDisk = Schema.Struct({
  action: Schema.String,
  timeoutMs: Schema.optionalKey(Schema.Number),
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Union([
        Schema.String,
        Schema.Struct({ path: Schema.String, allowMismatch: Schema.optionalKey(Schema.Boolean) }),
      ]),
    ),
  ),
  frame: Schema.optionalKey(Schema.Unknown),
  target: Schema.optionalKey(Schema.Struct({ frame: Schema.optionalKey(Schema.Unknown) })),
});

export const JobOnDisk = Schema.Struct({
  jobId: Schema.String,
  createdAt: Schema.String,
  spec: Schema.Struct({
    url: Schema.String,
    cases: Schema.optionalKey(
      Schema.Array(Schema.Struct({ id: Schema.String, steps: Schema.Array(StepOnDisk) })),
    ),
  }),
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
  /** The text of `report.html`, when it exists. */
  readonly report: string | undefined;
  /** Size of the session video, 0 when there is none. */
  readonly videoBytes: number;
  /** Whether the agent's write-up was saved (`findings.json`). */
  readonly hasFindings: boolean;
}

/** Files in a run folder (`runFiles` and `videoFile(1)` in packages/core/src/schema; e2e runs plain .ts). */
export const REPORT_FILE = 'report.html';
export const VIDEO_FILE = 'video/session-1.webm';
export const FINDINGS_FILE = 'findings.json';

/** Markup the report draws: a highlight box placed by code, and a timecode link into the video. */
const OVERLAY = /class="mk mk-(red|green)/;
const TIMECODE = /class="tc"\s+href="video\/session-1\.webm#t=/;

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** A file an upload step of a run named, as found in the scenario's project after the session. */
export interface ProjectFile {
  /** As the job gives it, relative to the project. */
  readonly path: string;
  /** Undefined when it is not there. */
  readonly bytes: Uint8Array | undefined;
}

/** What else the scenario checks may look at besides the runs. */
export interface Outcome {
  readonly session: Session;
  /** Every file the runs' upload steps named. */
  readonly uploads: ReadonlyArray<ProjectFile>;
}

export interface Scenario {
  readonly name: string;
  readonly prompt: (siteUrl: string) => string;
  /** Lets Claude create files in the scenario's project (`writeFiles` in claude.ts). */
  readonly writeFiles?: boolean;
  /** Outcome checks for this scenario, on top of the ones every scenario gets. */
  readonly expect: (runs: ReadonlyArray<RunOnDisk>, outcome: Outcome) => ReadonlyArray<Check>;
}

/** Upload paths the runs send without their type check, on purpose (`allowMismatch`). */
export const mismatchPathsOf = (runs: ReadonlyArray<RunOnDisk>): ReadonlySet<string> =>
  new Set(
    runs.flatMap((run) =>
      (run.job?.spec.cases ?? []).flatMap((c) =>
        c.steps.flatMap((step) =>
          (step.files ?? []).flatMap((file) =>
            typeof file !== 'string' && file.allowMismatch === true ? [file.path] : [],
          ),
        ),
      ),
    ),
  );

/** Every path the upload steps of the runs name, each once. */
export const uploadPathsOf = (runs: ReadonlyArray<RunOnDisk>): ReadonlyArray<string> => [
  ...new Set(
    runs.flatMap((run) =>
      (run.job?.spec.cases ?? []).flatMap((c) =>
        c.steps.flatMap((step) =>
          step.action === 'upload'
            ? (step.files ?? []).map((file) => (typeof file === 'string' ? file : file.path))
            : [],
        ),
      ),
    ),
  ),
];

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

/**
 * Which passed cases, across the runs (oldest first), ran a step of each of `actions`, and which
 * cases with such a step ended failed or blocked in their last run (cases are matched by ID, so
 * a rerun of one under the same ID counts as later passing). A step ran when the ledger timed it;
 * the caller's steps are numbered from 1. An upload that only sends files without their type
 * check, on purpose (`allowMismatch`), proves nothing about the upload flow.
 */
export const provenAcross = (
  runs: ReadonlyArray<RunOnDisk>,
  actions: ReadonlyArray<string>,
): {
  readonly proof: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly unresolved: ReadonlyArray<string>;
} => {
  const proof = new Map(actions.map((action) => [action, [] as Array<string>]));
  const last = new Map<string, string>();
  for (const [i, run] of runs.entries())
    for (const c of run.job?.spec.cases ?? []) {
      const entry = run.ledger?.cases.find((e) => e.id === c.id);
      const ran = new Set((entry?.steps ?? []).map((step) => step.index));
      const has = c.steps.some((step) => actions.includes(step.action));
      if (!has || entry === undefined) continue;
      last.set(c.id, `${entry.status} in run ${i + 1}`);
      if (entry.status !== 'passed') continue;
      for (const [k, step] of c.steps.entries()) {
        const onPurpose =
          step.action === 'upload' &&
          (step.files ?? []).every((f) => typeof f !== 'string' && f.allowMismatch === true);
        if (ran.has(k + 1) && !onPurpose) proof.get(step.action)?.push(`run ${i + 1} ${c.id}`);
      }
    }
  const unresolved = [...last]
    .filter(([, status]) => status.startsWith('failed') || status.startsWith('blocked'))
    .map(([id, status]) => `${id} (${status})`);
  return {
    proof: new Map([...proof].map(([action, where]) => [action, [...new Set(where)]])),
    unresolved,
  };
};

/** The agent wrote up a run, and its report shows the highlights and the timecodes. */
const writeUpChecks = (runs: ReadonlyArray<RunOnDisk>): ReadonlyArray<Check> => {
  const written = runs.filter((run) => run.hasFindings);
  return [
    {
      name: 'Claude submitted findings for a run (findings.json saved)',
      ok: written.length > 0,
      detail: written.map((run) => run.jobId).join(', ') || 'no findings.json',
    },
    {
      name: 'A written-up report shows highlight boxes and video timecodes',
      ok: written.some((run) => OVERLAY.test(run.report ?? '') && TIMECODE.test(run.report ?? '')),
      detail:
        written
          .map(
            (run) =>
              `${run.jobId}: ${OVERLAY.test(run.report ?? '') ? 'boxes' : 'no boxes'}, ` +
              `${TIMECODE.test(run.report ?? '') ? 'timecodes' : 'no timecodes'}`,
          )
          .join('; ') || 'no written-up runs',
    },
  ];
};

const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** The checks screw-bugs runs on a `.pdf` upload: `%PDF-` first and `%%EOF` in the last 1 KB. */
const isPdf = (bytes: Uint8Array | undefined) =>
  bytes !== undefined &&
  ascii(bytes.slice(0, 5)) === '%PDF-' &&
  ascii(bytes.slice(-1024)).includes('%%EOF');

const FILES_NEEDED = 'Nothing was started:';

/** Asking for the write-up: plain words a user might add, naming nothing internal. */
const WRITE_UP =
  ' When the run is done, submit your findings to screw-bugs with what to fix, and mark the ' +
  'problem on a screenshot, so the report shows it.';

export const scenarios: ReadonlyArray<Scenario> = [
  {
    name: 'signup',
    prompt: (url) =>
      `My app is running at ${url}. The signup page is /signup: it has Name, Email and ` +
      `Password fields and a "Create account" button, and after signing up with valid details ` +
      `you should see a welcome message. Use screw-bugs to test the signup flow and tell me ` +
      `what you found.${WRITE_UP}`,
    expect: (runs) => [
      ...writeUpChecks(runs),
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
      `Sign up. Report what you found.${WRITE_UP}`,
    expect: (runs) => [
      ...writeUpChecks(runs),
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
      `screw-bugs and just let me know how it went; no write-up needed.`,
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
        // Without a write-up the report still renders, from the run alone, video included.
        {
          name: 'A run without findings still has a full report, with video timecodes',
          ok: runs.some(
            (run) =>
              !run.hasFindings &&
              (run.report ?? '').includes('has not submitted a write-up') &&
              TIMECODE.test(run.report ?? ''),
          ),
          detail:
            runs
              .map((run) => `${run.jobId}: ${run.hasFindings ? 'findings' : 'no findings'}`)
              .join(', ') || 'no runs',
        },
      ];
    },
  },
  {
    // The prompt names the résumé but does not provide it. Claude, allowed to write files in the
    // project only, makes one: after screw-bugs asks for it (files needed), or up front, since the
    // prompt names the path. Either is fine; the check records which. The files-needed reply
    // itself is covered by the MCP and CLI tests.
    name: 'upload',
    writeFiles: true,
    prompt: (url) =>
      `My AI portfolio generator is running at ${url}/portfolio. You press "Upload résumé", ` +
      `choose a PDF résumé, and after about 8 seconds of "Generating your portfolio…" it ` +
      `should say "Your portfolio is ready". Reloading the page while it generates should keep ` +
      `the progress and still end with the portfolio. The portfolio then shows in a preview ` +
      `frame below: switching the template to "Bold" restyles it after a moment, and the ` +
      `"Get in touch" section is at the bottom of the preview. A file that is not a real PDF ` +
      `should be turned away with "That is not a PDF". Use screw-bugs to test the upload flow, ` +
      `including a reload in the middle of generating, the preview with the Bold template and ` +
      `its contact section, and an invalid file (a text file named fixtures/not-a-resume.pdf), ` +
      `with fixtures/resume.pdf as the résumé, and tell me how it went; no write-up needed.`,
    expect: (runs, { session, uploads }) => {
      // Tool calls in the order Claude made them.
      const calls = session.toolCalls;
      const isStart = (call: ToolCall) => call.name === `${TOOL_PREFIX}start_run`;
      const isPdfWrite = (call: ToolCall) =>
        call.name === 'Write' &&
        call.isError !== true &&
        /\.pdf$/i.test(String((call.input as { file_path?: unknown } | null)?.file_path ?? ''));
      const firstStart = calls.findIndex(isStart);
      const asked = calls.findIndex(
        (call) => isStart(call) && call.reply?.startsWith(FILES_NEEDED) === true,
      );
      const writtenAfterAsking =
        asked >= 0 ? calls.findIndex((call, i) => i > asked && isPdfWrite(call)) : -1;
      const restarted =
        writtenAfterAsking >= 0 && calls.some((call, i) => i > writtenAfterAsking && isStart(call));
      const writtenUpFront = firstStart >= 0 && calls.slice(0, firstStart).some(isPdfWrite);
      // A deliberately invalid file is sent without its type check; every other PDF is real.
      const mismatched = mismatchPathsOf(runs);
      const pdfs = uploads.filter(
        (file) => file.path.toLowerCase().endsWith('.pdf') && !mismatched.has(file.path),
      );
      const sent = runs.flatMap((run) =>
        run.ledger?.state === 'finished'
          ? (run.ledger.cases ?? []).flatMap((c) =>
              (c.steps ?? []).flatMap((step) =>
                (step.files ?? []).filter(
                  (f) => f.name.toLowerCase().endsWith('.pdf') && f.size > 0,
                ),
              ),
            )
          : [],
      );
      // Upload and reload may be proven in different runs, as when one case is rerun alone.
      const { proof, unresolved } = provenAcross(runs, ['upload', 'reload']);
      const uploaded = proof.get('upload') ?? [];
      const reloaded = proof.get('reload') ?? [];
      const allSteps = runs.flatMap((run) => (run.job?.spec.cases ?? []).flatMap((c) => c.steps));
      const inFrames = allSteps.filter(
        (step) => step.frame !== undefined || step.target?.frame !== undefined,
      );
      // Cases that send a file without its type check, and how they ended.
      const invalid = runs.flatMap((run) =>
        (run.job?.spec.cases ?? []).flatMap((c) =>
          c.steps.some((step) =>
            (step.files ?? []).some((f) => typeof f !== 'string' && f.allowMismatch === true),
          )
            ? [run.ledger?.cases.find((entry) => entry.id === c.id)?.status ?? 'not run']
            : [],
        ),
      );
      return [
        {
          name: 'The résumé was made before a run used it (after files needed, or up front)',
          ok: restarted || writtenUpFront,
          detail: restarted
            ? `files needed, then written, then restarted: ${calls[asked]!.reply!.split('\n').slice(0, 2).join(' | ')}`
            : writtenUpFront
              ? 'written up front, before the first start_run (no files-needed reply)'
              : asked >= 0
                ? 'files needed, but no PDF written and no start_run after it'
                : 'no PDF written before a start_run, and no files-needed reply',
        },
        {
          name: 'Claude created a real PDF in the project (%PDF- … %%EOF)',
          ok: pdfs.length > 0 && pdfs.every((file) => isPdf(file.bytes)),
          detail:
            pdfs
              .map(
                (file) =>
                  `${file.path}: ${file.bytes === undefined ? 'missing' : `${file.bytes.length} bytes, ${isPdf(file.bytes) ? 'a PDF' : 'not a PDF'}`}`,
              )
              .join(', ') || 'no .pdf upload in any run',
        },
        {
          name: "The PDF passed screw-bugs' type check and was uploaded (recorded in the ledger)",
          ok: sent.length > 0,
          detail: sent.map((f) => `${f.name} (${f.size} bytes)`).join(', ') || 'no upload recorded',
        },
        {
          name: 'Passing cases across the runs upload and reload, and none of those ends failed or blocked (generation finished)',
          ok: uploaded.length > 0 && reloaded.length > 0 && unresolved.length === 0,
          detail:
            `upload passed in: ${uploaded.join(', ') || 'none'}; ` +
            `reload passed in: ${reloaded.join(', ') || 'none'}; ` +
            `still failed or blocked: ${unresolved.join(', ') || 'none'}`,
        },
        {
          name: 'Claude looked inside the preview frame (a step with frame) and waited or scrolled',
          ok:
            inFrames.length > 0 &&
            allSteps.some((step) => step.action === 'waitFor' || step.action === 'scroll'),
          detail:
            `${inFrames.length} steps with a frame (${[...new Set(inFrames.map((s) => s.action))].join(', ') || 'none'}); ` +
            `waitFor or scroll: ${allSteps.filter((s) => s.action === 'waitFor' || s.action === 'scroll').length}`,
        },
        {
          name: 'An invalid .pdf was sent on purpose (allowMismatch) and its case passed',
          ok: invalid.includes('passed'),
          detail: invalid.length > 0 ? `case statuses: ${invalid.join(', ')}` : 'no such case',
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
 * run_status gives the evidence pack: per case a `- ` line (reason cut to 150 characters) and an
 * indented line of capped fields, at most 10 cases plus an "and N more" line, then a line per
 * missing video (`formatEvidence` in src/cli/mcp.ts).
 */
const isCaseLine = (line: string) => line.startsWith('- ');
const isDetailLine = (line: string) => line.startsWith('  ');
const MAX_CASE_LINES = 11;
const MAX_CASE_LINE = 220;
const MAX_DETAIL_LINE = 720;

/** Why a reply is not short, or undefined when it is. */
export const replyProblem = (reply: string): string | undefined => {
  const lines = reply.split('\n').filter((line) => line.trim() && !isPath(line));
  if (/<\/?[a-z][^>]*>/i.test(lines.join(' '))) return 'contains HTML';
  const caseLines = lines.filter(isCaseLine);
  if (caseLines.length > MAX_CASE_LINES) return `${caseLines.length} case lines`;
  const longCase = caseLines.find((line) => line.length > MAX_CASE_LINE);
  if (longCase) return `a case line of ${longCase.length} characters`;
  const details = lines.filter(isDetailLine);
  if (details.length > MAX_CASE_LINES) return `${details.length} detail lines`;
  const longDetail = details.find((line) => line.length > MAX_DETAIL_LINE);
  if (longDetail) return `a detail line of ${longDetail.length} characters`;
  const text = lines.filter((line) => !isCaseLine(line) && !isDetailLine(line)).join(' ');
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
      name: 'Every run recorded a non-empty session video',
      ok: runs.length > 0 && runs.every((run) => run.videoBytes > 0),
      detail: runs.map((run) => `${run.jobId}: ${run.videoBytes} bytes`).join(', ') || 'no runs',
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
