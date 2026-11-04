import { describe, expect, it } from '@effect/vitest';
import { devices } from 'playwright-core';
import { deviceLabel, MOBILE_DEVICE } from '../src/browser-playwright/index.js';
import { framePoint, visualOf } from '../src/browser-playwright/page.js';

describe('where a press shows in the video', () => {
  const view = { width: 402, height: 681 };
  /** A phone in a browser that draws it at the screen's origin: Chromium's headless shell. */
  const shell = { mobile: true, atOrigin: true };
  /** A phone in a browser with windows of its own: Chrome's headless mode, or headed. */
  const windowed = { mobile: true, atOrigin: false };
  const press = {
    type: 'pointerdown' as const,
    at: 0,
    x: 101.7,
    y: 91.5,
    clientX: 250,
    clientY: 225,
    scale: 0.4069,
    windowX: 0,
    windowY: 0,
  };

  it('is the press on the widget, which is the frame, when it checks out', () => {
    // A page laid out 980 wide on a phone, shown at 0.41: 25% across, not 62%.
    expect(framePoint(press, view, shell)).toEqual({ x: 101.7, y: 91.5 });
    // Zoomed in twice and moved 30 and 20 along: (216 - 30) × 2.
    expect(
      framePoint({ ...press, x: 372, y: 380, clientX: 216, clientY: 210, scale: 2 }, view, shell),
    ).toEqual({ x: 372, y: 380 });
  });

  it('is nothing when it is not certain', () => {
    const { x: _x, ...noScreen } = press;
    const { scale: _scale, ...noScale } = press;
    // A key, or an observer that could not read every number.
    expect(framePoint(noScreen, view, shell)).toBeUndefined();
    expect(framePoint(noScale, view, shell)).toBeUndefined();
    expect(framePoint({ ...press, scale: 0 }, view, shell)).toBeUndefined();
    // A widget not at the screen's origin: a window Playwright did not emulate.
    expect(framePoint({ ...press, windowX: 300 }, view, shell)).toBeUndefined();
    expect(framePoint({ ...press, windowY: 200 }, view, shell)).toBeUndefined();
    // A toolbar above the page: the screen point is below where the layout point allows.
    expect(
      framePoint({ ...press, x: 250, y: 305, clientX: 250, clientY: 225, scale: 1 }, view, shell),
    ).toBeUndefined();
    // Outside the frame.
    expect(framePoint({ ...press, x: 403.5 }, view, shell)).toBeUndefined();
    expect(framePoint({ ...press, y: -2 }, view, shell)).toBeUndefined();
  });

  it('is nothing on a phone in a browser with windows of its own', () => {
    // Zoomed in twice and moved to 30,100: the frame shows the press at (216 - 30) × 2 and
    // (300 - 100) × 2. A headed window, at the screen's origin too, has the browser's toolbar
    // above the page, 87 px here: the screen point is below the frame's, and still passes every
    // check, since the visual viewport moved down could account for it.
    const headedPress = { ...press, x: 372, y: 487, clientX: 216, clientY: 300, scale: 2 };
    expect(framePoint(headedPress, view, shell)).toEqual({ x: 372, y: 487 });
    expect(framePoint(headedPress, view, windowed)).toBeUndefined();
    expect(framePoint(press, view, windowed)).toBeUndefined();
    // Chrome's headless mode: its window at 10,10 and its toolbar 87 px high, while a phone's
    // emulation says the window is at 0,0.
    expect(
      framePoint(
        { ...press, x: 60.9, y: 146.8, clientX: 121.2, clientY: 118.5, scale: 0.4204 },
        view,
        windowed,
      ),
    ).toBeUndefined();
  });

  it('is the layout point on a desktop shown at scale 1, in any browser', () => {
    // Chrome's headless mode: the screen point is off by the window and its toolbar.
    const chrome = { ...press, x: 131.2, y: 215.5, clientX: 121.2, clientY: 118.5, scale: 1 };
    const desktop = { width: 1280, height: 800 };
    for (const atOrigin of [true, false])
      expect(framePoint(chrome, desktop, { mobile: false, atOrigin })).toEqual({
        x: 121.2,
        y: 118.5,
      });
    // Zoomed: where the visual viewport is cannot be told.
    expect(
      framePoint({ ...chrome, scale: 2 }, desktop, { mobile: false, atOrigin: true }),
    ).toBeUndefined();
    // Outside the frame, or no layout point read.
    expect(
      framePoint({ ...chrome, clientX: 1282 }, desktop, { mobile: false, atOrigin: true }),
    ).toBeUndefined();
    const { clientY: _clientY, ...noLayout } = chrome;
    expect(framePoint(noLayout, desktop, { mobile: false, atOrigin: true })).toBeUndefined();
  });
});

describe('the visual viewport a screenshot is placed with', () => {
  const phone = { scale: 402 / 980, x: 0, y: 0 };
  const zoomed = { scale: 2, x: 30, y: 20 };

  it('is the one measured with the boxes, while the page shows at its scale', () => {
    expect(visualOf(phone, phone.scale, false)).toEqual(phone);
    expect(visualOf(zoomed, 2, false)).toEqual(zoomed);
    // A full-page screenshot shows the layout: placed while all of it shows at once.
    expect(visualOf(phone, phone.scale, true)).toEqual(phone);
    expect(visualOf({ scale: 1, x: 0, y: 0 }, 1, true)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('is nothing when where the boxes show cannot be told for sure', () => {
    // Not measured, or the scale not read again.
    expect(visualOf(undefined, 1, false)).toBeUndefined();
    expect(visualOf(phone, undefined, false)).toBeUndefined();
    // Zoomed while the boxes were measured.
    expect(visualOf(phone, 1, false)).toBeUndefined();
    // A full-page screenshot of a page zoomed in, or moved.
    expect(visualOf(zoomed, 2, true)).toBeUndefined();
    expect(visualOf({ scale: 2, x: 0, y: 0 }, 2, true)).toBeUndefined();
    expect(visualOf({ scale: 1, x: 0, y: 5 }, 1, true)).toBeUndefined();
  });
});

describe('mobile device profile', () => {
  it('is an iPhone Playwright knows', () => {
    const profile = devices[MOBILE_DEVICE];
    expect(MOBILE_DEVICE).toMatch(/^iPhone /);
    expect(profile?.userAgent).toContain('iPhone');
    expect(profile?.hasTouch).toBe(true);
  });

  it('is what reports call the mobile device', () => {
    expect(deviceLabel('mobile')).toBe(`${MOBILE_DEVICE} (Chromium)`);
    expect(deviceLabel('desktop')).toBe('Desktop');
  });
});
