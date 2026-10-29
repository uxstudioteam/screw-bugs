import { Schema } from 'effect';

/** Sortable by creation time and safe as a folder name, for example `20261029-104857-3f9a`. */
export const JobId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]*$/, {
    message: 'A job ID has only letters, digits and dashes',
  }),
).pipe(Schema.brand('JobId'));
export type JobId = typeof JobId.Type;

export const Device = Schema.Literals(['desktop', 'mobile']);
export type Device = typeof Device.Type;

/** Names that end up in file names: letters, digits, dots, dashes and underscores. */
const Slug = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, {
    message:
      'Use 1-64 letters, digits, dots, dashes or underscores, starting with a letter or digit',
  }),
);

const targetKeys = ['role', 'text', 'label', 'css'] as const;

/**
 * The element a step acts on. Exactly one way of finding it; when several elements match, the
 * first visible one in page order is used.
 */
export const Target = Schema.Struct({
  role: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: 'ARIA role, such as button, link, textbox, checkbox or heading.',
    }),
  ),
  name: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: 'With role: the accessible name to match (case-insensitive substring).',
    }),
  ),
  text: Schema.optionalKey(
    Schema.NonEmptyString.annotate({ description: 'Visible text (case-insensitive substring).' }),
  ),
  label: Schema.optionalKey(
    Schema.NonEmptyString.annotate({ description: 'Text of the form label for an input.' }),
  ),
  css: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'A CSS selector.' })),
})
  .check(
    Schema.makeFilter((target) => {
      const set = targetKeys.filter((key) => target[key] !== undefined);
      if (set.length !== 1) return 'Set exactly one of role, text, label or css';
      if (target.name !== undefined && target.role === undefined) return 'name needs role';
      return undefined;
    }),
  )
  .annotate({
    description:
      'Exactly one of role (optionally with name), text, label or css. The first visible match is used.',
  });
export type Target = typeof Target.Type;

/**
 * One deterministic browser action or check. The vocabulary is deliberately small: the caller
 * (usually a coding agent) decides what to test and writes these; screw-bugs only executes them.
 */
export const Step = Schema.Union([
  Schema.Struct({
    action: Schema.Literal('goto'),
    url: Schema.NonEmptyString.annotate({
      description: 'Absolute URL, or a path resolved against the job URL (such as /login).',
    }),
  }).annotate({ description: 'Open a URL. An HTTP error status (400 or above) fails the case.' }),
  Schema.Struct({ action: Schema.Literal('click'), target: Target }).annotate({
    description: 'Click an element.',
  }),
  Schema.Struct({ action: Schema.Literal('fill'), target: Target, value: Schema.String }).annotate({
    description: 'Replace the value of an input or textarea.',
  }),
  Schema.Struct({
    action: Schema.Literal('press'),
    key: Schema.NonEmptyString.annotate({
      description: 'A key or chord for the focused element, such as Enter, Tab or Control+A.',
    }),
  }).annotate({ description: 'Press a key.' }),
  Schema.Struct({
    action: Schema.Literal('expectText'),
    text: Schema.NonEmptyString.annotate({ description: 'Case-insensitive substring.' }),
  }).annotate({ description: 'Expect this text to become visible on the page.' }),
  Schema.Struct({
    action: Schema.Literal('expectUrl'),
    includes: Schema.NonEmptyString.annotate({ description: 'Substring of the full URL.' }),
  }).annotate({ description: 'Expect the page URL to contain this.' }),
  Schema.Struct({
    action: Schema.Literal('screenshot'),
    name: Slug.annotate({ description: 'File name without extension, such as after-login.' }),
  }).annotate({ description: 'Save a full-page screenshot as evidence.' }),
]);
export type Step = typeof Step.Type;

/** One thing to check, written by the caller. */
export const CaseSpec = Schema.Struct({
  id: Slug.annotate({ description: 'Short unique ID, such as login-works.' }),
  title: Schema.NonEmptyString,
  steps: Schema.Array(Step).check(Schema.isMinLength(1)).annotate({
    description:
      'Run in order in a fresh browser context. If the first step is not goto, the case starts at the job URL.',
  }),
});
export type CaseSpec = typeof CaseSpec.Type;

/** What a run should test. The input to `screw-bugs run` and the `start_run` MCP tool. */
export const JobSpec = Schema.Struct({
  version: Schema.Literal(1),
  url: Schema.NonEmptyString.annotate({ description: 'URL of the app to test.' }),
  /**
   * What was asked for, in plain language: the request the caller turned into these cases.
   * Recorded with the run and shown in the report as provenance. screw-bugs never interprets it
   * or plans from it; only `cases` decide what runs.
   */
  instructions: Schema.optionalKey(
    Schema.String.annotate({
      description: 'What was asked for, in plain language. Shown in the report; never interpreted.',
    }),
  ),
  cases: Schema.optionalKey(
    Schema.Array(CaseSpec)
      .check(
        Schema.makeFilter((cases) => {
          const ids = cases.map((c) => c.id);
          const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
          return duplicate === undefined ? undefined : `Case ID "${duplicate}" is used twice`;
        }),
      )
      .annotate({
        description: 'Cases to run in order. Without cases, one "page loads" case runs.',
      }),
  ),
  device: Schema.optionalKey(Device),
  /** Label of an account in the account book to log in with. */
  account: Schema.optionalKey(Schema.NonEmptyString),
});
export type JobSpec = typeof JobSpec.Type;

/** What `job.json` in a run folder holds. */
export const JobRecord = Schema.Struct({
  jobId: JobId,
  spec: JobSpec,
  createdAt: Schema.String,
});
export type JobRecord = typeof JobRecord.Type;

/** The case a job without cases gets: the page loads without an HTTP error, plus a screenshot. */
export const casesOf = (spec: JobSpec): ReadonlyArray<CaseSpec> =>
  spec.cases && spec.cases.length > 0
    ? spec.cases
    : [
        {
          id: 'page-loads',
          title: 'Page loads',
          steps: [
            { action: 'goto', url: spec.url },
            { action: 'screenshot', name: 'page' },
          ],
        },
      ];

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
