import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Path } from 'effect';
import { type Page } from 'playwright-core';
import { type CaseLedger, type JobRecord, reportBundleOf } from '../src/schema/index.js';
import { renderWalkthrough } from '../src/report/index.js';
import { tempRoot } from './fakes.js';
import { found } from './browser-fixture.js';
import { launched, recorded } from './browser-input.js';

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
        steps: [{ action: 'expectText' as const, text: 'Fixture' }],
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
        }
        const state = `(() => {
          const v = document.getElementById('wt-video');
          return {
            session: v.dataset.session,
            note: !document.getElementById('wt-unloaded').hidden,
            paused: v.paused,
            time: v.currentTime,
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
          await page.goto(`file://${file}`);
          await until<boolean>(page, 'window.ran === true', (ran) => ran);
          const failedFirst = await page.evaluate<boolean>('window.failedFirst');
          const first = await until<State>(page, state, (s) => s.note);
          // The rest of the script ran: a pill seeks and plays.
          await page.locator('a.wt-pill[data-s="2"][data-t="0.5"]').click();
          const second = await until<State>(
            page,
            state,
            (s) => s.session === '2' && !s.note && !s.paused && s.time > 0.5,
          );
          return { errors, failedFirst, first, second };
        });
        expect(result.failedFirst).toBe(true);
        expect(result.errors).toEqual([]);
        expect(result.first).toMatchObject({ session: '1', note: true });
        expect(result.second).toMatchObject({ session: '2', note: false, paused: false });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
