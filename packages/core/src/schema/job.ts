import { Schema } from 'effect';
import { JobAccount } from './accounts.js';

/** Sortable by creation time and safe as a folder name, for example `20261029-104857-3f9a01c2`. */
export const JobId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]*$/, {
    message: 'A job ID has only letters, digits and dashes',
  }),
).pipe(Schema.brand('JobId'));
export type JobId = typeof JobId.Type;

/** One short line of plain text: not blank, at most `max` characters. */
export const ShortLine = (max: number, description?: string) =>
  Schema.String.check(
    Schema.makeFilter((text) => (text.trim() ? undefined : 'Must not be blank'), {
      toJsonSchema: () => ({ pattern: '\\S' }),
    }),
    Schema.isMaxLength(max, { message: `Use at most ${max} characters` }),
  ).annotate({
    description: `${description ? `${description} ` : ''}One line, at most ${max} characters.`,
  });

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
    // Effect leaves isPattern out of JSON Schema; this puts it in.
    toJsonSchema: () => ({ pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' }),
  }),
);

const targetKeys = ['role', 'text', 'label', 'alt', 'css'] as const;

/** Ways of finding an element, shared by a step's target and the frames it is in. */
const targetFields = {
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
  alt: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        'Alternative text of an image: the alt of an <img>, or the ARIA label of an element with ' +
        'role img, such as an <svg> logo (case-insensitive substring).',
    }),
  ),
  css: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'A CSS selector.' })),
};

/** {@link oneWay} in JSON Schema: exactly one way of finding the element, and name only with role. */
const oneWayJson = {
  oneOf: targetKeys.map((key) => ({ required: [key] })),
  dependentRequired: { name: ['role'] },
};

const oneWay = (target: { readonly [K in (typeof targetKeys)[number] | 'name']?: string }) => {
  const set = targetKeys.filter((key) => target[key] !== undefined);
  if (set.length !== 1) return 'Set exactly one of role, text, label, alt or css';
  if (target.name !== undefined && target.role === undefined) return 'name needs role';
  return undefined;
};

/** The most frames a target may be nested in. */
export const FRAME_DEPTH_MAX = 4;

/**
 * An `<iframe>` element, found like a target. It has no `frame` of its own: frames inside frames
 * are given as a list, outermost first.
 */
export const FrameTarget = Schema.Struct({
  ...targetFields,
  frame: Schema.optionalKey(
    Schema.Unknown.annotate({
      description: 'Not allowed here: give frames inside frames as a list, outermost first.',
    }),
  ),
})
  .check(
    Schema.makeFilter(
      (target) =>
        target.frame !== undefined
          ? 'A frame cannot have its own frame; give frames inside frames as a list, outermost first'
          : oneWay(target),
      { toJsonSchema: () => ({ ...oneWayJson, not: { required: ['frame'] } }) },
    ),
  )
  .annotate({
    description:
      'The <iframe> element: exactly one of role (optionally with name), text, label, alt or css, such as {"css":"iframe.preview"}.',
  });
export type FrameTarget = typeof FrameTarget.Type;

/** The frame a target or text is in: one `<iframe>`, or a list for frames inside frames. */
export const FramePath = Schema.Union([
  FrameTarget,
  Schema.Array(FrameTarget).check(
    Schema.makeFilter(
      (frames) =>
        frames.length >= 1 && frames.length <= FRAME_DEPTH_MAX
          ? undefined
          : `Give 1-${FRAME_DEPTH_MAX} frames, outermost first`,
      { toJsonSchema: () => ({ minItems: 1, maxItems: FRAME_DEPTH_MAX }) },
    ),
  ),
]).annotate({
  description:
    'Optional: the <iframe> it is in, found like a target, such as {"css":"iframe.preview"}; for ' +
    'frames inside frames, a list, outermost first. Same- and cross-origin frames both work.',
});
export type FramePath = typeof FramePath.Type;

/**
 * The element a step acts on. Exactly one way of finding it; when several elements match, the
 * first visible one in page order is used. With `frame`, it is looked for inside that `<iframe>`.
 */
export const Target = Schema.Struct({ ...targetFields, frame: Schema.optionalKey(FramePath) })
  .check(Schema.makeFilter(oneWay, { toJsonSchema: () => oneWayJson }))
  .annotate({
    description:
      'Exactly one of role (optionally with name), text, label, alt or css. The first visible match ' +
      'is used. Add frame to look inside an <iframe>: {"frame":{"css":"iframe.preview"},"text":"Hi"}.',
  });
export type Target = typeof Target.Type;

/** An element target without its frame: the part that is matched inside one document. */
export type ElementTarget = Omit<Target, 'frame'>;

/** The frames of a `frame` field, outermost first; empty without one. */
export const framesOf = (frame: FramePath | undefined): ReadonlyArray<ElementTarget> =>
  frame === undefined ? [] : Array.isArray(frame) ? frame : [frame as FrameTarget];

/** A target without its `frame`. */
export const elementOf = (target: Target | FrameTarget): ElementTarget => {
  const { frame: _, ...element } = target;
  return element;
};

/** How long an element or expectation step waits by default (see `timeoutMs`). */
export const DEFAULT_WAIT_MS = 5_000;
/** How long a page load may take by default, from its start (see `timeoutMs`). */
export const DEFAULT_LOAD_MS = 15_000;
/** The bounds of `timeoutMs`. */
export const TIMEOUT_MIN_MS = 100;
export const TIMEOUT_MAX_MS = 180_000;

const timeoutMs = (what: string) =>
  Schema.optionalKey(
    // A plain number checked here, so a fraction gets the same plain error as one out of range.
    // Finite, not Number: JSON has no NaN or Infinity, and Number's JSON Schema allows them as
    // strings.
    Schema.Finite.check(
      Schema.makeFilter(
        (ms) =>
          Number.isInteger(ms) && ms >= TIMEOUT_MIN_MS && ms <= TIMEOUT_MAX_MS
            ? undefined
            : `timeoutMs must be a whole number of milliseconds from ${TIMEOUT_MIN_MS} to ${TIMEOUT_MAX_MS} (180 s)`,
        {
          toJsonSchema: () => ({
            type: 'integer',
            minimum: TIMEOUT_MIN_MS,
            maximum: TIMEOUT_MAX_MS,
          }),
        },
      ),
    ).annotate({
      description: `Optional, ${TIMEOUT_MIN_MS}-${TIMEOUT_MAX_MS} ms: how long to wait ${what}.`,
    }),
  );

/** The most files one upload step may give, and the largest a file may be. */
export const UPLOAD_FILES_MAX = 10;
export const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
/** The longest `about` an upload file may have. */
export const ABOUT_MAX = 200;

/**
 * Why an upload path is not one screw-bugs takes, judged from its text alone: it must be relative
 * to the project and stay inside it. Whether the file is there, and what it holds, is checked
 * against the disk before a run starts (see `FileNeeded`).
 */
export const uploadPathProblem = (path: string): string | undefined => {
  if (path.includes('\0')) return 'A file path must not contain a NUL character';
  if (/^([\\/]|[A-Za-z]:)/.test(path))
    return `"${path}" is absolute; give a path relative to the project, such as fixtures/resume.pdf`;
  if (path.split(/[\\/]/).includes('..'))
    return `"${path}" leaves the project; ".." is not allowed in a file path`;
  if (/[\\/]$/.test(path)) return `"${path}" is a folder; give the path of a file`;
  return undefined;
};

const UploadPath = Schema.NonEmptyString.check(Schema.makeFilter(uploadPathProblem)).annotate({
  description: 'Path of a file in the project, relative to it, such as fixtures/resume.pdf.',
});

/**
 * One file an upload step sends: its path, or its path and what it is. `about` is the caller's
 * plain sentence of what the file holds, shown next to the step in the report and in the reply
 * that asks for a missing file; never interpreted.
 */
export const UploadFile = Schema.Union([
  UploadPath,
  Schema.Struct({
    path: UploadPath,
    about: Schema.optionalKey(
      Schema.String.check(
        Schema.isMaxLength(ABOUT_MAX, { message: `Use at most ${ABOUT_MAX} characters` }),
      ).annotate({
        description:
          'One plain sentence of what the file holds, such as "A 2-page PDF résumé of a fictional designer". Shown in the report; never interpreted.',
      }),
    ),
    allowMismatch: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          'Optional: true to skip the check that its content matches its extension, to test how ' +
          'the site handles an invalid file on purpose (such as a text file named .pdf). It must ' +
          'still exist in the project, not be empty, and be at most 50 MB.',
      }),
    ),
  }),
]);
export type UploadFile = typeof UploadFile.Type;

/** An upload file as `UploadFile` gives it, in its object form. */
export interface UploadFileInfo {
  readonly path: string;
  readonly about?: string;
  /** Its content is not checked against its extension, on purpose. */
  readonly allowMismatch?: boolean;
}

/** An upload file as path, `about` and `allowMismatch`, whichever form it was given in. */
export const uploadFileOf = (file: UploadFile): UploadFileInfo =>
  typeof file === 'string' ? { path: file } : file;

/** The last part of a path, such as `resume.pdf` for `fixtures/resume.pdf`. */
export const baseName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

/** The states `waitFor` waits for; see the step. */
export const WaitState = Schema.Literals(['visible', 'hidden', 'attached', 'detached']);
export type WaitState = typeof WaitState.Type;

/** How `expectLink` compares a link's address with its `href`. */
export const LinkMatch = Schema.Literals(['contains', 'exact']);
export type LinkMatch = typeof LinkMatch.Type;

/**
 * How long `expectNoText` watches for its text once there is something to look at: long enough
 * for what a page renders a moment after it loads to show up.
 */
export const ABSENCE_WATCH_MS = 1_000;

/** The most pixels one `scroll` step may scroll by. */
export const SCROLL_BY_MAX = 20_000;

/**
 * The HTTP status a goto or reload expects its own page to answer with, after redirects, such as
 * 404 for a not-found page. Anything else fails the step, a 200 included.
 */
const expectedStatus = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 599 })).annotate({
    description:
      'The exact HTTP status this page must answer with (after redirects), such as 404 to ' +
      'check that a missing page gets a real not-found page. Any other status fails the step, ' +
      'a 200 included; an expected error status no longer fails it. Omit for any status below 400.',
  }),
);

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
    timeoutMs: timeoutMs('for the page to load (default 15000)'),
    status: expectedStatus,
  }).annotate({
    description:
      'Open a URL. An HTTP error status (400 or above) fails the case, unless status expects ' +
      'exactly that one.',
  }),
  Schema.Struct({
    action: Schema.Literal('reload'),
    timeoutMs: timeoutMs('for the page to load (default 15000)'),
    status: expectedStatus,
  }).annotate({
    description:
      'Reload the page. Judged like goto: an HTTP error status fails the case (unless status ' +
      'expects exactly that one), a page that cannot load blocks it.',
  }),
  Schema.Struct({
    action: Schema.Literal('click'),
    target: Target,
    timeoutMs: timeoutMs('for the element (default 5000); a page it opens gets at least 15000'),
  }).annotate({
    description:
      'Click an element. If it opens a page with an HTTP error status, here or in a new tab or ' +
      'window, the case fails. Later steps act on this page, not a new tab.',
  }),
  Schema.Struct({
    action: Schema.Literal('hover'),
    target: Target,
    timeoutMs: timeoutMs('for the element (default 5000)'),
  }).annotate({
    description:
      'Move the pointer over an element, for controls that only show on hover, such as a ' +
      "message's Reply button. The pointer stays there until the next action moves it.",
  }),
  Schema.Struct({
    action: Schema.Literal('fill'),
    target: Target,
    value: Schema.String,
    timeoutMs: timeoutMs('for the element (default 5000)'),
  }).annotate({
    description: 'Replace the value of an input or textarea.',
  }),
  Schema.Struct({
    action: Schema.Literal('upload'),
    target: Target,
    files: Schema.Array(UploadFile)
      .check(
        Schema.makeFilter(
          (files) =>
            files.length >= 1 && files.length <= UPLOAD_FILES_MAX
              ? undefined
              : `Give 1-${UPLOAD_FILES_MAX} files`,
          { toJsonSchema: () => ({ minItems: 1, maxItems: UPLOAD_FILES_MAX }) },
        ),
      )
      .annotate({
        description:
          `1-${UPLOAD_FILES_MAX} files, each a path relative to the project (such as ` +
          'fixtures/resume.pdf) or {"path","about"}. You create them, with synthetic content; ' +
          'they are sent to the site under test.',
      }),
    timeoutMs: timeoutMs('for the file input or file chooser (default 5000)'),
  }).annotate({
    description:
      'Choose files for a file input: the target is the input itself (hidden ones too) or the ' +
      'control that opens the file chooser, such as an "Upload" button.',
  }),
  Schema.Struct({
    action: Schema.Literal('press'),
    key: Schema.NonEmptyString.annotate({
      description: 'A key or chord for the focused element, such as Enter, Tab or Control+A.',
    }),
    timeoutMs: timeoutMs('for a page it opens to load (default 15000)'),
  }).annotate({
    description:
      'Press a key. If it opens a page with an HTTP error status, here or in a new tab or window, ' +
      'the case fails. Later steps act on this page, not a new tab.',
  }),
  Schema.Struct({
    action: Schema.Literal('expectText'),
    text: Schema.NonEmptyString.annotate({ description: 'Case-insensitive substring.' }),
    frame: Schema.optionalKey(FramePath),
    timeoutMs: timeoutMs('for the text (default 5000)'),
  }).annotate({
    description:
      'Expect this text to become visible on the page, or with frame inside that <iframe>. Use ' +
      'text that proves the behavior, such as the exact success or error message, not a label ' +
      'that is always there.',
  }),
  Schema.Struct({
    action: Schema.Literal('expectNoText'),
    text: Schema.NonEmptyString.annotate({ description: 'Case-insensitive substring.' }),
    target: Schema.optionalKey(
      Target.annotate({ description: 'Look only inside this element (in its frame, too).' }),
    ),
    frame: Schema.optionalKey(FramePath),
    timeoutMs: timeoutMs('for the page, frame or target to show something (default 5000)'),
  })
    .check(
      Schema.makeFilter(
        (step) =>
          step.target !== undefined && step.frame !== undefined
            ? 'With target, give the frame in the target itself'
            : undefined,
        { toJsonSchema: () => ({ not: { required: ['target', 'frame'] } }) },
      ),
    )
    .annotate({
      description:
        'Expect this text not to show: not as visible text, not as the alt text of an image and ' +
        'not as an ARIA label. Without frame or target, the page and the frames visible in it ' +
        'are looked at. It waits until there is something to look at, then watches for ' +
        `${ABSENCE_WATCH_MS / 1000} s; the text showing at any point fails the case.`,
    }),
  Schema.Struct({
    action: Schema.Literal('waitFor'),
    target: Target,
    state: Schema.optionalKey(
      WaitState.annotate({
        description:
          'Default visible. visible: a match is visible; hidden: none is; attached: a match is ' +
          'in the page, seen or not; detached: none is.',
      }),
    ),
    timeoutMs: timeoutMs('for the state (default 5000)'),
  }).annotate({
    description:
      'Wait until the target reaches a state, such as a "restyling" class going away: ' +
      '{"action":"waitFor","target":{"css":".restyling"},"state":"detached"}. Not reaching it ' +
      'in time fails the case.',
  }),
  Schema.Struct({
    action: Schema.Literal('scroll'),
    target: Schema.optionalKey(
      Target.annotate({ description: 'Scroll this element into view (in its frame, too).' }),
    ),
    to: Schema.optionalKey(
      Schema.Literals(['top', 'bottom']).annotate({
        description: 'Scroll the page, or with frame that frame, to its top or bottom.',
      }),
    ),
    by: Schema.optionalKey(
      // A plain number checked here, so a fraction gets the same plain error as one out of range.
      Schema.Finite.check(
        Schema.makeFilter(
          (px) =>
            Number.isInteger(px) && px !== 0 && Math.abs(px) <= SCROLL_BY_MAX
              ? undefined
              : `by must be a whole number of pixels from -${SCROLL_BY_MAX} to ${SCROLL_BY_MAX}, not 0`,
          {
            toJsonSchema: () => ({
              type: 'integer',
              minimum: -SCROLL_BY_MAX,
              maximum: SCROLL_BY_MAX,
              not: { const: 0 },
            }),
          },
        ),
      ).annotate({
        description: `Scroll the page, or with frame that frame, down this many CSS pixels (negative: up); at most ${SCROLL_BY_MAX}.`,
      }),
    ),
    frame: Schema.optionalKey(FramePath),
    timeoutMs: timeoutMs('for the target or frame (default 5000)'),
  })
    .check(
      Schema.makeFilter(
        (step) => {
          const set = (['target', 'to', 'by'] as const).filter((key) => step[key] !== undefined);
          if (set.length !== 1) return 'Set exactly one of target, to or by';
          if (step.target !== undefined && step.frame !== undefined)
            return 'With target, give the frame in the target itself';
          return undefined;
        },
        {
          toJsonSchema: () => ({
            oneOf: [{ required: ['target'] }, { required: ['to'] }, { required: ['by'] }],
            not: { required: ['target', 'frame'] },
          }),
        },
      ),
    )
    .annotate({
      description:
        'Scroll, then take a screenshot of what is in view: exactly one of target (into view), ' +
        'to ("top" or "bottom") or by (pixels down, negative up). With to or by, frame scrolls ' +
        'that <iframe> instead of the page.',
    }),
  Schema.Struct({
    action: Schema.Literal('expectUrl'),
    includes: Schema.NonEmptyString.annotate({ description: 'Substring of the full URL.' }),
    timeoutMs: timeoutMs('for the URL (default 5000)'),
  }).annotate({ description: 'Expect the page URL to contain this.' }),
  Schema.Struct({
    action: Schema.Literal('expectLink'),
    target: Target.annotate({
      description: 'The link, or an element inside one, such as {"role":"link","name":"LinkedIn"}.',
    }),
    href: Schema.NonEmptyString.annotate({
      description:
        'What its address must hold, such as linkedin.com/in/; with match exact, the whole ' +
        'address, absolute or a path resolved against the page URL.',
    }),
    match: Schema.optionalKey(
      LinkMatch.annotate({
        description: 'contains (default): the address contains href; exact: it is href.',
      }),
    ),
    timeoutMs: timeoutMs('for the link (default 5000)'),
  }).annotate({
    description:
      'Expect a link to go to an address, without following it: ' +
      '{"action":"expectLink","target":{"role":"link","name":"LinkedIn"},"href":"linkedin.com/in/"}. ' +
      'An element that is not a link, or a link elsewhere, fails the case.',
  }),
  Schema.Struct({
    action: Schema.Literal('screenshot'),
    name: Slug.annotate({ description: 'File name without extension, such as after-login.' }),
  }).annotate({ description: 'Save a full-page screenshot as evidence.' }),
]);
export type Step = typeof Step.Type;

/**
 * How long a page load that starts during `step` may take, from its start to its response:
 * `timeoutMs` for steps that load a page themselves (goto, reload, press), and for other steps at
 * least `DEFAULT_LOAD_MS`, so a long wait for an element never shortens one.
 */
export const loadTimeoutOf = (step: Step | undefined): number => {
  if (step === undefined || step.action === 'screenshot') return DEFAULT_LOAD_MS;
  if (step.action === 'goto' || step.action === 'reload' || step.action === 'press')
    return step.timeoutMs ?? DEFAULT_LOAD_MS;
  return Math.max(DEFAULT_LOAD_MS, step.timeoutMs ?? 0);
};

/** The `timeoutMs` of a step when it is not that step's default, for reports to mention. */
export const customTimeoutOf = (step: Step): number | undefined => {
  if (step.action === 'screenshot' || step.timeoutMs === undefined) return undefined;
  const fallback =
    step.action === 'goto' || step.action === 'reload' || step.action === 'press'
      ? DEFAULT_LOAD_MS
      : DEFAULT_WAIT_MS;
  return step.timeoutMs === fallback ? undefined : step.timeoutMs;
};

/**
 * Every upload file the steps of `cases` give, in order, each path once: with the first `about`
 * given for it, and `allowMismatch` only when every step that sends it allows it.
 */
export const uploadFilesOf = (cases: ReadonlyArray<CaseSpec>): ReadonlyArray<UploadFileInfo> => {
  const files = new Map<string, UploadFileInfo>();
  for (const c of cases)
    for (const step of c.steps)
      if (step.action === 'upload')
        for (const file of step.files.map(uploadFileOf)) {
          const before = files.get(file.path);
          const about = before?.about ?? file.about;
          const allowMismatch =
            file.allowMismatch === true && (before === undefined || before.allowMismatch === true);
          files.set(file.path, {
            path: file.path,
            ...(about !== undefined ? { about } : {}),
            ...(allowMismatch ? { allowMismatch } : {}),
          });
        }
  return [...files.values()];
};

/** The longest `success` sentence a case may have. */
export const SUCCESS_MAX = 300;

/** One thing to check, written by the caller. */
export const CaseSpec = Schema.Struct({
  id: Slug.annotate({ description: 'Short unique ID, such as login-works.' }),
  /**
   * What the case does, in the caller's words. The report shows it as the case's heading, and on
   * its own as the heading of an issue, so it must read clearly without the other cases.
   */
  title: Schema.NonEmptyString.annotate({
    description:
      'What the case does, in plain words, such as "Sign up with a new email". The report shows ' +
      'it on its own as the heading of an issue, so spell out any setting it runs under, such as ' +
      '"In dark mode: create a repository", not "Dark: create a repository". Never interpreted.',
  }),
  steps: Schema.Array(Step)
    .check(Schema.isMinLength(1))
    .annotate({
      description:
        'Run in order. Cases run one after another in one browser session, so cookies and storage ' +
        'carry over. If the first step is not goto, the case starts at the job URL, unless it ' +
        'continues.',
    }),
  /**
   * Starts where the case before it ended, on the same page, rather than at the job URL: for
   * what a run makes along the way, such as a page generated at a new URL. Not on a job's first case.
   */
  continue: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        'Optional: true to start on the page the case before this one ended on, as it is, ' +
        'instead of opening the job URL; for checks of what an earlier case made, each in a ' +
        'case of its own. Runs even when that case failed. Not allowed on the first case.',
    }),
  ),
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

/** Where a run's request can come from: a GitHub comment, a Slack message, or a coding agent on the user's machine. */
export const TriggerSource = Schema.Literals(['github', 'slack', 'local-agent']);
export type TriggerSource = typeof TriggerSource.Type;

/** A trigger source as the report and the CLI name it. */
export const triggerName: Record<TriggerSource, string> = {
  github: 'GitHub comment',
  slack: 'Slack comment',
  'local-agent': 'Local agent',
};

/**
 * What started the run: where the request came from and the request itself, in the requester's
 * own words. Provenance only: shown at the top of the report, never interpreted or planned from.
 */
export const JobTrigger = Schema.Struct({
  source: TriggerSource.annotate({
    description:
      'Where the request came from: "github" (a comment on an issue or pull request), "slack" ' +
      '(a Slack message) or "local-agent" (the user asked you, a coding agent, directly).',
  }),
  prompt: Schema.String.check(
    Schema.makeFilter((text) => (text.trim() ? undefined : 'Must not be blank'), {
      toJsonSchema: () => ({ pattern: '\\S' }),
    }),
  ).annotate({
    description:
      'The request in the requester\'s own words, verbatim when possible, such as "make sure ' +
      'signup still works after my refactor". Shown in the report; never interpreted.',
  }),
  url: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((url) =>
        isWebUrl(url) ? undefined : 'The URL must start with http:// or https://',
      ),
    ).annotate({
      description:
        'Optional: the http or https link to the GitHub comment or Slack message, which the ' +
        'report links to. Omit for "local-agent".',
    }),
  ),
});
export type JobTrigger = typeof JobTrigger.Type;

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
        "Superseded by trigger.prompt, kept for runs recorded before it: the user's original request in their own words. Shown in the report; never interpreted.",
    }),
  ),
  /**
   * What started the run (see `JobTrigger`). Every new job has one (`NewJobSpec`); runs recorded
   * before it read without, their request in `instructions`.
   */
  trigger: Schema.optionalKey(JobTrigger),
  /**
   * A short name for this run, written by the caller, such as "Notes app walkthrough" or
   * "Checkout on mobile". Shown as the report's heading; never interpreted. Without one, the heading is the app's own page title as the run recorded it, or
   * else the target's host (see `reportHeading`).
   */
  title: Schema.optionalKey(
    ShortLine(
      80,
      `A short name for this run, such as "Notes app walkthrough" or "Checkout on mobile". Shown as the report's heading; never interpreted.`,
    ),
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
        Schema.makeFilter(
          (cases) => {
            const ids = cases.map((c) => c.id);
            const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
            if (duplicate !== undefined) return `Case ID "${duplicate}" is used twice`;
            return cases[0]?.continue === true
              ? `The first case, "${cases[0].id}", cannot continue: there is no case before it to continue from. Remove "continue" from it, or put the case that sets the page up before it`
              : undefined;
          },
          // Unique IDs have no JSON Schema form (uniqueItems compares whole cases); the first
          // case's continue does.
          {
            toJsonSchema: () => [
              {
                prefixItems: [
                  { not: { required: ['continue'], properties: { continue: { const: true } } } },
                ],
              },
              true,
            ],
          },
        ),
      )
      .annotate({
        description: 'Cases to run in order. Without cases, one "page loads" case runs.',
      }),
  ),
  device: Schema.optionalKey(Device),
  /**
   * The test account the session starts signed in as (see `JobAccount`): a session a person saved
   * once for this origin. Its cases run signed in from the first step.
   */
  account: Schema.optionalKey(
    JobAccount.annotate({
      description:
        'Omit to run signed out (a fresh browser with no cookies or storage, whatever accounts ' +
        'are saved). A test account to run signed in as: a label from .screw-bugs/accounts.json whose about ' +
        'fits what the cases need (such as a user on a trial, or a paying one), or a new ' +
        '{"label":"paid-user","about":"Pro plan, paying monthly"} for the user to sign in to. ' +
        'Read .screw-bugs/accounts.json first: when the account the cases need is not saved ' +
        'there, get the app running and that user in place (the sign-in opens the app at once), ' +
        'then start the job before the rest of your preparation. Without a saved session ' +
        'nothing starts and the reply gives a link for the user, who signs in while you prepare.',
    }),
  ),
});
export type JobSpec = typeof JobSpec.Type;

/**
 * A job as a caller submits it: a {@link JobSpec} whose case IDs are also unique ignoring case,
 * since replies and reports name cases by ID, where `Login` and `login` would read as one case.
 * Only new jobs are checked; a run recorded before this rule still reads as a JobSpec. A new job
 * also always says what started it (`trigger`), which runs recorded before it lack.
 */
export const NewJobSpec = JobSpec.mapFields((fields) => ({
  ...fields,
  trigger: JobTrigger.annotate({
    description:
      'What started this run: where the request came from and the request itself, such as ' +
      '{"source":"local-agent","prompt":"check that signup still works after my refactor"} or ' +
      '{"source":"slack","prompt":"…","url":"https://acme.slack.com/archives/C1/p1"}. Shown at ' +
      'the top of the report; never interpreted.',
  }),
})).check(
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

/**
 * What the run was asked, and where from: the trigger, else (a run recorded before triggers) its
 * `instructions` with no source. Undefined when it has neither, or only blank text.
 */
export const askedOf = (
  spec: JobSpec,
):
  | { readonly prompt: string; readonly source?: TriggerSource; readonly url?: string }
  | undefined => {
  const trigger = spec.trigger;
  if (trigger !== undefined && trigger.prompt.trim())
    return {
      prompt: trigger.prompt.trim(),
      source: trigger.source,
      ...(trigger.url !== undefined && isWebUrl(trigger.url) ? { url: trigger.url } : {}),
    };
  const text = spec.instructions?.trim();
  return text ? { prompt: text } : undefined;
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
