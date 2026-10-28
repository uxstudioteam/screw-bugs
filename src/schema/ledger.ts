import { Schema } from 'effect';
import { JobId, JobSpec } from './job.js';
import { CaseStatus, JobState } from './status.js';

/** One row of the case ledger. Evidence entries are paths relative to the run directory. */
export const CaseEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  status: CaseStatus,
  reason: Schema.optionalKey(Schema.String),
  evidence: Schema.Array(Schema.String),
});
export type CaseEntry = typeof CaseEntry.Type;

/** The running record of every case in a job; the source of truth for status and reports. */
export const CaseLedger = Schema.Struct({
  jobId: JobId,
  state: JobState,
  cases: Schema.Array(CaseEntry),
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
  summary: Schema.String,
  files: Schema.Struct({
    ledger: Schema.String,
    html: Schema.optionalKey(Schema.String),
    evidenceDir: Schema.String,
  }),
});
export type ReportBundle = typeof ReportBundle.Type;
