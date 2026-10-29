import { Schema } from 'effect';
import { Device, JobId, type JobRecord, JobSpec, summaryOf } from './job.js';
import { CaseStatus, JobState } from './status.js';

/** One row of the case ledger. Evidence entries are paths relative to the run directory. */
export const CaseEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  status: CaseStatus,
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
});
export type CaseEntry = typeof CaseEntry.Type;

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
});
export type CaseLedger = typeof CaseLedger.Type;

/**
 * Everything a finished run leaves on disk. `files` paths are relative to the bundle directory,
 * so a bundle can be zipped, moved or uploaded as is.
 */
export const ReportBundle = Schema.Struct({
  formatVersion: Schema.Literal(1),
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
  files: Schema.Struct({
    ledger: Schema.String,
    html: Schema.optionalKey(Schema.String),
    evidenceDir: Schema.String,
  }),
});
export type ReportBundle = typeof ReportBundle.Type;

/**
 * The tag that marks one revision of a `report.html`, such as `3f9a01c2`. A status read that
 * writes a report for a run that looked dead marks it, so it can later take back that report and
 * never one the run wrote since. Revisions are lowercase hex, so the tag needs no escaping.
 */
export const reportRevisionTag = (revision: string): string =>
  `<meta name="screw-bugs-revision" content="${revision}" />`;

/** Where things are inside a run folder, relative to it. */
export const runFiles = {
  job: 'job.json',
  ledger: 'ledger.json',
  html: 'report.html',
  evidenceDir: 'evidence',
} as const;

const deviceOf = (spec: JobSpec, ledger: CaseLedger) => {
  const kind = spec.device ?? 'desktop';
  return { kind, label: ledger.deviceLabel ?? (kind === 'mobile' ? 'Mobile' : 'Desktop') };
};

/** The report bundle of a run, from its job record and (current or final) ledger. */
export const reportBundleOf = (job: JobRecord, ledger: CaseLedger): ReportBundle => ({
  formatVersion: 1,
  jobId: job.jobId,
  spec: job.spec,
  ledger,
  startedAt: ledger.startedAt ?? job.createdAt,
  ...(ledger.finishedAt !== undefined ? { finishedAt: ledger.finishedAt } : {}),
  summary: summaryOf(job.spec),
  device: deviceOf(job.spec, ledger),
  files: { ledger: runFiles.ledger, html: runFiles.html, evidenceDir: runFiles.evidenceDir },
});
