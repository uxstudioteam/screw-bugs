import { DateTime, Duration, Option } from 'effect';
import {
  clipBox,
  drawableAction,
  drawableShot,
  MISMATCH_ALLOWED,
  withStartPage,
} from '../core/index.js';
import {
  type Box,
  type CaseEntry,
  type CaseFindings,
  type CaseSpec,
  type CaseStatus,
  casesOf,
  type Device,
  type PlacedMark,
  type ReportBundle,
  type Session,
  type Severity,
  type Shot,
  type ElementTarget,
  type FramePath,
  framesOf,
  type Step,
  type StepTiming,
  type Target,
  type WaitState,
  agentFailures,
  agentPasses,
  baseName,
  judgedCase,
  judgedLedger,
  customTimeoutOf,
  uploadFileOf,
} from '../schema/index.js';

/* What both reports show, worked out once. Plain data: escaping is each format's job. */

export const statuses: ReadonlyArray<CaseStatus> = ['passed', 'failed', 'blocked', 'not_verified'];

export const statusLabel: Record<CaseStatus, string> = {
  passed: 'Passed',
  failed: 'Failed',
  blocked: 'Blocked',
  not_verified: 'Not verified',
};

/**
 * The code's result, shown under the agent's verdict on a case its findings mark failed:
 * `Checks passed`, `Checks: blocked`.
 */
export const checksNote = (status: CaseStatus): string =>
  status === 'passed' ? 'Checks passed' : `Checks: ${statusLabel[status].toLowerCase()}`;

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

const elementParts = (target: ElementTarget): ReadonlyArray<TextPart> => {
  if (target.role !== undefined)
    return target.name === undefined
      ? [t(`the ${target.role}`)]
      : [t(`${target.role} `), v(target.name)];
  if (target.text !== undefined) return [t('text '), v(target.text)];
  if (target.label !== undefined) return [t('the field labelled '), v(target.label)];
  if (target.alt !== undefined) return [t('the image '), v(target.alt)];
  return [t('the element matching '), c(target.css ?? '')];
};

/** Where it is, innermost frame first, such as ` in the frame iframe.preview`. */
const frameParts = (frame: FramePath | undefined): ReadonlyArray<TextPart> =>
  framesOf(frame)
    .toReversed()
    .flatMap((f) =>
      f.role !== undefined
        ? [t(` in the frame ${f.role}`), ...(f.name !== undefined ? [t(' '), v(f.name)] : [])]
        : f.text !== undefined
          ? [t(' in the frame with text '), v(f.text)]
          : f.label !== undefined
            ? [t(' in the frame labelled '), v(f.label)]
            : f.alt !== undefined
              ? [t(' in the frame with alt text '), v(f.alt)]
              : [t(' in the frame '), c(f.css ?? '')],
    );

const targetParts = (target: Target): ReadonlyArray<TextPart> => [
  ...elementParts(target),
  ...frameParts(target.frame),
];

const waitStateParts: Record<WaitState, string> = {
  visible: ' to be visible',
  hidden: ' to be hidden',
  attached: ' to be in the page',
  detached: ' to be gone from the page',
};

/** ` (expects HTTP 404)` for a goto or reload that expects a status. */
const expectsParts = (status: number | undefined): ReadonlyArray<TextPart> =>
  status === undefined ? [] : [t(` (expects HTTP ${status})`)];

/** A step as a sentence, such as Click button “Sign up”. */
export const stepParts = (step: Step): ReadonlyArray<TextPart> => {
  switch (step.action) {
    case 'goto':
      return [t('Go to '), c(step.url), ...expectsParts(step.status)];
    case 'reload':
      return [t('Reload the page'), ...expectsParts(step.status)];
    case 'click':
      return [t('Click '), ...targetParts(step.target)];
    case 'hover':
      return [t('Hover over '), ...targetParts(step.target)];
    case 'fill':
      return step.value === ''
        ? [t('Clear '), ...targetParts(step.target)]
        : [t('Fill '), ...targetParts(step.target), t(' with '), v(step.value)];
    case 'upload':
      return [
        t('Upload '),
        v(step.files.map((file) => baseName(uploadFileOf(file).path)).join(', ')),
        t(' to '),
        ...targetParts(step.target),
      ];
    case 'press':
      return [t('Press '), c(step.key)];
    case 'expectText':
      return [t('Expect the text '), v(step.text), t(' to appear'), ...frameParts(step.frame)];
    case 'expectNoText':
      return [
        t('Expect the text '),
        v(step.text),
        t(' not to show'),
        ...(step.target !== undefined
          ? [t(' in '), ...targetParts(step.target)]
          : frameParts(step.frame)),
      ];
    case 'waitFor':
      return [
        t('Wait for '),
        ...targetParts(step.target),
        t(waitStateParts[step.state ?? 'visible']),
      ];
    case 'scroll':
      if (step.target !== undefined) return [t('Scroll to '), ...targetParts(step.target)];
      if (step.to !== undefined)
        return step.frame === undefined
          ? [t(`Scroll to the ${step.to} of the page`)]
          : [t(`Scroll to the ${step.to}`), ...frameParts(step.frame)];
      return [
        t(`Scroll ${(step.by ?? 0) < 0 ? 'up' : 'down'} ${Math.abs(step.by ?? 0)} px`),
        ...frameParts(step.frame),
      ];
    case 'expectUrl':
      return [t('Expect the URL to contain '), c(step.includes)];
    case 'expectLink':
      return [
        t('Expect '),
        ...targetParts(step.target),
        t(step.match === 'exact' ? ' to link to exactly ' : ' to link to an address with '),
        c(step.href),
      ];
    case 'screenshot':
      return [t('Take a screenshot '), v(step.name)];
  }
};

export const stepText = (step: Step): string =>
  stepParts(step)
    .map((p) => p.text)
    .join('');

/** A step's own `timeoutMs` in words, when it is not the default, such as `waited up to 120 s`. */
export const waitNote = (step: Step, ran: boolean): string | undefined => {
  const ms = customTimeoutOf(step);
  return ms === undefined ? undefined : `${ran ? 'waited' : 'waits'} up to ${ms / 1000} s`;
};

/**
 * The files an upload step sends, each with its size once it ran and what the job says it is.
 * `sizes` come from the ledger (`StepTiming.files`), by file name.
 */
export const uploadNotes = (
  step: Step,
  sizes: ReadonlyArray<{ readonly name: string; readonly size: number }> = [],
): ReadonlyArray<{
  readonly name: string;
  readonly size?: number;
  readonly about?: string;
  /** Said when the job skipped its content check on purpose. */
  readonly note?: string;
}> =>
  step.action !== 'upload'
    ? []
    : step.files.map((file) => {
        const { path, about, allowMismatch } = uploadFileOf(file);
        const name = baseName(path);
        const size = sizes.find((s) => s.name === name)?.size;
        return {
          name,
          ...(size !== undefined ? { size } : {}),
          ...(about?.trim() ? { about } : {}),
          ...(allowMismatch === true ? { note: MISMATCH_ALLOWED } : {}),
        };
      });

/** A file size as people read it: `840 B`, `12 KB`, `3.4 MB`. */
export const formatBytes = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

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
  /** Boxes of the page's elements on it, which labels keep off; empty when not saved. */
  readonly elements: ReadonlyArray<Box>;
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
  /** The status the run's code gave the case; `entry.status` is the one results show. */
  readonly checkStatus: CaseStatus;
  /** What is wrong, when the agent's findings mark the case failed (see `judgedCase`). */
  readonly agentFailed: string | undefined;
  /** Why the code's failure came from the test, when the agent's findings mark it passed. */
  readonly agentPassed: string | undefined;
  readonly video: VideoView | undefined;
}

/** Where a case the checks failed or blocked stopped (see `stopOf`). */
export interface StopView {
  /** The step that decided the result: for a blocked case, the one whose target was not found. */
  readonly decided: StepView;
  /** The last step before it that ran to its end, with a time to play it from; none when none did. */
  readonly lastWorked: StepView | undefined;
}

/**
 * Where `view` stopped, when the checks failed or blocked it at a known step and no review passed
 * it: the deciding step, and the last step that worked before it, so a reader can play from there
 * and see where the flow went another way.
 */
export const stopOf = (view: CaseView): StopView | undefined => {
  if (view.checkStatus !== 'failed' && view.checkStatus !== 'blocked') return undefined;
  if (view.agentPassed !== undefined) return undefined;
  const at = view.steps.findIndex((s) => s.state === 'decided');
  const decided = view.steps[at];
  if (decided === undefined) return undefined;
  const lastWorked = view.steps
    .slice(0, at)
    .toReversed()
    .find((s) => s.state === 'done' && s.timing !== undefined);
  return { decided, lastWorked };
};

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

/**
 * A case's record with only the boxes that can be drawn where they show on a run on `device`:
 * older runs on a phone measured them in the page's layout (see `boxesDrawable`).
 */
const drawableEntry = (entry: CaseEntry, device: Device): CaseEntry => ({
  ...entry,
  ...(entry.shots !== undefined
    ? { shots: entry.shots.map((shot) => drawableShot(shot, device)) }
    : {}),
  ...(entry.steps !== undefined
    ? {
        steps: entry.steps.map((timing) =>
          timing.action === undefined
            ? timing
            : { ...timing, action: drawableAction(timing.action, device) },
        ),
      }
    : {}),
});

export const caseViews = (bundle: ReportBundle): ReadonlyArray<CaseView> => {
  const specs = new Map(casesOf(bundle.spec).map((spec) => [spec.id, spec]));
  const written = new Map((bundle.findings?.cases ?? []).map((c) => [c.id, c]));
  const failures = agentFailures(bundle.findings);
  const passes = agentPasses(bundle.findings);
  return bundle.ledger.cases.map((recorded) => {
    // Steps and screenshots are as the code ran them; the status is the one results show.
    const checked = drawableEntry(recorded, bundle.device.kind);
    const { checkStatus, agentFailed, agentPassed, ...entry } = judgedCase(
      checked,
      failures,
      passes,
    );
    const spec = specs.get(entry.id);
    const steps = spec ? withStartPage(spec, bundle.spec.url) : [];
    const offset = spec ? steps.length - spec.steps.length : 0;
    const records = new Map((entry.shots ?? []).map((shot) => [shot.path, shot]));
    const timings = new Map((entry.steps ?? []).map((timing) => [timing.index, timing]));
    const shots = entry.evidence.map((path): ShotView => {
      const shot = records.get(path);
      return {
        path,
        shot,
        marks: (shot && bundle.marks?.[shot.id]) ?? [],
        elements: (shot && bundle.elements?.[shot.id]) ?? [],
      };
    });
    const failurePath = entry.evidence.findLast(
      (path) => records.get(path)?.kind === 'failure' || isFailureShot(checked, path),
    );
    return {
      entry,
      spec,
      steps: steps.map((step, i) => ({
        index: i + 1 - offset,
        step,
        implicit: i < offset,
        state: stateOf(checked, i + 1 - offset),
        timing: timings.get(i + 1 - offset),
      })),
      failureShot: shots.find((s) => s.path === failurePath),
      otherShots: shots.filter((s) => s.path !== failurePath),
      findings: written.get(entry.id),
      checkStatus,
      agentFailed,
      agentPassed,
      video: videoOf(bundle, entry),
    };
  });
};

/**
 * `3 areas not tested`, when the agent's write-up names any: next to the counts, so passing cases
 * are not read as everything working.
 */
export const notTestedCount = (bundle: ReportBundle): string | undefined => {
  const n = bundle.findings?.notTested?.length ?? 0;
  return n === 0 ? undefined : `${n} ${n === 1 ? 'area' : 'areas'} not tested`;
};

const severityRanks: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Where a severity sorts: high first. */
export const severityRank = (severity: Severity): number => severityRanks[severity];

/** The agent's fixes, most severe first; the agent's own order within a severity. */
export const fixesOf = (bundle: ReportBundle) =>
  (bundle.findings?.fixes ?? []).toSorted(
    (a, b) => severityRanks[a.severity] - severityRanks[b.severity],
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

/** How far a crop zooms in, for a frame shown at least `frame` CSS pixels wide. */
export interface CropOptions {
  /** The narrowest the frame is shown, in CSS pixels: rooms and readability are worked out for it. */
  readonly frame: number;
  /**
   * The most it zooms in: the crop is at least a `1 / maxZoom` share of the image's width. Past
   * `ZOOM`, only as far as `readable` needs.
   */
  readonly maxZoom: number;
  /**
   * The height in CSS pixels the shortest box should have at `frame`. A box too wide for that,
   * such as a line of text across the whole page, is shown around its text and images (its
   * `content`), and the rest of it is cut off by the crop's edges; the whole image is a click
   * away. A box whose content is not known is shown whole rather than cut where its text may not be.
   */
  readonly readable?: number;
  /** The tallest shape the crop may have, as width / height. */
  readonly minShape: number;
}

/** The room kept around the boxes at `frame`, in CSS pixels: beside them, and above and below
 * them for a label (its height, the gap and the box's line). */
const ROOM_SIDE = 12;
const ROOM_LABEL = 34;
/** How far a crop zooms in on boxes that are readable without more: it keeps their surroundings. */
const ZOOM = 2.5;

/** A box to zoom in on, with where its text and images are inside it, when known. */
export interface CropBox extends Box {
  readonly content?: Box | undefined;
}

/**
 * The part of a `width` × `height` screenshot a frame shows, zoomed in on `boxes`: all of them
 * with room around (for their lines and labels), at least a `1 / maxZoom` share of the image's
 * width, in the image's shape but no taller than `minShape` (so a full-page screenshot gives a
 * strip of the page). Undefined when there are no boxes or the part would be most of the image.
 */
export const cropAround = (
  width: number,
  height: number,
  boxes: ReadonlyArray<CropBox>,
  { frame, maxZoom, readable, minShape }: CropOptions = { frame: 300, maxZoom: 2.5, minShape: 1.6 },
): Box | undefined => {
  if (boxes.length === 0 || width <= 0 || height <= 0) return undefined;
  const shown = boxes.flatMap((b) => {
    const x = Math.max(0, b.x);
    const y = Math.max(0, b.y);
    const w = Math.min(width, b.x + b.width) - x;
    const h = Math.min(height, b.y + b.height) - y;
    return w > 0 && h > 0 ? [{ box: { x, y, width: w, height: h }, content: b.content }] : [];
  });
  if (shown.length === 0) return undefined;
  // Rooms as shares of the crop's width, as they are CSS pixels at `frame`.
  const [side, label] = [ROOM_SIDE / frame, ROOM_LABEL / frame];
  // The widest crop at which the shortest box is still `readable` tall; a box wider than fits in
  // it with its room is cut to that width around the middle of its content, kept inside it.
  const legible =
    readable === undefined
      ? Infinity
      : (frame * Math.min(...shown.map(({ box }) => box.height))) / readable;
  const cap = legible * (1 - 2 * side);
  const spans = shown.map(({ box, content }) => {
    const end = box.x + box.width;
    const inside = content && clipBox(content, box);
    if (box.width <= cap || inside === undefined || inside.width <= 0) return [box.x, end] as const;
    const at = Math.min(Math.max(box.x, inside.x + inside.width / 2 - cap / 2), end - cap);
    return [at, at + cap] as const;
  });
  const left = Math.min(...spans.map(([start]) => start));
  const right = Math.max(...spans.map(([, end]) => end));
  const top = Math.min(...shown.map(({ box }) => box.y));
  const bottom = Math.max(...shown.map(({ box }) => box.y + box.height));
  const shape = Math.max(width / height, minShape);
  const least = Math.max(width / maxZoom, Math.min(legible, width / ZOOM));
  let w = Math.min(width, Math.max(least, (right - left) / (1 - 2 * side)));
  let h = w / shape;
  if (h < bottom - top + 2 * label * w) {
    // Taller boxes: as tall as they need with their rooms, and as wide as that shape gives.
    w = Math.min(
      width,
      Math.max(w, (shape * (bottom - top)) / Math.max(0.2, 1 - 2 * label * shape)),
    );
    h = Math.max(w / shape, bottom - top + 2 * label * w);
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

/**
 * How far a frame zooms in on its boxes: as wide as the case or wider, and on a narrow screen (or
 * in the grid of thumbnails), where it zooms in more so the marked element stays readable. A
 * figure whose two crops differ has a frame for each, and its width picks one; `CROP_NARROW.frame`
 * is also the narrowest a frame is shown.
 */
export const CROP_WIDE: CropOptions = { frame: 560, maxZoom: 2.5, readable: 12, minShape: 1.6 };
export const CROP_NARROW: CropOptions = { frame: 250, maxZoom: 6, readable: 16, minShape: 1.2 };
/**
 * How far a fix's evidence zooms in, shown two side by side: closer than a card's, so that a part
 * of an element the agent marked (often a line of text inside a picture) can be read.
 */
export const CROP_EVIDENCE: CropOptions = { frame: 250, maxZoom: 6, readable: 28, minShape: 1.2 };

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

/* ---------------------------------------------------------------------------------------------
 * The players of both pages: one video, a time line per session, and what the run recorded at
 * each moment of it. Everything here comes from the ledger and the saved page states; where the
 * run recorded nothing, nothing is said.
 * ------------------------------------------------------------------------------------------- */

/** `0:13`, `1:05`, `1:02:03`: a time on the player's clock, to the second. */
export const formatClock = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
};

/**
 * `Nov 4, 2026 · 23:50 UTC`: when a run started, the same for every reader, as the pages say it
 * without script (with it, their script says it in the reader's own time, in the same form).
 */
export const formatDate = (iso: string): string =>
  Option.match(parse(iso), {
    onNone: () => iso,
    onSome: (time) => {
      const { day, month, year, hour, minute } = DateTime.toPartsUtc(time);
      return `${months[month - 1]} ${day}, ${year} · ${pad(hour)}:${pad(minute)} UTC`;
    },
  });

/** How long the run took, in ms; undefined while it has not finished. */
export const runMs = (bundle: ReportBundle): number | undefined => {
  if (bundle.finishedAt === undefined) return undefined;
  const [start, end] = [parse(bundle.startedAt), parse(bundle.finishedAt)];
  if (Option.isNone(start) || Option.isNone(end)) return undefined;
  const ms = Duration.toMillis(DateTime.distance(start.value, end.value));
  return ms < 0 ? undefined : ms;
};

/** An address as the player's URL field shows it: without `https://`, cut to `max` characters. */
export const displayUrl = (url: string, max = 80): string => {
  const bare = url.replace(/^https?:\/\//, '');
  return bare.length <= max ? bare : `${bare.slice(0, max - 1)}…`;
};

/** The browser for the meta row: its name and major version, and whether Chrome's logo goes with it. */
export interface BrowserWords {
  readonly text: string;
  /** Chrome's logo: for Chrome and Chromium (Playwright's own build and its headless shell). */
  readonly chromeLogo: boolean;
}

/**
 * The browser the run recorded, in words such as `Chrome 131` or `Chromium 131`; undefined for a
 * run that recorded none, which shows no browser at all.
 */
export const browserWords = (browser: ReportBundle['browser']): BrowserWords | undefined => {
  if (browser === undefined) return undefined;
  const version = browser.version.trim();
  const major = /^\d+/.exec(version)?.[0] ?? version;
  const channel = browser.channel?.toLowerCase() ?? '';
  const type = browser.type.toLowerCase();
  const [name, chromeLogo] =
    type !== 'chromium'
      ? [type === 'webkit' ? 'WebKit' : `${type.charAt(0).toUpperCase()}${type.slice(1)}`, false]
      : channel.startsWith('msedge')
        ? ['Edge', false]
        : channel.startsWith('chrome') && !channel.startsWith('chromium')
          ? ['Chrome', true]
          : ['Chromium', true];
  return { text: major ? `${name} ${major}` : name, chromeLogo };
};

/** The device in a word or two for the meta row: its own label when that says more. */
export const deviceWords = (device: ReportBundle['device']): string => {
  const generic = device.kind === 'mobile' ? 'phone' : 'desktop';
  return ['desktop', 'mobile', 'phone'].includes(device.label.trim().toLowerCase())
    ? generic
    : device.label;
};

const sessionNumber = (entry: CaseEntry) => entry.session ?? 1;

/** How long a session's video is, in ms: as the file gives it, else as recorded, else as far as
 * anything in it was timed. Undefined when nothing in it was. */
export const sessionLength = (bundle: ReportBundle, session: number): number | undefined => {
  const record = bundle.ledger.sessions?.find((s) => s.number === session);
  if (record?.videoDurationMs !== undefined && record.videoDurationMs > 0)
    return record.videoDurationMs;
  if (record?.durationMs !== undefined && record.durationMs > 0) return record.durationMs;
  const ends = bundle.ledger.cases
    .filter((c) => sessionNumber(c) === session)
    .flatMap((c) => [
      ...(c.endMs !== undefined ? [c.endMs] : []),
      ...(c.steps ?? []).map((s) => s.endMs),
    ]);
  return ends.length === 0 ? undefined : Math.max(...ends);
};

/** Where a case is on its session's video. */
export interface CaseSpan {
  readonly session: number;
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * Each case's place on its session's video, by case ID: from its start to its end, or, for a case
 * whose end was not recorded (a run still going), to its last step's end, else the next case's
 * start, else the end of the video. Cases whose start was not recorded have none.
 */
export const caseSpans = (bundle: ReportBundle): ReadonlyMap<string, CaseSpan> => {
  const cases = bundle.ledger.cases;
  const spans = new Map<string, CaseSpan>();
  cases.forEach((entry, i) => {
    if (entry.startMs === undefined) return;
    const session = sessionNumber(entry);
    const next = cases
      .slice(i + 1)
      .find((c) => sessionNumber(c) === session && c.startMs !== undefined)?.startMs;
    const lastStep = (entry.steps ?? []).reduce<number | undefined>(
      (end, s) => (end === undefined ? s.endMs : Math.max(end, s.endMs)),
      undefined,
    );
    const end = entry.endMs ?? lastStep ?? next ?? sessionLength(bundle, session) ?? entry.startMs;
    spans.set(entry.id, { session, startMs: entry.startMs, endMs: Math.max(entry.startMs, end) });
  });
  return spans;
};

/**
 * The most of an address the run records about a page (its `facts.url`, a frame's URL): a longer
 * one is cut to its start.
 */
const RECORDED_URL_MAX = 300;

/** An address the page was known to be at, from a moment of a session's video on. */
export interface UrlPoint {
  readonly session: number;
  readonly ms: number;
  readonly url: string;
  /** The page's recorded address (`facts.url`) at its full `RECORDED_URL_MAX`: maybe only its start. */
  readonly cut?: true;
}

const resolved = (url: string, base: string) =>
  URL.canParse(url, base) ? new URL(url, base).href : url;

/**
 * Every moment the run recorded the page's address, in time order: each screenshot's saved page
 * state (when it was taken), each `goto` step that ran (when it ended, at the address it opened),
 * and the page when each case ended. Between them the address is the last one recorded; before
 * the first, unknown.
 */
export const urlTimeline = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView> = caseViews(bundle),
): ReadonlyArray<UrlPoint> => {
  const urls = bundle.urls ?? {};
  const points = views.flatMap(({ entry, steps }): ReadonlyArray<UrlPoint> => {
    const session = sessionNumber(entry);
    return [
      ...steps.flatMap((s) =>
        s.step.action === 'goto' && s.state === 'done' && s.timing !== undefined
          ? [{ session, ms: s.timing.endMs, url: resolved(s.step.url, bundle.spec.url) }]
          : [],
      ),
      ...(entry.shots ?? []).flatMap((shot) => {
        const url = urls[shot.id];
        return url !== undefined && shot.atMs !== undefined
          ? [{ session, ms: shot.atMs, url }]
          : [];
      }),
      ...(entry.facts?.url && entry.endMs !== undefined
        ? [
            {
              session,
              ms: entry.endMs,
              url: entry.facts.url,
              ...(entry.facts.url.length >= RECORDED_URL_MAX ? { cut: true as const } : {}),
            },
          ]
        : []),
    ];
  });
  return points.toSorted((a, b) => a.session - b.session || a.ms - b.ms);
};

/** The address at `ms` into a session's video: the last one recorded by then, if any. */
export const urlAt = (
  points: ReadonlyArray<UrlPoint>,
  session: number,
  ms: number,
): string | undefined => points.findLast((p) => p.session === session && p.ms <= ms)?.url;

/**
 * The time a paused player shows for `ms` into a session's video: `ms` itself, unless no page had
 * loaded by then (no address recorded yet, as before a session's first goto ended, when the video
 * shows a blank page), then the first time one had. Playing still starts at `ms`.
 */
export const previewMs = (points: ReadonlyArray<UrlPoint>, session: number, ms: number): number => {
  const first = points.find((p) => p.session === session)?.ms;
  return first !== undefined && first > ms ? first : ms;
};

/** The least time the players' URL field says "Reloading page" for, so a quick reload can be read. */
export const RELOAD_MIN_MS = 1500;

/** A stretch of a session's video in which the players' URL field says "Reloading page". */
export interface Reload {
  readonly session: number;
  readonly fromMs: number;
  readonly toMs: number;
}

/**
 * Where each reload step that ran is on its session's video, for the players' URL field to say
 * "Reloading page": from the step's start until it ended, and at least `RELOAD_MIN_MS`. A goto
 * to the address the URL field shows as it starts (`urlTimeline`) loads the same page again, as
 * the goto every case starts with does on an app that stays at one address, so it is marked too;
 * a goto elsewhere is not (its address changes), nor one with no address before it, nor a click
 * or a key that loads a page.
 */
export const reloads = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView> = caseViews(bundle),
): ReadonlyArray<Reload> => {
  const timeline = urlTimeline(bundle, views);
  const reloaded = (entry: CaseEntry, step: Step, startMs: number) => {
    if (step.action === 'reload') return true;
    if (step.action !== 'goto') return false;
    const session = sessionNumber(entry);
    const before = timeline.filter((p) => p.session === session && p.ms <= startMs);
    const shown = before.at(-1);
    const url = resolved(step.url, bundle.spec.url);
    if (shown === undefined || !shown.cut) return shown?.url === url;
    // An address cut to its start: the same page only when the last full one before it is this
    // goto's and starts the same; otherwise the full address is not known.
    return before.findLast((p) => !p.cut)?.url === url && url.startsWith(shown.url);
  };
  return views
    .flatMap(({ entry, steps }) =>
      steps.flatMap(({ step, timing }): ReadonlyArray<Reload> =>
        timing !== undefined && reloaded(entry, step, timing.startMs)
          ? [
              {
                session: sessionNumber(entry),
                fromMs: timing.startMs,
                toMs: Math.max(timing.endMs, timing.startMs + RELOAD_MIN_MS),
              },
            ]
          : [],
      ),
    )
    .toSorted((a, b) => a.session - b.session || a.fromMs - b.fromMs);
};

/** A stretch of a session's video in which nothing happened: what "Skip inactive" jumps over. */
export interface IdleStretch {
  readonly session: number;
  readonly fromMs: number;
  readonly toMs: number;
}

/** Idle stretches shorter than this are played: skipping them would only make the video jump. */
export const IDLE_MIN_MS = 1500;
/** How much of an idle stretch is still played at either end, so a step's result can be seen. */
export const IDLE_MARGIN_MS = 300;
/**
 * Around a recorded action (a press of the mouse or a key) the video is never idle, even where
 * it stands still: the walkthrough's cursor glides to it before (`GLIDE_S`) and its ripple and
 * label show after.
 */
export const ACTION_BEFORE_MS = 600;
export const ACTION_AFTER_MS = 1500;

type Span = readonly [number, number];

/** `spans` with every part `busy` covers taken out; both in time order or not. */
const without = (spans: ReadonlyArray<Span>, busy: ReadonlyArray<Span>): ReadonlyArray<Span> =>
  busy.reduce<ReadonlyArray<Span>>(
    (left, [b0, b1]) =>
      left.flatMap(([a0, a1]): ReadonlyArray<Span> =>
        b1 <= a0 || b0 >= a1
          ? [[a0, a1]]
          : [...(b0 > a0 ? [[a0, b0] as const] : []), ...(b1 < a1 ? [[b1, a1] as const] : [])],
      ),
    spans,
  );

/**
 * The stretches of each session's video where nothing happened, at least `IDLE_MIN_MS` long once
 * `IDLE_MARGIN_MS` is kept at either end (none at the very start of the video). Where the run
 * measured its video (`Session.still`), they are where its picture stood still, even while a step
 * waited, except around each recorded action (`ACTION_BEFORE_MS`, `ACTION_AFTER_MS`; the whole
 * step for an action recorded without a time, whose label shows while its step plays). For an
 * older run they are where no step ran: before the first step, between steps and after the last
 * one (to the end of the video, when its length is known); there a step that waited is not idle,
 * since what it waited for may show at any moment. Either way, never while the URL field says
 * "Reloading page" (`reloads`).
 */
export const idleStretches = (bundle: ReportBundle): ReadonlyArray<IdleStretch> => {
  const steps = new Map<number, Array<Span>>();
  const actions = new Map<number, Array<Span>>();
  for (const entry of bundle.ledger.cases) {
    const session = sessionNumber(entry);
    for (const s of entry.steps ?? []) {
      steps.set(session, [
        ...(steps.get(session) ?? []),
        [s.startMs, Math.max(s.startMs, s.endMs)],
      ]);
      if (s.action === undefined) continue;
      const at = s.action.atMs;
      // An action whose input was not seen (a fill, a frame's click) is labelled while its step
      // plays: all of that step is kept.
      const busy: Span =
        at !== undefined
          ? [at - ACTION_BEFORE_MS, at + ACTION_AFTER_MS]
          : [s.startMs, Math.max(s.startMs, s.endMs)];
      actions.set(session, [...(actions.get(session) ?? []), busy]);
    }
  }
  const measured = new Map(
    (bundle.ledger.sessions ?? []).flatMap((s) =>
      s.still !== undefined ? [[s.number, s.still] as const] : [],
    ),
  );
  const reloading = reloads(bundle);
  const sessions = [...new Set([...steps.keys(), ...measured.keys()])].toSorted((a, b) => a - b);
  return sessions.flatMap((session) => {
    const still = measured.get(session);
    const shown = reloading.flatMap((r): ReadonlyArray<Span> =>
      r.session === session ? [[r.fromMs, r.toMs]] : [],
    );
    const gaps: ReadonlyArray<Span> = without(
      still !== undefined
        ? without(
            still.map((s): Span => [s.fromMs, s.toMs]),
            actions.get(session) ?? [],
          )
        : (() => {
            const sorted = (steps.get(session) ?? []).toSorted((a, b) => a[0] - b[0]);
            const found: Array<Span> = [];
            let at = 0;
            for (const [start, end] of sorted) {
              if (start > at) found.push([at, start]);
              at = Math.max(at, end);
            }
            const length = sessionLength(bundle, session);
            if (length !== undefined && length > at) found.push([at, length]);
            return found;
          })(),
      shown,
    );
    return gaps.flatMap(([from, to]) => {
      const [a, b] = [from <= 0 ? 0 : from + IDLE_MARGIN_MS, to - IDLE_MARGIN_MS];
      return b - a >= IDLE_MIN_MS ? [{ session, fromMs: a, toMs: b }] : [];
    });
  });
};

/**
 * What a screenshot is in its case's story: `actual` is how the page was when a case that did not
 * pass stopped (the screenshot taken then, else its last one); `expected` is one the agent marked
 * only in green (as expected) and nowhere red. Every other is a plain screenshot. screw-bugs takes
 * no reference screenshot, so nothing else is ever called expected.
 */
export type ShotRole = 'actual' | 'expected' | 'shot';

export interface CaseShot {
  readonly shot: ShotView;
  readonly role: ShotRole;
  /** Its name, as the ledger has it, or as older runs' file names give it. */
  readonly name: string;
  /** `Step 3 of 5`, `Opening page`, or undefined when the ledger does not say which step. */
  readonly step: string | undefined;
}

const shotName = (view: CaseView, shot: ShotView): string => {
  const name = view.entry.evidenceNames?.[shot.path] ?? shot.shot?.name;
  if (name !== undefined) return name;
  // Older runs have no names; their file names were `<name>.png` or `<case>-<name>.png`.
  const file = shot.path.split('/').at(-1) ?? shot.path;
  const prefix = `${view.entry.id}-`;
  return (file.startsWith(prefix) ? file.slice(prefix.length) : file).replace(/\.png$/, '');
};

/** Every screenshot of a case, in the order they were taken, with what each is. */
export const caseShots = (view: CaseView): ReadonlyArray<CaseShot> => {
  const all = view.entry.evidence.flatMap((path) => {
    const shot =
      view.failureShot?.path === path
        ? view.failureShot
        : view.otherShots.find((s) => s.path === path);
    return shot === undefined ? [] : [shot];
  });
  const actual = view.entry.status === 'passed' ? undefined : (view.failureShot ?? all.at(-1));
  const counted = view.steps.filter((s) => !s.implicit).length;
  return all.map((shot) => {
    const marks = shot.marks;
    const expected = marks.some((m) => m.mark === 'green') && !marks.some((m) => m.mark === 'red');
    const index = shot.shot?.step;
    return {
      shot,
      role: shot === actual ? 'actual' : expected ? 'expected' : 'shot',
      name: shotName(view, shot),
      step:
        index === undefined
          ? undefined
          : index === 0
            ? 'Opening page'
            : counted > 0 && index <= counted
              ? `Step ${index} of ${counted}`
              : `Step ${index}`,
    };
  });
};

/**
 * A case's screenshots for an issue that has no evidence of its own (a fix without `evidence`, or
 * a failed case no fix names): for a case that did not pass, the page when it stopped (`Actual`),
 * beside an `Expected` one where the agent marked one so; for one that passed, up to two the agent
 * marked (it saw something there), else up to two small ones. `more` counts the rest, which the
 * screenshot viewer steps through. (A case's own card shows them as a pile, `shotStack`.)
 */
export const cardShots = (
  shots: ReadonlyArray<CaseShot>,
): {
  readonly large: ReadonlyArray<CaseShot>;
  readonly small: ReadonlyArray<CaseShot>;
  readonly more: number;
} => {
  const actual = shots.find((s) => s.role === 'actual');
  if (actual !== undefined) {
    const expected = shots.find((s) => s.role === 'expected');
    const large = expected === undefined ? [actual] : [expected, actual];
    return { large, small: [], more: shots.length - large.length };
  }
  const marked = shots.filter((s) => s.shot.marks.some((m) => m.box !== undefined)).slice(0, 2);
  if (marked.length > 0) return { large: marked, small: [], more: shots.length - marked.length };
  const small = shots.slice(0, 2);
  return { large: [], small, more: shots.length - small.length };
};

/**
 * The report's heading: the name the job gave the run; else the app's own page title as the run
 * recorded it (that of the first case, in run order, whose page facts at its end have one); else
 * the target's host. Only what the job said or the run recorded, never a guess.
 */
export const reportHeading = (bundle: ReportBundle): string => {
  const given = bundle.spec.title?.trim();
  if (given) return given;
  for (const entry of bundle.ledger.cases) {
    const recorded = entry.facts?.title?.trim();
    if (recorded) return recorded;
  }
  const { url } = bundle.spec;
  return URL.canParse(url) ? new URL(url).host : url;
};

/**
 * The counts in a sentence. With areas the agent did not test, a run whose cases all passed says
 * `7 of 7 cases passed · 3 areas not tested`, never that all passed.
 */
export const verdictOf = (bundle: ReportBundle): string => {
  const { cases, state } = judgedLedger(bundle.ledger, bundle.findings);
  const passed = cases.filter((c) => c.status === 'passed').length;
  if (state !== 'finished' && state !== 'errored')
    return `In progress: ${passed} of ${cases.length} passed so far`;
  const gaps = notTestedCount(bundle);
  if (state === 'finished' && passed === cases.length && gaps === undefined)
    return cases.length === 1 ? 'The case passed' : `All ${cases.length} cases passed`;
  return `${passed} of ${cases.length} ${cases.length === 1 ? 'case' : 'cases'} passed${gaps ? ` · ${gaps}` : ''}`;
};

/** `2 failed`, `1 not verified`: a count of cases with a status, as the filters say it. */
export const countWords = (status: CaseStatus, n: number): string =>
  `${n} ${statusLabel[status].toLowerCase()}`;

/**
 * The evaluation at the top of the report. With the agent's write-up: its headline as the verdict,
 * the code's counts under it, one issue per fix (most severe first) and the agent's first fix as
 * the one to fix first. Without one: the counts alone, and no issues. Nothing here is made up.
 */
export interface Evaluation {
  readonly verdict: string;
  /** Whether the verdict is the agent's words (else it is the code's counts). */
  readonly byAgent: boolean;
  /** One line under the verdict: the counts, decided by code. */
  readonly counts: string;
  readonly issues: ReadonlyArray<{
    readonly title: string;
    readonly why: string;
    readonly severity: Severity;
    readonly caseIds: ReadonlyArray<string>;
  }>;
  readonly fixFirst: { readonly title: string; readonly why: string } | undefined;
}

export const evaluationOf = (bundle: ReportBundle): Evaluation => {
  const counts = countsOf(judgedLedger(bundle.ledger, bundle.findings).cases);
  const line = statuses
    .filter((s) => s !== 'passed' && counts[s] > 0)
    .map((s) => countWords(s, counts[s]))
    .concat(counts.passed > 0 ? [countWords('passed', counts.passed)] : []);
  const findings = bundle.findings;
  if (findings === undefined)
    return {
      verdict: verdictOf(bundle),
      byAgent: false,
      counts: line.length > 0 ? `${line.join(', ')}.` : 'No cases ran.',
      issues: [],
      fixFirst: undefined,
    };
  const first = findings.fixes[0];
  return {
    verdict: findings.headline,
    byAgent: true,
    counts: verdictOf(bundle),
    issues: fixesOf(bundle).map(({ title, why, severity, caseIds }) => ({
      title,
      why,
      severity,
      caseIds,
    })),
    fixFirst: first === undefined ? undefined : { title: first.title, why: first.why },
  };
};
