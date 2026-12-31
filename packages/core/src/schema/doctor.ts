import { Schema } from 'effect';

export const DoctorCheckId = Schema.Literals([
  'version',
  'node',
  'browser',
  'video',
  'recording',
  'disk',
  'tailnet',
  'https',
  'links',
  'update',
]);
export type DoctorCheckId = typeof DoctorCheckId.Type;

/** How to fix a failed check. Doctor only suggests; it never runs the command itself. */
export const DoctorFix = Schema.Struct({
  /** What to do, in plain language. */
  action: Schema.String,
  /** The command to run, when there is one. */
  command: Schema.optionalKey(Schema.String),
  why: Schema.String,
});
export type DoctorFix = typeof DoctorFix.Type;

export const DoctorCheck = Schema.Struct({
  id: DoctorCheckId,
  ok: Schema.Boolean,
  detail: Schema.String,
  fix: Schema.optionalKey(DoctorFix),
  /** A failed warning does not make the report fail: screw-bugs still runs, with less. */
  severity: Schema.optionalKey(Schema.Literal('warning')),
});
export type DoctorCheck = typeof DoctorCheck.Type;

export const DoctorReport = Schema.Struct({
  /** True when every check is ok or only a warning. */
  ok: Schema.Boolean,
  checks: Schema.Array(DoctorCheck),
});
export type DoctorReport = typeof DoctorReport.Type;
