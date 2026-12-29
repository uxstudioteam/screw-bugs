import { metaAttributes } from './feedback.js';
import { clampBox, clipBox, contentWithin, outsetBox, placeLabels } from '../core/index.js';
import type { Box, PlacedMark } from '../schema/index.js';
import type { Assets } from './assets.js';
import { html, icon, Markup, safeRelative } from './markup.js';
import {
  type CaseShot,
  type CaseView,
  CROP_NARROW as NARROW,
  CROP_EVIDENCE as EVIDENCE,
  CROP_WIDE as WIDE,
  cropAround,
  type ShotView,
} from './view.js';

/*
 * Screenshots as the report shows them: each image untouched, with what code knows about it drawn
 * over it: the agent's highlights (numbered, red or green) where code placed them, and (dashed) the
 * element the step acted on, measured as it ran. Nothing is drawn where it was not placed or
 * measured; the legend says why instead.
 */

const pct = (n: number, of: number) => `${Math.round((n / of) * 1e6) / 1e4}%`;

/** A box over the part of an image a frame shows, as CSS percentages of that part. */
const boxStyle = (box: Box, frame: Box) =>
  `left:${pct(box.x - frame.x, frame.width)};top:${pct(box.y - frame.y, frame.height)};` +
  `width:${pct(box.width, frame.width)};height:${pct(box.height, frame.height)}`;

/** A box to draw: one of the agent's highlights, or the element a step acted on. */
export interface Overlay {
  readonly kind: 'red' | 'green' | 'step';
  readonly box: Box;
  /** Where its element's text and images are inside it, when known: a crop keeps them in. */
  readonly content?: Box | undefined;
  readonly label: string;
  /**
   * The whole element, when `box` is only the part of it the agent marked (its `region`): drawn
   * dashed and thin, so the part reads as inside the element code found.
   */
  readonly outline?: Box | undefined;
}

/*
 * Sizes of what is drawn over a frame, in CSS pixels, for a frame `f` CSS pixels wide: the same
 * as the styles work out with container units (`.mk`, `.mk-n`), so labels are placed where they
 * will be. Lines get thinner on narrow frames, down to a readable least; labels are the 12 px of
 * the type scale.
 */
const clamp = (least: number, value: number, most: number) =>
  Math.min(most, Math.max(least, value));
/** How far a box's line and its rings reach outside the element: gap, line, outer rings. */
const reach = (f: number) => clamp(1, 0.0025 * f, 2) + clamp(1.5, 0.004 * f, 3) + 2;
/** A label: bold text with its padding and ring. */
const labelSize = (text: string, _f: number) => {
  const font = 12;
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
    const outline = item.outline === undefined ? undefined : clipBox(item.outline, frame);
    // A shift is in image pixels; labels have a CSS size, so it goes back to CSS pixels.
    return html`${
        outline !== undefined && outline.width > 0 && outline.height > 0
          ? html`<span
              class="${`mk-el mk-${item.kind}`}"
              style="${boxStyle(outline, frame)}"
              aria-hidden="true"
            ></span>`
          : ''
      }<span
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

export const markWord = { red: 'Problem', green: 'As expected' } as const;

/** Where to open a report whose screenshots or video cannot load. */
export const OPEN_FROM_RUN_FOLDER = 'Open this report from its run folder in a browser';

/**
 * What a screenshot's frame says when its image cannot load. It lies under the image, so without
 * script it shows through. With script it stays hidden until an error also hides the boxes.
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
 * The frames a screenshot is shown in: zoomed in on its boxes (whole when it has none, they take
 * most of it, or `whole` is asked for), with the boxes drawn over the untouched image. A frame that
 * opens the viewer is a button (the page's script opens it), never a link: a screenshot never opens
 * in a tab. One frame, or one for wide and one for narrow figures when their crops differ.
 */
export const framesOf = (options: {
  readonly src: string;
  /** The image's path in the run folder, as the page says it when the image cannot load. */
  readonly file: string;
  /** `viewer`: a button that opens the report's viewer; `none`: the image alone (in the viewer). */
  readonly opens: 'viewer' | 'none';
  readonly size: { readonly width: number; readonly height: number } | undefined;
  readonly items: ReadonlyArray<Overlay>;
  readonly elements: ReadonlyArray<Box>;
  readonly alt: (zoomed: boolean) => string;
  /** Show the whole image, never a crop. */
  readonly whole?: boolean;
  /** More attributes for each frame, such as what the page's script opens with it. */
  readonly attrs?: Markup;
  /**
   * Zoom in on these items only (the rest are still drawn where the crop shows them), in one
   * frame at the image's own shape, so frames shown side by side line up.
   */
  readonly focus?: ReadonlyArray<Overlay>;
}) => {
  const { src, size, elements, alt, focus } = options;
  const tag = new Markup(options.opens === 'viewer' ? 'button' : 'span');
  const boxes = (focus ?? options.items).map((item) => ({ ...item.box, content: item.content }));
  const [wide, narrow] =
    size && options.whole !== true
      ? focus !== undefined
        ? [cropAround(size.width, size.height, boxes, EVIDENCE)].map(
            (crop) => crop && inShape(crop, size),
          )
        : [WIDE, NARROW].map((crop) => cropAround(size.width, size.height, boxes, crop))
      : [undefined, undefined];
  // Items the crop leaves wholly out are not drawn at its edge.
  const shows = (crop: Box | undefined) => (item: Overlay) =>
    crop === undefined || clipBox(item.box, crop).width * clipBox(item.box, crop).height > 0;
  const variants =
    sameCrop(wide, narrow) || focus !== undefined
      ? [{ crop: wide, variant: '', min: options.whole ? WIDE.frame : NARROW.frame }]
      : [
          { crop: wide, variant: ' v-wide', min: WIDE.frame },
          { crop: narrow, variant: ' v-narrow', min: NARROW.frame },
        ];
  const frames = variants.map(({ crop, variant, min }) => {
    const frame =
      crop ?? (size ? { x: 0, y: 0, width: size.width, height: size.height } : undefined);
    // WebKit can skip a lazy image whose negative offset puts its zero-height box outside the
    // crop. Give it the whole image's aspect ratio before it loads.
    const zoom =
      crop && size
        ? html`width="${size.width}" height="${size.height}"
          style="${zoomedStyle(crop, size.width)}"`
        : '';
    return html`<${tag}
      ${options.opens === 'viewer' ? new Markup('type="button"') : ''}
      class="${`frame${crop ? ' zoom' : ''}${variant}`}"
      ${frame ? html` style="${`aspect-ratio:${frame.width} / ${frame.height}`}"` : ''}
      ${options.attrs ?? ''}
      >${unloadedShot(options.file)}<img
        src="${src}"
        alt="${alt(crop !== undefined)}"
        loading="lazy"
        ${zoom}
      />${size && frame ? overlays(options.items.filter(shows(crop)), frame, size, min, elements) : ''}</${tag}
    >`;
  });
  /** The note that a frame is zoomed in, for each frame that is. */
  const zoomed = variants
    .filter(({ crop }) => crop !== undefined)
    .map(
      ({ variant }) =>
        html` <span class="${`zoomed${variant}`}">(zoomed in; opens whole in the viewer)</span>`,
    );
  return { frames, zoomed };
};

/**
 * `crop` grown to the image's own shape around its middle, inside the image, so that crops of the
 * screenshots of one run are all one shape. As it was when the image is too small for that.
 */
const inShape = (crop: Box, size: { readonly width: number; readonly height: number }): Box => {
  const shape = size.width / size.height;
  const [w, h] =
    crop.width / crop.height < shape
      ? [Math.min(size.width, crop.height * shape), crop.height]
      : [crop.width, Math.min(size.height, crop.width / shape)];
  const at = (start: number, from: number, to: number, of: number) =>
    Math.round(Math.min(Math.max(0, start + from / 2 - to / 2), of - to));
  return {
    x: at(crop.x, crop.width, w, size.width),
    y: at(crop.y, crop.height, h, size.height),
    width: Math.round(w),
    height: Math.round(h),
  };
};

/** What is drawn over a screenshot, and what is said instead where nothing could be drawn. */
const shotMarks = (shot: ShotView) => {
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
  const items: ReadonlyArray<Overlay> = [
    ...drawn.map(({ mark, n }) => ({
      kind: mark.mark,
      box: mark.part ?? mark.box!,
      content: mark.part === undefined ? mark.content : undefined,
      label: String(n),
      outline: mark.part === undefined ? undefined : mark.box,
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
  return { record, size, targetBox, targetProblem, placed, drawn, items };
};

const markLegend = (mark: PlacedMark, n: number) =>
  html`<li class="lg-${mark.mark}${mark.box ? '' : ' unplaced'}" value="${n}">
    <span class="key">${n}</span>
    <span
      ><strong>${markWord[mark.mark]}</strong>${mark.note ? html`: ${mark.note}` : ''}
      <span class="note"
        >(${mark.part ? 'part of ' : ''}${mark.target}${
          mark.box
            ? mark.ignored
              ? `; ${mark.ignored}`
              : ''
            : html`; not drawn: ${mark.problem ?? 'not found'}`
        })</span
      ></span
    >
  </li>`;

/** The legend of a screenshot's marks, including the ones that could not be drawn. */
const legendOf = (marks: ReturnType<typeof shotMarks>) => {
  const { record, targetBox, targetProblem, placed } = marks;
  return placed.length > 0 || targetBox || targetProblem
    ? html`<ol class="mk-legend">
        ${targetBox ? html`<li class="lg-step" value="0"><span class="key"></span>Step ${record?.step} acted on this element <span class="note">(code)</span></li>` : ''}
        ${targetProblem ? html`<li class="lg-step unplaced" value="0"><span class="key"></span>Step ${record?.step} acted on an element not drawn here <span class="note">(code; not drawn: ${targetProblem})</span></li>` : ''}
        ${placed.map(({ mark, n }) => markLegend(mark, n))}
      </ol>`
    : '';
};

/** What a shot is called in the viewer: `Actual`, `Expected`, or the step it was taken at. */
export const shotCaption = (shot: CaseShot): string =>
  shot.role === 'actual'
    ? 'Actual'
    : shot.role === 'expected'
      ? 'Expected'
      : (shot.step ?? shot.name);

/**
 * A screenshot in a case card: a frame zoomed in on its marks (whole when it has none) that opens
 * the screenshot viewer at it (`n`, its place in the case), or the image itself without script.
 * `large` ones carry their label under them, except Actual with no Expected beside it (`paired`):
 * every screenshot is of the page as it was, so alone it needs no label.
 */
export const cardShot = (
  view: CaseView,
  shot: CaseShot,
  n: number,
  large: boolean,
  assets: Assets,
  paired = false,
) => {
  const file = safeRelative(shot.shot.path);
  const label = shotCaption(shot);
  if (file === undefined)
    return html`<span class="thumb missing">${label}: ${shot.shot.path} (not shown)</span>`;
  const href = assets.url(file);
  const marks = shotMarks(shot.shot);
  const { frames } = framesOf({
    src: href,
    file,
    opens: 'viewer',
    size: marks.size,
    items: large ? marks.items : [],
    elements: shot.shot.elements,
    alt: (zoom) =>
      `Screenshot of case ${view.entry.title}: ${label}${shot.role === 'shot' ? '' : ` (${shot.step ?? shot.name})`}${zoom ? ', zoomed in on its marks' : ''}`,
    attrs: html` data-shot="${String(n)}"`,
  });
  const fb = metaAttributes(assets.meta, { shot: shot.shot.shot?.id });
  const attrs = html`class="${`shot thumb${large ? ' large' : ''} role-${shot.role}`}"${fb}`;
  return html`<figure ${attrs}>
    ${frames}
    ${large && (shot.role !== 'actual' || paired) ? html`<figcaption>${label}</figcaption>` : ''}
  </figure>`;
};

/**
 * A screenshot as the viewer shows it: the whole image with its marks (a checkbox shows and hides
 * them, with no script), its name, ID and when it was taken (`time`, a link that plays the video
 * from there), the file, and the legend of its marks.
 */
export const viewerShot = (shot: CaseShot, time: Markup | string, assets: Assets) => {
  const file = safeRelative(shot.shot.path);
  const caption = shotCaption(shot);
  if (file === undefined)
    return html`<figure class="vshot missing" data-cap="${caption}">
      <figcaption>${shot.shot.path} (not shown)</figcaption>
    </figure>`;
  const marks = shotMarks(shot.shot);
  const { record } = marks;
  const href = assets.url(file);
  const toggleId = `marks-${record?.id ?? file.replace(/[^A-Za-z0-9]/g, '-')}`;
  const hasMarks = marks.drawn.length > 0 || marks.targetBox !== undefined;
  const { frames } = framesOf({
    src: href,
    file,
    opens: 'none',
    size: marks.size,
    items: marks.items,
    elements: shot.shot.elements,
    whole: true,
    alt: () =>
      `Screenshot: ${shot.name}${marks.drawn.length > 0 ? `, with ${marks.drawn.length} marked ${marks.drawn.length === 1 ? 'element' : 'elements'}` : ''}`,
  });
  const fb = metaAttributes(assets.meta, { shot: shot.shot.shot?.id });
  const attrs = html`class="shot vshot" data-cap="${caption}"${fb}`;
  return html`<figure ${attrs}>
    ${hasMarks ? html`<input type="checkbox" class="mk-toggle" id="${toggleId}" checked />` : ''}
    ${frames}
    <figcaption>
      <span class="cap">
        <span>${shot.name}</span>
        ${record ? html`<span class="shot-id">${record.id}</span>` : ''} ${time}
        ${
          hasMarks
            ? html`<label class="mk-switch" for="${toggleId}"
                >${icon('check', { size: 12, strokeWidth: 2.5, className: 'i-on' })}${icon('x', {
                  size: 12,
                  strokeWidth: 2.5,
                  className: 'i-off',
                })}Marks</label
              >`
            : ''
        }
        <a class="file" href="${href}" target="_blank" rel="noopener">${file}</a>
      </span>
      ${legendOf(marks)}
    </figcaption>
  </figure>`;
};

/**
 * A screenshot shown as a fix's evidence: zoomed in on the marks that are evidence for fix `fix`
 * (the whole image when none could be drawn), with every other mark the agent gave it drawn too,
 * numbered as in the viewer. It opens the viewer at `n`, its place among the issue's shots. Its
 * caption is the fix's note on it, else the mark's, else what the mark means, and its case.
 */
export const evidenceShot = (options: {
  readonly shot: CaseShot;
  readonly fix: number;
  readonly n: number;
  readonly caseTitle: string;
  /** The agent's note on this screenshot in the fix's evidence, if it gave one. */
  readonly note: string | undefined;
  /** When the screenshot was taken, as a timecode that plays the video from there. */
  readonly time?: Markup | string | undefined;
  readonly assets: Assets;
}) => {
  const { shot, fix, n, caseTitle, assets } = options;
  const file = safeRelative(shot.shot.path);
  const own = shot.shot.marks.filter((m) => m.fixes?.includes(fix));
  const red = own.some((m) => m.mark === 'red');
  const caption =
    options.note ?? own.find((m) => m.note !== undefined)?.note ?? markWord[red ? 'red' : 'green'];
  if (file === undefined)
    return html`<figure class="shot ev missing">${caption}: ${shot.shot.path} (not shown)</figure>`;
  const href = assets.url(file);
  const marks = shotMarks(shot.shot);
  const items = marks.items.filter((item) => item.kind !== 'step');
  const focus = marks.drawn.flatMap(({ mark }, i) =>
    mark.fixes?.includes(fix) ? [items[i]!] : [],
  );
  const { frames } = framesOf({
    src: href,
    file,
    opens: 'viewer',
    size: marks.size,
    items,
    focus,
    elements: shot.shot.elements,
    alt: (zoom) =>
      `Screenshot of case ${caseTitle}: ${caption}${zoom ? ', zoomed in on its marks' : ''}`,
    attrs: html` data-shot="${String(n)}"`,
  });
  const fb = metaAttributes(assets.meta, { shot: shot.shot.shot?.id });
  const attrs = html`class="${`shot ev${red ? ' ev-red' : ''}`}"${fb}`;
  return html`<figure ${attrs}>
    ${frames}
    <figcaption>
      ${options.time ? html`<span class="ev-time">${options.time}</span>` : ''}<span class="ev-cap"
        >${caption}</span
      ><span class="ev-case">${caseTitle}</span>
    </figcaption>
  </figure>`;
};
