import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { type Page, type Route } from 'playwright-core';
import { renderSignInPage } from '../src/report/index.js';
import { RIVE_RUNTIME } from '../packages/core/src/report/sign-in.js';
import { found } from './browser-fixture.js';
import { launched } from './browser-input.js';
import { withoutGoogleFonts } from './web-fonts.js';

// The live view's Start button in a real browser: it shows a spinner and takes no more clicks
// while it starts, and gives itself back when the sign-in's server cannot be reached. The page
// is answered by routes standing in for the sign-in server. Page code is text: the project has
// no DOM types.

const BASE = 'http://sign-in.test/token';

interface Start {
  readonly disabled: boolean;
  readonly loading: boolean;
  readonly spinner: boolean;
  readonly arrow: boolean;
  readonly busy: string | null;
  readonly error: string;
  readonly intro: boolean;
}
const START = `(() => {
  const b = document.getElementById('start');
  const shown = (e) => !!e && getComputedStyle(e).display !== 'none';
  return {
    disabled: b.disabled,
    loading: b.classList.contains('loading'),
    spinner: shown(b.querySelector('.spin')),
    arrow: shown(b.querySelector('svg')),
    busy: b.getAttribute('aria-busy'),
    error: document.getElementById('start-error').textContent,
    intro: document.body.classList.contains('intro'),
  };
})()`;

/** Polls `START` until `check` holds, at most 10 s. */
const until = async (page: Page, check: (s: Start) => boolean) => {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const now = await page.evaluate<Start>(START);
    if (check(now)) return now;
    if (performance.now() > deadline)
      throw new Error(`The page did not get there within 10 s: ${JSON.stringify(now)}`);
    await page.waitForTimeout(50);
  }
};

/**
 * A page on the live view, whose `/status` is answered by `status` (each call in turn). Frames
 * never come; inputs are taken. Boundary: Playwright's API is promises.
 */
const opened = async (
  page: Page,
  status: (route: Route) => Promise<void>,
): Promise<{ readonly statusCalls: () => number }> => {
  let calls = 0;
  await withoutGoogleFonts(page);
  await page.route(`${RIVE_RUNTIME}**`, (route) => route.abort());
  await page.route(`${BASE}**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/token')
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: renderSignInPage({
          label: 'trial-user',
          about: undefined,
          origin: 'http://app.test',
        }),
      });
    if (path === '/token/status') {
      calls++;
      return status(route);
    }
    if (path === '/token/frame') return route.fulfill({ status: 204 });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(BASE);
  return { statusCalls: () => calls };
};

describe.skipIf(!found)('the live view in a real browser', () => {
  it.live('Start spins and takes no more clicks until the browser shows', () =>
    Effect.gen(function* () {
      const browser = yield* launched;
      const result = yield* Effect.tryPromise(async () => {
        const page = await browser.newPage();
        const errors: Array<string> = [];
        page.on('pageerror', (e) => errors.push(e.message));
        let answer!: () => void;
        const held = new Promise<void>((resolve) => (answer = resolve));
        const { statusCalls } = await opened(page, async (route) => {
          await held;
          await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        });
        const before = await page.evaluate<Start>(START);
        await page.locator('#start').click();
        const during = await until(page, (s) => s.loading);
        // A second click is not taken: the button is disabled.
        await page.locator('#start').click({ force: true });
        await page.waitForTimeout(100);
        const calls = statusCalls();
        answer();
        const after = await until(page, (s) => !s.intro);
        await page.close();
        return { before, during, calls, after, errors };
      });
      expect(result.before).toMatchObject({ disabled: false, loading: false, spinner: false });
      expect(result.before.arrow).toBe(true);
      expect(result.during).toMatchObject({
        disabled: true,
        loading: true,
        spinner: true,
        arrow: false,
        busy: 'true',
      });
      expect(result.calls).toBe(1);
      expect(result.after.intro).toBe(false);
      expect(result.errors).toEqual([]);
    }),
  );

  it.live('Start is given back when the sign-in cannot be reached', () =>
    Effect.gen(function* () {
      const browser = yield* launched;
      const result = yield* Effect.tryPromise(async () => {
        const page = await browser.newPage();
        let first = true;
        const { statusCalls } = await opened(page, async (route) => {
          if (first) {
            first = false;
            return route.abort('connectionrefused');
          }
          await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        });
        await page.locator('#start').click();
        const failed = await until(page, (s) => s.error !== '');
        await page.locator('#start').click();
        const after = await until(page, (s) => !s.intro);
        const calls = statusCalls();
        await page.close();
        return { failed, after, calls };
      });
      expect(result.failed).toMatchObject({
        disabled: false,
        loading: false,
        spinner: false,
        arrow: true,
        busy: null,
        intro: true,
      });
      expect(result.failed.error).toContain('Could not reach screw-bugs');
      expect(result.after).toMatchObject({ intro: false, error: '' });
      expect(result.calls).toBe(2);
    }),
  );
});
