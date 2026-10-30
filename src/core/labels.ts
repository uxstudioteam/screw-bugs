import type { Box } from '../schema/index.js';

/*
 * Where the label of a box drawn on a screenshot goes: always outside the box, so it never covers
 * what the box marks. Shared by the report's overlays and the copies with the boxes drawn in.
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
 * A place for each box's label, in the boxes' order. Preferred: above the box, then below it (or
 * the other way round), lined up with its start, its end, or right after a label already there
 * (when two boxes mark one element); then beside it. The first that stays in the image and covers no label placed before
 * it and no other box. When none does, the one that does least harm: leaving the image is worst
 * (the label would be cut off), then sitting in its own box, then covering another label, then
 * covering other boxes, the less of them the better. Sizes and `gap` are in the image's pixels.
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
): ReadonlyArray<LabelPlace> => {
  const taken: Array<Box> = [];
  return boxes.map(({ box, label, prefer }, i) => {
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
        boxes.reduce((sum, other, j) => (j === i ? sum : sum + common(area, other.box)), 0) /
          Math.max(1, area.width * area.height),
      );
      const harm =
        (within(area, frame) ? 0 : 16) +
        (place.spot === 'inside' ? 8 : 0) +
        (taken.some((other) => overlap(area, other)) ? 4 : 0) +
        (covered > 0 ? 1 + covered / 2 : 0);
      if (harm < least) [best, least] = [place, harm];
      if (harm === 0) break;
    }
    taken.push(labelArea(box, label, best, gap));
    return best;
  });
};
