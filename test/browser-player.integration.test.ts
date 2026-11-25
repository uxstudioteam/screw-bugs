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
          // On a wide screen the big play button lays the video out large in the page, plays it
          // and is gone for good; Escape brings the page back, still playing.
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.locator('#wt-start').click();
          const playing = await until<State>(page, state, (s) => !s.paused && s.time > 0.55);
          await page.keyboard.press('Escape');
          const back = await until<State>(page, state, (s) => !s.expanded);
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
        expect(result.playing).toMatchObject({ session: '2', start: false, expanded: true });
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
          const big = await page.locator('#rp-start').isVisible();
          await page.locator('#rp-controls .play').click();
          const playing = await until<State>(page, state, (s) => !s.paused && s.time > 0.2);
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
        // The big play button shows until the video first plays, by any control.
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
    'both players: a page load shows its card while the time shown is in it, also when sought into',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        const browser = yield* launched;
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(
          yield* recorded(browser, path.join(dir, 'raw'), 1600),
          path.join(dir, 'video', 'session-1.webm'),
        );
        const record: JobRecord = {
          ...job([]),
          spec: {
            version: 1,
            url: 'https://example.test/',
            cases: [
              {
                id: 'list',
                title: 'The list loads',
                steps: [
                  { action: 'goto', url: '/' },
                  { action: 'goto', url: '/shares' },
                  { action: 'scroll', by: 100 },
                ],
              },
            ],
          },
        };
        const ledger: CaseLedger = {
          jobId: record.jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              id: 'list',
              title: 'The list loads',
              status: 'passed',
              session: 1,
              startMs: 0,
              endMs: 1_500,
              steps: [
                // The session's first step: its load starts with the video.
                { index: 1, startMs: 50, endMs: 100, action: { kind: 'goto' } },
                { index: 2, startMs: 200, endMs: 400, action: { kind: 'goto' }, shownMs: 700 },
                { index: 3, startMs: 400, endMs: 1_500 },
              ],
              evidence: [],
            },
          ],
        };
        const bundle = reportBundleOf(record, ledger);
        yield* fs.writeFileString(path.join(dir, 'walkthrough.html'), renderWalkthrough(bundle));
        yield* fs.writeFileString(path.join(dir, 'report.html'), renderHtmlReport(bundle));

        interface Load {
          readonly on: boolean;
          readonly url: string;
          /** Whether the pill grows out of the window's URL field (its toolbar's class). */
          readonly pill: boolean;
          /** Whether screen readers get the card: not hidden from them, and laid out. */
          readonly spoken: boolean;
          /** The address on the card the report's fullscreen shows. */
          readonly cardUrl: string;
          readonly time: number;
        }
        const results = yield* Effect.forEach(['wt', 'rp'] as const, (prefix) =>
          Effect.tryPromise(async () => {
            const page = await browser.newPage();
            const errors: Array<string> = [];
            page.on('pageerror', (e) => errors.push(e.message));
            await withoutGoogleFonts(page);
            await page.goto(
              `file://${path.join(dir, prefix === 'wt' ? 'walkthrough.html' : 'report.html')}`,
            );
            const state = `(() => {
              const l = document.getElementById('${prefix}-loading');
              return {
                on: l.classList.contains('on'),
                url: document.getElementById('${prefix}-loading-url').textContent,
                pill: document
                  .getElementById('${prefix}-url')
                  .closest('.toolbar')
                  .classList.contains('loading-on'),
                spoken:
                  l.getAttribute('aria-hidden') === 'false' &&
                  getComputedStyle(l).visibility === 'visible' &&
                  getComputedStyle(l.querySelector('.loading-card')).display !== 'none' &&
                  l.querySelector('.loading-card').textContent.includes('Navigating to a new page'),
                cardUrl: l.querySelector('.loading-url').textContent,
                time: document.getElementById('${prefix}-video').currentTime,
              };
            })()`;
            // Seeks, then reads once the player has handled the seek (its listener came first).
            const at = (s: number) =>
              page.evaluate<Load>(`new Promise((done) => {
                const v = document.getElementById('${prefix}-video');
                v.addEventListener('seeked', () => done(${state}), { once: true });
                v.currentTime = ${s};
              })`);
            await until<number>(
              page,
              `document.getElementById('${prefix}-video').readyState`,
              (r) => r >= 1,
            );
            // Sought into the middle of a load, past its end, between two loads and into each.
            const inside = await at(0.5);
            const after = await at(0.8);
            const between = await at(0.15);
            const again = await at(0.3);
            const first = await at(0.02);
            // Resized between two loads, with the pill at rest: the next opening starts from the
            // URL field's new box. (Resized while it closes, it closes onto the new box instead.)
            await at(0.8);
            await until<number>(
              page,
              `document.getElementById('${prefix}-video').closest('.window')` +
                `.querySelector('.url-pill-body').getAnimations().length`,
              (n) => n === 0,
            );
            await page.setViewportSize({ width: 700, height: 800 });
            await page.evaluate(
              'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
            );
            const opening = await page.evaluate<{ readonly field: string; readonly from: string }>(
              `new Promise((done) => {
                const v = document.getElementById('${prefix}-video');
                const body = v.closest('.window').querySelector('.url-pill-body');
                const a = document.getElementById('${prefix}-url').parentElement.getBoundingClientRect();
                const b = body.getBoundingClientRect();
                const field = [a.top - b.top, b.right - a.right, b.bottom - a.bottom, a.left - b.left]
                  .map(Math.round).join(' ');
                // inset() as computed drops the sides equal to their opposite.
                const sides = (c) => {
                  const n = (c.replace(/round.*/, '').match(/-?[\\d.]+(?=px)|\\b0\\b/g) || []).map((x) => Math.round(Number(x)));
                  const [t, r = t, bo = t, l = r] = n.slice(0, 4);
                  return [t, r, bo, l].join(' ');
                };
                v.addEventListener('seeked', () => {
                  const t = body.getAnimations().find((x) => x.transitionProperty === 'clip-path');
                  done({ field, from: t ? sides(t.effect.getKeyframes()[0].clipPath) : 'none' });
                }, { once: true });
                v.currentTime = 0.5;
              })`,
            );
            return { errors, inside, after, between, again, first, opening };
          }),
        );
        for (const result of results) {
          expect(result.errors).toEqual([]);
          expect(result.inside).toMatchObject({
            on: true,
            url: 'https://example.test/shares',
            pill: true,
            spoken: true,
            cardUrl: 'https://example.test/shares',
          });
          expect(result.after).toMatchObject({ on: false, pill: false, spoken: false });
          expect(result.between.on).toBe(false);
          expect(result.again.on).toBe(true);
          expect(result.first).toMatchObject({ on: true, url: 'https://example.test/' });
          expect(result.opening.from).toBe(result.opening.field);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
