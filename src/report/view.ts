import { DateTime, Duration, Option } from 'effect';
import { withStartPage } from '../core/index.js';
import {
  type Box,
  type CaseEntry,
  type CaseFindings,
  type CaseSpec,
  type CaseStatus,
  casesOf,
  type PlacedMark,
  type ReportBundle,
  type Session,
  type Severity,
  type Shot,
  type Step,
  type StepTiming,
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
  /** When it ran, in ms into the session's video; missing in older runs. */
  readonly timing: StepTiming | undefined;
}

/** A screenshot as the report shows it. */
export interface ShotView {
  readonly path: string;
  /** What the ledger knows about it; undefined in runs from before screenshots had records. */
  readonly shot: Shot | undefined;
  /** The agent's highlights on it, placed by code, numbered in this order. */
  readonly marks: ReadonlyArray<PlacedMark>;
}

/** The session video a case can be watched in, or why there is none. */
export interface VideoView {
  readonly session: Session;
  /** Relative path, when the video file was saved. */
  readonly path: string | undefined;
  readonly problem: string | undefined;
}

export interface CaseView {
  readonly entry: CaseEntry;
  /** Undefined when the ledger has a case the job does not (a damaged or edited run folder). */
  readonly spec: CaseSpec | undefined;
  readonly steps: ReadonlyArray<StepView>;
  /** The screenshot taken when a failed or blocked case stopped. */
  readonly failureShot: ShotView | undefined;
  readonly otherShots: ReadonlyArray<ShotView>;
  /** The agent's write-up of this case, if it gave one. */
  readonly findings: CaseFindings | undefined;
  readonly video: VideoView | undefined;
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

/** The video of `entry`'s session, if the run had sessions. */
export const videoOf = (bundle: ReportBundle, entry: CaseEntry): VideoView | undefined => {
  const session = bundle.ledger.sessions?.find((s) => s.number === (entry.session ?? 1));
  if (session === undefined) return undefined;
  return {
    session,
    path: session.video,
    problem:
      session.videoProblem ??
      (session.video === undefined
        ? session.endedAt === undefined
          ? 'The session did not end, so its video was not checked.'
          : 'The video file was not saved.'
        : undefined),
  };
};

export const caseViews = (bundle: ReportBundle): ReadonlyArray<CaseView> => {
  const specs = new Map(casesOf(bundle.spec).map((spec) => [spec.id, spec]));
  const written = new Map((bundle.findings?.cases ?? []).map((c) => [c.id, c]));
  return bundle.ledger.cases.map((entry) => {
    const spec = specs.get(entry.id);
    const steps = spec ? withStartPage(spec.steps, bundle.spec.url) : [];
    const offset = spec ? steps.length - spec.steps.length : 0;
    const records = new Map((entry.shots ?? []).map((shot) => [shot.path, shot]));
    const timings = new Map((entry.steps ?? []).map((timing) => [timing.index, timing]));
    const shots = entry.evidence.map((path): ShotView => {
      const shot = records.get(path);
      return { path, shot, marks: (shot && bundle.marks?.[shot.id]) ?? [] };
    });
    const failurePath = entry.evidence.findLast(
      (path) => records.get(path)?.kind === 'failure' || isFailureShot(entry, path),
    );
    return {
      entry,
      spec,
      steps: steps.map((step, i) => ({
        index: i + 1 - offset,
        step,
        implicit: i < offset,
        state: stateOf(entry, i + 1 - offset),
        timing: timings.get(i + 1 - offset),
      })),
      failureShot: shots.find((s) => s.path === failurePath),
      otherShots: shots.filter((s) => s.path !== failurePath),
      findings: written.get(entry.id),
      video: videoOf(bundle, entry),
    };
  });
};

const severityRank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** The agent's fixes, most severe first; the agent's own order within a severity. */
export const fixesOf = (bundle: ReportBundle) =>
  (bundle.findings?.fixes ?? []).toSorted(
    (a, b) => severityRank[a.severity] - severityRank[b.severity],
  );

export const severityLabel: Record<Severity, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

/**
 * `0:07.3`, `1:05.0`, `1:02:03.4`: a timecode as people read it, from ms, to the nearest tenth of
 * a second (so 59.96 s is `1:00.0`).
 */
export const formatTimecode = (ms: number): string => {
  const tenths = Math.max(0, Math.round(ms / 100));
  const total = Math.floor(tenths / 10);
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  const seconds = `${pad(s)}.${tenths % 10}`;
  return h > 0 ? `${h}:${pad(m)}:${seconds}` : `${m}:${seconds}`;
};

/** A time to seek to, for a media fragment (`#t=6.25`) and the page's script: seconds, to the ms. */
export const fragmentSeconds = (ms: number): string => String(Math.max(0, Math.round(ms)) / 1000);

/**
 * The part of a `width` × `height` screenshot a thumbnail shows, zoomed in on `boxes`: all of them
 * with room around, at least a `1 / maxZoom` share of the image's width, in the image's shape (no
 * taller than 16:10, so a full-page screenshot gives a strip of the page). Undefined when there
 * are no boxes or the part would be most of the image anyway.
 */
export const cropAround = (
  width: number,
  height: number,
  boxes: ReadonlyArray<Box>,
  maxZoom = 2.5,
): Box | undefined => {
  if (boxes.length === 0 || width <= 0 || height <= 0) return undefined;
  const left = Math.max(0, Math.min(...boxes.map((b) => b.x)));
  const top = Math.max(0, Math.min(...boxes.map((b) => b.y)));
  const right = Math.min(width, Math.max(...boxes.map((b) => b.x + b.width)));
  const bottom = Math.min(height, Math.max(...boxes.map((b) => b.y + b.height)));
  if (right <= left || bottom <= top) return undefined;
  const room = Math.max(24, width * 0.05);
  const shape = Math.max(width / height, 1.6);
  let w = Math.min(width, Math.max(right - left + 2 * room, width / maxZoom));
  let h = w / shape;
  if (h < bottom - top + 2 * room) {
    h = bottom - top + 2 * room;
    w = Math.min(width, Math.max(w, h * shape));
  }
  [w, h] = [Math.round(w), Math.round(Math.min(height, h))];
  if (w >= width * 0.9 && h >= height * 0.9) return undefined;
  const clamp = (at: number, size: number, of: number) =>
    Math.round(Math.min(Math.max(0, at), of - size));
  return {
    x: clamp((left + right) / 2 - w / 2, w, width),
    y: clamp((top + bottom) / 2 - h / 2, h, height),
    width: w,
    height: h,
  };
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
