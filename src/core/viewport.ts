import type { Box, Device, Shot, ShotPage, StepAction, VisualViewport } from '../schema/index.js';

/*
 * Where the page's layout shows on the screen. Element boxes are measured in the page's layout
 * viewport (`getBoundingClientRect`), but a screenshot of the viewport, and the video, show the
 * visual viewport: on a phone a page without a viewport meta tag is laid out 980 wide and shown at
 * 0.41, and a page zoomed in shows part of its layout bigger. On a desktop the two are the same.
 */

/**
 * Where a box measured in the page's layout viewport (CSS pixels) shows in the viewport Playwright
 * set (its CSS pixels, which is what a viewport screenshot and the video show): moved by where the
 * visual viewport is in the layout, and scaled by its scale.
 */
export const layoutToScreen = (box: Box, visual: VisualViewport): Box => ({
  x: (box.x - visual.x) * visual.scale,
  y: (box.y - visual.y) * visual.scale,
  width: box.width * visual.scale,
  height: box.height * visual.scale,
});

/**
 * Whether boxes measured on a run on `device` can be drawn where they show: always when what they
 * were measured in is known (`measuredIn`: a `VisualViewport` or its scale), else only on a
 * desktop, whose visual viewport is its layout viewport. Older runs on a phone recorded boxes in
 * the page's layout, which the phone may have shown scaled or moved: they are not drawn at all.
 */
export const boxesDrawable = (device: Device, measuredIn: unknown): boolean =>
  measuredIn !== undefined || device === 'desktop';

/** Why the box of a step's element measured in the page's layout on a phone is not drawn. */
export const TARGET_UNPLACED =
  'the element was measured in the layout of the page, which the phone may have shown scaled or moved';

/**
 * A screenshot's record as it may be drawn on a run on `device`: without `target` and
 * `targetContent` when they cannot be placed where they show (see `boxesDrawable`), saying why.
 */
export const drawableShot = (shot: Shot, device: Device): Shot => {
  if (shot.target === undefined || boxesDrawable(device, shot.visual)) return shot;
  const { target: _target, targetContent: _content, ...rest } = shot;
  return { ...rest, targetProblem: TARGET_UNPLACED };
};

/**
 * Why the boxes of a screenshot's saved page state cannot be drawn on a run on `device`, when they
 * cannot (see `boxesDrawable`).
 */
export const pageUnplaced = (page: ShotPage, device: Device): string | undefined =>
  boxesDrawable(device, page.visual)
    ? undefined
    : 'the elements of this screenshot were measured in the layout of the page, which the phone may have shown scaled or moved';

/** An action as it may be drawn on a run on `device`: without a `target` it cannot place. */
export const drawableAction = (action: StepAction, device: Device): StepAction => {
  if (action.target === undefined || boxesDrawable(device, action.scale)) return action;
  const { target: _target, ...rest } = action;
  return rest;
};
