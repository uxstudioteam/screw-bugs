import { describe, expect, it } from '@effect/vitest';
import {
  boxesDrawable,
  drawableAction,
  drawableShot,
  layoutToScreen,
  pageUnplaced,
  TARGET_UNPLACED,
} from '../src/core/index.js';
import type { Shot, ShotPage, StepAction } from '../src/schema/index.js';

describe('where the page’s layout shows on the screen', () => {
  const box = { x: 210, y: 205, width: 80, height: 40 };

  it('is the layout on a desktop', () => {
    expect(layoutToScreen(box, { scale: 1, x: 0, y: 0 })).toEqual(box);
  });

  it('is scaled down on a phone that shows a page laid out wider', () => {
    // 980 wide on a 402 wide phone: 25% across, not 62%.
    const shown = layoutToScreen(box, { scale: 402 / 980, x: 0, y: 0 });
    expect(shown.x).toBeCloseTo(86.14, 2);
    expect(shown.y).toBeCloseTo(84.09, 2);
    expect(shown.width).toBeCloseTo(32.82, 2);
    expect(shown.height).toBeCloseTo(16.41, 2);
  });

  it('is scaled up and moved where the page is zoomed in and the visual viewport moved', () => {
    expect(
      layoutToScreen({ x: 100, y: 100, width: 80, height: 40 }, { scale: 2, x: 30, y: 20 }),
    ).toEqual({ x: 140, y: 160, width: 160, height: 80 });
  });
});

describe('boxes that may be drawn', () => {
  const shot: Shot = {
    id: '01-01',
    path: 'evidence/01/01-step1-click.png',
    name: 'step1-click',
    kind: 'step',
    step: 1,
    fullPage: false,
    width: 1206,
    height: 2043,
    target: { x: 258, y: 252, width: 98, height: 49 },
    targetContent: { x: 270, y: 260, width: 50, height: 30 },
    targetAtMs: 1200,
  };
  const page: ShotPage = {
    version: 1,
    url: 'https://a.dev/',
    width: 1206,
    height: 2043,
    scale: 3,
    candidates: [],
  };
  const action: StepAction = {
    kind: 'scroll',
    atMs: 1300,
    target: { x: 86, y: 84, width: 33, height: 16 },
    viewport: { width: 402, height: 681 },
  };
  const visual = { scale: 402 / 980, x: 0, y: 0 };

  it('are those measured where the screen showed them, on any device', () => {
    expect(boxesDrawable('mobile', visual)).toBe(true);
    expect(drawableShot({ ...shot, visual }, 'mobile')).toEqual({ ...shot, visual });
    expect(pageUnplaced({ ...page, visual }, 'mobile')).toBeUndefined();
    expect(drawableAction({ ...action, scale: 0.41 }, 'mobile')).toEqual({
      ...action,
      scale: 0.41,
    });
  });

  it('are those of older runs only on a desktop, where the layout is what shows', () => {
    expect(boxesDrawable('desktop', undefined)).toBe(true);
    expect(drawableShot(shot, 'desktop')).toEqual(shot);
    expect(pageUnplaced(page, 'desktop')).toBeUndefined();
    expect(drawableAction(action, 'desktop')).toEqual(action);
    // On a phone, nothing is drawn rather than something in the wrong place, and the shot says why.
    expect(boxesDrawable('mobile', undefined)).toBe(false);
    const { target: _t, targetContent: _c, ...bare } = shot;
    expect(drawableShot(shot, 'mobile')).toEqual({ ...bare, targetProblem: TARGET_UNPLACED });
    expect(pageUnplaced(page, 'mobile')).toMatch(/measured in the layout of the page/);
    const { target: _a, ...unboxed } = action;
    expect(drawableAction(action, 'mobile')).toEqual(unboxed);
    // A shot with no box has nothing to say.
    expect(drawableShot(bare, 'mobile')).toEqual(bare);
  });
});
