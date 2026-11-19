import { Schema } from 'effect';

/** Outcome of one test case. `not_verified` means the run ended before the case could be judged. */
export const CaseStatus = Schema.Literals(['passed', 'failed', 'blocked', 'not_verified']);
export type CaseStatus = typeof CaseStatus.Type;

/** Lifecycle of a job, as reported by `run_status` and `screw-bugs status`. */
export const JobState = Schema.Literals([
  'queued',
  'running',
  'waiting_for_answer',
  'finished',
  'errored',
]);
export type JobState = typeof JobState.Type;
