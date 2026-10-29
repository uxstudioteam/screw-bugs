import { DateTime, Duration, Option } from 'effect';
import { withStartPage } from '../core/index.js';
import {
  type CaseEntry,
  type CaseSpec,
  type CaseStatus,
  casesOf,
  type ReportBundle,
  type Step,
  type Target,
} from '../schema/index.js';

/* What both reports show, worked out once. Plain data: escaping is each format's job. */

export const statuses: ReadonlyArray<CaseStatus> = ['passed', 'failed', 'blocked', 'not_verified'];

export const statusLabel: Record<CaseStatus, string> = {
  passed: 'Passed',
  failed: 'Failed',
  blocked: 'Blocked',
  not_verified: 'Not verified',
};

export const countsOf = (cases: ReadonlyArray<CaseEntry>): Record<CaseStatus, number> => {
  const counts = { passed: 0, failed: 0, blocked: 0, not_verified: 0 };
  for (const c of cases) counts[c.status]++;
  return counts;
};

/** A piece of a step's description: plain words, a quoted value, or code (URLs, keys, CSS). */
export type TextPart =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'value'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string };

const t = (text: string): TextPart => ({ kind: 'text', text });
const v = (text: string): TextPart => ({ kind: 'value', text });
const c = (text: string): TextPart => ({ kind: 'code', text });

const targetParts = (target: Target): ReadonlyArray<TextPart> => {
  if (target.role !== undefined)
    return target.name === undefined
      ? [t(`the ${target.role}`)]
      : [t(`${target.role} `), v(target.name)];
  if (target.text !== undefined) return [t('text '), v(target.text)];
  if (target.label !== undefined) return [t('the field labelled '), v(target.label)];
  return [t('the element matching '), c(target.css ?? '')];
};

/** A step as a sentence, such as Click button “Sign up”. */
export const stepParts = (step: Step): ReadonlyArray<TextPart> => {
  switch (step.action) {
    case 'goto':
      return [t('Go to '), c(step.url)];
    case 'click':
      return [t('Click '), ...targetParts(step.target)];
    case 'fill':
      return step.value === ''
        ? [t('Clear '), ...targetParts(step.target)]
        : [t('Fill '), ...targetParts(step.target), t(' with '), v(step.value)];
    case 'press':
      return [t('Press '), c(step.key)];
    case 'expectText':
      return [t('Expect the text '), v(step.text), t(' to appear')];
    case 'expectUrl':
      return [t('Expect the URL to contain '), c(step.includes)];
    case 'screenshot':
      return [t('Take a screenshot '), v(step.name)];
  }
};

export const stepText = (step: Step): string =>
  stepParts(step)
    .map((p) => p.text)
    .join('');

/** Whether a step ran, decided the case, or never ran. `unknown` when the ledger cannot say. */
export type StepState = 'done' | 'decided' | 'not-run' | 'unknown';

export interface StepView {
  /** As the ledger counts steps: 1-based, and 0 for the opening navigation the engine adds. */
  readonly index: number;
  readonly step: Step;
  readonly implicit: boolean;
  readonly state: StepState;
}

export interface CaseView {
  readonly entry: CaseEntry;
  /** Undefined when the ledger has a case the job does not (a damaged or edited run folder). */
  readonly spec: CaseSpec | undefined;
  readonly steps: ReadonlyArray<StepView>;
  /** The screenshot taken when a failed or blocked case stopped. */
  readonly failureShot: string | undefined;
  readonly otherShots: ReadonlyArray<string>;
}

const stateOf = (entry: CaseEntry, index: number): StepState => {
  switch (entry.status) {
    case 'passed':
      return 'done';
    case 'not_verified':
      return 'not-run';
    default:
      if (entry.step === undefined) return 'unknown';
      return index < entry.step ? 'done' : index === entry.step ? 'decided' : 'not-run';
  }
};

/**
 * `evidence/01/04-step3-failed.png`; in older runs `evidence/<case>/step3-failed.png` or
 * `evidence/<case>-step3-failed.png`. The last such file is the one taken when the case stopped.
 */
const isFailureShot = (entry: CaseEntry, path: string): boolean =>
  (entry.status === 'failed' || entry.status === 'blocked') &&
  entry.step !== undefined &&
  [`/step${entry.step}-${entry.status}.png`, `-step${entry.step}-${entry.status}.png`].some(
    (ending) => path.endsWith(ending),
  );

export const caseViews = (bundle: ReportBundle): ReadonlyArray<CaseView> => {
  const specs = new Map(casesOf(bundle.spec).map((spec) => [spec.id, spec]));
  return bundle.ledger.cases.map((entry) => {
    const spec = specs.get(entry.id);
    const steps = spec ? withStartPage(spec.steps, bundle.spec.url) : [];
    const offset = spec ? steps.length - spec.steps.length : 0;
    const failureShot = entry.evidence.findLast((path) => isFailureShot(entry, path));
    return {
      entry,
      spec,
      steps: steps.map((step, i) => ({
        index: i + 1 - offset,
        step,
        implicit: i < offset,
        state: stateOf(entry, i + 1 - offset),
      })),
      failureShot,
      otherShots: entry.evidence.filter((path) => path !== failureShot),
    };
  });
};

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** A timestamp from the ledger, parsed; the clock is never read here. */
const parse = (iso: string): Option.Option<DateTime.Utc> =>
  DateTime.make(iso).pipe(Option.map(DateTime.toUtc));

/** `29 Oct 2026, 10:48:57 UTC`: the same for every reader, wherever the report is opened. */
export const formatTime = (iso: string): string =>
  Option.match(parse(iso), {
    onNone: () => iso,
    onSome: (time) => {
      const { day, month, year, hour, minute, second } = DateTime.toPartsUtc(time);
      return `${day} ${months[month - 1]} ${year}, ${pad(hour)}:${pad(minute)}:${pad(second)} UTC`;
    },
  });

/** `850 ms`, `4.2 s`, `3 min 05 s`; undefined while the run has not finished. */
export const durationOf = (
  startedAt: string,
  finishedAt: string | undefined,
): string | undefined => {
  if (finishedAt === undefined) return undefined;
  const [start, end] = [parse(startedAt), parse(finishedAt)];
  if (Option.isNone(start) || Option.isNone(end)) return undefined;
  const ms = Duration.toMillis(DateTime.distance(start.value, end.value));
  if (ms < 0) return undefined;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${pad(seconds % 60)} s`;
};
