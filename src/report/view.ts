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
  baseName,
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

/** A step as a sentence, such as Click button “Sign up”. */
export const stepParts = (step: Step): ReadonlyArray<TextPart> => {
  switch (step.action) {
    case 'goto':
      return [t('Go to '), c(step.url)];
    case 'reload':
      return [t('Reload the page')];
    case 'click':
      return [t('Click '), ...targetParts(step.target)];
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
  return bundle.ledger.cases.map((recorded) => {
    const entry = drawableEntry(recorded, bundle.device.kind);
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

/**
 * `3 areas not tested`, when the agent's write-up names any: next to the counts, so passing cases
 * are not read as everything working.
 */
export const notTestedCount = (bundle: ReportBundle): string | undefined => {
  const n = bundle.findings?.notTested?.length ?? 0;
  return n === 0 ? undefined : `${n} ${n === 1 ? 'area' : 'areas'} not tested`;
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
