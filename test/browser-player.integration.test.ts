import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Path } from 'effect';
import { type Page } from 'playwright-core';
import { type CaseLedger, type JobRecord, reportBundleOf } from '../src/schema/index.js';
import { renderHtmlReport, renderWalkthrough } from '../src/report/index.js';
import { idleStretches } from '../packages/core/src/report/view.js';
import { tempRoot } from './fakes.js';
import { found } from './browser-fixture.js';
import { launched, recorded } from './browser-input.js';
import { withoutGoogleFonts } from './web-fonts.js';

// The report's and the walkthrough's player in a real browser, on rendered pages with real (or
// missing) videos. Page code is text: the project has no DOM types. Waits poll with `evaluate`:
// `waitForFunction` with text runs `eval`, which the pages' CSP blocks.

const job = (cases: ReadonlyArray<{ id: string; title: string }>, instructions?: string) =>
  ({
    jobId: '20261103-101500-ab12' as never,
    createdAt: '2026-11-03T10:15:00.000Z',
    spec: {
      version: 1,
      url: 'https://example.test/',
      ...(instructions === undefined ? {} : { instructions }),
      cases: cases.map((c) => ({
        ...c,
        steps: [{ action: 'scroll' as const, by: 100 }],
      })),
    },
  }) satisfies JobRecord;

/** A passed case in `session`, from 100 to 900 ms, with two timed steps. */
const caseIn = (id: string, title: string, session: number) => ({
  id,
  title,
  status: 'passed' as const,
  session,
  startMs: 100,
  endMs: 900,
  steps: [
    { index: 0, startMs: 100, endMs: 400 },
    { index: 1, startMs: 500, endMs: 900 },
  ],
  evidence: [],
});

/** Polls `state` in the page until `check` holds, at most 10 s, then fails saying where it was. */
const until = async <S>(page: Page, state: string, check: (s: S) => boolean) => {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const now = await page.evaluate<S>(state);
    if (check(now)) return now;
    if (performance.now() > deadline)
      throw new Error(`The page did not get there within 10 s: ${JSON.stringify(now)}`);
    await page.waitForTimeout(50);
  }
};

/**
 * Opens the report's player in place without playing it (its video card starts closed, and its
 * play button also plays), for tests of what the open player does.
 */
const openPlayer = `document.getElementById('report-player').classList.remove('closed')`;

describe.skipIf(!found)('the report and walkthrough players in a real browser', () => {
  it.live(
    'walkthrough: a video that failed before the script ran is handled, and others still play',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        // Session 1's file is missing; session 2's is a real video.
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 1200),
          path.join(dir, 'video', 'session-2.webm'),
        );
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [1, 2].map((n) => ({
            number: n,
            startedAt: '2026-11-03T10:15:01.000Z',
            video: `video/session-${n}.webm`,
          })),
          cases: [caseIn('s1', 'Session one', 1), caseIn('s2', 'Session two', 2)],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(file, renderWalkthrough(reportBundleOf(job(cases), ledger)));

        interface State {
          readonly session: string;
          readonly note: boolean;
          readonly paused: boolean;
          readonly time: number;
          readonly start: boolean;
          readonly expanded: boolean;
        }
        const state = `(() => {
          const v = document.getElementById('wt-video'), b = document.getElementById('wt-start');
          return {
            session: v.dataset.session,
            note: !document.getElementById('wt-unloaded').hidden,
            paused: v.paused,
            time: v.currentTime,
            start: !!b && !b.hidden && b.isConnected,
            expanded: document.querySelector('.wt').classList.contains('focus'),
          };
        })()`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage();
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          // The page's script runs on DOMContentLoaded; it is held here until the missing video
          // has failed, so the video's error is always there before the script runs.
          await page.addInitScript(`(() => {
            const add = EventTarget.prototype.addEventListener;
            EventTarget.prototype.addEventListener = function (type, fn, options) {
              if (this !== document || type !== 'DOMContentLoaded') return add.call(this, type, fn, options);
              const start = performance.now();
              const held = (e) => {
                const v = document.getElementById('wt-video');
                if (!(v && v.error) && performance.now() - start < 5000) return setTimeout(() => held(e), 10);
                window.failedFirst = !!(v && v.error);
                try { fn.call(document, e) } finally { window.ran = true }
              };
              return add.call(this, type, held, options);
            };
          })()`);
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await until<boolean>(page, 'window.ran === true', (ran) => ran);
          const failedFirst = await page.evaluate<boolean>('window.failedFirst');
          const first = await until<State>(page, state, (s) => s.note);
          // The rest of the script ran: a pill seeks there, and stays paused, as the video was.
          await page.locator('a.wt-pill[data-s="2"][data-t="0.5"]').click();
          const second = await until<State>(
            page,
            state,
            (s) => s.session === '2' && !s.note && Math.abs(s.time - 0.5) < 0.01,
          );
          await page.waitForTimeout(300);
          const still = await page.evaluate<State>(state);
          // On a wide screen the big play button only plays the video, in place, and is gone for
          // good: it never lays the page out large.
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.locator('#wt-start').click();
          const playing = await until<State>(page, state, (s) => !s.paused && s.time > 0.55);
          const back = await page.evaluate<State>(state);
          // While it plays, a pill seeks there and it plays on.
          await page.locator('a.wt-pill[data-s="2"][data-t="0.1"]').click();
          const sought = await until<State>(page, state, (s) => s.time < 0.5);
          await page.locator('#wt-controls .play').click();
          const paused = await until<State>(page, state, (s) => s.paused);
          // A click on the video lays it out large again and plays; once large, a click pauses it.
          await page.locator('#wt-video').click();
          const grown = await until<State>(page, state, (s) => s.expanded && !s.paused);
          await page.locator('#wt-video').click();
          const held = await until<State>(page, state, (s) => s.paused);
          return {
            errors,
            failedFirst,
            first,
            second,
            still,
            playing,
            back,
            sought,
            paused,
            grown,
            held,
          };
        });
        expect(result.failedFirst).toBe(true);
        expect(result.errors).toEqual([]);
        expect(result.first).toMatchObject({ session: '1', note: true });
        expect(result.second).toMatchObject({
          session: '2',
          note: false,
          paused: true,
          start: true,
        });
        expect(result.still).toMatchObject({ paused: true, start: true });
        expect(result.still.time).toBeCloseTo(0.5, 2);
        expect(result.playing).toMatchObject({ session: '2', start: false, expanded: false });
        expect(result.back).toMatchObject({ paused: false, expanded: false });
        expect(result.sought).toMatchObject({ session: '2', paused: false, start: false });
        expect(result.paused).toMatchObject({ paused: true, start: false, expanded: false });
        expect(result.grown).toMatchObject({ paused: false, expanded: true });
        expect(result.held).toMatchObject({ paused: true, expanded: true });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: a case with no video stops the player, and a case with video plays again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        // Session 1 has a real video; session 2 recorded none.
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 1500),
          path.join(dir, 'video', 'session-1.webm'),
        );
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
            { number: 2, startedAt: '2026-11-03T10:15:03.000Z' },
          ],
          cases: [caseIn('c1', 'Session one', 1), caseIn('c2', 'Session two', 2)],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(file, renderHtmlReport(reportBundleOf(job(cases), ledger)));

        interface State {
          readonly session: string;
          readonly paused: boolean;
          readonly time: number;
          readonly screen: boolean;
          readonly none: boolean;
          readonly controls: boolean;
          readonly title: string;
          readonly chip: string;
          readonly start: boolean;
        }
        const state = `(() => {
          const v = document.getElementById('rp-video');
          return {
            session: v.dataset.session,
            paused: v.paused,
            time: v.currentTime,
            screen: getComputedStyle(v.closest('.screen')).display !== 'none',
            none: !document.getElementById('rp-none').hidden,
            controls: !document.getElementById('rp-controls').hidden,
            title: document.querySelector('#rp-now .np-title').textContent,
            chip: document.querySelector('#rp-now .np-chip span').textContent,
            start: !!document.getElementById('rp-start'),
          };
        })()`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await until<number>(page, `document.getElementById('rp-video').readyState`, (n) => n > 0);
          const fresh = await page.evaluate<State>(state);
          // Closed, the video card's own play button shows; it opens the player and plays.
          const big = await page.locator('#rp-open').isVisible();
          await page.locator('#rp-open').click();
          // `play()` unpauses the video at once, still at its preview frame (0.4 s); only its `play`
          // event, a moment later, removes the big button and goes back to the start. So wait for
          // that too, or this can read the page in between.
          const playing = await until<State>(
            page,
            state,
            (s) => !s.start && !s.paused && s.time > 0.2,
          );
          await page.locator('.case[data-id="c2"] .case-go').click();
          const stopped = await until<State>(page, state, (s) => s.paused && s.none);
          // It stays stopped: nothing plays under the note.
          await page.waitForTimeout(300);
          const later = await page.evaluate<State>(state);
          await page.locator('.case[data-id="c1"] .case-go').click();
          const again = await until<State>(
            page,
            state,
            (s) => !s.paused && !s.none && s.time > 0.2,
          );
          return { errors, fresh, big, playing, stopped, later, again };
        });
        expect(result.errors).toEqual([]);
        // The big play button is there until the video first plays, by any control.
        expect(result.fresh).toMatchObject({ paused: true, start: true });
        expect(result.big).toBe(true);
        expect(result.playing.start).toBe(false);
        expect(result.again.start).toBe(false);
        expect(result.playing).toMatchObject({ session: '1', screen: true, none: false });
        expect(result.playing.title).toBe('Session one');
        expect(result.stopped).toMatchObject({
          paused: true,
          screen: false,
          none: true,
          controls: false,
          title: 'Session two',
          chip: 'No video',
        });
        expect(result.later.paused).toBe(true);
        expect(result.later.time).toBe(result.stopped.time);
        expect(result.again).toMatchObject({
          session: '1',
          paused: false,
          screen: true,
          none: false,
          controls: true,
          title: 'Session one',
        });
        expect(result.again.chip).toMatch(/^Playing /);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: "Skip inactive" jumps over a stretch where nothing happened',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 4500),
          path.join(dir, 'video', 'session-1.webm'),
        );
        // Nothing ran between 0.4 s and 3.5 s, so 0.7 s to 3.2 s is skipped.
        const entry = {
          ...caseIn('c1', 'Waits', 1),
          endMs: 3900,
          steps: [
            { index: 0, startMs: 100, endMs: 400 },
            { index: 1, startMs: 3500, endMs: 3900 },
          ],
        };
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [entry],
        };
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(
          file,
          renderHtmlReport(reportBundleOf(job([{ id: 'c1', title: 'Waits' }]), ledger)),
        );
        const time = `document.getElementById('rp-video').currentTime`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await page.evaluate(openPlayer);
          await until<number>(page, `document.getElementById('rp-video').readyState`, (n) => n > 0);
          const pressed = await page.locator('#rp-skip').getAttribute('aria-pressed');
          await page.locator('#rp-controls .play').click();
          const started = performance.now();
          // At 1x, 3.2 s of video plays in about 0.7 s of real time once 0.7 s to 3.2 s is skipped.
          await until<number>(page, time, (t) => t >= 3.2);
          const skipped = performance.now() - started;
          // Off, it plays the stretch: back in it, it stays there.
          await page.locator('#rp-skip').click();
          const off = await page.locator('#rp-skip').getAttribute('aria-pressed');
          await page.evaluate(`document.getElementById('rp-video').currentTime = 1`);
          await page.waitForTimeout(500);
          const played = await page.evaluate<number>(time);
          return { errors, pressed, skipped, off, played };
        });
        expect(result.errors).toEqual([]);
        expect(result.pressed).toBe('true');
        expect(result.skipped).toBeLessThan(2000);
        expect(result.off).toBe('false');
        expect(result.played).toBeGreaterThan(1);
        expect(result.played).toBeLessThan(3);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    "report: fullscreen lays the page out as the walkthrough's, and leaves with Escape",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 2000),
          path.join(dir, 'video', 'session-1.webm'),
        );
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            {
              number: 1,
              startedAt: '2026-11-03T10:15:01.000Z',
              video: 'video/session-1.webm',
            },
          ],
          cases: [
            caseIn('a', 'First', 1),
            {
              ...caseIn('b', 'Second', 1),
              startMs: 1000,
              endMs: 1900,
              steps: [{ index: 0, startMs: 1000, endMs: 1900 }],
            },
          ],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(file, renderHtmlReport(reportBundleOf(job(cases), ledger)));
        interface State {
          readonly focus: boolean;
          readonly cases: boolean;
          readonly controls: boolean;
          readonly videoWidth: number;
          readonly caption: string;
          readonly label: string;
          readonly title: string;
          readonly fits: boolean;
        }
        const state = `(() => {
          const shown = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 };
          const cap = document.getElementById('rp-cap');
          return {
            focus: document.querySelector('.rp').classList.contains('focus'),
            cases: shown('.rp-right'),
            controls: shown('#rp-loop') && shown('#rp-controls .play'),
            videoWidth: Math.round(document.getElementById('rp-video').getBoundingClientRect().width),
            caption: shown('#rp-cap') ? cap.textContent.trim() : '',
            label: document.querySelector('#rp-controls .full').getAttribute('aria-label'),
            title: document.querySelector('#rp-now .np-title').textContent,
            fits: document.getElementById('rp-controls').getBoundingClientRect().bottom <= innerHeight,
          };
        })()`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({
            viewport: { width: 1280, height: 800 },
          });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await page.evaluate(openPlayer);
          await until<number>(page, `document.getElementById('rp-video').readyState`, (n) => n > 0);
          const before = await page.evaluate<State>(state);
          await page.locator('#rp-controls .full').click();
          // The step playing now is the caption under the video.
          const focused = await until<State>(page, state, (s) => s.focus && s.caption !== '');
          // Scrolling while the cases are hidden never picks one.
          await page.evaluate(`window.dispatchEvent(new Event('scroll'))`);
          await page.waitForTimeout(100);
          const scrolled = await page.evaluate<State>(state);
          await page.keyboard.press('Escape');
          const left = await until<State>(page, state, (s) => !s.focus);
          // The close button at the video's top right corner leaves it too; it shows only then.
          const hiddenBefore = !(await page.locator('.fs-close').isVisible());
          await page.locator('#rp-controls .full').click();
          await until<State>(page, state, (s) => s.focus);
          await page.locator('.fs-close').click();
          const closed = await until<State>(page, state, (s) => !s.focus);
          return { errors, before, focused, scrolled, left, hiddenBefore, closed };
        });
        expect(result.errors).toEqual([]);
        expect(result.before).toMatchObject({
          focus: false,
          cases: true,
          caption: '',
          label: 'Fullscreen',
        });
        expect(result.focused).toMatchObject({
          cases: false,
          controls: true,
          // The video and its controls fit the screen: the player shrinks to leave them room.
          fits: true,
          caption: 'Go to https://example.test/',
          label: 'Exit fullscreen',
          title: 'First',
        });
        // As the walkthrough's: the video takes the page's width, not its column's.
        expect(result.focused.videoWidth).toBeGreaterThan(result.before.videoWidth);
        expect(result.scrolled.title).toBe('First');
        expect(result.left).toMatchObject({
          cases: true,
          caption: '',
          label: 'Fullscreen',
        });
        expect(result.hiddenBefore).toBe(true);
        expect(result.closed).toMatchObject({ cases: true, label: 'Fullscreen' });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: the space bar or the card opens the closed player, which Esc closes again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 2000),
          path.join(dir, 'video', 'session-1.webm'),
        );
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [caseIn('a', 'First', 1)],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(file, renderHtmlReport(reportBundleOf(job(cases), ledger)));
        interface State {
          readonly open: boolean;
          readonly paused: boolean;
          readonly focus: string;
        }
        const state = `(() => ({
          open: !document.getElementById('report-player').classList.contains('closed'),
          paused: document.getElementById('rp-video').paused,
          focus: document.activeElement ? document.activeElement.className + '#' + document.activeElement.id : '',
        }))()`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await until<number>(page, `document.getElementById('rp-video').readyState`, (n) => n > 0);
          const fresh = await page.evaluate<State>(state);
          // The space bar never plays the video behind the closed card: it opens it, and plays.
          await page.keyboard.press(' ');
          const spaced = await until<State>(page, state, (s) => s.open && !s.paused);
          await page.keyboard.press('Escape');
          const closed = await until<State>(page, state, (s) => !s.open);
          // From the keyboard, the card's own button: focus goes to the player's play button.
          await page.locator('#rp-open').focus();
          await page.keyboard.press('Enter');
          const entered = await until<State>(page, state, (s) => s.open);
          await page.keyboard.press('Escape');
          const again = await until<State>(page, state, (s) => !s.open);
          // A Tests row opens it too; Esc closes it with focus still on the row.
          await page.locator('.t-row').first().focus();
          await page.keyboard.press('Enter');
          await until<State>(page, state, (s) => s.open);
          await page.keyboard.press('Escape');
          const fromRow = await until<State>(page, state, (s) => !s.open);
          // On a short window the player and its list fit under the top bar together.
          await page.setViewportSize({ width: 1024, height: 600 });
          await page.locator('#rp-open').click();
          await until<State>(page, state, (s) => s.open);
          await page.waitForTimeout(800);
          const fit = await page.evaluate<{
            top: number;
            bottom: number;
            bar: number;
            view: number;
          }>(
            `(() => { const s = document.getElementById('report-player').getBoundingClientRect(); return { top: s.top, bottom: s.bottom, bar: document.querySelector('.menubar').getBoundingClientRect().bottom, view: innerHeight }; })()`,
          );
          return { errors, fresh, spaced, closed, entered, again, fromRow, fit };
        });
        expect(result.errors).toEqual([]);
        expect(result.fresh).toMatchObject({ open: false, paused: true });
        expect(result.spaced.focus).toMatch(/^play/);
        expect(result.closed).toMatchObject({
          open: false,
          paused: true,
          focus: 'rp-open#rp-open',
        });
        expect(result.entered.focus).toMatch(/^play/);
        expect(result.again).toMatchObject({ open: false, paused: true });
        expect(result.fromRow).toMatchObject({ open: false, paused: true });
        expect(result.fit.top).toBeGreaterThanOrEqual(result.fit.bar);
        expect(result.fit.bottom).toBeLessThanOrEqual(result.fit.view);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: the run summary card starts folded on a narrower window, never on a wide one or without script',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [],
          cases: [caseIn('a', 'First', 1)],
        };
        const asked =
          'Sign up with a new account, confirm the email from the inbox, then log in, change the password and log out again.';
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(
          file,
          renderHtmlReport(reportBundleOf(job([{ id: 'a', title: 'First' }], asked), ledger)),
        );
        interface State {
          readonly button: boolean;
          readonly expanded: string | null;
          readonly more: boolean;
          readonly moreHeight: number;
          readonly address: boolean;
          readonly promptLines: number;
          readonly promptCut: boolean;
          readonly promptButton: boolean;
        }
        const state = `(() => {
          const b = document.querySelector('.sum-tog'), m = document.querySelector('.sum-more');
          const seen = (e) => !!e && e.getClientRects().length > 0;
          return {
            button: seen(b),
            expanded: b.getAttribute('aria-expanded'),
            more: m.getBoundingClientRect().height > 1 && getComputedStyle(m).visibility === 'visible',
            moreHeight: Math.round(m.getBoundingClientRect().height),
            address: seen(document.querySelector('.sum-url')),
            promptLines: Math.round(document.querySelector('.sum-prompt-text').getBoundingClientRect().height / 22),
            promptCut: (() => { const t = document.querySelector('.sum-prompt-text'); return t.scrollWidth > t.clientWidth + 1 || getComputedStyle(t).textOverflow === 'ellipsis'; })(),
            promptButton: document.querySelector('.sum-prompt').hasAttribute('role'),
          };
        })()`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await page.evaluate('document.fonts.ready.then(() => true)');
          const narrow = await page.evaluate<State>(state);
          await page.locator('.sum-tog').click();
          // Opened, it shows the whole prompt, wrapped over its lines, with nothing to tap.
          const opened = await until<State>(page, state, (s) => s.more);
          await page.waitForTimeout(400);
          const result0 = (await page.evaluate<State>(state)).moreHeight;
          // Folding animates the card's height: a moment after the tap it is on its way, then closed.
          await page.locator('.sum-tog').click();
          await page.waitForTimeout(60);
          const folding = await page.evaluate<State>(state);
          const folded = await until<State>(page, state, (s) => !s.more && s.moreHeight === 0);
          // A click on the row (not on the address's link) opens it too.
          await page.locator('.sum-top').click({ position: { x: 230, y: 10 } });
          const byRow = await until<State>(page, state, (s) => s.more && s.moreHeight === result0);
          // Selecting the address, by dragging from the row's blank space into it, leaves it open.
          const row = await page.locator('.sum-top').boundingBox();
          if (row === null) throw new Error('The address row has no box.');
          await page.mouse.move(row.x + 230, row.y + 10);
          await page.mouse.down();
          await page.mouse.move(row.x + 40, row.y + 10, { steps: 5 });
          await page.mouse.up();
          await page.waitForTimeout(400);
          const selecting = await page.evaluate<State & { selected: string }>(
            `Object.assign(${state}, { selected: String(getSelection()) })`,
          );
          await page.evaluate('getSelection().removeAllRanges()');
          // And folds it again.
          await page.locator('.sum-top').click({ position: { x: 230, y: 10 } });
          const byRowFolded = await until<State>(page, state, (s) => !s.more && s.moreHeight === 0);
          // On a wide window the card is beside the column, open, with no button, even folded.
          await page.setViewportSize({ width: 1280, height: 800 });
          const wide = await page.evaluate<State>(state);
          await page.close();
          const bare = await browser.newPage({
            viewport: { width: 390, height: 800 },
            javaScriptEnabled: false,
          });
          await bare.goto(`file://${file}`);
          const noScriptMore = await bare.locator('.sum-more').isVisible();
          const noScriptButton = await bare.locator('.sum-tog').isVisible();
          await bare.close();
          return {
            errors,
            narrow,
            opened,
            full: result0,
            folding,
            folded,
            byRow,
            selecting,
            byRowFolded,
            wide,
            noScriptMore,
            noScriptButton,
          };
        });
        expect(result.errors).toEqual([]);
        // On load it is folded at once, never animating closed in front of the reader.
        expect(result.narrow).toMatchObject({
          button: true,
          expanded: 'false',
          more: false,
          moreHeight: 0,
          address: true,
        });
        expect(result.full).toBeGreaterThan(100);
        expect(result.folding.expanded).toBe('false');
        expect(result.folding.moreHeight).toBeGreaterThan(0);
        expect(result.folding.moreHeight).toBeLessThan(result.full);
        expect(result.opened).toMatchObject({
          button: true,
          expanded: 'true',
          more: true,
          promptCut: false,
          promptButton: false,
        });
        expect(result.opened.promptLines).toBeGreaterThan(1);
        expect(result.folded).toMatchObject({ expanded: 'false', more: false });
        expect(result.byRow).toMatchObject({ expanded: 'true', more: true });
        expect(result.selecting).toMatchObject({ expanded: 'true', more: true });
        expect(result.selecting.selected).not.toBe('');
        expect(result.byRowFolded).toMatchObject({ expanded: 'false', more: false });
        expect(result.wide).toMatchObject({ button: false, more: true, address: true });
        expect(result.noScriptMore).toBe(true);
        expect(result.noScriptButton).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: "Copy for agent" copies the issue with the report\'s address, and says so',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [],
          cases: [
            { ...caseIn('a', 'First', 1), status: 'failed', reason: 'Step 2 (click): it broke.' },
          ],
        };
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(
          file,
          renderHtmlReport(reportBundleOf(job([{ id: 'a', title: 'First' }]), ledger)),
        );
        const result = yield* Effect.tryPromise(async () => {
          const context = await browser.newContext({
            viewport: { width: 1280, height: 800 },
            permissions: ['clipboard-read', 'clipboard-write'],
          });
          const page = await context.newPage();
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          // A token in the page's own address never reaches the copy.
          await page.goto(`file://${file}?token=s3cr3t#t=1`);
          await page.locator('.copy-agent').click();
          await page
            .waitForFunction(
              `document.querySelector('.copy-agent .cp-l').textContent === 'Copied'`,
              undefined,
              { timeout: 3000 },
            )
            .catch(() => undefined);
          const label = await page.locator('.copy-agent .cp-l').textContent();
          const said = await page.locator('#copy-said').textContent();
          const copied = await page.evaluate<string>(`navigator.clipboard.readText()`);
          await page.waitForTimeout(2300);
          const after = await page.locator('.copy-agent .cp-l').textContent();
          await context.close();
          return { errors, label, said, copied, after };
        });
        expect(result.errors).toEqual([]);
        expect(result).toMatchObject({ label: 'Copied', said: 'Copied', after: 'Copy for agent' });
        expect(result.copied).toMatch(/^## First\n/);
        expect(result.copied).toContain('Raw error: a: Step 2 (click): it broke.');
        expect(result.copied).toContain(`Report: file://${file}`);
        expect(result.copied).not.toContain('s3cr3t');
        expect(result.copied).not.toMatch(/[\uE000\uE001]/);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: a looped case never skips past its own end',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 4500),
          path.join(dir, 'video', 'session-1.webm'),
        );
        // Nothing ran from 1.68 s to 4 s, so 1.98 s to 3.7 s is skipped: it starts just before the
        // first case ends (2 s) and runs past it.
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              ...caseIn('a', 'First', 1),
              endMs: 2000,
              steps: [{ index: 0, startMs: 100, endMs: 1680 }],
            },
            {
              ...caseIn('b', 'Second', 1),
              startMs: 2000,
              endMs: 4400,
              steps: [{ index: 0, startMs: 4000, endMs: 4300 }],
            },
          ],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(file, renderHtmlReport(reportBundleOf(job(cases), ledger)));
        expect(idleStretches(reportBundleOf(job(cases), ledger))).toEqual([
          { session: 1, fromMs: 1980, toMs: 3700 },
        ]);
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await page.evaluate(openPlayer);
          await until<number>(page, `document.getElementById('rp-video').readyState`, (n) => n > 0);
          // "Loop case" starts off; turn it on.
          await page.locator('#rp-loop').click();
          await page.locator('#rp-controls .play').click();
          // The case loops: it reaches its end, then starts again, never skipping to 3.7 s.
          const time = `document.getElementById('rp-video').currentTime`;
          await until<number>(page, time, (t) => t >= 1.8);
          const looped = await until<number>(page, time, (t) => t < 1 || t > 3);
          const title = await page.evaluate<string>(
            `document.querySelector('#rp-now .np-title').textContent`,
          );
          const paused = await page.evaluate<boolean>(`document.getElementById('rp-video').paused`);
          // A late tick: the player last saw the video just before the case ends, and next past
          // its end, inside the stretch (set here without the player's seek, which a tick that
          // comes late is like). It still restarts the case.
          await page.evaluate(`document.getElementById('rp-video').currentTime = 1.85`);
          const before = await page.evaluate<number>(`new Promise((done) => {
            const v = document.getElementById('rp-video');
            const look = () => {
              const at = v.currentTime;
              if (v.seeking || at < 1.86 || at > 1.95) return requestAnimationFrame(look);
              requestAnimationFrame(() => { v.currentTime = 2.1; done(at) });
            };
            requestAnimationFrame(look);
          })`);
          const after = await until<number>(page, time, (t) => t < 1 || t > 3);
          return { errors, looped, title, paused, before, after };
        });
        expect(result.errors).toEqual([]);
        expect(result.paused).toBe(false);
        expect(result.looped).toBeLessThan(1);
        expect(result.title).toBe('First');
        expect(result.before).toBeLessThan(1.97);
        expect(result.after).toBeLessThan(1);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'both players: the URL field says "Reloading page" through a reload, never through a first goto',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 3500),
          path.join(dir, 'video', 'session-1.webm'),
        );
        const record: JobRecord = {
          ...job([]),
          spec: {
            version: 1,
            // A short address: a field as wide as its contents still fits the label.
            url: 'https://a.test/',
            cases: [
              {
                id: 'c1',
                title: 'Reloads',
                steps: [
                  { action: 'goto', url: '/a' },
                  { action: 'reload' },
                  { action: 'click', target: { role: 'link', name: 'B' } },
                ],
              },
            ],
          },
        };
        // The goto from 0.1 s to 0.6 s; the reload from 1 s to 1.2 s, marked until 2.5 s.
        const ledger: CaseLedger = {
          jobId: record.jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              ...caseIn('c1', 'Reloads', 1),
              endMs: 3000,
              steps: [
                { index: 1, startMs: 100, endMs: 600 },
                { index: 2, startMs: 1000, endMs: 1200 },
                { index: 3, startMs: 2600, endMs: 2800 },
              ],
            },
          ],
        };
        const bundle = reportBundleOf(record, ledger);
        const pages = [
          ['report.html', 'rp', renderHtmlReport(bundle)],
          ['walkthrough.html', 'wt', renderWalkthrough(bundle)],
        ] as const;
        for (const [name, , html] of pages) yield* fs.writeFileString(path.join(dir, name), html);

        interface State {
          readonly reloading: boolean;
          readonly still: boolean;
          readonly label: number;
          readonly address: number;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          const seen: Record<string, ReadonlyArray<State>> = {};
          for (const [name, prefix] of pages) {
            await page.goto(`file://${path.join(dir, name)}`);
            const video = `document.getElementById('${prefix}-video')`;
            await until<number>(page, `${video}.readyState`, (n) => n > 0);
            // Where the label settles once its transitions are done.
            const state = `(() => {
              const u = document.getElementById('${prefix}-url').parentElement;
              return {
                reloading: u.classList.contains('reloading'),
                still: u.classList.contains('still'),
                label: Number(getComputedStyle(u.querySelector('.reload')).opacity),
                address: Number(getComputedStyle(u.querySelector('.addr')).opacity),
              };
            })()`;
            const at: Array<State> = [];
            // In the goto, in the reload, still within its 1.5 s, then past it: each waits until
            // the player shows it, and fails saying where it was if it never does.
            for (const [t, reloading] of [
              [0.3, false],
              [1.1, true],
              [2.3, true],
              [2.7, false],
            ] as const) {
              await page.evaluate(`${video}.currentTime = ${t}`);
              at.push(
                await until<State>(
                  page,
                  state,
                  (s) =>
                    s.reloading === reloading &&
                    s.label === (reloading ? 1 : 0) &&
                    s.address === (reloading ? 0 : 1),
                ),
              );
            }
            seen[name] = at;
          }
          // The walkthrough's in-page fullscreen, whose URL field is as wide as what it holds:
          // the label fits it, unclipped, as the address does.
          await page.evaluate(`document.querySelector('.wt').classList.add('focus')`);
          const fit = `(() => {
            const u = document.getElementById('wt-url').parentElement, r = u.querySelector('.reload');
            const a = u.getBoundingClientRect(), b = r.getBoundingClientRect();
            return {
              reloading: u.classList.contains('reloading'),
              address: u.querySelector('.addr').textContent,
              inside: b.left >= a.left && b.right <= a.right,
              clipped: r.scrollWidth > r.clientWidth,
            };
          })()`;
          await page.evaluate(`document.getElementById('wt-video').currentTime = 1.1`);
          const focused = await until<{ reloading: boolean }>(page, fit, (s) => s.reloading);
          return { errors, seen, focused };
        });
        expect(result.errors).toEqual([]);
        const off = { reloading: false, still: true, label: 0, address: 1 };
        const on = { reloading: true, still: true, label: 1, address: 0 };
        for (const [name] of pages) expect(result.seen[name]).toEqual([off, on, on, off]);
        expect(result.focused).toEqual({
          reloading: true,
          address: 'a.test/a',
          inside: true,
          clipped: false,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'offers "Show full prompt" only while the prompt does not fit, measured as the page resizes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          cases: [caseIn('c1', 'Session one', 1)],
        };
        const asked =
          'Sign up with a new account, confirm the email from the inbox, then log in, change the password and log out again.';
        // The walkthrough shows what was asked; the report keeps it in Run details, whole.
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(
          file,
          renderWalkthrough(
            reportBundleOf(job([{ id: 'c1', title: 'Session one' }], asked), ledger),
          ),
        );

        interface State {
          readonly button: boolean;
          readonly label: string;
          readonly clamped: boolean;
        }
        const state = `(() => {
          const t = document.querySelector('.prompt-text'), b = document.querySelector('.prompt-more');
          return { button: !b.hidden, label: b.textContent, clamped: t.scrollHeight > t.clientHeight + 1 };
        })()`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          await page.evaluate('document.fonts.ready.then(() => true)');
          const wide = await page.evaluate<State>(state);
          await page.setViewportSize({ width: 300, height: 800 });
          const narrow = await until<State>(page, state, (s) => s.button);
          await page.locator('.prompt-more').click();
          const open = await page.evaluate<State>(state);
          // Open, it stays offered to close at any width.
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.waitForTimeout(200);
          const openWide = await page.evaluate<State>(state);
          await page.locator('.prompt-more').click();
          const closedWide = await until<State>(page, state, (s) => !s.button);
          await page.setViewportSize({ width: 300, height: 800 });
          const narrowAgain = await until<State>(page, state, (s) => s.button);
          await page.setViewportSize({ width: 1280, height: 800 });
          const wideAgain = await until<State>(page, state, (s) => !s.button);
          return { wide, narrow, open, openWide, closedWide, narrowAgain, wideAgain };
        });
        expect(result.wide).toMatchObject({ button: false, clamped: false });
        expect(result.narrow).toMatchObject({ button: true, clamped: true });
        expect(result.narrow.label).toBe('Show full prompt');
        expect(result.open).toMatchObject({ button: true, label: 'Show less', clamped: false });
        expect(result.openWide).toMatchObject({ button: true, label: 'Show less' });
        expect(result.closedWide).toMatchObject({ button: false, label: 'Show full prompt' });
        expect(result.narrowAgain).toMatchObject({ button: true, clamped: true });
        expect(result.wideAgain).toMatchObject({ button: false, clamped: false });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    "report: an issue's timecode goes to the player and plays from there, also when it is open",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 6000),
          path.join(dir, 'video', 'session-1.webm'),
        );
        yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await page.screenshot({ path: path.join(dir, 'evidence/02/01-shot.png') });
          await page.close();
        });
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            {
              number: 1,
              startedAt: '2026-11-03T10:15:01.000Z',
              video: 'video/session-1.webm',
              // "Skip inactive" is on: it would jump over every moment asked for below.
              still: [{ fromMs: 300, toMs: 5300 }],
            },
          ],
          cases: [
            { ...caseIn('a', 'First', 1), endMs: 1200 },
            {
              ...caseIn('b', 'Second', 1),
              startMs: 1200,
              endMs: 5900,
              steps: [{ index: 1, startMs: 1300, endMs: 5800 }],
              evidence: ['evidence/02/01-shot.png'],
              shots: [
                {
                  id: '02-01',
                  path: 'evidence/02/01-shot.png',
                  name: 'shot',
                  kind: 'named',
                  step: 1,
                  fullPage: false,
                  width: 1280,
                  height: 800,
                  atMs: 2000,
                },
              ],
            },
          ],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const report = path.join(dir, 'report.html');
        yield* fs.writeFileString(
          report,
          renderHtmlReport(
            reportBundleOf(job(cases), ledger, {
              findings: {
                version: 1,
                headline: 'Two issues.',
                fixes: [
                  {
                    title: 'It jumps',
                    severity: 'high',
                    why: 'Hard to read.',
                    caseIds: ['b'],
                    video: { caseId: 'b', ms: 1300 },
                  },
                  {
                    title: 'It is grey',
                    severity: 'low',
                    why: 'Hard to see.',
                    caseIds: ['b'],
                    evidence: [{ shot: '02-01', target: { text: 'Fixture' }, mark: 'red' }],
                  },
                  {
                    title: 'It ends badly',
                    severity: 'low',
                    why: 'Hard to miss.',
                    caseIds: ['b'],
                    video: { caseId: 'b', ms: 5000 },
                  },
                  {
                    title: 'It starts badly',
                    severity: 'low',
                    why: 'Hard to miss.',
                    caseIds: ['a'],
                    video: { caseId: 'a', ms: 100 },
                  },
                ],
                cases: [],
              },
              marks: {
                '02-01': [
                  {
                    mark: 'red',
                    target: 'text "Fixture"',
                    box: { x: 10, y: 10, width: 100, height: 40 },
                    fixes: [1],
                  },
                ],
              },
            }),
          ),
        );
        interface State {
          readonly t: number;
          readonly paused: boolean;
          readonly seen: boolean;
          readonly title: string;
          readonly focus: boolean;
          readonly viewer: boolean;
        }
        // Seen: the whole video is between the top bar and the window's bottom.
        const state = `(() => {
          const v = document.getElementById('rp-video'), b = v.getBoundingClientRect();
          const bar = document.querySelector('.menubar').getBoundingClientRect().bottom;
          return {
            t: v.currentTime,
            paused: v.paused,
            seen: b.height > 0 && b.top >= bar - 1 && b.bottom <= innerHeight + 1,
            title: document.querySelector('#rp-now .np-title').textContent,
            focus: document.activeElement.matches('#rp-controls .play'),
            viewer: document.getElementById('viewer').open,
          };
        })()`;
        // What the video did since the last click, from its events, not from polls that a busy
        // machine takes late: where it was sent, and the last time it played before each.
        interface Did {
          readonly seeks: ReadonlyArray<number>;
          readonly played: ReadonlyArray<number>;
        }
        const record = `{
          const v = document.getElementById('rp-video');
          let last = -1;
          window.did = { seeks: [], played: [] };
          v.addEventListener('timeupdate', () => { if (!v.seeking && !v.paused) last = v.currentTime });
          v.addEventListener('seeking', () => {
            did.seeks.push(v.currentTime); did.played.push(last); last = -1;
          });
        }`;
        const settled = (page: Page) =>
          until<boolean>(
            page,
            `(() => { const v = document.getElementById('rp-video'); return v.readyState > 1 && !v.seeking })()`,
            (ok) => ok,
          );
        /** Clicks, then waits for \`count\` seeks: only a video that plays goes on to a second. */
        const after = async (page: Page, click: () => Promise<void>, count: number) => {
          await settled(page);
          await page.evaluate('did.seeks.length = did.played.length = 0');
          await click();
          const did = await until<Did>(page, 'did', (d) => d.seeks.length >= count);
          const now = await until<State>(page, state, (s) => s.seen);
          return { ...now, seeks: did.seeks.slice(0, count), played: did.played.slice(0, count) };
        };
        for (const viewport of [
          { width: 1280, height: 800 },
          { width: 402, height: 874 },
        ]) {
          const result = yield* Effect.tryPromise(async () => {
            const page = await browser.newPage({ viewport });
            const errors: Array<string> = [];
            page.on('pageerror', (e) => errors.push(e.message));
            await withoutGoogleFonts(page);
            await page.goto(`file://${report}`);
            await page.evaluate(record);
            const moment = page.locator('#issue-1 .issue-watch a.tc');
            const first = await after(page, () => moment.click(), 2);
            // Open and out of sight, and paused somewhere else: the same again.
            await page.evaluate(`{
              const v = document.getElementById('rp-video');
              v.pause(); v.currentTime = 0.2; scrollTo({ top: 0, behavior: 'instant' });
            }`);
            await until<State>(page, state, (s) => s.paused && !s.seen);
            const again = await after(page, () => moment.click(), 2);
            // A screenshot's time in the viewer an issue opened: the viewer closes, and the page
            // stays at the player.
            await page.evaluate(`document.getElementById('rp-video').pause()`);
            await page.locator('#issue-2 [data-shot]').first().click();
            const viewed = await after(page, () => page.locator('#viewer .v-time a.tc').click(), 2);
            await page.waitForTimeout(700);
            const stays = await page.evaluate<State>(state);
            // A moment just before the end of a looped case: the next time round skips as ever.
            await page.locator('#rp-loop').click();
            const looped = await after(
              page,
              () => page.locator('#issue-3 .issue-watch a.tc').click(),
              3,
            );
            // The start of a looped case shorter than the time without skipping: the same.
            const short = await after(
              page,
              () => page.locator('#issue-4 .issue-watch a.tc').click(),
              3,
            );
            // A step's time, inside the player, seeks and leaves a paused video paused.
            await page.evaluate(`{
              document.getElementById('rp-video').pause();
              document.querySelectorAll('#rp-list details').forEach((x) => { x.open = true });
              document.querySelector('#rp-list .case[data-id="b"] a.tc[data-t="1.3"]').click();
            }`);
            await until<State>(page, state, (s) => Math.abs(s.t - 1.3) < 0.05);
            await page.waitForTimeout(300);
            const step = await page.evaluate<State>(state);
            await page.close();
            return { errors, first, again, viewed, stays, looped, short, step };
          });
          const to = (seeks: ReadonlyArray<number>) => seeks.map((t) => Math.round(t * 10) / 10);
          expect(result.errors).toEqual([]);
          // To the moment, which plays for a while; only then what stands still is skipped.
          expect(to(result.first.seeks)).toEqual([1.3, 5]);
          expect(result.first.played[1]).toBeGreaterThan(2);
          expect(result.first).toMatchObject({ title: 'Second', focus: true });
          expect(to(result.again.seeks)).toEqual([1.3, 5]);
          expect(result.again).toMatchObject({ title: 'Second', focus: true });
          expect(to(result.viewed.seeks)).toEqual([2, 5]);
          expect(result.viewed.played[1]).toBeGreaterThan(2.7);
          expect(result.stays).toMatchObject({ seen: true, viewer: false, focus: true });
          // To the moment, back to the case's start, then over what stands still in it.
          expect(to(result.looped.seeks)).toEqual([5, 1.2, 5]);
          // It plays to its end once; then the still stretch, which runs past that end, starts it
          // again as soon as it is reached (0.6 s).
          expect(to(result.short.seeks)).toEqual([0.1, 0.1, 0.1]);
          expect(result.short.played[1]).toBeGreaterThan(0.8);
          expect(result.short.played[2]).toBeLessThan(0.8);
          expect(result.step.paused).toBe(true);
          expect(result.step.t).toBeCloseTo(1.3, 1);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'both players: a link to a moment opens there paused, and the link button gives one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        const video = yield* recorded(browser, path.join(dir, 'raw'), 3000);
        for (const n of [1, 2])
          yield* fs.copyFile(video, path.join(dir, 'video', `session-${n}.webm`));
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [1, 2].map((n) => ({
            number: n,
            startedAt: '2026-11-03T10:15:01.000Z',
            video: `video/session-${n}.webm`,
          })),
          cases: [
            { ...caseIn('a', 'First', 1), endMs: 1200 },
            {
              ...caseIn('b', 'Second', 1),
              startMs: 1200,
              endMs: 2800,
              steps: [{ index: 0, startMs: 1300, endMs: 2700 }],
            },
            caseIn('c', 'Third', 2),
          ],
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const bundle = reportBundleOf(job(cases), ledger);
        const report = path.join(dir, 'report.html');
        const walkthrough = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(report, renderHtmlReport(bundle));
        yield* fs.writeFileString(walkthrough, renderWalkthrough(bundle));
        const state = (p: string) => `(() => {
          const v = document.getElementById('${p}-video');
          return {
            t: v.currentTime, paused: v.paused, session: v.dataset.session, ready: v.readyState,
            big: !!document.getElementById('${p}-start'),
            title: (document.querySelector('#rp-now .np-title') || {}).textContent,
            step: (document.querySelector('.wt-step[aria-current]') || {}).dataset?.t,
            hash: location.hash,
            said: document.querySelector('#${p}-controls .link-said').textContent,
          };
        })()`;
        interface State {
          readonly t: number;
          readonly paused: boolean;
          readonly session: string;
          readonly ready: number;
          readonly big: boolean;
          readonly title?: string;
          readonly step?: string;
          readonly hash: string;
          readonly said: string;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          // The report, at 2 s: the second case's moment, paused, its big play button still there.
          await page.goto(`file://${report}#t=2`);
          const opened = await until<State>(
            page,
            state('rp'),
            (s) => s.ready > 0 && Math.abs(s.t - 2) < 0.05,
          );
          await page.waitForTimeout(500);
          const still = await page.evaluate<State>(state('rp'));
          // Another moment, in the second session, from the address: there too, still paused.
          await page.evaluate(`location.hash = 't=0.5&s=2'`);
          const moved = await until<State>(
            page,
            state('rp'),
            (s) => s.session === '2' && Math.abs(s.t - 0.5) < 0.05,
          );
          // The link button puts the moment shown in the address and copies it.
          await page.evaluate(`document.getElementById('rp-video').currentTime = 0.75`);
          await until<State>(page, state('rp'), (s) => Math.abs(s.t - 0.75) < 0.05);
          // It first opens a menu: the moment shown, or the whole video.
          await page.locator('#rp-controls .link').click();
          const menu = await page.evaluate(`(() => {
            const m = document.querySelector('#rp-controls .link-menu');
            const b = m.getBoundingClientRect(), c = document.getElementById('rp-controls').getBoundingClientRect();
            return {
              open: !m.hidden,
              expanded: document.querySelector('#rp-controls .link').getAttribute('aria-expanded'),
              items: [...m.querySelectorAll('[role=menuitem]')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()),
              focused: document.activeElement.dataset.link,
              inside: b.left >= c.left - 0.5 && b.right <= c.right + 0.5,
            };
          })()`);
          // Arrow keys move in it; Escape closes it, focus back on the button.
          await page.keyboard.press('ArrowDown');
          const second = await page.evaluate(`document.activeElement.dataset.link`);
          await page.keyboard.press('Escape');
          const escaped = await page.evaluate(`({
            open: !document.querySelector('#rp-controls .link-menu').hidden,
            focus: document.activeElement.classList.contains('link'),
          })`);
          await page.locator('#rp-controls .link').click();
          await page.locator('#rp-controls [data-link="moment"]').click();
          const linked = await until<State>(page, state('rp'), (s) => s.said !== '');
          // A click elsewhere closes the menu.
          await page.locator('#rp-controls .link').click();
          await page.mouse.click(5, 5);
          const outside = await page.evaluate(
            `document.querySelector('#rp-controls .link-menu').hidden`,
          );
          // The whole video: from the start of the first session.
          await page.locator('#rp-controls .link').click();
          await page.locator('#rp-controls [data-link="start"]').click();
          const whole = await until<State>(
            page,
            state('rp'),
            (s) => s.hash === '#t=0' && s.said !== '',
          );
          // The walkthrough, at 1.5 s of the first session: that step marked, paused.
          await page.goto(`file://${walkthrough}#t=1.5`);
          const walked = await until<State>(
            page,
            state('wt'),
            (s) => s.ready > 0 && Math.abs(s.t - 1.5) < 0.05 && s.step !== undefined,
          );
          // No moment asked for: the frame where the first page had loaded (its goto, step 0,
          // ended at 0.4 s), not the blank one at 0.
          await page.goto('about:blank');
          await page.goto(`file://${walkthrough}#t=`);
          const plain = await until<State>(page, state('wt'), (s) => s.ready > 0);
          return {
            errors,
            opened,
            still,
            moved,
            menu,
            second,
            escaped,
            linked,
            outside,
            whole,
            walked,
            plain,
          };
        });
        expect(result.errors).toEqual([]);
        expect(result.opened).toMatchObject({ paused: true, big: true, title: 'Second' });
        expect(result.still).toMatchObject({ paused: true, big: true });
        expect(result.still.t).toBeCloseTo(2, 1);
        expect(result.moved).toMatchObject({ paused: true, title: 'Third' });
        expect(result.linked.hash).toBe('#t=0.75&s=2');
        // A local page warns that the link opens only here (a file: on this computer).
        expect(result.linked.said).toMatch(
          /^(Link to 0:00 copied\.|Copy the link from the address bar\.) It opens only on this computer\.$/,
        );
        expect(result.menu).toEqual({
          open: true,
          expanded: 'true',
          items: ['Link to 0:00', 'Link to the whole video, from 0:00'],
          focused: 'moment',
          inside: true,
        });
        expect(result.second).toBe('start');
        expect(result.escaped).toEqual({ open: false, focus: true });
        expect(result.outside).toBe(true);
        expect(result.whole.hash).toBe('#t=0');
        expect(result.whole.said).toMatch(
          /^(Link to the whole video copied\.|Copy the link from the address bar\.) It opens only on this computer\.$/,
        );
        expect(result.walked).toMatchObject({ paused: true, big: true, step: '1.3', session: '1' });
        expect(result.plain.t).toBeCloseTo(0.4, 1);
        expect(result.plain.paused).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'both players: on a phone, fullscreen takes the whole screen, also where the browser has no fullscreen',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        const video = yield* recorded(browser, path.join(dir, 'raw'), 1500);
        yield* fs.copyFile(video, path.join(dir, 'video', 'session-1.webm'));
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [caseIn('a', 'First', 1)],
        };
        const bundle = reportBundleOf(job([{ id: 'a', title: 'First' }]), ledger);
        yield* fs.writeFileString(path.join(dir, 'report.html'), renderHtmlReport(bundle));
        yield* fs.writeFileString(path.join(dir, 'walkthrough.html'), renderWalkthrough(bundle));
        const state = (p: string) => `(() => {
          const f = document.querySelector('.fs').getBoundingClientRect();
          const s = document.querySelector('#${p}-video').closest('.screen').getBoundingClientRect();
          const c = document.getElementById('${p}-controls').getBoundingClientRect();
          return {
            whole: f.top === 0 && f.left === 0 && f.width === innerWidth && f.height === innerHeight,
            bar: getComputedStyle(document.querySelector('.menubar')).display !== 'none',
            shown: s.top >= 0 && c.bottom <= innerHeight && s.width > innerWidth * 0.9,
            centred: Math.abs(s.top - (innerHeight - c.bottom)) < 40,
          };
        })()`;
        const result = yield* Effect.tryPromise(async () => {
          const out: Record<string, unknown> = {};
          for (const page of ['report', 'walkthrough'])
            for (const api of [true, false]) {
              const tab = await browser.newPage({
                viewport: { width: 402, height: 874 },
                isMobile: true,
                hasTouch: true,
              });
              // An iPhone: no fullscreen for anything but a video.
              if (!api)
                await tab.addInitScript(`Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false });
                  Element.prototype.requestFullscreen = undefined;`);
              await withoutGoogleFonts(tab);
              await tab.goto(
                `file://${path.join(dir, `${page}.html`)}${page === 'report' ? '#t=0.5' : ''}`,
              );
              const p = page === 'report' ? 'rp' : 'wt';
              await until<{ ready: number }>(
                tab,
                `({ ready: document.getElementById('${p}-video').readyState })`,
                (s) => s.ready > 0,
              );
              await tab.evaluate(`scrollTo(0, 200)`);
              await tab.locator(`#${p}-controls .full`).click();
              await tab.waitForTimeout(300);
              out[`${page}-${api ? 'api' : 'page'}`] = await tab.evaluate(state(p));
              await tab.close();
            }
          return out;
        });
        const full = { whole: true, bar: false, shown: true, centred: true };
        expect(result).toEqual({
          'report-api': full,
          'report-page': full,
          'walkthrough-api': full,
          'walkthrough-page': full,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'both players: paused before the first page loaded, they show it loaded, and play from the start',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 3000),
          path.join(dir, 'video', 'session-1.webm'),
        );
        // The case opens the job's page (step 0, the goto every case starts with), which ends at
        // 1 s: before then the video is blank.
        const spec = job([{ id: 'a', title: 'Open' }]);
        const ledger: CaseLedger = {
          jobId: spec.jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              ...caseIn('a', 'Open', 1),
              startMs: 0,
              endMs: 2800,
              steps: [
                { index: 0, startMs: 0, endMs: 1000 },
                { index: 1, startMs: 1200, endMs: 2600 },
              ],
            },
          ],
        };
        const bundle = reportBundleOf(spec, ledger);
        const report = path.join(dir, 'report.html');
        const walkthrough = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(report, renderHtmlReport(bundle));
        yield* fs.writeFileString(walkthrough, renderWalkthrough(bundle));
        interface State {
          readonly t: number;
          readonly paused: boolean;
          readonly ready: number;
          readonly now: string;
          readonly url: string;
        }
        const state = (p: string) => `(() => {
          const v = document.getElementById('${p}-video');
          return {
            t: v.currentTime, paused: v.paused, ready: v.readyState,
            now: document.querySelector('#${p}-controls .now').textContent,
            url: document.getElementById('${p}-url').textContent,
          };
        })()`;
        const loaded = (s: State) => s.ready > 0 && Math.abs(s.t - 1) < 0.05;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          // The report: its first case starts at 0, but the frame shown is the page at 1 s.
          await page.goto(`file://${report}`);
          await page.evaluate(openPlayer);
          const report0 = await until<State>(page, state('rp'), loaded);
          // Playing starts from the case's start, not from the frame shown.
          await page.locator('#rp-controls .play').click();
          await until<State>(page, state('rp'), (s) => !s.paused);
          await page.waitForTimeout(300);
          await page.evaluate(`document.getElementById('rp-video').pause()`);
          const after = await page.evaluate<State>(state('rp'));
          // The walkthrough: the same at first, and again when its first step is chosen, paused.
          await page.goto(`file://${walkthrough}`);
          const walk0 = await until<State>(page, state('wt'), loaded);
          await page.evaluate(`document.getElementById('wt-video').currentTime = 2`);
          await until<State>(page, state('wt'), (s) => Math.abs(s.t - 2) < 0.05);
          await page.locator('.wt-step[data-t]').first().click();
          const chosen = await until<State>(page, state('wt'), loaded);
          return { errors, report0, after, walk0, chosen };
        });
        expect(result.errors).toEqual([]);
        for (const s of [result.report0, result.walk0, result.chosen])
          expect(s).toMatchObject({ paused: true, now: '0:00', url: 'example.test/' });
        // 0.3 s of play from 0 s, not from the 1 s shown.
        expect(result.after.t).toBeGreaterThan(0);
        expect(result.after.t).toBeLessThan(0.9);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'report: a link to a moment far down the cases opens the player there, its card scrolled into the list',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 3500),
          path.join(dir, 'video', 'session-1.webm'),
        );
        // Forty cases of 80 ms: the list scrolls thousands of pixels to the 33rd.
        const ledger: CaseLedger = {
          jobId: job([]).jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: Array.from({ length: 40 }, (_, i) => ({
            ...caseIn(`c${i}`, `Case ${i}`, 1),
            startMs: i * 80,
            endMs: (i + 1) * 80,
            steps: [{ index: 0, startMs: i * 80, endMs: (i + 1) * 80 }],
          })),
        };
        const cases = ledger.cases.map((c) => ({ id: c.id, title: c.title }));
        const file = path.join(dir, 'report.html');
        yield* fs.writeFileString(file, renderHtmlReport(reportBundleOf(job(cases), ledger)));
        const state = `(() => {
          const v = document.getElementById('rp-video');
          const list = document.getElementById('rp-list').getBoundingClientRect();
          const card = document.getElementById('case-c32').getBoundingClientRect();
          return { t: v.currentTime, paused: v.paused, ready: v.readyState,
            open: !document.getElementById('report-player').classList.contains('closed'),
            listed: document.getElementById('rp-list').scrollTop,
            inView: card.top >= list.top - 1 && card.bottom <= list.bottom + 1,
            title: document.querySelector('#rp-now .np-title').textContent };
        })()`;
        interface State {
          readonly t: number;
          readonly paused: boolean;
          readonly ready: number;
          readonly open: boolean;
          readonly listed: number;
          readonly inView: boolean;
          readonly title: string;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 600 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}#t=2.6`);
          await until<State>(page, state, (s) => s.ready > 0 && Math.abs(s.t - 2.6) < 0.05);
          // Long enough for late layout.
          await page.waitForTimeout(1000);
          const settled = await page.evaluate<State>(state);
          // Scrolling the page never picks another case: the player plays what it plays.
          await page.mouse.move(640, 100);
          await page.mouse.wheel(0, -5000);
          await page.waitForTimeout(500);
          const scrolled = await page.evaluate<State>(state);
          return { errors, settled, scrolled };
        });
        expect(result.errors).toEqual([]);
        expect(result.settled).toMatchObject({
          open: true,
          paused: true,
          title: 'Case 32',
          inView: true,
        });
        expect(result.settled.t).toBeCloseTo(2.6, 1);
        expect(result.settled.listed).toBeGreaterThan(2000);
        expect(result.scrolled).toMatchObject({ paused: true, title: 'Case 32' });
        expect(result.scrolled.t).toBeCloseTo(2.6, 1);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
