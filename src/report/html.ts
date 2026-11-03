import { Layer } from 'effect';
import {
  clampBox,
  clipBox,
  contentWithin,
  outsetBox,
  placeLabels,
  ReportRenderer,
  SESSION_NOTE,
} from '../core/index.js';
import {
  type Box,
  type CaseEntry,
  type CaseStatus,
  isWebUrl,
  type PlacedMark,
  type ReportBundle,
  runFiles,
} from '../schema/index.js';
import { cspHash } from './sha256.js';
import { styles } from './styles.js';
import {
  type CaseView,
  caseViews,
  countsOf,
  CROP_NARROW as NARROW,
  CROP_WIDE as WIDE,
  cropAround,
  durationOf,
  fixesOf,
  formatBytes,
  formatTime,
  formatTimecode,
  fragmentSeconds,
  notTestedCount,
  type ShotView,
  type StepState,
  severityLabel,
  statusLabel,
  statuses,
  stepParts,
  type TextPart,
  uploadNotes,
  type VideoView,
  waitNote,
} from './view.js';

/** Markup that is already safe. Everything else that goes into the page is escaped. */
class Markup {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

type Value = Markup | string | number | boolean | null | undefined | ReadonlyArray<Value>;

const render = (value: Value): string => {
  if (value instanceof Markup) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === undefined || value === null || value === false) return '';
  return escapeHtml(String(value));
};

/** A template whose interpolations are escaped unless they are markup themselves. */
const html = (strings: TemplateStringsArray, ...values: ReadonlyArray<Value>): Markup =>
  new Markup(strings.reduce((out, string, i) => out + render(values[i - 1]) + string));

/**
 * Paths from the ledger should look like `evidence/01/02-name.png` or `video/session-1.webm`.
 * Anything else (absolute paths, `..`, URL schemes) is not linked, so a damaged ledger cannot
 * point the page elsewhere.
 */
const safeRelative = (path: string | undefined): string | undefined =>
  path !== undefined &&
  /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) &&
  !path.split('/').includes('..')
    ? path
    : undefined;

/**
 * The page's one script, allowed by its hash in the Content Security Policy. It sets the theme
 * (light, dark, or the system's) before anything is painted and keeps the choice where the browser
 * allows (a page opened from disk may not); it shows the theme switch, which is hidden without
 * script; it makes timecode links (and each player's "Play from" button) seek the case's video in
 * place instead of opening the file; and when a screenshot or video cannot load (the page opened
 * where its run folder is not, as in a viewer that shows only the HTML), it says so in its figure
 * and hides the boxes drawn over it. Errors can come before it runs, so it also looks for media
 * that already failed (a video has no source yet while it starts loading, so only one that has
 * picked its file and has none counts). Players load nothing until played (`preload="none"`), so a
 * video that was never played is never called broken, and it plays one video at a time: when one
 * starts, every other that loaded anything lets go of its file. On a server without HTTP range
 * requests, a video that has started holds a connection for as long as it is loaded, and a few of
 * those would keep the screenshots from ever loading. Without script, the theme follows the
 * system, timecodes and "Play from" still open the video at their time, and a screenshot that
 * cannot load shows the same words, which lie under the image.
 */
export const REPORT_SCRIPT = `(()=>{const d=document,r=d.documentElement,k='screw-bugs-theme';const set=m=>{r.dataset.theme=m;d.querySelectorAll('[data-theme-set]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeSet===m)))};const bad=e=>{const f=e.closest('figure');if(!f||f.classList.contains('broken'))return;f.classList.add('broken');f.querySelectorAll('.unloaded').forEach(u=>{u.hidden=false;u.removeAttribute('aria-hidden')})};const off=o=>{if(o.readyState===0&&o.networkState!==2)return;const s=o.getAttribute('src');o.pause();o.removeAttribute('src');o.load();if(s!==null)o.setAttribute('src',s);const f=o.closest('figure');if(f)f.classList.remove('started')};let m='system';try{m=localStorage.getItem(k)||m}catch(e){}r.dataset.theme=m;d.addEventListener('error',e=>{const t=e.target;if(t instanceof Element&&t.matches('figure img,figure video,figure source'))bad(t)},true);d.addEventListener('play',e=>{const v=e.target;if(!(v instanceof HTMLVideoElement))return;const f=v.closest('figure');if(f)f.classList.add('started');d.querySelectorAll('video').forEach(o=>{if(o!==v)off(o)})},true);const scan=()=>{d.querySelectorAll('figure img').forEach(i=>{if(i.complete&&i.naturalWidth===0)bad(i)});d.querySelectorAll('figure video').forEach(v=>{if(v.error||(v.networkState===3&&v.currentSrc))bad(v)})};d.addEventListener('DOMContentLoaded',()=>{set(r.dataset.theme);const t=d.getElementById('theme');if(t)t.hidden=false;scan()});addEventListener('load',scan);d.addEventListener('click',e=>{const b=e.target.closest('[data-theme-set]');if(b){set(b.dataset.themeSet);try{localStorage.setItem(k,b.dataset.themeSet)}catch(e){}return}const a=e.target.closest('a[data-v]');if(!a)return;const v=d.getElementById(a.dataset.v);if(!v||v.closest('.broken'))return;e.preventDefault();if(a.closest('figure')!==v.closest('figure'))v.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});const go=()=>{v.currentTime=Number(a.dataset.t);v.play().catch(()=>{})};if(v.readyState>0)go();else{v.addEventListener('loadedmetadata',go,{once:true});v.play().catch(()=>{})}})})();`;

/** Built outside `html` so no formatter ever adds whitespace inside: the hash is of exact text. */
const scriptTag = new Markup(`<script>${REPORT_SCRIPT}</script>`);

/**
 * Nothing loads from the network. Images and video load from the run folder by relative path
 * (`'self'`, and `file:` for a report opened from disk); styles are inline; the only script is
 * {@link REPORT_SCRIPT}, by its hash.
 */
export const REPORT_CSP =
  "default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; " +
  `style-src 'unsafe-inline'; script-src ${cspHash(REPORT_SCRIPT)}; base-uri 'none'; form-action 'none'`;

/* One distinct shape per status, so a status never depends on color alone. */
const icons: Record<CaseStatus | 'done' | 'skipped' | 'pen' | 'chip' | 'play', Markup> = {
  passed: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  failed: html`<path d="M5 5l6 6M11 5l-6 6" />`,
  blocked: html`<path d="M4 8h8" />`,
  not_verified: html`<circle cx="8" cy="8" r="4.5" stroke-dasharray="2 2.2" />`,
  done: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  skipped: html``,
  pen: html`<path d="M3 13l1-3.5 6.5-6.5 2.5 2.5-6.5 6.5zM9.5 4l2.5 2.5" />`,
  chip: html`<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" /><path d="M6 6.5h4M6 9.5h4" />`,
  play: html`<path d="M5 3.5l7.5 4.5-7.5 4.5z" />`,
};

const icon = (kind: keyof typeof icons, extraClass = '') =>
  html`<svg class="icon ${extraClass}" viewBox="0 0 16 16" aria-hidden="true">${icons[kind]}</svg>`;

const badge = (status: CaseStatus) =>
  html`<span class="badge s-${status}">${icon(status)}<span>${statusLabel[status]}</span></span>`;

/** Who wrote a part of the page: the agent's write-up, or code that ran the browser. */
const byAgent = html`<span class="by by-agent">${icon('pen')}Agent's write-up</span>`;
const byCode = html`<span class="by by-code">${icon('chip')}Decided by code</span>`;

const textParts = (parts: ReadonlyArray<TextPart>) =>
  parts.map((part) =>
    part.kind === 'text'
      ? html`${part.text}`
      : part.kind === 'value'
        ? html`<q class="value">${part.text}</q>`
        : html`<code>${part.text}</code>`,
  );

const caseAnchor = (id: string) => `case-${id}`;
const videoId = (entry: CaseEntry) => `video-${entry.id}`;

/**
 * A timecode: a link that opens the video at that time, which the page's script turns into a seek
 * of the case's own player. The time is in the text either way.
 */
const timecode = (video: VideoView | undefined, entry: CaseEntry, ms: number, label?: string) => {
  const href = safeRelative(video?.path);
  const text = formatTimecode(ms);
  if (href === undefined) return html`<span class="tc off">${text}</span>`;
  const t = fragmentSeconds(ms);
  return html`<a
    class="tc"
    href="${`${href}#t=${t}`}"
    data-v="${videoId(entry)}"
    data-t="${t}"
    aria-label="${`Play the video from ${text}${label ? `: ${label}` : ''}`}"
    >${text}</a
  >`;
};

const stepStateLabel: Record<StepState, string> = {
  done: 'Ran',
  decided: 'Decided the result',
  'not-run': 'Not run',
  unknown: '',
};

/** The files an upload step sends: name, size once it ran, and what the job says each is. */
const uploadFiles = (step: CaseView['steps'][number]) => {
  const files = uploadNotes(step.step, step.timing?.files);
  return files.length === 0
    ? ''
    : html`<span class="step-files"
        >${files.map(
          (file) =>
            html`<span class="step-file"
              ><code>${file.name}</code>${
                file.size !== undefined
                  ? html` <span class="note">${formatBytes(file.size)}</span>`
                  : ''
              }${
                file.note !== undefined ? html` <span class="note">(${file.note})</span>` : ''
              }${file.about !== undefined ? html`: ${file.about}` : ''}</span
            >`,
        )}</span
      >`;
};

const stepRow = (view: CaseView, step: CaseView['steps'][number]) => {
  const wait = waitNote(step.step, step.state === 'done' || step.state === 'decided');
  const marker =
    step.state === 'decided'
      ? icon(view.entry.status)
      : step.state === 'done'
        ? icon('done')
        : icon('skipped');
  return html`<li
    class="step st-${step.state}${step.state === 'decided' ? ` s-${view.entry.status}` : ''}"
    ${step.state === 'decided' ? html` aria-current="step"` : ''}
  >
    <span class="step-n">${step.index}</span>
    <span class="step-mark">${marker}</span>
    <span class="step-text"
      >${textParts(stepParts(step.step))}${
        step.implicit
          ? html` <span class="note">(added: every case starts at the job URL)</span>`
          : ''
      }${wait !== undefined ? html` <span class="note">(${wait})</span>` : ''}${uploadFiles(step)}</span
    >
    <span class="step-time"
      >${step.timing ? timecode(view.video, view.entry, step.timing.startMs) : ''}</span
    >
    ${stepStateLabel[step.state] ? html`<span class="step-state">${stepStateLabel[step.state]}</span>` : ''}
  </li>`;
};

const shotCaption = (view: CaseView, shot: ShotView) => {
  const name = view.entry.evidenceNames?.[shot.path] ?? shot.shot?.name;
  if (name !== undefined) return name;
  // Older runs have no names; their file names were `<name>.png` or `<case>-<name>.png`.
  const file = shot.path.split('/').at(-1) ?? shot.path;
  return file
    .replace(new RegExp(`^${view.entry.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-`), '')
    .replace(/\.png$/, '');
};

const pct = (n: number, of: number) => `${Math.round((n / of) * 1e6) / 1e4}%`;

/** A box over the part of an image a frame shows, as CSS percentages of that part. */
const boxStyle = (box: Box, frame: Box) =>
  `left:${pct(box.x - frame.x, frame.width)};top:${pct(box.y - frame.y, frame.height)};` +
  `width:${pct(box.width, frame.width)};height:${pct(box.height, frame.height)}`;

/** A box to draw: one of the agent's highlights, or the element a step acted on. */
interface Overlay {
  readonly kind: 'red' | 'green' | 'step';
  readonly box: Box;
  /** Where its element's text and images are inside it, when known: a crop keeps them in. */
  readonly content?: Box | undefined;
  readonly label: string;
}

/*
 * Sizes of what is drawn over a frame, in CSS pixels, for a frame `f` CSS pixels wide: the same
 * as the styles work out with container units (`.mk`, `.mk-n`), so labels are placed where they
 * will be. Lines and labels get thinner and smaller on narrow frames, down to a readable least.
 */
const clamp = (least: number, value: number, most: number) =>
  Math.min(most, Math.max(least, value));
/** How far a box's line and its rings reach outside the element: gap, line, outer rings. */
const reach = (f: number) => clamp(1, 0.0025 * f, 2) + clamp(1.5, 0.004 * f, 3) + 2;
/** A label: bold text with its padding and ring. */
const labelSize = (text: string, f: number) => {
  const font = clamp(10, 0.02 * f, 12);
  return { width: text.length * 0.62 * font + font + 3, height: font * 1.4 + 5 };
};
/** How far a label sits from the outer ring of its box. */
const LABEL_GAP = 4;

/**
 * The sides of `box` that are cut by the frame (`cut-*`: the element goes on past it, so its line
 * there is not shown) or, where the frame shows it whole, on the edge of the image (`fl-*`: no
 * room outside, so its line there is drawn inside). A side the frame cuts is never drawn, even
 * when the element reaches the image's edge further on: a line there would cover what is marked
 * and say the element ends where it does not. Labels line up with the frame's edge on either.
 */
const edgeSides = (box: Box, frame: Box, width: number, height: number) => {
  const side = (name: string, pastFrame: boolean, atImage: boolean) =>
    pastFrame ? ` cut-${name}` : atImage ? ` fl-${name}` : '';
  const [right, bottom] = [box.x + box.width, box.y + box.height];
  return [
    side('l', box.x < frame.x - 0.5, box.x <= 0.5),
    side('t', box.y < frame.y - 0.5, box.y <= 0.5),
    side('r', right > frame.x + frame.width + 0.5, right >= width - 0.5),
    side('b', bottom > frame.y + frame.height + 0.5, bottom >= height - 0.5),
  ].join('');
};

/**
 * The boxes over the part of an image a frame shows (`frame`, in image pixels): each over its
 * element, with its line drawn outside it, and its label outside that, clear of the other boxes
 * and off the page's other `elements` where it can be. Labels are placed for the narrowest the
 * frame is shown (`minWidth` CSS pixels), where they take most of the image.
 */
const overlays = (
  items: ReadonlyArray<Overlay>,
  frame: Box,
  size: { readonly width: number; readonly height: number },
  minWidth: number,
  elements: ReadonlyArray<Box>,
) => {
  const scale = frame.width / minWidth;
  const inFrame = (box: Box) => {
    const part = clipBox(box, frame);
    return { ...part, x: part.x - frame.x, y: part.y - frame.y };
  };
  const boxes = items.map((item) => clipBox(item.box, frame));
  const places = placeLabels(
    frame,
    items.map((item) => {
      const label = labelSize(item.label, minWidth);
      return {
        box: inFrame(outsetBox(item.box, reach(minWidth) * scale)),
        label: { width: label.width * scale, height: label.height * scale },
        // The step's label goes below its element when it can: a step acts mostly on fields and
        // buttons, with their own labels above; and it keeps clear of the agent's numbers above.
        prefer: item.kind === 'step' ? ('below' as const) : ('above' as const),
      };
    }),
    LABEL_GAP * scale,
    elements.map(inFrame).filter((box) => box.width > 0 && box.height > 0),
  );
  return items.map((item, i) => {
    const { spot, shift } = places[i]!;
    // A shift is in image pixels; labels have a CSS size, so it goes back to CSS pixels.
    return html`<span
      class="${`mk mk-${item.kind}${edgeSides(item.box, frame, size.width, size.height)}`}"
      style="${boxStyle(boxes[i]!, frame)}"
      ><span
        class="mk-n at-${spot}"
        ${shift > 0 ? html` style="${`margin-left:${Math.round(shift / scale)}px`}"` : ''}
        >${item.label}</span
      ></span
    >`;
  });
};

/** The image in a frame that shows only `frame`'s part of it, scaled up to fill the frame. */
const zoomedStyle = (frame: Box, imageWidth: number) =>
  `width:${pct(imageWidth, frame.width)};left:${pct(-frame.x, frame.width)};top:${pct(-frame.y, frame.height)}`;

const markWord = { red: 'Problem', green: 'As expected' } as const;

/** Where to open a report whose screenshots or video cannot load. */
const OPEN_FROM_RUN_FOLDER = 'Open this report from its run folder in a browser';

/**
 * What a screenshot's frame says when its image cannot load. It lies under the image, so without
 * script it shows only then; the page's script also hides the boxes drawn over the frame and lets
 * assistive technology read it.
 */
const unloadedShot = (href: string) =>
  html`<span class="unloaded" aria-hidden="true"
    ><strong>Screenshot didn't load:</strong> <code>${href}</code>. ${OPEN_FROM_RUN_FOLDER}.</span
  >`;

const sameCrop = (a: Box | undefined, b: Box | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height);

/**
 * The frames a screenshot is shown in: zoomed in on its boxes (whole when it has none, or they
 * take most of it), with the boxes drawn over the untouched image, linking to `link`. One frame,
 * or one for wide and one for narrow figures when their crops differ.
 */
const framesOf = (options: {
  readonly src: string;
  readonly link: string;
  /** Opens the image itself in a new tab, not a place in the report. */
  readonly external: boolean;
  readonly size: { readonly width: number; readonly height: number } | undefined;
  readonly items: ReadonlyArray<Overlay>;
  readonly elements: ReadonlyArray<Box>;
  readonly alt: (zoomed: boolean) => string;
}) => {
  const { src, link, external, size, items, elements, alt } = options;
  const boxes = items.map((item) => ({ ...item.box, content: item.content }));
  const [wide, narrow] = size
    ? [WIDE, NARROW].map((crop) => cropAround(size.width, size.height, boxes, crop))
    : [undefined, undefined];
  const variants = sameCrop(wide, narrow)
    ? [{ crop: wide, variant: '', min: NARROW.frame }]
    : [
        { crop: wide, variant: ' v-wide', min: WIDE.frame },
        { crop: narrow, variant: ' v-narrow', min: NARROW.frame },
      ];
  const frames = variants.map(({ crop, variant, min }) => {
    const frame =
      crop ?? (size ? { x: 0, y: 0, width: size.width, height: size.height } : undefined);
    return html`<a
      class="${`frame${crop ? ' zoom' : ''}${variant}`}"
      href="${link}"
      ${external ? html` target="_blank" rel="noopener"` : ''}
      ${frame ? html` style="${`aspect-ratio:${frame.width} / ${frame.height}`}"` : ''}
      >${unloadedShot(src)}<img
        src="${src}"
        alt="${alt(crop !== undefined)}"
        loading="lazy"
        ${crop && size ? html` style="${zoomedStyle(crop, size.width)}"` : ''}
      />${size && frame ? overlays(items, frame, size, min, elements) : ''}</a
    >`;
  });
  /** The note that a frame is zoomed in, for each frame that is. */
  const zoomed = variants
    .filter(({ crop }) => crop !== undefined)
    .map(
      ({ variant }) => html` <span class="${`zoomed${variant}`}">(zoomed in; opens whole)</span>`,
    );
  return { frames, zoomed };
};

/**
 * A screenshot with its marks drawn over the untouched image: the agent's numbered red and green
 * highlights, and (dashed) the element the step acted on. A screenshot with marks zooms in on
 * them; the image file is the same, and opens whole. A checkbox shows and hides the marks, with
 * no script. Below it, what each mark is, including the ones that could not be placed.
 */
const shotFigure = (view: CaseView, shot: ShotView, prominent: boolean) => {
  const href = safeRelative(shot.path);
  const caption = prominent ? 'The page when the case stopped' : shotCaption(view, shot);
  if (href === undefined)
    return html`<figure class="shot missing">
      <figcaption>${caption}: ${shot.path} (not shown)</figcaption>
    </figure>`;
  const record = shot.shot;
  const size = record && record.width > 0 && record.height > 0 ? record : undefined;
  const measured = size && record?.target;
  // Older runs could record a box off the image; it is said in words instead of drawn.
  const targetBox =
    measured && clampBox(measured, size.width, size.height) !== undefined ? measured : undefined;
  const targetProblem =
    targetBox === undefined
      ? (record?.targetProblem ??
        (measured ? 'the element was outside this screenshot' : undefined))
      : undefined;
  const placed = shot.marks.map((mark, i) => ({ mark, n: i + 1 }));
  const drawn = size ? placed.filter(({ mark }) => mark.box !== undefined) : [];
  const toggleId = `marks-${record?.id ?? href.replace(/[^A-Za-z0-9]/g, '-')}`;
  const hasMarks = drawn.length > 0 || targetBox !== undefined;
  const items: ReadonlyArray<Overlay> = [
    ...drawn.map(({ mark, n }) => ({
      kind: mark.mark,
      box: mark.box!,
      content: mark.content,
      label: String(n),
    })),
    ...(targetBox
      ? [
          {
            kind: 'step' as const,
            box: targetBox,
            content: contentWithin(record?.targetContent, targetBox),
            label: `Step ${record?.step}`,
          },
        ]
      : []),
  ];
  const on =
    drawn.length > 0
      ? `its ${drawn.length === 1 ? 'marked element' : 'marked elements'}`
      : `the element step ${record?.step} acted on`;
  const { frames, zoomed } = framesOf({
    src: href,
    link: href,
    external: true,
    size,
    items,
    elements: shot.elements,
    alt: (zoom) =>
      `Screenshot: ${caption}${zoom ? `, zoomed in on ${on}` : ''}${drawn.length > 0 ? `, with ${drawn.length} marked ${drawn.length === 1 ? 'element' : 'elements'}` : ''}`,
  });
  return html`<figure
    class="shot${prominent ? ' prominent' : ''}${shot.marks.length > 0 ? ' marked' : ''}"
  >
    ${hasMarks ? html`<input type="checkbox" class="mk-toggle" id="${toggleId}" checked />` : ''}
    ${frames}
    <figcaption>
      <span class="cap">
        <span>${caption}</span>
        ${record ? html`<span class="shot-id">${record.id}</span>` : ''}
        ${record?.atMs !== undefined ? timecode(view.video, view.entry, record.atMs) : ''}
        ${hasMarks ? html`<label class="mk-switch" for="${toggleId}">Marks</label>` : ''}
      </span>
      <span class="file"
        ><a href="${href}" target="_blank" rel="noopener">${href}</a>${zoomed}</span
      >
    </figcaption>
    ${
      placed.length > 0 || targetBox || targetProblem
        ? html`<ol class="mk-legend">
            ${targetBox ? html`<li class="lg-step" value="0"><span class="key"></span>Step ${record?.step} acted on this element <span class="note">(code)</span></li>` : ''}
            ${targetProblem ? html`<li class="lg-step unplaced" value="0"><span class="key"></span>Step ${record?.step} acted on an element not drawn here <span class="note">(code; not drawn: ${targetProblem})</span></li>` : ''}
            ${placed.map(({ mark, n }) => markLegend(mark, n))}
          </ol>`
        : ''
    }
  </figure>`;
};

const markLegend = (mark: PlacedMark, n: number) =>
  html`<li class="lg-${mark.mark}${mark.box ? '' : ' unplaced'}" value="${n}">
    <span class="key">${n}</span>
    <span
      ><strong>${markWord[mark.mark]}</strong>${mark.note ? html`: ${mark.note}` : ''}
      <span class="note"
        >(${mark.target}${
          mark.box
            ? mark.ignored
              ? `; ${mark.ignored}`
              : ''
            : html`; not drawn: ${mark.problem ?? 'not found'}`
        })</span
      ></span
    >
  </li>`;

const list = (items: ReadonlyArray<string> | undefined) =>
  items && items.length > 0
    ? html`<ul>
        ${items.map((item) => html`<li>${item}</li>`)}
      </ul>`
    : html`<p class="note">Nothing noted.</p>`;

/** The agent's did / worked / didn't, key moments and unchecked observations for one case. */
const caseWriteUp = (view: CaseView) => {
  const written = view.findings;
  if (written === undefined) return '';
  const moments = written.keyMoments ?? [];
  const observed = written.observed ?? [];
  return html`<div class="agent writeup">
    <p class="agent-head">${byAgent}</p>
    <div class="outcome">
      <div class="did">
        <h4>What we did</h4>
        ${list(written.did)}
      </div>
      <div>
        <h4 class="ok">What worked</h4>
        ${list(written.worked)}
      </div>
      <div>
        <h4 class="bad">What didn't</h4>
        ${list(written.didnt)}
      </div>
    </div>
    ${
      moments.length > 0
        ? html`<h4>Key moments</h4>
            <ol class="moments">
              ${moments
                .toSorted((a, b) => a.ms - b.ms)
                .map(
                  (m) =>
                    html`<li>
                      ${timecode(view.video, view.entry, m.ms, m.label)}<span>${m.label}</span>
                    </li>`,
                )}
            </ol>`
        : ''
    }
    ${
      observed.length > 0
        ? html`<div class="observed">
            <h4>Observed, not checked by a step</h4>
            <ul>
              ${observed.map((o) => html`<li>${o}</li>`)}
            </ul>
          </div>`
        : ''
    }
  </div>`;
};

const videoBlock = (view: CaseView) => {
  const { video, entry } = view;
  if (video === undefined) return '';
  const href = safeRelative(video.path);
  const start = entry.startMs ?? 0;
  const problem = video.problem
    ? html`<p class="video-problem" role="note">
        <strong>Video missing or incomplete.</strong> ${video.problem}
      </p>`
    : '';
  if (href === undefined) return problem;
  const from = fragmentSeconds(start);
  return html`<figure class="player">
    <div class="screen">
      <video
        id="${videoId(entry)}"
        controls
        preload="none"
        playsinline
        src="${`${href}#t=${from}`}"
      ></video>
      <a
        class="play"
        href="${`${href}#t=${from}`}"
        data-v="${videoId(entry)}"
        data-t="${from}"
        aria-label="${`Play the video from ${formatTimecode(start)}, where this case starts`}"
        >${icon('play')}<span>Play from <strong>${formatTimecode(start)}</strong></span></a
      >
    </div>
    <p class="unloaded" hidden>
      <strong>Video didn't load:</strong> <a href="${href}">${href}</a>. ${OPEN_FROM_RUN_FOLDER}, or
      open the file directly.
    </p>
    <figcaption class="filebar">
      <span
        >Session ${video.session.number} video, from
        ${timecode(video, entry, start)}${
          entry.endMs !== undefined ? html` to ${formatTimecode(entry.endMs)}` : ''
        }</span
      >
      <a class="file" href="${href}">${href}</a>
    </figcaption>
    ${problem}
  </figure>`;
};

const caseSection = (view: CaseView, position: number) => {
  const { entry } = view;
  const open = entry.status !== 'passed';
  const steps = html`<ol class="steps">
    ${view.steps.map((step) => stepRow(view, step))}
  </ol>`;
  const success = view.spec?.success?.trim();
  const continued =
    entry.continuedFrom === undefined
      ? ''
      : html`<p class="continued">
          <span class="label">Continued</span> from case
          <a href="#${caseAnchor(entry.continuedFrom)}"><code>${entry.continuedFrom}</code></a
          >, on the page it ended on
        </p>`;
  return html`<section
    class="case s-${entry.status}"
    id="${caseAnchor(entry.id)}"
    aria-labelledby="${`${caseAnchor(entry.id)}-title`}"
  >
    <header class="case-head">
      <span class="case-n">${String(position).padStart(2, '0')}</span>
      <h3 id="${`${caseAnchor(entry.id)}-title`}">${entry.title}</h3>
      ${badge(entry.status)}
    </header>
    <p class="case-id">
      <code>${entry.id}</code
      >${view.spec ? '' : html` · <span class="note">no steps recorded for this case</span>`}
    </p>
    ${continued}${success ? html`<p class="success"><span class="label">Success looks like</span> ${success}</p>` : ''}
    ${entry.reason ? html`<p class="reason">${entry.reason}</p>` : ''} ${videoBlock(view)}
    ${caseWriteUp(view)} ${view.failureShot ? shotFigure(view, view.failureShot, true) : ''}
    ${
      view.otherShots.length > 0
        ? html`<h4 class="label">Screenshots</h4>
            <div class="shots">
              ${view.otherShots.map((shot) => shotFigure(view, shot, false))}
            </div>`
        : ''
    }
    ${
      view.steps.length === 0
        ? ''
        : open
          ? html`<h4 class="label">Steps ${byCode}</h4>
              ${steps}`
          : html`<details class="steps-toggle">
              <summary>
                ${view.steps.length} ${view.steps.length === 1 ? 'step' : 'steps'}, all ran
              </summary>
              ${steps}
            </details>`
    }
  </section>`;
};

/**
 * The counts in a sentence. With areas the agent did not test, a run whose cases all passed says
 * `7 of 7 cases passed · 3 areas not tested`, never that all passed.
 */
const verdict = (bundle: ReportBundle): string => {
  const { cases, state } = bundle.ledger;
  const passed = cases.filter((c: CaseEntry) => c.status === 'passed').length;
  if (state !== 'finished' && state !== 'errored')
    return `In progress: ${passed} of ${cases.length} passed so far`;
  const gaps = notTestedCount(bundle);
  if (state === 'finished' && passed === cases.length && gaps === undefined)
    return cases.length === 1 ? 'The case passed' : `All ${cases.length} cases passed`;
  return `${passed} of ${cases.length} ${cases.length === 1 ? 'case' : 'cases'} passed${gaps ? ` · ${gaps}` : ''}`;
};

/** What the agent did not test and why, by the counts, so a green run is not read as complete. */
const notTestedBlock = (bundle: ReportBundle) => {
  const items = bundle.findings?.notTested ?? [];
  if (items.length === 0) return '';
  return html`<section class="not-tested" id="not-tested" aria-labelledby="not-tested-title">
    <h2 id="not-tested-title">Not tested ${byAgent}</h2>
    <ul>
      ${items.map((item) => html`<li><strong>${item.what}</strong> <span class="why">${item.why}</span></li>`)}
    </ul>
  </section>`;
};

/** The counts and one row per case, all decided by code. */
const results = (bundle: ReportBundle, views: ReadonlyArray<CaseView>) => {
  const counts = countsOf(bundle.ledger.cases);
  const total = bundle.ledger.cases.length;
  const bar = statuses
    .filter((s) => counts[s] > 0)
    .map((s) => html`<span class="seg s-${s}" style="${`flex-grow:${counts[s]}`}"></span>`);
  return html`<div class="results" aria-labelledby="results-title">
    <h2 id="results-title" class="label">Results</h2>
    <div class="tiles">
      ${statuses.map(
        (s) =>
          html`<div class="tile s-${s}${counts[s] === 0 ? ' zero' : ''}">
            <span class="tile-count">${counts[s]}</span>
            <span class="tile-label">${icon(s)}${statusLabel[s]}</span>
          </div>`,
      )}
    </div>
    ${total > 0 ? html`<div class="bar" aria-hidden="true">${bar}</div>` : ''}
    <ol class="index">
      ${views.map(
        (view, i) =>
          html`<li class="s-${view.entry.status}">
            <a href="${`#${caseAnchor(view.entry.id)}`}"
              ><span class="case-n">${String(i + 1).padStart(2, '0')}</span
              ><span class="index-title">${view.entry.title}</span>${badge(view.entry.status)}</a
            >
          </li>`,
      )}
    </ol>
  </div>`;
};

/** A crop of a screenshot around its drawn marks, for a fix; it links to the case. */
const cropFigure = (view: CaseView, shot: ShotView) => {
  const record = shot.shot;
  const href = safeRelative(shot.path);
  const placed = shot.marks.map((mark, i) => ({ mark, n: i + 1 })).filter((p) => p.mark.box);
  if (!record || href === undefined || placed.length === 0) return '';
  const { frames } = framesOf({
    src: href,
    link: `#${caseAnchor(view.entry.id)}`,
    external: false,
    size: record.width > 0 && record.height > 0 ? record : undefined,
    items: placed.map(({ mark, n }) => ({
      kind: mark.mark,
      box: mark.box!,
      content: mark.content,
      label: String(n),
    })),
    elements: shot.elements,
    alt: () => `Part of screenshot ${record.id} of case ${view.entry.id}, with marks`,
  });
  return html`<figure class="crop">
    ${frames}
    <figcaption>
      ${placed.map(({ mark, n }) => html`<span class="lg-${mark.mark}"><span class="key">${n}</span>${mark.note ?? markWord[mark.mark]}</span>`)}
      <span class="note">Screenshot ${record.id}, case <code>${view.entry.id}</code></span>
    </figcaption>
  </figure>`;
};

/** The agent's fixes, most severe first, each with its cases (and their code-decided status). */
const fixesSection = (bundle: ReportBundle, views: ReadonlyArray<CaseView>) => {
  const fixes = fixesOf(bundle);
  if (bundle.findings === undefined) return '';
  const byId = new Map(views.map((v) => [v.entry.id, v]));
  return html`<section class="band agent-band" id="fix" aria-labelledby="fix-title">
    <div class="band-head">
      <h2 id="fix-title">What to fix</h2>
      ${byAgent}
    </div>
    ${
      fixes.length === 0
        ? html`<p class="note">The agent listed nothing to fix.</p>`
        : html`<p class="legend">
              Most severe first.
              <span class="lg-red"><span class="key"></span>Red marks a problem</span>
              <span class="lg-green"
                ><span class="key"></span>green marks what is as expected.</span
              >
            </p>
            <ol class="fixes">
              ${fixes.map((fix, i) => {
                const cases = fix.caseIds.flatMap((id) => byId.get(id) ?? []);
                const shown = cases
                  .flatMap((view) =>
                    [view.failureShot, ...view.otherShots]
                      .filter((s): s is ShotView => s !== undefined)
                      .filter((s) => s.marks.some((m) => m.box))
                      .map((shot) => ({ view, shot })),
                  )
                  .toSorted(
                    (a, b) =>
                      Number(b.shot.marks.some((m) => m.mark === 'red')) -
                      Number(a.shot.marks.some((m) => m.mark === 'red')),
                  )[0];
                return html`<li class="fix">
                  <div class="rail">
                    <span class="rank">${i + 1}</span>
                    <span class="sev sev-${fix.severity}">${severityLabel[fix.severity]}</span>
                  </div>
                  <div class="fix-body">
                    <h3>${fix.title}</h3>
                    <p>${fix.why}</p>
                    <p class="fix-cases">
                      ${cases.map(
                        (view) =>
                          html`<a href="${`#${caseAnchor(view.entry.id)}`}">${view.entry.title}</a>
                            ${badge(view.entry.status)}`,
                      )}
                    </p>
                    ${shown ? cropFigure(shown.view, shown.shot) : ''}
                  </div>
                </li>`;
              })}
            </ol>`
    }
  </section>`;
};

const metaItem = (term: string, value: Value) =>
  html`<div>
    <dt>${term}</dt>
    <dd>${value}</dd>
  </div>`;

const videoSummary = (bundle: ReportBundle) => {
  const sessions = bundle.ledger.sessions ?? [];
  if (sessions.length === 0) return html`<span class="note">none recorded</span>`;
  return sessions.map((session) => {
    const href = safeRelative(session.video);
    const length =
      session.videoDurationMs !== undefined ? ` (${formatTimecode(session.videoDurationMs)})` : '';
    return html`<span class="video-line"
      >${href ? html`<a href="${href}">${href}</a>${length}` : html`<span class="note">no video</span>`}${
        session.videoProblem || !href
          ? html` <span class="warn"
              >Video missing or incomplete:
              ${session.videoProblem ?? 'the video file was not saved.'}</span
            >`
          : ''
      }</span
    >`;
  });
};

const themeSwitch = html`<div class="theme" id="theme" role="group" aria-label="Color theme" hidden>
  <button type="button" data-theme-set="light" aria-pressed="false">Light</button
  ><button type="button" data-theme-set="dark" aria-pressed="false">Dark</button
  ><button type="button" data-theme-set="system" aria-pressed="true">System</button>
</div>`;

/**
 * A self-contained HTML report: inline CSS, one tiny inline script, no fonts or network.
 * Screenshots and the video are linked by paths relative to the run folder, so the page works from
 * disk and after the folder is zipped or moved. Code lays out every part and decides every status;
 * the agent's write-up, when it submitted one, fills fixed slots and is labelled as its own.
 * Every piece of text from the job, the page or the agent is escaped.
 */
export const renderHtmlReport = (bundle: ReportBundle): string => {
  const { spec, ledger, summary, findings } = bundle;
  const views = caseViews(bundle);
  const ended = ledger.state === 'finished' || ledger.state === 'errored';
  const allPassed = ledger.state === 'finished' && ledger.cases.every((c) => c.status === 'passed');
  const untested = notTestedCount(bundle) !== undefined;
  const instructions = spec.instructions?.trim();
  const duration = durationOf(bundle.startedAt, bundle.finishedAt);
  const host = URL.canParse(spec.url) ? new URL(spec.url).host : spec.url;
  const nextTests = findings?.nextTests ?? [];
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}" />
        <title>
          ${`${findings?.headline ?? verdict(bundle)} · screw-bugs report ${bundle.jobId}`}
        </title>
        <style>
          ${new Markup(styles)}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`page device-${bundle.device.kind}`}">
          <header class="masthead">
            <span class="brand">screw-bugs <span class="brand-sub">QA report</span></span>
            <span class="job"><code>${bundle.jobId}</code></span>
            ${themeSwitch}
          </header>

          <section class="intro">
            <p class="kicker">${host} · ${bundle.device.label} · ${formatTime(bundle.startedAt)}</p>
            ${
              findings
                ? html`<div class="agent headline-block">
                    ${byAgent}
                    <h1 class="headline">${findings.headline}</h1>
                  </div>`
                : html`<h1 class="headline">${verdict(bundle)}</h1>`
            }
            <p class="standfirst">${summary.text}</p>
            ${summary.derived ? html`<p class="derived">Summarized from case titles</p>` : ''}
            ${
              instructions
                ? html`<blockquote class="asked">
                    <p class="label">Asked</p>
                    <p class="asked-text">${instructions}</p>
                  </blockquote>`
                : ''
            }
            <p class="verdict ${allPassed ? (untested ? 'partial' : 'good') : ended ? 'bad' : ''}">
              ${byCode} ${verdict(bundle)}
            </p>
            ${notTestedBlock(bundle)}
            ${
              ledger.error
                ? html`<div class="alert" role="note">
                    <strong>The run stopped early.</strong> ${ledger.error}
                  </div>`
                : ''
            }
            ${results(bundle, views)}
          </section>

          ${fixesSection(bundle, views)}

          <section class="details" aria-labelledby="details-title">
            <h2 id="details-title" class="label">Run details ${byCode}</h2>
            <dl class="meta">
              ${metaItem('Target', isWebUrl(spec.url) ? html`<a href="${spec.url}" rel="noopener noreferrer">${spec.url}</a>` : spec.url)}
              ${metaItem('Job state', html`<span class="state state-${ledger.state}">${ledger.state.replaceAll('_', ' ')}</span>`)}
              ${metaItem('Device', bundle.device.label)}
              ${metaItem('Started', html`<time datetime="${bundle.startedAt}">${formatTime(bundle.startedAt)}</time>`)}
              ${metaItem(
                'Finished',
                bundle.finishedAt
                  ? html`<time datetime="${bundle.finishedAt}"
                      >${formatTime(bundle.finishedAt)}</time
                    >`
                  : html`<span class="note">not yet</span>`,
              )}
              ${metaItem('Duration', duration ?? html`<span class="note">n/a</span>`)}
              ${metaItem('Video', videoSummary(bundle))}
              ${metaItem('screw-bugs', ledger.version ?? html`<span class="note">unknown</span>`)}
            </dl>
            ${ledger.sessions && ledger.sessions.length > 0 ? html`<p class="session-note">${SESSION_NOTE}</p>` : ''}
          </section>

          <section class="cases" aria-labelledby="cases-title">
            <h2 id="cases-title" class="label">Cases</h2>
            ${views.map((view, i) => caseSection(view, i + 1))}
          </section>

          ${
            nextTests.length > 0
              ? html`<section class="band agent-band" id="next" aria-labelledby="next-title">
                  <div class="band-head">
                    <h2 id="next-title">What to test next</h2>
                    ${byAgent}
                  </div>
                  <ol class="next">
                    ${nextTests.map((t) => html`<li>${t}</li>`)}
                  </ol>
                </section>`
              : ''
          }

          <footer class="foot">
            <p>
              <strong>Statuses decided by code in a real browser; write-up by the agent.</strong>
              ${findings ? '' : html`The agent has not submitted a write-up for this run.`}
            </p>
            <p>
              Raw data: <a href="${bundle.files.ledger}">${bundle.files.ledger}</a> ·
              <a href="${runFiles.job}">${runFiles.job}</a> ·
              <a href="${runFiles.evidence}">${runFiles.evidence}</a>${
                findings ? html` · <a href="${runFiles.findings}">${runFiles.findings}</a>` : ''
              }
            </p>
          </footer>
        </div>
      </body>
    </html> `;
  return page.value;
};

/** The report module's renderer, for the engine to write a run's report. */
export const ReportRendererHtml = Layer.succeed(ReportRenderer, {
  html: (bundle) => renderHtmlReport(bundle),
});
