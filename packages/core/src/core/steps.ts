import { Effect } from 'effect';
import {
  type ActionKind,
  baseName,
  type CaseEntry,
  type CaseSpec,
  ABSENCE_WATCH_MS,
  DEFAULT_WAIT_MS,
  type ElementTarget,
  elementOf,
  framesOf,
  isWebUrl,
  type LinkMatch,
  type OnScreen,
  loadTimeoutOf,
  REASON_MAX,
  schemeOf,
  type Shot,
  type ShotKind,
  type ShotPage,
  type Step,
  type StepAction,
  type StepTiming,
  type Target,
  uploadFileOf,
  type WaitState,
} from '../schema/index.js';
import type { PageActionFailed } from './errors.js';
import type {
  ActionTrace,
  BrowserPage,
  Elsewhere,
  Frames,
  LoadProblem,
  Refusal,
  ScrollTo,
  Sought,
  TextSeen,
  UploadSource,
} from './services.js';

/** Where a screenshot goes: `path` is absolute, `relative` is what the ledger records. */
export interface EvidenceFile {
  readonly path: string;
  readonly relative: string;
}

const SLUG_MAX = 40;

/**
 * A screenshot name as a decorative part of a file name: lowercase letters, digits and dashes,
 * at most `SLUG_MAX` characters. It never makes a file name unique on its own; see
 * {@link evidenceFileName}.
 */
export const fileSlug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, '') || 'shot';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Where the `shot`th screenshot of the `caseNumber`th case is stored, relative to the evidence
 * folder, such as `01/03-after-login.png`. Both numbers are 1-based. The numbers alone make a name
 * unique, so it does not depend on how a file system compares names: `A` and `a`, or `shot` and
 * `SHOT`, never land on the same file on Windows or macOS. The name starts with digits and holds
 * only lowercase letters, digits and dashes, so it is never a reserved Windows name (`CON`,
 * `LPT1`) and never ends in a dot or space.
 */
export const evidenceFileName = (caseNumber: number, shot: number, name: string): string =>
  `${pad(caseNumber)}/${pad(shot)}-${fileSlug(name)}.png`;

/**
 * What a step looked for and did not find, so that `runCase` can look for it elsewhere: in a
 * frame the step did not name, or outside the one it did.
 */
interface Missing {
  readonly sought: Sought;
  readonly frames: Frames;
  /** Whether `frame` belongs on the step's target, rather than on the step itself. */
  readonly inTarget: boolean;
  /** The message in fewer words, for when the reason would not fit with the hint otherwise. */
  readonly short: string;
}

/**
 * What a step decided. `ok` continues the case; anything else ends it with that status. `missing`
 * is set when it ended because what it looked for was not there.
 */
type StepOutcome =
  | { readonly _tag: 'ok' }
  | { readonly _tag: 'failed'; readonly message: string; readonly missing?: Missing | undefined }
  | { readonly _tag: 'blocked'; readonly message: string; readonly missing?: Missing | undefined };

const ok: StepOutcome = { _tag: 'ok' };

const describeElement = (target: ElementTarget): string => {
  if (target.role !== undefined)
    return target.name === undefined ? target.role : `${target.role} "${target.name}"`;
  if (target.text !== undefined) return `text "${target.text}"`;
  if (target.label !== undefined) return `label "${target.label}"`;
  if (target.alt !== undefined) return `alt "${target.alt}"`;
  return `css "${target.css ?? ''}"`;
};

/** Where something is, innermost frame first, such as ` in iframe css "iframe.preview"`. */
export const describeFrames = (frames: Frames): string =>
  frames
    .toReversed()
    .map((frame) => ` in iframe ${describeElement(frame)}`)
    .join('');

/** Such as `text "Save" in iframe css "iframe.preview"`. */
export const describeTarget = (target: Target): string =>
  describeElement(target) + describeFrames(framesOf(target.frame));

/** Such as ` (expects HTTP 404)`, for a goto or reload that expects a status; else empty. */
const expecting = (status: number | undefined) =>
  status === undefined ? '' : ` (expects HTTP ${status})`;

export const describeStep = (step: Step): string => {
  switch (step.action) {
    case 'goto':
      return `goto ${step.url}${expecting(step.status)}`;
    case 'reload':
      return `reload${expecting(step.status)}`;
    case 'click':
      return `click ${describeTarget(step.target)}`;
    case 'hover':
      return `hover ${describeTarget(step.target)}`;
    case 'fill':
      return `fill ${describeTarget(step.target)}`;
    case 'upload':
      return `upload ${step.files.map((f) => baseName(uploadFileOf(f).path)).join(', ')} to ${describeTarget(step.target)}`;
    case 'press':
      return `press ${step.key}`;
    case 'expectText':
      return `expectText "${step.text}"${describeFrames(framesOf(step.frame))}`;
    case 'expectNoText':
      return `expectNoText "${step.text}"${
        step.target !== undefined
          ? ` in ${describeTarget(step.target)}`
          : describeFrames(framesOf(step.frame))
      }`;
    case 'waitFor':
      return `waitFor ${describeTarget(step.target)} to be ${step.state ?? 'visible'}`;
    case 'scroll':
      return step.target !== undefined
        ? `scroll to ${describeTarget(step.target)}`
        : step.to !== undefined
          ? `scroll to ${step.to}${describeFrames(framesOf(step.frame))}`
          : `scroll by ${step.by ?? 0} px${describeFrames(framesOf(step.frame))}`;
    case 'expectUrl':
      return `expectUrl "${step.includes}"`;
    case 'expectLink':
      return `expectLink ${describeTarget(step.target)} ${step.match === 'exact' ? 'is' : 'contains'} "${step.href}"`;
    case 'screenshot':
      return `screenshot ${step.name}`;
  }
};

/** Role names that read better as other words, such as `the "Email" field` for a textbox. */
export const ROLE_WORDS: Readonly<Record<string, string>> = {
  textbox: 'field',
  searchbox: 'search field',
  combobox: 'dropdown',
  listbox: 'list',
  menuitem: 'menu item',
  menuitemcheckbox: 'menu item',
  menuitemradio: 'menu item',
  radio: 'radio button',
  img: 'image',
  spinbutton: 'number field',
  gridcell: 'cell',
  columnheader: 'column header',
  rowheader: 'row header',
  treeitem: 'tree item',
};

/** An element in plain words, such as `the "Save" button` or `the "Email" field`. */
const plainElement = (target: ElementTarget): string => {
  if (target.role !== undefined) {
    const word = ROLE_WORDS[target.role] ?? target.role;
    return target.name === undefined ? `a ${word}` : `the "${target.name}" ${word}`;
  }
  if (target.text !== undefined) return `"${target.text}"`;
  if (target.label !== undefined) return `the "${target.label}" field`;
  if (target.alt !== undefined) return `the "${target.alt}" image`;
  return `the element ${target.css ?? ''}`;
};

/** A target in plain words, with the frame it is in, such as `"Send" in iframe css "iframe.preview"`. */
const plainTarget = (target: Target): string =>
  plainElement(target) + describeFrames(framesOf(target.frame));

const WAITED_FOR: Record<NonNullable<Extract<Step, { action: 'waitFor' }>['state']>, string> = {
  visible: 'to show',
  hidden: 'to hide',
  attached: 'to be in the page',
  detached: 'to leave the page',
};

/**
 * What a step does, in plain words for a person reading a report, such as `Clicking the "Save"
 * button` or `Looking for "Welcome"`. `describeStep` says it as the job does.
 */
export const plainStep = (step: Step): string => {
  switch (step.action) {
    case 'goto':
      return `Opening ${step.url}`;
    case 'reload':
      return 'Reloading the page';
    case 'click':
      return `Clicking ${plainTarget(step.target)}`;
    case 'hover':
      return `Hovering over ${plainTarget(step.target)}`;
    case 'fill':
      return `Filling in ${plainTarget(step.target)}`;
    case 'upload':
      return `Uploading ${step.files.map((f) => baseName(uploadFileOf(f).path)).join(', ')} to ${plainTarget(step.target)}`;
    case 'press':
      return `Pressing ${step.key}`;
    case 'expectText':
      return `Looking for "${step.text}"${describeFrames(framesOf(step.frame))}`;
    case 'expectNoText':
      return `Checking that "${step.text}" is not shown${
        step.target !== undefined
          ? ` in ${plainTarget(step.target)}`
          : describeFrames(framesOf(step.frame))
      }`;
    case 'waitFor':
      return `Waiting for ${plainTarget(step.target)} ${WAITED_FOR[step.state ?? 'visible']}`;
    case 'scroll':
      return step.target !== undefined
        ? `Scrolling to ${plainTarget(step.target)}`
        : step.to !== undefined
          ? `Scrolling to the ${step.to}${describeFrames(framesOf(step.frame))}`
          : `Scrolling by ${step.by ?? 0} px${describeFrames(framesOf(step.frame))}`;
    case 'expectUrl':
      return `Checking that the URL contains "${step.includes}"`;
    case 'expectLink':
      return `Checking that ${plainTarget(step.target)} links ${step.match === 'exact' ? 'exactly ' : ''}to "${step.href}"`;
    case 'screenshot':
      return `Taking the screenshot ${step.name}`;
  }
};

/** Steps that only look at the page, so a reason says which action they followed. */
const CHECKS: ReadonlyArray<Step['action']> = [
  'expectText',
  'expectNoText',
  'waitFor',
  'expectUrl',
  'expectLink',
  'screenshot',
];

/**
 * How a reason starts, in plain words, most first: the step, and for a check, the action it
 * came after (`Looking for "Saved" after clicking the "Save" button`), then the step alone.
 */
export const reasonHeads = (steps: ReadonlyArray<Step>, index: number): ReadonlyArray<string> => {
  const step = steps[index]!;
  const own = plainStep(step);
  if (!CHECKS.includes(step.action)) return [own];
  const before = steps.slice(0, index).findLast((s) => !CHECKS.includes(s.action));
  if (before === undefined) return [own];
  const after = plainStep(before);
  return [`${own} after ${after.charAt(0).toLowerCase()}${after.slice(1)}`, own];
};

/** Relative URLs (`/login`) are resolved against the job URL. */
export const resolveUrl = (url: string, base: string): string =>
  URL.canParse(url, base) ? new URL(url, base).href : url;

/**
 * The scheme of a URL screw-bugs must not open or capture, such as `file:`; undefined for http
 * and https (see `WEB_SCHEMES`). `about:blank` holds nothing, so it passes too: it is where a
 * page starts, and where it stays when a load fails.
 */
export const refusedScheme = (url: string): string | undefined =>
  url === 'about:blank' || isWebUrl(url) ? undefined : (schemeOf(url) ?? 'non-web');

const ONLY_WEB = 'only http and https pages are tested';

const wentOff: Record<Refusal['where'], string> = {
  page: 'The page went to',
  frame: 'A frame in the page went to',
  window: 'A new tab or window went to',
};

/**
 * The first step of every case is a navigation, so each case starts from a known page: a case
 * that does not begin with goto starts at the job URL. A case that continues (`CaseSpec.continue`)
 * starts where the case before it ended instead, with its own steps only.
 */
export const withStartPage = (
  spec: Pick<CaseSpec, 'steps' | 'continue'>,
  jobUrl: string,
): ReadonlyArray<Step> =>
  spec.continue === true || spec.steps[0]?.action === 'goto'
    ? spec.steps
    : [{ action: 'goto', url: jobUrl }, ...spec.steps];

/** A step that could not run; `missing` counts only when what it looked for was not there. */
const blocked = (error: PageActionFailed, missing?: Missing): StepOutcome => ({
  _tag: 'blocked',
  message: error.message,
  ...(error.notFound === true && missing !== undefined ? { missing } : {}),
});

/** Where `frame` goes in a hint, as a step gives it: one frame, or a list outermost first. */
const frameJson = (frames: Frames): string =>
  `"frame":${JSON.stringify(frames.length === 1 ? frames[0] : frames)}`;

/**
 * What to change when a step did not find its text or element where it looked (`given`, the
 * page itself when empty) but it is somewhere else (`found`): the `frame` to add, to use instead,
 * or to remove. Up to `named` frames are named, and how many hold it. `inTarget` says that `frame`
 * goes on the step's target. Undefined when there is nothing to say.
 */
export const frameHint = (
  found: Elsewhere,
  given: Frames,
  inTarget: boolean,
  named = 2,
): string | undefined => {
  if (given.length > 0 && found.inPage)
    return `it is not in that iframe but in the page itself: remove "frame"${inTarget ? ' from the target' : ''}`;
  if (found.frames.length === 0) return undefined;
  const [intro, verb, where] =
    given.length === 0
      ? [
          found.count === 1 ? 'it is in an iframe' : `it is in ${found.count} iframes`,
          'add',
          ' to the target',
        ]
      : [
          found.count === 1
            ? 'it is not in that iframe but in another'
            : `it is not in that iframe but in ${found.count} others`,
          'use',
          ' in the target',
        ];
  const shown = found.frames.slice(0, Math.max(1, named));
  const rest = found.count - shown.length;
  return (
    `${intro}: ${verb} ${shown.map(frameJson).join(' or ')}${inTarget ? where : ''}` +
    (rest > 0 ? ` (${rest} more not named)` : '')
  );
};

/**
 * A reason with a hint after it (see `frameHint`), kept within `REASON_MAX` so the hint shows
 * whole where reasons are cut. `heads` say how the reason starts, most first (see
 * `reasonHeads`); `hints` say the same in fewer words each, most first. The first that fits is
 * used, with the step's own message, else with `short`. When none fits, the shortest hint is used,
 * with the shortest head cut at a word.
 */
export const withHint = (
  heads: ReadonlyArray<string>,
  message: string,
  short: string,
  hints: ReadonlyArray<string>,
): string => {
  const join = (head: string, said: string, hint: string) =>
    `${head}: ${said.replace(/\.$/, '')}; ${hint}.`;
  for (const hint of hints)
    for (const head of heads)
      for (const said of [message, short]) {
        const reason = join(head, said, hint);
        if (reason.length <= REASON_MAX) return reason;
      }
  // Still too long: the shortest hint, and the head cut at a word, such as `Looking for "A very…`.
  const hint = hints.at(-1) ?? '';
  const head = heads.at(-1) ?? '';
  const brief = join(head, short, hint);
  const room = REASON_MAX - (brief.length - head.length);
  const sliced = head.slice(0, Math.max(0, room - 1));
  const cut = /\s/.test(head.charAt(room - 1)) ? sliced.trimEnd() : sliced.replace(/\s*\S*$/, '');
  return cut.length > 0 ? join(`${cut}…`, short, hint) : `${short.replace(/\.$/, '')}; ${hint}.`;
};

/**
 * A reason: the first of `heads` (see `reasonHeads`) with which it fits within `REASON_MAX`, so
 * the action a check came after (a long start URL, say) never pushes what went wrong out of
 * where reasons are cut; else the last.
 */
export const headed = (heads: ReadonlyArray<string>, message: string): string => {
  const reasons = heads.map((head) => `${head}: ${message}`);
  return reasons.find((reason) => reason.length <= REASON_MAX) ?? reasons.at(-1) ?? message;
};

/** An element a step looked for, with `short` for when a hint needs the room. */
const lookedFor = (target: Target, short: string): Missing => ({
  sought: { _tag: 'element', target: elementOf(target) },
  frames: framesOf(target.frame),
  inTarget: true,
  short,
});

/** Steps that act on the page, so a page load during one is taken to be theirs. */
const ACTIONS: ReadonlyArray<Step['action']> = [
  'goto',
  'reload',
  'click',
  'hover',
  'fill',
  'upload',
  'press',
];

/**
 * What a page load that went wrong means for the step during which it started: an HTTP error
 * fails it; a load that failed or did not finish blocks it. Every page load is counted against
 * the step that was running when it started (`BrowserPage.settle`). An action (goto, reload,
 * click, hover, fill, upload, press) is taken to have caused it; during an expectation or a screenshot, which cause nothing,
 * the page did it on its own, so the reason says only when it started.
 */
const loadOutcome = (problem: LoadProblem, step: Step): Exclude<StepOutcome, { _tag: 'ok' }> => {
  const tab = problem.inNewTab ? ' in a new tab or window' : '';
  const subject =
    (step.action === 'goto' || step.action === 'reload') && !problem.inNewTab
      ? 'The page'
      : ACTIONS.includes(step.action)
        ? `The page it opened${tab}`
        : `A page load${tab} that started during this step`;
  switch (problem._tag) {
    case 'HttpError':
      return { _tag: 'failed', message: `${subject} returned HTTP ${problem.status}.` };
    case 'UnexpectedStatus':
      return {
        _tag: 'failed',
        message: `${subject} returned HTTP ${problem.status}, not the expected ${problem.expected}.`,
      };
    case 'LoadFailed':
      return { _tag: 'blocked', message: `${subject} could not be loaded: ${problem.error}.` };
    case 'Unfinished':
      return {
        _tag: 'blocked',
        message: `${subject} did not finish loading within ${problem.timeoutMs / 1000} s.`,
      };
  }
};

/**
 * Takes the screenshot of a step that acts on or finds an element, showing that element. Called
 * by `runStep` at the moment that shows it best: before a click (the element may go away), after a
 * fill (with its value) or a hover (with what the hover shows, such as a control it reveals) or an upload (with the files chosen) and after expectText finds its text. Never fails: evidence never changes
 * a status.
 */
type StepShot = (target: Target | undefined) => Effect.Effect<void>;

const seconds = (ms: number | undefined) => `${(ms ?? DEFAULT_WAIT_MS) / 1000} s`;

/** Whether `waitFor` got there, and why an element that did not show is hidden, if it is. */
interface Waited {
  readonly reached: boolean;
  readonly hidden: { readonly count: number; readonly why: string } | undefined;
}

/** Why `waitFor` failed: the target did not reach `state` within `ms`. */
const notReached = (target: Target, state: WaitState, ms: number | undefined): string => {
  const what = describeTarget(target);
  switch (state) {
    case 'visible':
      return `No element matching ${what} became visible within ${seconds(ms)}.`;
    case 'hidden':
      return `An element matching ${what} was still visible after ${seconds(ms)}.`;
    case 'attached':
      return `No element matching ${what} appeared in the page within ${seconds(ms)}.`;
    case 'detached':
      return `An element matching ${what} was still in the page after ${seconds(ms)}.`;
  }
};

/**
 * Whether a link's address `href` (absolute) is what an `expectLink` step expects: contains its
 * `href`, or with `exact` is it, resolved against the page's URL `pageUrl` when it is a path.
 */
export const linkMatches = (
  href: string,
  expected: string,
  match: LinkMatch,
  pageUrl: string,
): boolean =>
  match === 'exact'
    ? href === expected || href === resolveUrl(expected, pageUrl)
    : href.includes(expected);

/** How text that should not show did, such as `image alt "Acme logo" in .clients`. */
export const seenText = (seen: TextSeen): string =>
  `${seen.as === 'text' ? 'text' : seen.as === 'alt' ? 'image alt' : 'ARIA label'} "${seen.value}"` +
  (seen.near !== undefined ? ` in ${seen.near}` : '');

/**
 * A measurement of how a step's element showed (see `OnScreen`) in a few words, such as `0% on
 * screen: clipped by div[role="menu"]`; undefined when it showed.
 */
export const describeOnScreen = (seen: OnScreen): string | undefined => {
  if (seen.problem === undefined) return undefined;
  const share = `${Math.round(seen.shown * 100)}% on screen`;
  switch (seen.problem) {
    case 'clipped':
      return `${share}: clipped${seen.by !== undefined ? ` by ${seen.by}` : ''}${seen.scrolls === true ? ', which scrolls' : ''}`;
    case 'offscreen':
      return seen.by !== undefined ? `${share}: outside ${seen.by}` : `${share}: off screen`;
    case 'covered':
      return `covered${seen.by !== undefined ? ` by ${seen.by}` : ''}`;
    case 'transparent':
      return `transparent: opacity below 0.1${seen.by !== undefined ? ` (${seen.by})` : ''}`;
  }
};

/** What a scroll step scrolls, as `BrowserPage.scroll` takes it. */
const scrollOf = (step: Extract<Step, { readonly action: 'scroll' }>): ScrollTo =>
  step.target !== undefined
    ? { _tag: 'target', target: step.target }
    : step.to !== undefined
      ? { _tag: 'end', to: step.to, frames: framesOf(step.frame) }
      : { _tag: 'by', by: step.by ?? 0, frames: framesOf(step.frame) };

const runStep = (
  page: BrowserPage,
  step: Step,
  jobUrl: string,
  capture: (name: string) => Effect.Effect<void, PageActionFailed>,
  stepShot: StepShot,
  uploads: (path: string) => UploadSource | undefined,
): Effect.Effect<StepOutcome> => {
  /**
   * An action is blocked when it cannot be performed; what it loads is judged later. `missing`
   * is what it acted on, for when that was not there.
   */
  const action = (effect: Effect.Effect<unknown, PageActionFailed>, missing?: Missing) =>
    effect.pipe(
      Effect.as(ok),
      Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e, missing))),
    );
  const noMatch = `Not found within ${seconds('timeoutMs' in step ? step.timeoutMs : undefined)}`;
  switch (step.action) {
    case 'goto': {
      const url = resolveUrl(step.url, jobUrl);
      const scheme = refusedScheme(url);
      return scheme === undefined
        ? action(page.goto(url, { timeoutMs: step.timeoutMs, status: step.status }))
        : Effect.succeed({
            _tag: 'blocked',
            message: `Refused to open a ${scheme} URL; ${ONLY_WEB}.`,
          });
    }
    case 'reload':
      return action(page.reload({ timeoutMs: step.timeoutMs, status: step.status }));
    case 'click':
      // A link is checked before it is followed, rather than after the page has gone there.
      return page.linkUrl(step.target, { timeoutMs: step.timeoutMs }).pipe(
        Effect.map((href) => (href === undefined ? undefined : refusedScheme(href))),
        Effect.matchEffect({
          onFailure: (e) => Effect.succeed(blocked(e, lookedFor(step.target, noMatch))),
          onSuccess: (scheme) =>
            scheme === undefined
              ? page
                  .onScreen(step.target, 'act', { timeoutMs: step.timeoutMs })
                  .pipe(
                    Effect.andThen(stepShot(step.target)),
                    Effect.andThen(
                      action(
                        page.click(step.target, { timeoutMs: step.timeoutMs }),
                        lookedFor(step.target, noMatch),
                      ),
                    ),
                  )
              : Effect.succeed<StepOutcome>({
                  _tag: 'blocked',
                  message: `It links to a ${scheme} URL, so it was not clicked; ${ONLY_WEB}.`,
                }),
        }),
      );
    case 'hover':
      // Measured and shown after it, like a fill: the step is there for what the hover shows.
      return action(
        page.hover(step.target, { timeoutMs: step.timeoutMs }),
        lookedFor(step.target, noMatch),
      ).pipe(
        Effect.tap((outcome) =>
          outcome._tag === 'ok'
            ? page
                .onScreen(step.target, 'act', { timeoutMs: step.timeoutMs })
                .pipe(Effect.andThen(stepShot(step.target)))
            : Effect.void,
        ),
      );
    case 'fill':
      return action(
        page.fill(step.target, step.value, { timeoutMs: step.timeoutMs }),
        lookedFor(step.target, noMatch),
      ).pipe(
        Effect.tap((outcome) =>
          outcome._tag === 'ok'
            ? page
                .onScreen(step.target, 'act', { timeoutMs: step.timeoutMs })
                .pipe(Effect.andThen(stepShot(step.target)))
            : Effect.void,
        ),
      );
    case 'upload': {
      // Every file was checked before the run started; one that was not is never sent.
      const sources = step.files.map((file) => uploads(uploadFileOf(file).path));
      const unchecked = step.files.find((_, i) => sources[i] === undefined);
      if (unchecked !== undefined)
        return Effect.succeed<StepOutcome>({
          _tag: 'blocked',
          message: `The file ${uploadFileOf(unchecked).path} was not checked before the run, so it was not sent.`,
        });
      return action(
        page.upload(
          step.target,
          sources.map((source) => source!.absolute),
          { timeoutMs: step.timeoutMs },
        ),
        lookedFor(step.target, `No file input or file chooser within ${seconds(step.timeoutMs)}`),
      ).pipe(
        Effect.tap((outcome) => (outcome._tag === 'ok' ? stepShot(step.target) : Effect.void)),
      );
    }
    case 'press':
      return action(page.press(step.key));
    case 'expectText': {
      const frames = framesOf(step.frame);
      return page.hasText(step.text, { timeoutMs: step.timeoutMs }, frames).pipe(
        Effect.map((found): StepOutcome =>
          found
            ? ok
            : {
                _tag: 'failed',
                message: `The text did not appear within ${seconds(step.timeoutMs)}.`,
                missing: {
                  sought: { _tag: 'text', text: step.text },
                  frames,
                  inTarget: false,
                  short: `Not found within ${seconds(step.timeoutMs)}`,
                },
              },
        ),
        Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
        Effect.tap((outcome) => {
          if (outcome._tag !== 'ok') return Effect.void;
          const target = {
            text: step.text,
            ...(step.frame !== undefined ? { frame: step.frame } : {}),
          };
          return page
            .onScreen(target, 'check', { timeoutMs: step.timeoutMs })
            .pipe(Effect.andThen(stepShot(target)));
        }),
      );
    }
    case 'expectNoText': {
      const frames = step.target === undefined ? framesOf(step.frame) : [];
      return page
        .watchText(step.text, { frames, target: step.target }, ABSENCE_WATCH_MS, {
          timeoutMs: step.timeoutMs,
        })
        .pipe(
          Effect.map((watched): StepOutcome => {
            if (watched._tag === 'absent') return ok;
            // An absence is never told from a look that did not see everything.
            if (watched._tag === 'incomplete')
              return {
                _tag: 'blocked',
                message: `Not everything could be looked at (${watched.reason}), so it cannot be told that "${step.text}" is not there.`,
              };
            if (watched._tag === 'empty')
              return {
                _tag: 'blocked',
                message: `Nothing showed ${step.target !== undefined ? 'in that element' : frames.length > 0 ? 'in that frame' : 'on the page'} within ${seconds(step.timeoutMs)}, so there was nothing to look for "${step.text}" in.`,
              };
            const where =
              step.target !== undefined
                ? 'in that element'
                : frames.length > 0
                  ? 'in that frame'
                  : `on the page${describeFrames(watched.seen.frames).replace(/^ in/, ', in')}`;
            return {
              _tag: 'failed',
              message: `"${step.text}" is ${where} (${seenText(watched.seen)}).`,
            };
          }),
          Effect.catchTag('PageActionFailed', (e) =>
            Effect.succeed(
              blocked(e, step.target === undefined ? undefined : lookedFor(step.target, noMatch)),
            ),
          ),
          // What was looked at, showing that the text is not there.
          Effect.tap((outcome) => (outcome._tag === 'ok' ? stepShot(step.target) : Effect.void)),
        );
    }
    case 'waitFor': {
      const state = step.state ?? 'visible';
      return page.waitFor(step.target, state, { timeoutMs: step.timeoutMs }).pipe(
        // An element that is in the page but did not show: why, as the page has it.
        Effect.flatMap((reached) =>
          reached || state !== 'visible'
            ? Effect.succeed<Waited>({ reached, hidden: undefined })
            : page
                .hiddenWhy(step.target)
                .pipe(Effect.map((hidden): Waited => ({ reached, hidden }))),
        ),
        Effect.map(({ reached, hidden }): StepOutcome =>
          reached
            ? ok
            : {
                _tag: 'failed',
                message:
                  hidden === undefined
                    ? notReached(step.target, state, step.timeoutMs)
                    : `${notReached(step.target, state, step.timeoutMs).slice(0, -1)}; ${hidden.count === 1 ? 'one is' : `${hidden.count} are`} in the page, but ${hidden.why}.`,
                // Only an element that never showed up may be somewhere else.
                ...(state === 'visible' || state === 'attached'
                  ? {
                      missing: lookedFor(
                        step.target,
                        state === 'visible'
                          ? `Not visible within ${seconds(step.timeoutMs)}`
                          : `Not in the page within ${seconds(step.timeoutMs)}`,
                      ),
                    }
                  : {}),
              },
        ),
        Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
        // What the page shows once it got there; with the element when it is meant to be seen,
        // and how it shows on the screen when it is meant to be visible.
        Effect.tap((outcome) =>
          outcome._tag === 'ok'
            ? (state === 'visible'
                ? page.onScreen(step.target, 'check', { timeoutMs: step.timeoutMs })
                : Effect.void
              ).pipe(
                Effect.andThen(
                  stepShot(state === 'visible' || state === 'attached' ? step.target : undefined),
                ),
              )
            : Effect.void,
        ),
      );
    }
    case 'scroll':
      return action(
        page.scroll(scrollOf(step), { timeoutMs: step.timeoutMs }),
        step.target === undefined ? undefined : lookedFor(step.target, noMatch),
      ).pipe(
        // What is in view after scrolling, below the first screen or inside a frame.
        Effect.tap((outcome) => (outcome._tag === 'ok' ? stepShot(step.target) : Effect.void)),
      );
    case 'expectUrl':
      return page.urlIncludes(step.includes, { timeoutMs: step.timeoutMs }).pipe(
        Effect.flatMap((found) =>
          found
            ? Effect.succeed(ok)
            : page.url.pipe(
                Effect.map((url): StepOutcome => ({
                  _tag: 'failed',
                  message: `The URL was ${url}, which does not contain "${step.includes}".`,
                })),
              ),
        ),
        Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
      );
    case 'expectLink': {
      const match = step.match ?? 'contains';
      const missing = lookedFor(step.target, noMatch);
      return Effect.all([page.linkUrl(step.target, { timeoutMs: step.timeoutMs }), page.url]).pipe(
        Effect.map(([href, pageUrl]): StepOutcome => {
          const what = describeTarget(step.target);
          if (href === undefined)
            return {
              _tag: 'failed',
              message: `The element matching ${what} is not a link: neither it nor an element around it has an address.`,
            };
          if (linkMatches(href, step.href, match, pageUrl)) return ok;
          return {
            _tag: 'failed',
            message:
              match === 'exact'
                ? `The link goes to ${href}, not ${step.href}.`
                : `The link goes to ${href}, which does not contain "${step.href}".`,
          };
        }),
        // A link that is not there fails the expectation, as an element waitFor never sees does.
        Effect.catchTag('PageActionFailed', (e) =>
          Effect.succeed<StepOutcome>(
            e.notFound === true ? { _tag: 'failed', message: e.message, missing } : blocked(e),
          ),
        ),
        Effect.tap((outcome) =>
          outcome._tag === 'ok'
            ? page
                .onScreen(step.target, 'check', { timeoutMs: step.timeoutMs })
                .pipe(Effect.andThen(stepShot(step.target)))
            : Effect.void,
        ),
      );
    }
    case 'screenshot':
      return capture(step.name).pipe(
        Effect.as(ok),
        Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
      );
  }
};

/** The element a step acts on, if it has one. */
const targetOf = (step: Step): Target | undefined =>
  step.action === 'click' ||
  step.action === 'hover' ||
  step.action === 'fill' ||
  step.action === 'upload' ||
  step.action === 'waitFor' ||
  step.action === 'scroll' ||
  step.action === 'expectLink' ||
  step.action === 'expectNoText'
    ? step.target
    : undefined;

/** `01-03`: the ID of the 3rd screenshot of the 1st case, as agents name screenshots. */
export const shotId = (caseNumber: number, shot: number): string =>
  `${pad(caseNumber)}-${pad(shot)}`;

/**
 * Runs one case's steps in order and maps the outcome to a status: `passed` when every step ran
 * and every expectation held, `failed` at the first expectation that did not hold, `blocked`
 * at the first step that could not run. A case that does not pass also gets a screenshot of
 * the page as it was. Records when it and each step ran (`now`), every screenshot with the page
 * state saved next to it, and a few facts about the page at the end.
 */
export const runCase = (
  page: BrowserPage,
  spec: CaseSpec,
  options: {
    readonly jobUrl: string;
    /** 1-based position of the case in its job; it names the case's evidence folder. */
    readonly caseNumber: number;
    /**
     * Maps a screenshot's file name in the evidence folder (see {@link evidenceFileName}) to where
     * it is stored.
     */
    readonly evidenceFile: (fileName: string) => EvidenceFile;
    /** Milliseconds since the session's video started. */
    readonly now: Effect.Effect<number>;
    /** Saves the page state of a screenshot (`ShotPage`) as JSON at an evidence file name. */
    readonly savePage: (fileName: string, page: ShotPage) => Effect.Effect<void, unknown>;
    /**
     * The checked file behind an upload path as the job gives it; undefined for one that was not
     * checked, which is never sent.
     */
    readonly uploads?: ((path: string) => UploadSource | undefined) | undefined;
    /**
     * For a case that continues: the ID of the case before it, whose page it starts on. The
     * ledger records it.
     */
    readonly continuedFrom?: string | undefined;
    /**
     * Told as each step starts: its number, as the ledger numbers steps (0 is the opening
     * navigation), and its action. For showing where a running job is; it must not fail or block.
     */
    readonly onStep?: ((step: number, kind: Step['action']) => Effect.Effect<void>) | undefined;
  },
): Effect.Effect<CaseEntry> =>
  Effect.gen(function* () {
    const evidence: Array<string> = [];
    const evidenceNames: Record<string, string> = {};
    const shots: Array<Shot> = [];
    const timings: Array<StepTiming> = [];
    let count = 0;
    const steps = withStartPage(spec, options.jobUrl);
    // The implicit first goto is not one of the caller's steps, so it is reported as step 0.
    const offset = steps.length - spec.steps.length;
    /** The step running now, numbered as the ledger numbers them. */
    let current = -offset;

    /** Saves a screenshot with its page state, and records it. */
    const capture = (
      name: string,
      kind: ShotKind,
      shot: { readonly fullPage: boolean; readonly target?: Target | undefined },
    ) =>
      Effect.gen(function* () {
        const number = ++count;
        const fileName = evidenceFileName(options.caseNumber, number, name);
        const file = options.evidenceFile(fileName);
        const askedAt = yield* options.now;
        const captured = yield* page.screenshot(file.path, shot);
        const atMs = Math.round(yield* options.now);
        evidence.push(file.relative);
        evidenceNames[file.relative] = name;
        const pageFile = fileName.replace(/\.png$/, '.json');
        const saved = yield* options
          .savePage(pageFile, {
            version: 1,
            url: captured.url,
            width: captured.width,
            height: captured.height,
            scale: captured.scale,
            candidates: captured.candidates,
            ...(captured.truncated !== undefined ? { truncated: captured.truncated } : {}),
            ...(captured.frames !== undefined && captured.frames.length > 0
              ? { frames: captured.frames }
              : {}),
            ...(captured.framesFound !== undefined ? { framesFound: captured.framesFound } : {}),
            ...(captured.framesUnread !== undefined ? { framesUnread: captured.framesUnread } : {}),
            ...(captured.nodes !== undefined && captured.nodes.length > 0
              ? { nodes: captured.nodes }
              : {}),
            ...(captured.visual !== undefined ? { visual: captured.visual } : {}),
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        shots.push({
          id: shotId(options.caseNumber, number),
          path: file.relative,
          name,
          kind,
          step: current,
          fullPage: shot.fullPage,
          width: captured.width,
          height: captured.height,
          ...(captured.target !== undefined ? { target: captured.target } : {}),
          ...(captured.target !== undefined && captured.targetContent !== undefined
            ? { targetContent: captured.targetContent }
            : {}),
          ...(captured.targetProblem !== undefined
            ? { targetProblem: captured.targetProblem }
            : {}),
          ...(saved ? { page: options.evidenceFile(pageFile).relative } : {}),
          atMs,
          ...(captured.target !== undefined && captured.targetAfterMs !== undefined
            ? { targetAtMs: Math.round(askedAt + captured.targetAfterMs) }
            : {}),
          ...(captured.visual !== undefined ? { visual: captured.visual } : {}),
        });
      });

    const base = {
      id: spec.id,
      title: spec.title,
      ...(options.continuedFrom !== undefined ? { continuedFrom: options.continuedFrom } : {}),
    };
    const done = (entry: Omit<CaseEntry, 'evidence' | 'evidenceNames'>): CaseEntry => ({
      ...entry,
      evidence,
      ...(evidence.length > 0 ? { evidenceNames } : {}),
    });

    /**
     * Set once the case's browser went somewhere it must not be captured, such as a `file:` page
     * or a `data:` frame. The adapter watches every navigation; the page's URL is checked too.
     */
    const offWeb = Effect.gen(function* () {
      const refused = yield* page.refused;
      if (refused !== undefined) return refused;
      const scheme = refusedScheme(yield* page.url);
      return scheme === undefined ? undefined : ({ scheme, where: 'page' } satisfies Refusal);
    });

    const stepShot: StepShot = (target) =>
      Effect.gen(function* () {
        // Nothing is captured from a page off the web; the step's own check reports it.
        if ((yield* offWeb) !== undefined) return;
        const step = steps[current - 1 + offset];
        yield* capture(`step${current}-${step?.action ?? 'step'}`, 'step', {
          fullPage: false,
          target,
        });
      }).pipe(Effect.ignore);

    /**
     * Ends the case at step `index` with `outcome`, or blocked if it went off the web. `hints`
     * say where else what the step did not find is (see `withHint`).
     */
    const end = (
      index: number,
      outcome: Exclude<StepOutcome, { _tag: 'ok' }> | undefined,
      hints: ReadonlyArray<string> = [],
    ) =>
      Effect.gen(function* () {
        const heads = reasonHeads(steps, index);
        const refused = yield* offWeb;
        if (refused !== undefined)
          return done({
            ...base,
            status: 'blocked',
            reason: headed(
              heads,
              `${wentOff[refused.where]} a ${refused.scheme} URL; ` +
                `${ONLY_WEB}, so nothing from it was saved.`,
            ),
            step: index + 1 - offset,
          });
        if (outcome === undefined) return undefined;
        // A screenshot of how the page was when the case stopped, with the step's element.
        current = index + 1 - offset;
        yield* capture(`step${index + 1 - offset}-${outcome._tag}`, 'failure', {
          fullPage: true,
          target: targetOf(steps[index]!),
        }).pipe(Effect.ignore);
        return done({
          ...base,
          status: outcome._tag,
          reason:
            hints.length > 0 && outcome.missing !== undefined
              ? withHint(heads, outcome.message, outcome.missing.short, hints)
              : headed(heads, outcome.message),
          step: index + 1 - offset,
        });
      });

    /**
     * Page loads are waited for and judged before step `next` runs, and before the case is
     * judged (`next` past the last step); one that went wrong ends the case at its step.
     */
    const settle = (next: number) =>
      page
        .settle(next, loadTimeoutOf(steps[next]))
        .pipe(
          Effect.flatMap((problem) =>
            problem === undefined
              ? Effect.succeed(undefined)
              : end(problem.step, loadOutcome(problem, steps[problem.step]!)),
          ),
        );

    /** What the step running now did to the page, once it acted (see `StepAction`). */
    let acted: StepAction | undefined;
    /** Records an action as it happened, on the video's clock. */
    const traced = (kind: ActionKind, act: Effect.Effect<ActionTrace, PageActionFailed>) =>
      Effect.gen(function* () {
        const askedAt = yield* options.now;
        const trace = yield* act;
        acted = {
          kind,
          ...(trace.afterMs !== undefined ? { atMs: Math.round(askedAt + trace.afterMs) } : {}),
          ...(trace.point !== undefined ? { point: trace.point } : {}),
          ...(trace.target !== undefined ? { target: trace.target } : {}),
          ...(trace.target !== undefined && trace.scale !== undefined
            ? { scale: trace.scale }
            : {}),
          ...(trace.viewport !== undefined ? { viewport: trace.viewport } : {}),
        };
        return trace;
      });
    /** How the element of the step running now showed on the screen, once measured. */
    let measured: OnScreen | undefined;
    /** The page the steps act on, recording what each action did. */
    const acting: BrowserPage = {
      ...page,
      onScreen: (target, use, wait) =>
        page.onScreen(target, use, wait).pipe(
          Effect.tap((seen) =>
            Effect.sync(() => {
              measured = seen;
            }),
          ),
        ),
      goto: (url, wait) => traced('goto', page.goto(url, wait)),
      reload: (wait) => traced('reload', page.reload(wait)),
      click: (target, wait) => traced('click', page.click(target, wait)),
      hover: (target, wait) => traced('hover', page.hover(target, wait)),
      fill: (target, value, wait) => traced('fill', page.fill(target, value, wait)),
      upload: (target, files, wait) => traced('upload', page.upload(target, files, wait)),
      press: (key) => traced('press', page.press(key)),
      scroll: (to, wait) => traced('scroll', page.scroll(to, wait)),
    };

    const startMs = Math.round(yield* options.now);
    const uploads = options.uploads ?? (() => undefined);
    /** Records when step `index` ran, from `from` until now, and the files an upload sent. */
    const timed = (index: number, from: number) =>
      options.now.pipe(
        Effect.map((to) => {
          const step = steps[index];
          const files =
            step?.action === 'upload'
              ? step.files.flatMap((file) => {
                  const { path } = uploadFileOf(file);
                  const source = uploads(path);
                  return source === undefined ? [] : [{ name: baseName(path), size: source.size }];
                })
              : [];
          timings.push({
            index: index + 1 - offset,
            startMs: from,
            endMs: Math.round(to),
            ...(files.length > 0 ? { files } : {}),
            ...(acted !== undefined ? { action: acted } : {}),
            ...(measured !== undefined ? { onScreen: measured } : {}),
          });
        }),
      );

    const judged = yield* Effect.gen(function* () {
      for (const [index, step] of steps.entries()) {
        const settled = yield* settle(index);
        if (settled !== undefined) return settled;
        current = index + 1 - offset;
        if (options.onStep !== undefined) yield* options.onStep(current, step.action);
        acted = undefined;
        measured = undefined;
        const from = Math.round(yield* options.now);
        // A page can also navigate on its own, later; so the check runs again right before a capture.
        if (step.action === 'screenshot') {
          const before = yield* end(index, undefined);
          if (before !== undefined) {
            yield* timed(index, from);
            return before;
          }
        }
        const outcome = yield* runStep(
          acting,
          step,
          options.jobUrl,
          (name) => capture(name, 'named', { fullPage: true }),
          stepShot,
          uploads,
        );
        yield* timed(index, from);
        if (outcome._tag === 'ok') {
          const after = yield* end(index, undefined);
          if (after !== undefined) return after;
          continue;
        }
        // Only now, once the step's own wait is over, so a case that passes pays nothing for it.
        const { missing } = outcome;
        const found =
          missing === undefined || (yield* offWeb) !== undefined
            ? undefined
            : yield* page.findElsewhere(missing.sought, missing.frames);
        const hints =
          found === undefined || missing === undefined
            ? []
            : [
                ...new Set(
                  [2, 1].flatMap(
                    (named) => frameHint(found, missing.frames, missing.inTarget, named) ?? [],
                  ),
                ),
              ];
        return (yield* end(index, outcome, hints))!;
      }
      return (yield* settle(steps.length)) ?? done({ ...base, status: 'passed' });
    });

    // Facts come only from a page on the web, like screenshots.
    const decided = judged.step === undefined ? undefined : steps[judged.step - 1 + offset];
    const facts =
      (yield* offWeb) === undefined
        ? yield* page.facts({
            target: decided === undefined ? undefined : targetOf(decided),
            text: judged.status !== 'passed',
          })
        : undefined;
    const endMs = Math.round(yield* options.now);
    return {
      ...judged,
      startMs,
      endMs,
      steps: timings,
      ...(shots.length > 0 ? { shots } : {}),
      ...(facts !== undefined ? { facts } : {}),
    };
  });
