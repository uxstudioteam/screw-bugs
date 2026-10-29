import { Effect } from 'effect';
import type { CaseEntry, CaseSpec, Step, Target } from '../schema/index.js';
import type { PageActionFailed } from './errors.js';
import type { BrowserPage, Navigation } from './services.js';

/** Where a screenshot goes: `path` is absolute, `relative` is what the ledger records. */
export interface EvidenceFile {
  readonly path: string;
  readonly relative: string;
}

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
 * The first step of every case is a navigation, so each case starts from a known page: a case
 * that does not begin with goto starts at the job URL.
 */
export const withStartPage = (steps: ReadonlyArray<Step>, jobUrl: string): ReadonlyArray<Step> =>
  steps[0]?.action === 'goto' ? steps : [{ action: 'goto', url: jobUrl }, ...steps];

const blocked = (error: PageActionFailed): StepOutcome => ({
  _tag: 'blocked',
  message: error.message,
});

const runStep = (
  page: BrowserPage,
  step: Step,
  jobUrl: string,
  screenshot: (name: string) => EvidenceFile,
  evidence: Array<string>,
): Effect.Effect<StepOutcome> => {
  /** An action that may load a new document: an HTTP error status there fails the case. */
  const action = (effect: Effect.Effect<Navigation, PageActionFailed>, subject: string) =>
    effect.pipe(
      Effect.map(({ status }): StepOutcome =>
        status !== undefined && status >= 400
          ? { _tag: 'failed', message: `${subject} returned HTTP ${status}.` }
          : ok,
      ),
      Effect.catchTag('PageActionFailed', (e) => Effect.succeed(blocked(e))),
    );
  switch (step.action) {
    case 'goto':
      return action(page.goto(resolveUrl(step.url, jobUrl)), 'The page');
    case 'click':
      return action(page.click(step.target), 'The page it opened');
    case 'fill':
      return action(page.fill(step.target, step.value), 'The page it opened');
    case 'press':
      return action(page.press(step.key), 'The page it opened');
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
        Effect.tap(() => Effect.sync(() => evidence.push(file.relative))),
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
    /** Maps a screenshot file name (`<case>-<name>.png`) to where it is stored. */
    readonly evidenceFile: (fileName: string) => EvidenceFile;
  },
): Effect.Effect<CaseEntry> =>
  Effect.gen(function* () {
    const evidence: Array<string> = [];
    const used = new Set<string>();
    const screenshot = (name: string): EvidenceFile => {
      let fileName = `${spec.id}-${name}.png`;
      for (let n = 2; used.has(fileName); n++) fileName = `${spec.id}-${name}-${n}.png`;
      used.add(fileName);
      return options.evidenceFile(fileName);
    };
    const base = { id: spec.id, title: spec.title };
    const steps = withStartPage(spec.steps, options.jobUrl);
    // The implicit first goto is not one of the caller's steps, so it is reported as step 0.
    const offset = steps.length - spec.steps.length;

    for (const [index, step] of steps.entries()) {
      const outcome = yield* runStep(page, step, options.jobUrl, screenshot, evidence);
      if (outcome._tag === 'ok') continue;
      const failure = screenshot(`step${index + 1 - offset}-${outcome._tag}`);
      yield* page.screenshot(failure.path).pipe(
        Effect.tap(() => Effect.sync(() => evidence.push(failure.relative))),
        Effect.ignore,
      );
      return {
        ...base,
        status: outcome._tag,
        reason: `Step ${index + 1 - offset} (${describeStep(step)}): ${outcome.message}`,
        step: index + 1 - offset,
        evidence,
      };
    }
    return { ...base, status: 'passed', evidence };
  });
