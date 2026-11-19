import { Schema } from 'effect';

/** Project config, committed as `screw-bugs.json` at the project root. */
export const ProjectConfig = Schema.Struct({
  version: Schema.Literal(1),
  baseUrl: Schema.optionalKey(Schema.NonEmptyString),
});
export type ProjectConfig = typeof ProjectConfig.Type;
