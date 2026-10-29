import { Effect } from 'effect';
import {
  type CaseEntry,
  type CaseSpec,
  isWebUrl,
  schemeOf,
  type Step,
  type Target,
} from '../schema/index.js';
import type { PageActionFailed } from './errors.js';
import type { BrowserPage, LoadProblem, Refusal } from './services.js';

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

/** What a step decided. `ok` continues the case; anything else ends it with that status. */
type StepOutcome =
  | { readonly _tag: 'ok' }
  | { readonly _tag: 'failed'; readonly message: string }
  | { readonly _tag: 'blocked'; readonly message: string };

const ok: StepOutcome = { _tag: 'ok' };

export const describeTarget = (target: Target): string => {
  if (target.role !== undefined)
    return target.name === undefined ? target.role : `${target.role} "${target.name}"`;
  if (target.text !== undefined) return `text "${target.text}"`;
  if (target.label !== undefined) return `label "${target.label}"`;
  return `css "${target.css ?? ''}"`;
};

export const describeStep = (step: Step): string => {
  switch (step.action) {
    case 'goto':
      return `goto ${step.url}`;
    case 'click':
      return `click ${describeTarget(step.target)}`;
    case 'fill':
      return `fill ${describeTarget(step.target)}`;
    case 'press':
      return `press ${step.key}`;
    case 'expectText':
      return `expectText "${step.text}"`;
    case 'expectUrl':
      return `expectUrl "${step.includes}"`;
    case 'screenshot':
      return `screenshot ${step.name}`;
  }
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
 * that does not begin with goto starts at the job URL.
 */
export const withStartPage = (steps: ReadonlyArray<Step>, jobUrl: string): ReadonlyArray<Step> =>
  steps[0]?.action === 'goto' ? steps : [{ action: 'goto', url: jobUrl }, ...steps];

const blocked = (error: PageActionFailed): StepOutcome => ({
  _tag: 'blocked',
  message: error.message,
});

/**
 * What a page load that went wrong means for the step during which it started: an HTTP error
 * fails it; a load that failed or did not finish blocks it. Every page load is counted against
 * the step that was running when it started (`BrowserPage.settle`). An action (goto, click, fill,
 * press) is taken to have caused it; during an expectation or a screenshot, which cause nothing,
 * the page did it on its own, so the reason says only when it started.
 */
const loadOutcome = (problem: LoadProblem, step: Step): Exclude<StepOutcome, { _tag: 'ok' }> => {
  const tab = problem.inNewTab ? ' in a new tab or window' : '';
  const subject =
    step.action === 'goto' && !problem.inNewTab
      ? 'The page'
      : ['goto', 'click', 'fill', 'press'].includes(step.action)
        ? `The page it opened${tab}`
        : `A page load${tab} that started during this step`;
  switch (problem._tag) {
    case 'HttpError':
      return { _tag: 'failed', message: `${subject} returned HTTP ${problem.status}.` };
    case 'LoadFailed':
      return { _tag: 'blocked', message: `${subject} could not be loaded: ${problem.error}.` };
    case 'Unfinished':
      return {
        _tag: 'blocked',
        message: `${subject} did not finish loading within ${problem.timeoutMs / 1000} s.`,
      };
  }
};

const runStep = (
  page: BrowserPage,
  step: Step,
  jobUrl: string,
  screenshot: (name: string) => EvidenceFile,
  saved: (file: EvidenceFile) => void,
): Effect.Effect<StepOutcome> => {
  /** An action is blocked when it cannot be performed; what it loads is judged later. */
  const action = (effect: Effect.Effect<void, PageActionFailed>) =>
    effect.pipe(
      Effect.as(ok),
      Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
    );
  switch (step.action) {
    case 'goto': {
      const url = resolveUrl(step.url, jobUrl);
      const scheme = refusedScheme(url);
      return scheme === undefined
        ? action(page.goto(url))
        : Effect.succeed({
            _tag: 'blocked',
            message: `Refused to open a ${scheme} URL; ${ONLY_WEB}.`,
          });
    }
    case 'click':
      // A link is checked before it is followed, rather than after the page has gone there.
      return page.linkUrl(step.target).pipe(
        Effect.map((href) => (href === undefined ? undefined : refusedScheme(href))),
        Effect.matchEffect({
          onFailure: (e) => Effect.succeed(blocked(e)),
          onSuccess: (scheme) =>
            scheme === undefined
              ? action(page.click(step.target))
              : Effect.succeed<StepOutcome>({
                  _tag: 'blocked',
                  message: `It links to a ${scheme} URL, so it was not clicked; ${ONLY_WEB}.`,
                }),
        }),
      );
    case 'fill':
      return action(page.fill(step.target, step.value));
    case 'press':
      return action(page.press(step.key));
    case 'expectText':
      return page.hasText(step.text).pipe(
        Effect.map((found): StepOutcome =>
          found ? ok : { _tag: 'failed', message: `The text "${step.text}" did not appear.` },
        ),
        Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
      );
    case 'expectUrl':
      return page.urlIncludes(step.includes).pipe(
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
    case 'screenshot': {
      const file = screenshot(step.name);
      return page.screenshot(file.path).pipe(
        Effect.tap(() => Effect.sync(() => saved(file))),
        Effect.as(ok),
        Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
      );
    }
  }
};

/**
 * Runs one case's steps in order and maps the outcome to a status: `passed` when every step ran
 * and every expectation held, `failed` at the first expectation that did not hold, `blocked`
 * at the first step that could not run. A case that does not pass also gets a screenshot of
 * the page as it was.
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
  },
): Effect.Effect<CaseEntry> =>
  Effect.gen(function* () {
    const evidence: Array<string> = [];
    const evidenceNames: Record<string, string> = {};
    let shots = 0;
    const names = new Map<EvidenceFile, string>();
    const screenshot = (name: string): EvidenceFile => {
      const file = options.evidenceFile(evidenceFileName(options.caseNumber, ++shots, name));
      names.set(file, name);
      return file;
    };
    const saved = (file: EvidenceFile) => {
      evidence.push(file.relative);
      evidenceNames[file.relative] = names.get(file) ?? file.relative;
    };
    const base = { id: spec.id, title: spec.title };
    const done = (entry: Omit<CaseEntry, 'evidence' | 'evidenceNames'>): CaseEntry => ({
      ...entry,
      evidence,
      ...(evidence.length > 0 ? { evidenceNames } : {}),
    });
    const steps = withStartPage(spec.steps, options.jobUrl);
    // The implicit first goto is not one of the caller's steps, so it is reported as step 0.
    const offset = steps.length - spec.steps.length;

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

    /** Ends the case at step `index` with `outcome`, or blocked if it went off the web. */
    const end = (index: number, outcome: Exclude<StepOutcome, { _tag: 'ok' }> | undefined) =>
      Effect.gen(function* () {
        const label = `Step ${index + 1 - offset} (${describeStep(steps[index]!)})`;
        const refused = yield* offWeb;
        if (refused !== undefined)
          return done({
            ...base,
            status: 'blocked',
            reason:
              `${label}: ${wentOff[refused.where]} a ${refused.scheme} URL; ` +
              `${ONLY_WEB}, so nothing from it was saved.`,
            step: index + 1 - offset,
          });
        if (outcome === undefined) return undefined;
        // A screenshot of how the page was when the case stopped.
        const failure = screenshot(`step${index + 1 - offset}-${outcome._tag}`);
        yield* page.screenshot(failure.path).pipe(
          Effect.tap(() => Effect.sync(() => saved(failure))),
          Effect.ignore,
        );
        return done({
          ...base,
          status: outcome._tag,
          reason: `${label}: ${outcome.message}`,
          step: index + 1 - offset,
        });
      });

    /**
     * Page loads are waited for and judged before step `next` runs, and before the case is
     * judged (`next` past the last step); one that went wrong ends the case at its step.
     */
    const settle = (next: number) =>
      page
        .settle(next)
        .pipe(
          Effect.flatMap((problem) =>
            problem === undefined
              ? Effect.succeed(undefined)
              : end(problem.step, loadOutcome(problem, steps[problem.step]!)),
          ),
        );

    for (const [index, step] of steps.entries()) {
      const settled = yield* settle(index);
      if (settled !== undefined) return settled;
      // A page can also navigate on its own, later; so the check runs again right before a capture.
      if (step.action === 'screenshot') {
        const before = yield* end(index, undefined);
        if (before !== undefined) return before;
      }
      const outcome = yield* runStep(page, step, options.jobUrl, screenshot, saved);
      if (outcome._tag === 'ok') {
        const after = yield* end(index, undefined);
        if (after !== undefined) return after;
        continue;
      }
      return (yield* end(index, outcome))!;
    }
    return (yield* settle(steps.length)) ?? done({ ...base, status: 'passed' });
  });
