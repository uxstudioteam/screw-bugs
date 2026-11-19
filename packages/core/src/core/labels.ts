import type { Box, ShotPage } from '../schema/index.js';

/*
 * Where the label of a box drawn on a screenshot goes: always outside the box, so it never covers
 * what the box marks, and off the page's other elements where it can. Shared by the report's
 * overlays and the copies with the boxes drawn in. Lines go outside their element too.
 */

/** Above or below the box, lined up with its start or end; beside it; or, with no room at all, in it. */
export type LabelSpot =
  | 'above-start'
  | 'above-end'
  | 'below-start'
  | 'below-end'
  | 'right'
  | 'left'
  | 'inside';

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** Where a label goes: a spot, moved `shift` image pixels to the right to sit after another label. */
export interface LabelPlace {
  readonly spot: LabelSpot;
  readonly shift: number;
}

/** The area a label of `size` takes at `place`, `gap` away from the edge of `box`. */
export const labelArea = (box: Box, size: Size, { spot, shift }: LabelPlace, gap: number): Box => {
  const start = box.x + shift;
  const end = box.x + box.width - size.width;
  const above = box.y - gap - size.height;
  const below = box.y + box.height + gap;
  switch (spot) {
    case 'above-start':
      return { x: start, y: above, ...size };
    case 'above-end':
      return { x: end, y: above, ...size };
    case 'below-start':
      return { x: start, y: below, ...size };
    case 'below-end':
      return { x: end, y: below, ...size };
    case 'right':
      return { x: box.x + box.width + gap, y: box.y, ...size };
    case 'left':
      return { x: box.x - gap - size.width, y: box.y, ...size };
    case 'inside':
      return { x: box.x, y: box.y, ...size };
  }
};

/** The part of `box` inside `frame`: a box drawn past the image's edge would be cut off there. */
export const clipBox = (box: Box, frame: Box): Box => {
  const x = Math.max(box.x, frame.x);
  const y = Math.max(box.y, frame.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(box.x + box.width, frame.x + frame.width) - x),
    height: Math.max(0, Math.min(box.y + box.height, frame.y + frame.height) - y),
  };
};

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The area two boxes share. */
const common = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

const within = (area: Box, frame: Size) =>
  area.x >= 0 &&
  area.y >= 0 &&
  area.x + area.width <= frame.width &&
  area.y + area.height <= frame.height;

/**
 * `box` grown by `by` on every side: the area a line drawn `by` outside an element takes, so the
 * line goes around the element and never over it.
 */
export const outsetBox = (box: Box, by: number): Box => ({
  x: box.x - by,
  y: box.y - by,
  width: box.width + 2 * by,
  height: box.height + 2 * by,
});

const grow = outsetBox;

const contains = (outer: Box, inner: Box) =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height;

/**
 * The boxes of the elements saved with a screenshot that labels should keep off: the innermost
 * ones (elements with no saved element inside them), visible and on the image, rounded to whole
 * pixels. Outer ones such as a form or the page's main area would leave a label nowhere to go.
 */
export const elementBoxes = (page: ShotPage): ReadonlyArray<Box> => {
  const holders = new Set(
    page.candidates.flatMap((c) => (c.parent === undefined ? [] : [c.parent])),
  );
  const seen = new Set<string>();
  return page.candidates.flatMap((c, i) => {
    if (holders.has(i) || c.visible === false) return [];
    // An element in a frame shows only where its frame does.
    const shown = c.frame === undefined ? undefined : page.frames?.[c.frame]?.box;
    const box = shown === undefined ? c.box : clipBox(c.box, shown);
    const x = Math.max(0, Math.floor(box.x));
    const y = Math.max(0, Math.floor(box.y));
    const right = Math.min(page.width, Math.ceil(box.x + box.width));
    const bottom = Math.min(page.height, Math.ceil(box.y + box.height));
    const key = `${x},${y},${right},${bottom}`;
    if (right <= x || bottom <= y || seen.has(key)) return [];
    seen.add(key);
    return [{ x, y, width: right - x, height: bottom - y }];
  });
};

/** Whether two boxes mark one element (or nearly): they share at least half of the smaller one. */
const sameElement = (a: Box, b: Box) =>
  common(a, b) >= 0.5 * Math.min(a.width * a.height, b.width * b.height);

type Side = 'above' | 'below' | 'left' | 'right';

const sideOf = (spot: LabelSpot): Side | undefined =>
  spot === 'inside'
    ? undefined
    : spot === 'right' || spot === 'left'
      ? spot
      : spot.startsWith('above')
        ? 'above'
        : 'below';

/**
 * The sides of `box` with another box too close for a label to fit between them with room: such as
 * a field's own label, marked just above the field. A label on that side would sit squeezed in the
 * gap, so each box's label goes to its far side from the other.
 */
const crowdedSides = (box: Box, others: ReadonlyArray<Box>, label: Size, gap: number) => {
  const sides = new Set<Side>();
  const [top, bottom, left, right] = [box.y, box.y + box.height, box.x, box.x + box.width];
  for (const other of others) {
    if (sameElement(box, other)) continue;
    const [oTop, oBottom, oLeft, oRight] = [
      other.y,
      other.y + other.height,
      other.x,
      other.x + other.width,
    ];
    const [midY, midX] = [(oTop + oBottom) / 2, (oLeft + oRight) / 2];
    const across = oLeft < right && left < oRight;
    const along = oTop < bottom && top < oBottom;
    const tall = label.height + 2 * gap;
    const wide = label.width + 2 * gap;
    if (across && midY < top && top - oBottom < tall) sides.add('above');
    if (across && midY > bottom && oTop - bottom < tall) sides.add('below');
    if (along && midX < left && left - oRight < wide) sides.add('left');
    if (along && midX > right && oLeft - right < wide) sides.add('right');
  }
  return sides;
};

/**
 * A place for each box's label, in the boxes' order. Preferred: above the box, then below it (or
 * the other way round), lined up with its start, its end, or right after a label already there
 * (when two boxes mark one element); then beside it. The first that stays in the image, covers no
 * label placed before it and no other box, and has room: not on a side where another box is too
 * close for the label to fit between them (it goes to the far side from that box, or beside its
 * own box), and not touching another box. When none does, the one that does least harm: leaving
 * the image is worst (the label would be cut off), then sitting in its own box, then covering
 * another label, then covering other boxes (the less of them the better), then covering other
 * elements of the page (`obstacles`, such as a button next to the marked text: the less the
 * better), then being squeezed against one. Obstacles that hold the box, or are its own element,
 * do not count. Last, lined up with the end of a box much wider than the label, far from its start.
 * Sizes and `gap` are in the image's pixels.
 */
export const placeLabels = (
  frame: Size,
  boxes: ReadonlyArray<{
    readonly box: Box;
    readonly label: Size;
    /** Try below the box first, as for a field, whose own label is usually just above it. */
    readonly prefer?: 'above' | 'below';
  }>,
  gap: number,
  obstacles: ReadonlyArray<Box> = [],
): ReadonlyArray<LabelPlace> => {
  const taken: Array<Box> = [];
  return boxes.map(({ box, label, prefer }, i) => {
    const others = boxes.filter((_, j) => j !== i).map((other) => other.box);
    const around = obstacles.filter((o) => !sameElement(box, o) && !contains(o, box));
    const crowded = crowdedSides(box, others, label, gap);
    // Other boxes a label may not touch: not those of this box's own element.
    const apart = others.filter((other) => !sameElement(box, other));
    // After a label already placed that starts over this box (the other box on the element).
    const after = (spot: LabelSpot): ReadonlyArray<LabelPlace> =>
      taken
        .filter((other) => other.x >= box.x - gap && other.x <= box.x + box.width)
        .map((other) => ({ spot, shift: other.x + other.width + gap - box.x }));
    const above: ReadonlyArray<LabelPlace> = [
      { spot: 'above-start', shift: 0 },
      { spot: 'above-end', shift: 0 },
      ...after('above-start'),
    ];
    const below: ReadonlyArray<LabelPlace> = [
      { spot: 'below-start', shift: 0 },
      { spot: 'below-end', shift: 0 },
      ...after('below-start'),
    ];
    const places: ReadonlyArray<LabelPlace> = [
      ...(prefer === 'below' ? [...below, ...above] : [...above, ...below]),
      { spot: 'right', shift: 0 },
      { spot: 'left', shift: 0 },
      { spot: 'inside', shift: 0 },
    ];
    let best = places.at(-1)!;
    let least = Infinity;
    for (const place of places) {
      const area = labelArea(box, label, place, gap);
      // How much of the label lies over other boxes, as a share of it: less is better.
      const covered = Math.min(
        1,
        others.reduce((sum, other) => sum + common(area, other), 0) /
          Math.max(1, area.width * area.height),
      );
      // How much of it lies over the page's other elements: covering one is avoided, not barred.
      const hidden = Math.min(
        1,
        around.reduce((sum, other) => sum + common(area, other), 0) /
          Math.max(1, area.width * area.height),
      );
      const side = sideOf(place.spot);
      // Within a gap of another box (its edge is less than `gap` away), or on a crowded side.
      const squeezed =
        (side !== undefined && crowded.has(side)) ||
        apart.some((other) => overlap(grow(area, gap * 0.9), other));
      // Lined up with the end of a box much wider than it, a label is far from where the box's
      // content starts (the text of a line across the page): fine, but worse than next to it.
      const far = place.spot.endsWith('-end') && box.width > 4 * label.width;
      const harm =
        (within(area, frame) ? 0 : 16) +
        (place.spot === 'inside' ? 8 : 0) +
        (taken.some((other) => overlap(area, other)) ? 4 : 0) +
        (covered > 0 ? 1 + covered / 2 : 0) +
        (hidden > 0 ? 0.25 + hidden / 2 : 0) +
        (squeezed ? 0.5 : 0) +
        (far ? 0.1 : 0);
      if (harm < least) [best, least] = [place, harm];
      if (harm === 0) break;
    }
    taken.push(labelArea(box, label, best, gap));
    return best;
  });
};
