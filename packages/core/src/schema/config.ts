import { Schema } from 'effect';

/** Project config, committed as `screw-bugs.json` at the project root. */
export const ProjectConfig = Schema.Struct({
  version: Schema.Literal(1),
  baseUrl: Schema.optionalKey(Schema.NonEmptyString),
  /** How an agent's findings may judge this project's runs. */
  review: Schema.optionalKey(
    Schema.Struct({
      /**
       * Whether an agent's findings may mark a case the checks failed or blocked passed, when the
       * failure came from the test itself (`CaseFindings.passed`). Off unless set to true.
       */
      agentMayPass: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export type ProjectConfig = typeof ProjectConfig.Type;
