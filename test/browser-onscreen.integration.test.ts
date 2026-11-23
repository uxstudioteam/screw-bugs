import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { Engine } from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, useFixtureSite } from './browser-fixture.js';

describe.skipIf(!found)('how elements show on the screen, in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'records clipped, covered, faded and off-screen targets without changing a status',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        // What does not show is measured again until the step's timeout: keep them short.
        const brief = { timeoutMs: 1_000 };
        const button = (name: string) => ({ role: 'button', name });
        const checks = [
          { action: 'waitFor', target: { css: '#control' } },
          { action: 'waitFor', target: button('Clipped button'), ...brief },
          { action: 'waitFor', target: button('Trapped item'), ...brief },
          { action: 'waitFor', target: button('Covered button'), ...brief },
          { action: 'waitFor', target: button('Under a click catcher') },
          { action: 'waitFor', target: button('Faded button'), ...brief },
          { action: 'expectText', text: 'Screen reader note', ...brief },
          {
            action: 'waitFor',
            target: { frame: { css: 'iframe.framed' }, ...button('Framed below') },
            ...brief,
          },
          {
            action: 'waitFor',
            target: { frame: { css: 'iframe.faded' }, ...button('In a faded frame') },
            ...brief,
          },
          { action: 'waitFor', target: button('Beside a small cover') },
          { action: 'waitFor', target: button('Below the fold') },
          { action: 'click', target: { css: '#control' } },
        ] as const;
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}onscreen`,
            cases: [
              { id: 'checks', title: 'What shows and what does not', steps: checks },
              {
                id: 'slow',
                title: 'Measuring ten matches that each take long to measure',
                steps: [
                  { action: 'goto', url: `${url}onscreen-slow` },
                  { action: 'waitFor', target: button('Clipped copy'), timeoutMs: 500 },
                ],
              },
              {
                id: 'hidden-wait',
                title: 'Waiting for an element that never shows',
                steps: [{ action: 'waitFor', target: button('Never shown'), ...brief }],
              },
              {
                id: 'hidden-click',
                title: 'Clicking an element that never shows',
                steps: [{ action: 'click', target: button('Never shown'), ...brief }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const [checked, slow, waited, clicked] = ledger.cases;
          // Statuses come from the steps alone: every check held.
          expect(checked?.status).toBe('passed');
          const seen = new Map(checked!.steps!.map((s) => [s.index, s.onScreen]));
          expect(seen.get(1)).toEqual({ shown: 1 });
          expect(seen.get(2)).toEqual({ shown: 0, problem: 'clipped', by: 'div.box' });
          expect(seen.get(3)).toEqual({
            shown: 0,
            problem: 'clipped',
            by: 'div[role="menu"][aria-label="Parent menu"]',
          });
          expect(seen.get(4)).toEqual({ shown: 1, problem: 'covered', by: 'div.cover' });
          // A transparent layer that only catches clicks paints nothing over it.
          expect(seen.get(5)).toEqual({ shown: 1 });
          expect(seen.get(6)).toEqual({ shown: 1, problem: 'transparent', by: 'itself' });
          expect(seen.get(7)).toEqual({
            shown: 0,
            problem: 'clipped',
            by: 'span.sr itself (clip)',
          });
          // In its own document it would show; the box around its frame cuts it off.
          expect(seen.get(8)).toEqual({ shown: 0, problem: 'offscreen', by: 'its frame' });
          // Its frame is faded out: the opacity walk goes on through the frame's element.
          expect(seen.get(9)).toEqual({ shown: 1, problem: 'transparent', by: 'iframe.faded' });
          // What overflows a small opaque box is transparent: the box paints only inside itself.
          expect(seen.get(10)).toEqual({ shown: 1 });
          // Below the fold: scrolled to, as a person would, then on screen.
          expect(seen.get(11)).toEqual({ shown: 1 });
          // The page is scrolled to its end now: a click scrolls to its element itself, so the
          // control above the view is not flagged.
          expect(seen.get(12)).toEqual({ shown: 0 });

          // Every look after the first fits in what is left of the wait: not ten looks of 500 ms.
          expect(slow?.status).toBe('passed');
          const measuredSlowly = slow!.steps!.find((s) => s.index === 2)!;
          expect(measuredSlowly.onScreen).toMatchObject({ shown: 0, problem: 'clipped' });
          expect(measuredSlowly.endMs - measuredSlowly.startMs).toBeLessThan(2_500);

          // An element that is in the page but never shows: why, in the step's own words.
          expect(waited?.status).toBe('failed');
          expect(waited?.reason).toBe(
            `Waiting for the "Never shown" button to show after opening ${url}onscreen: No element matching button "Never shown" became visible within 1 s; one is in the page, but display: none on div.`,
          );
          expect(clicked?.status).toBe('blocked');
          expect(clicked?.reason).toBe(
            'Clicking the "Never shown" button: No element matching button "Never shown" became visible within 1 s; one is in the page, but display: none on div.',
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
});
