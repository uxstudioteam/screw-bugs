import { Schema } from 'effect';

/** Sortable by creation time and safe as a folder name, for example `20261029-104857-3f9a01c2`. */
export const JobId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]*$/, {
    message: 'A job ID has only letters, digits and dashes',
  }),
).pipe(Schema.brand('JobId'));
export type JobId = typeof JobId.Type;

/**
 * The only schemes screw-bugs opens: web pages, including local dev servers. Never local files,
 * `data:`, `blob:` or `javascript:` URLs, or the browser's own pages (`chrome:`, `view-source:`),
 * so a job cannot read anything off the machine into its evidence.
 */
export const WEB_SCHEMES: ReadonlyArray<string> = ['http:', 'https:'];

/** The scheme of an absolute URL, such as `file:`; undefined when it is not one. */
export const schemeOf = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).protocol : undefined;

export const isWebUrl = (url: string): boolean => WEB_SCHEMES.includes(schemeOf(url) ?? '');

export const Device = Schema.Literals(['desktop', 'mobile']);
export type Device = typeof Device.Type;

/**
 * Case IDs and screenshot names: letters, digits, dots, dashes and underscores. They show up in
 * replies and reports but never become file names as they are; evidence files are numbered (see
 * `evidenceFileName` in core), so names such as `CON` or `a.` are harmless.
 */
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
    description:
      'Click an element. If it opens a page with an HTTP error status, here or in a new tab or ' +
      'window, the case fails. Later steps act on this page, not a new tab.',
  }),
  Schema.Struct({ action: Schema.Literal('fill'), target: Target, value: Schema.String }).annotate({
    description: 'Replace the value of an input or textarea.',
  }),
  Schema.Struct({
    action: Schema.Literal('press'),
    key: Schema.NonEmptyString.annotate({
      description: 'A key or chord for the focused element, such as Enter, Tab or Control+A.',
    }),
  }).annotate({
    description:
      'Press a key. If it opens a page with an HTTP error status, here or in a new tab or window, ' +
      'the case fails. Later steps act on this page, not a new tab.',
  }),
  Schema.Struct({
    action: Schema.Literal('expectText'),
    text: Schema.NonEmptyString.annotate({ description: 'Case-insensitive substring.' }),
  }).annotate({
    description:
      'Expect this text to become visible on the page. Use text that proves the behavior, such ' +
      'as the exact success or error message, not a label that is always there.',
  }),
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

/** The longest `success` sentence a case may have. */
export const SUCCESS_MAX = 300;

/** One thing to check, written by the caller. */
export const CaseSpec = Schema.Struct({
  id: Slug.annotate({ description: 'Short unique ID, such as login-works.' }),
  title: Schema.NonEmptyString,
  steps: Schema.Array(Step)
    .check(Schema.isMinLength(1))
    .annotate({
      description:
        'Run in order. Cases run one after another in one browser session, so cookies and storage ' +
        'carry over. If the first step is not goto, the case starts at the job URL.',
    }),
  /**
   * What success looks like, in one plain sentence, written by the caller when it plans the case.
   * Shown in the report next to the case; never interpreted, and it decides nothing.
   */
  success: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(SUCCESS_MAX, { message: `Use at most ${SUCCESS_MAX} characters` }),
    ).annotate({
      description:
        'One plain sentence of what success looks like, such as "A new user lands on the ' +
        'dashboard and sees a welcome message." Shown in the report; never interpreted.',
    }),
  ),
});
export type CaseSpec = typeof CaseSpec.Type;

/** What a run should test. The input to `screw-bugs run` and the `start_run` MCP tool. */
export const JobSpec = Schema.Struct({
  version: Schema.Literal(1),
  url: Schema.NonEmptyString.check(
    Schema.makeFilter((url) =>
      isWebUrl(url)
        ? undefined
        : 'The URL must start with http:// or https://, such as http://localhost:3000',
    ),
  ).annotate({ description: 'http or https URL of the app to test.' }),
  /**
   * What the user asked screw-bugs to do: their original request in their own words, verbatim
   * when possible. Provenance only; screw-bugs stores and displays it but never interprets it or
   * plans from it. Only `cases` decide what runs.
   */
  instructions: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The user's original request in their own words, verbatim when possible. Shown in the report; never interpreted.",
    }),
  ),
  /**
   * A high-level summary of what this run tests and why, written by the caller from the cases it
   * built: what is being checked, not step by step, so it reads well at the top of a report for
   * someone who never saw the steps. screw-bugs stores and displays it but never interprets it.
   * Without one, {@link summaryOf} derives one from the case titles.
   */
  summary: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'What these cases test and why, for a human reader; not steps. Shown in the report; never interpreted.',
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

/**
 * A job as a caller submits it: a {@link JobSpec} whose case IDs are also unique ignoring case,
 * since replies and reports name cases by ID, where `Login` and `login` would read as one case.
 * Only new jobs are checked; a run recorded before this rule still reads as a JobSpec.
 */
export const NewJobSpec = JobSpec.check(
  Schema.makeFilter((spec) => {
    const seen = new Map<string, string>();
    for (const { id } of spec.cases ?? []) {
      const before = seen.get(id.toLowerCase());
      if (before !== undefined && before !== id)
        return `Case IDs "${before}" and "${id}" differ only in case; make them unique ignoring case`;
      seen.set(id.toLowerCase(), id);
    }
    return undefined;
  }),
);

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

/** A case title as a clause of the derived summary: no final period, lowercase unless an acronym. */
const asClause = (title: string): string => {
  const flat = title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;]+$/, '');
  const [first = ''] = flat.split(' ');
  return first.length > 1 && first === first.toUpperCase()
    ? flat
    : flat.charAt(0).toLowerCase() + flat.slice(1);
};

/**
 * The summary to show for a job: the caller's own when it gave one, otherwise one derived from
 * the case titles, such as `Checks: page loads; signup with a valid email`. Deterministic; no AI.
 * `derived` tells a report which of the two it got.
 */
export const summaryOf = (spec: JobSpec): { readonly text: string; readonly derived: boolean } =>
  spec.summary?.trim()
    ? { text: spec.summary, derived: false }
    : {
        text: `Checks: ${casesOf(spec)
          .map((c) => asClause(c.title))
          .join('; ')}`,
        derived: true,
      };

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
