import { Schema } from 'effect';

export const JobId = Schema.NonEmptyString.pipe(Schema.brand('JobId'));
export type JobId = typeof JobId.Type;

export const Device = Schema.Literals(['desktop', 'mobile']);
export type Device = typeof Device.Type;

/** One thing to check. Cases can come from the caller or be planned by the engine. */
export const CaseSpec = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  steps: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type CaseSpec = typeof CaseSpec.Type;

/** What a run should test. The input to `screw-bugs run` and the `start_run` MCP tool. */
export const JobSpec = Schema.Struct({
  version: Schema.Literal(1),
  url: Schema.NonEmptyString,
  instructions: Schema.optionalKey(Schema.String),
  cases: Schema.optionalKey(Schema.Array(CaseSpec)),
  device: Schema.optionalKey(Device),
  /** Label of an account in the account book to log in with. */
  account: Schema.optionalKey(Schema.NonEmptyString),
});
export type JobSpec = typeof JobSpec.Type;

/** A question the engine asks when it cannot continue on its own (for example, a one-time code). */
export const Question = Schema.Struct({
  id: Schema.NonEmptyString,
  jobId: JobId,
  text: Schema.NonEmptyString,
});
export type Question = typeof Question.Type;

export const Answer = Schema.Struct({
  questionId: Schema.NonEmptyString,
  jobId: JobId,
  text: Schema.String,
});
export type Answer = typeof Answer.Type;
