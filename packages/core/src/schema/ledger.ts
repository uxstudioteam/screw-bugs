import { Schema } from 'effect';
import { Box, PageFacts, Session, Shot, StepTiming } from './evidence.js';
import { Findings } from './findings.js';
import { Device, JobId, type JobRecord, JobSpec, summaryOf } from './job.js';
import { CaseStatus, JobState } from './status.js';

/**
 * `run_status` cuts each listed reason to this many characters. A reason with a hint about where
 * else its text or element is (see `withHint` in core) is kept within it, so the hint shows.
 */
export const REASON_MAX = 150;

/** One row of the case ledger. Evidence entries are paths relative to the run directory. */
export const CaseEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  status: CaseStatus,
  /**
   * For a case that continued (`CaseSpec.continue`): the ID of the case before it, on whose page
   * it started rather than at the job URL.
   */
  continuedFrom: Schema.optionalKey(Schema.String),
  /** Why the case did not pass, in plain language. Never DOM or browser logs. */
  reason: Schema.optionalKey(Schema.String),
  /**
   * 1-based index of the step that decided a failed or blocked status; 0 is the opening
   * navigation to the job URL that a case gets when its first step is not goto.
   */
  step: Schema.optionalKey(Schema.Int),
  /**
   * Paths such as `evidence/01/02-after-login.png`: case and screenshot numbers, so they never
   * collide on any file system. Runs from older versions have `evidence/<case>/<name>.png` or
   * `evidence/<case>-<name>.png`.
   */
  evidence: Schema.Array(Schema.String),
  /**
   * The name each evidence path was saved under, as the job gave it (`after-login`), or
   * `step3-failed` for the screenshot taken when the case stopped. Missing in older runs.
   */
  evidenceNames: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** The session it ran in (`Session.number`). Missing in older runs, as are the fields below. */
  session: Schema.optionalKey(Schema.Int),
  /** When the case started and ended, in ms from the start of its session's video. */
  startMs: Schema.optionalKey(Schema.Number),
  endMs: Schema.optionalKey(Schema.Number),
  /** When each step that ran started and ended. */
  steps: Schema.optionalKey(Schema.Array(StepTiming)),
  /** Every screenshot of `evidence`, with what it shows. */
  shots: Schema.optionalKey(Schema.Array(Shot)),
  /** Short facts about the page when the case ended. */
  facts: Schema.optionalKey(PageFacts),
});
export type CaseEntry = typeof CaseEntry.Type;

/**
 * The browser a run used, as Playwright reported it when the run's browser started: its type
 * (`chromium`), the channel it was launched with (`chrome`, `msedge`; none for the Chromium
 * Playwright downloaded, which runs headless as its headless shell) and its version, such as
 * `141.0.7390.37`.
 */
export const BrowserRecord = Schema.Struct({
  type: Schema.String,
  channel: Schema.optionalKey(Schema.String),
  version: Schema.String,
});
export type BrowserRecord = typeof BrowserRecord.Type;

/**
 * Where a running job is: the case (1-based, in job order) and, once it started one, the step
 * running in it, numbered as `CaseEntry.step` numbers steps (0 is the opening navigation), with
 * its action (`click`). Saved with the heartbeat and when a case ends, so it may be a few seconds
 * behind; only a running ledger has it.
 */
export const RunProgress = Schema.Struct({
  case: Schema.Int,
  step: Schema.optionalKey(Schema.Int),
  kind: Schema.optionalKey(Schema.String),
});
export type RunProgress = typeof RunProgress.Type;

/** The running record of every case in a job; the source of truth for status and reports. */
export const CaseLedger = Schema.Struct({
  jobId: JobId,
  state: JobState,
  cases: Schema.Array(CaseEntry),
  startedAt: Schema.optionalKey(Schema.String),
  finishedAt: Schema.optionalKey(Schema.String),
  /** Why the job stopped early, when `state` is `errored`. */
  error: Schema.optionalKey(Schema.String),
  /**
   * When the process running the job last rewrote the ledger. Refreshed every few seconds while
   * the job is queued or running; a stale one means that process is gone.
   */
  heartbeatAt: Schema.optionalKey(Schema.String),
  /** ID of the operating-system process running the job, when known. */
  pid: Schema.optionalKey(Schema.Int),
  /** The device the browser emulated, as people read it, such as `iPhone 17 (Chromium)`. */
  deviceLabel: Schema.optionalKey(Schema.String),
  /** The browser the run used, once it started. Missing in older runs. */
  browser: Schema.optionalKey(BrowserRecord),
  /** The browser sessions of the run, each with its video. Missing in older runs. */
  sessions: Schema.optionalKey(Schema.Array(Session)),
  /** The screw-bugs version that ran the job. */
  version: Schema.optionalKey(Schema.String),
  /** Where the job is while it runs (see `RunProgress`). */
  progress: Schema.optionalKey(RunProgress),
});
export type CaseLedger = typeof CaseLedger.Type;

/**
 * A highlight of the agent's findings as the report draws it: its box on the screenshot, or in
 * words why it has none (the element was not found, or more than one matched). Never a guess.
 */
export const PlacedMark = Schema.Struct({
  mark: Schema.Literals(['red', 'green']),
  /** The element as the agent named it, such as `button "Sign in"`. */
  target: Schema.String,
  note: Schema.optionalKey(Schema.String),
  box: Schema.optionalKey(Box),
  /** Where the element's text and images are inside `box` (`Candidate.content`), when known. */
  content: Schema.optionalKey(Box),
  problem: Schema.optionalKey(Schema.String),
  /**
   * Other matches that were left out because they were not on the screenshot, in words, such as
   * `1 more match outside this screenshot was ignored`.
   */
  ignored: Schema.optionalKey(Schema.String),
  /** The part of `box` the agent marked (its `region`), clipped to `box`, in image pixels. */
  part: Schema.optionalKey(Box),
  /**
   * The fixes this mark is evidence for, as indexes into the findings' `fixes`; none for a mark
   * that is only one of its case's highlights.
   */
  fixes: Schema.optionalKey(Schema.Array(Schema.Int)),
});
export type PlacedMark = typeof PlacedMark.Type;

/**
 * Everything a finished run leaves on disk. `files` paths are relative to the bundle directory,
 * so a bundle can be zipped, moved or uploaded as is.
 */
export const ReportBundle = Schema.Struct({
  formatVersion: Schema.Literal(1),
  /**
   * The screw-bugs version that built this bundle: the run, or a later `screw-bugs report`,
   * `submit_findings` or `screw-bugs findings`, which may be a newer version than the one that ran
   * the job (`ledger.version`). Missing in bundles built before it was kept, or by a build that
   * does not know its version.
   */
  generator: Schema.optionalKey(
    Schema.Struct({ name: Schema.Literal('screw-bugs'), version: Schema.String }),
  ),
  jobId: JobId,
  spec: JobSpec,
  ledger: CaseLedger,
  startedAt: Schema.String,
  finishedAt: Schema.optionalKey(Schema.String),
  /**
   * What the run tests, from `summaryOf(spec)`: the caller's summary, or one derived from the case
   * titles when `derived` is true. The caller's own text, if any, is also in `spec.summary`.
   */
  summary: Schema.Struct({ text: Schema.String, derived: Schema.Boolean }),
  /**
   * The device the run used: `spec.device` (desktop by default) and its label from the ledger,
   * or a generic one for runs recorded before ledgers kept it.
   */
  device: Schema.Struct({ kind: Device, label: Schema.String }),
  /** The browser the run used, from the ledger; missing for runs recorded before it kept it. */
  browser: Schema.optionalKey(BrowserRecord),
  files: Schema.Struct({
    ledger: Schema.String,
    html: Schema.optionalKey(Schema.String),
    /** The walkthrough (`runFiles.walkthrough`), when one was written with this report. */
    walkthrough: Schema.optionalKey(Schema.String),
    evidenceDir: Schema.String,
  }),
  /** The agent's write-up, once it submitted one. */
  findings: Schema.optionalKey(Findings),
  /** The agent's highlights, placed on their screenshots by code, by screenshot ID. */
  marks: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(PlacedMark))),
  /** Copies of screenshots with the highlights drawn in, by screenshot ID; relative paths. */
  annotated: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /**
   * The boxes of the page's elements on screenshots that get boxes drawn on them, by screenshot
   * ID, from their saved page state: labels keep off them where they can.
   */
  elements: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Box))),
  /**
   * The page's URL when each screenshot was taken, from its saved page state, by screenshot ID:
   * what the reports' players show as the address at that moment of the video.
   */
  urls: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type ReportBundle = typeof ReportBundle.Type;

/** Where things are inside a run folder, relative to it. */
export const runFiles = {
  job: 'job.json',
  ledger: 'ledger.json',
  /** The run's own report; only the run, or `screw-bugs report` once it has ended, writes it. */
  html: 'report.html',
  /** The report of a run whose process is gone, written by whoever reads its status. */
  interruptedHtml: 'report-interrupted.html',
  /**
   * The run's walkthrough: its video with every step as a clickable script. Written with
   * `report.html`, by whoever writes that, never by itself or with `report-interrupted.html`.
   */
  walkthrough: 'walkthrough.html',
  /**
   * The page a person watches a run on while it goes: written only by the run, when it starts and
   * with every ledger write, refreshing itself while the run is going; its last write links the
   * report (and the walkthrough). Never the report, and nothing else reads it.
   */
  live: 'live.html',
  evidenceDir: 'evidence',
  /** The evidence pack of an ended run, written by the run. */
  evidence: 'evidence.json',
  /** The agent's write-up, written by `submit_findings` and `screw-bugs findings`. */
  findings: 'findings.json',
  /** One video per session, `video/session-<n>.webm`. */
  videoDir: 'video',
  /**
   * Screenshots with the agent's highlights drawn in, `annotated/<shot ID>-<revision>.png`, where
   * the revision is that of the `findings.json` they were drawn for. Copies for older findings
   * may be left there; nothing shows them.
   */
  annotatedDir: 'annotated',
} as const;

/** Where the video of session `number` goes, relative to the run folder. */
export const videoFile = (number: number) => `${runFiles.videoDir}/session-${number}.webm`;

/**
 * Where the annotated copy of a screenshot goes, relative to the run folder, for the findings of
 * `revision` (see `findingsRevision`).
 */
export const annotatedFile = (shotId: string, revision: string) =>
  `${runFiles.annotatedDir}/${shotId}-${revision}.png`;

/**
 * A short fingerprint of the text of a `findings.json` (FNV-1a, 64 bits, in hex), so annotated
 * copies drawn for other findings are never taken for this one's. Not a security measure.
 */
export const findingsRevision = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
};

const deviceOf = (spec: JobSpec, ledger: CaseLedger) => {
  const kind = spec.device ?? 'desktop';
  return { kind, label: ledger.deviceLabel ?? (kind === 'mobile' ? 'Mobile' : 'Desktop') };
};

/**
 * The report bundle of a run, from its job record and (current or final) ledger. `version` is
 * the screw-bugs version building it (`generator`); undefined leaves that out.
 */
export const reportBundleOf = (
  job: JobRecord,
  ledger: CaseLedger,
  writeUp: Pick<ReportBundle, 'findings' | 'marks' | 'annotated' | 'elements' | 'urls'> = {},
  version?: string,
): ReportBundle => ({
  ...writeUp,
  formatVersion: 1,
  ...(version !== undefined ? { generator: { name: 'screw-bugs', version } } : {}),
  jobId: job.jobId,
  spec: job.spec,
  ledger,
  startedAt: ledger.startedAt ?? job.createdAt,
  ...(ledger.finishedAt !== undefined ? { finishedAt: ledger.finishedAt } : {}),
  summary: summaryOf(job.spec),
  device: deviceOf(job.spec, ledger),
  ...(ledger.browser !== undefined ? { browser: ledger.browser } : {}),
  files: { ledger: runFiles.ledger, html: runFiles.html, evidenceDir: runFiles.evidenceDir },
});

/**
 * The cases the agent's findings mark failed (`CaseFindings.failed`), by case ID, with what is
 * wrong. Empty without findings.
 */
export const agentFailures = (findings: Findings | undefined): ReadonlyMap<string, string> =>
  new Map(
    (findings?.cases ?? []).flatMap((c) =>
      c.failed !== undefined && c.failed.trim() !== '' ? [[c.id, c.failed.trim()] as const] : [],
    ),
  );

/**
 * The cases the agent's findings mark passed (`CaseFindings.passed`), by case ID, with why the
 * failure came from the test itself. Empty without findings. `checkFindings` lets findings say so
 * only where whoever submitted them allowed it; a saved one counts wherever it is.
 */
export const agentPasses = (findings: Findings | undefined): ReadonlyMap<string, string> =>
  new Map(
    (findings?.cases ?? []).flatMap((c) =>
      c.passed !== undefined && c.passed.trim() !== '' ? [[c.id, c.passed.trim()] as const] : [],
    ),
  );

/** A case as results show it: its status there, and what the run's code decided. */
export type JudgedCase = CaseEntry & {
  /** The status the run's code gave it, as `ledger.json` keeps it. */
  readonly checkStatus: CaseStatus;
  /** What is wrong, when the agent's findings mark it failed (then `status` is `failed`). */
  readonly agentFailed?: string;
  /**
   * Why the code's failure came from the test itself, when the agent's findings mark it passed
   * (then `status` is `passed`, and `checkStatus` is `failed` or `blocked`).
   */
  readonly agentPassed?: string;
};

/** Whether the agent's findings may turn a case the code gave `status` into a pass. */
export const mayPassByAgent = (status: CaseStatus): boolean =>
  status === 'failed' || status === 'blocked';

/**
 * A case's status as results show it: `failed` when the agent's findings mark it failed,
 * `passed` when they mark a case the code failed or blocked passed, else the code's.
 */
export const judgedCase = (
  entry: CaseEntry,
  failures: ReadonlyMap<string, string>,
  passes: ReadonlyMap<string, string> = new Map(),
): JudgedCase => {
  const agentFailed = failures.get(entry.id);
  if (agentFailed !== undefined)
    return { ...entry, status: 'failed', checkStatus: entry.status, agentFailed };
  const agentPassed = mayPassByAgent(entry.status) ? passes.get(entry.id) : undefined;
  return agentPassed === undefined
    ? { ...entry, checkStatus: entry.status }
    : { ...entry, status: 'passed', checkStatus: entry.status, agentPassed };
};

/** A ledger whose cases have their statuses as results show them (see `judgedLedger`). */
export type JudgedLedger = Omit<CaseLedger, 'cases'> & {
  readonly cases: ReadonlyArray<JudgedCase>;
};

/**
 * The ledger as everything that shows results reads it (reports, replies, the CLI): each case's
 * status after the agent's findings (`judgedCase`). `ledger.json` and `evidence.json` keep the
 * code's statuses.
 */
export const judgedLedger = (ledger: CaseLedger, findings: Findings | undefined): JudgedLedger => {
  const failures = agentFailures(findings);
  const passes = agentPasses(findings);
  return { ...ledger, cases: ledger.cases.map((entry) => judgedCase(entry, failures, passes)) };
};

/**
 * Where a running job is, in words: `case 2 of 3 (reply-maya), step 4 (click)`, or without the
 * step before its case started one. Undefined unless the ledger is running and has a progress
 * that names one of its cases.
 */
export const progressText = (ledger: Pick<CaseLedger, 'state' | 'cases' | 'progress'>) => {
  const { progress } = ledger;
  if (ledger.state !== 'running' || progress === undefined) return undefined;
  const entry = ledger.cases[progress.case - 1];
  if (entry === undefined) return undefined;
  const where = `case ${progress.case} of ${ledger.cases.length} (${entry.id})`;
  return progress.step === undefined
    ? where
    : `${where}, step ${progress.step}${progress.kind !== undefined ? ` (${progress.kind})` : ''}`;
};
