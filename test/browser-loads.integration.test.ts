import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { Engine } from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, useFixtureSite } from './browser-fixture.js';

describe.skipIf(!found)('page loads in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'judges pages that answer late, new tabs and every frame, wherever they navigate',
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
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const on = (id: string, page: string, steps: ReadonlyArray<Record<string, unknown>>) => ({
            id,
            title: id,
            steps: [{ action: 'goto', url: page }, ...steps] as never,
          });
          const click = (name: string, role = 'link') => ({
            action: 'click',
            target: { role, name },
          });
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              // The 404 comes after the click returned, and after expectText would give up; the
              // error page says "Not found".
              on('late', '/late', [
                click('Late', 'button'),
                { action: 'expectText', text: 'Not found' },
                { action: 'screenshot', name: 'after' },
              ]),
              on('broken-tab', '/tabs', [click('Broken tab')]),
              // Later steps act on the case's own page, not the new tab.
              on('fine-tab', '/tabs', [
                click('Dashboard tab'),
                // The page stays; its text was there before the click, so only its URL tells.
                { action: 'expectUrl', includes: '/tabs' },
              ]),
              // javascript: runs as the page's own script: no navigation, nothing refused.
              on('script-swap', '/swap', [
                click('Script swap'),
                { action: 'expectText', text: 'from script' },
              ]),
              // Chromium refuses a page's own top-level navigation to data:; the page stays.
              on('data-swap', '/swap', [
                click('Data swap'),
                { action: 'expectUrl', includes: '/swap' },
              ]),
              on('data-frame', '/frames', [
                click('Data frame', 'button'),
                { action: 'screenshot', name: 'after' },
              ]),
              // Chromium refuses a file: frame in an http page; the frame stays empty.
              on('file-frame', '/frames', [
                click('File frame', 'button'),
                { action: 'expectUrl', includes: '/frames' },
              ]),
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['late', 'failed'],
            ['broken-tab', 'failed'],
            ['fine-tab', 'passed'],
            ['script-swap', 'passed'],
            ['data-swap', 'passed'],
            ['data-frame', 'blocked'],
            ['file-frame', 'passed'],
          ]);
          expect(byId['late']?.reason).toBe(
            'Step 2 (click button "Late"): The page it opened returned HTTP 404.',
          );
          expect(byId['late']?.evidence.some((file) => file.includes('after'))).toBe(false);
          expect(byId['broken-tab']?.reason).toBe(
            'Step 2 (click link "Broken tab"): The page it opened in a new tab or window returned HTTP 404.',
          );
          expect(byId['data-frame']).toMatchObject({
            step: 2,
            reason:
              'Step 2 (click button "Data frame"): A frame in the page went to a data: URL; only http and https pages are tested, so nothing from it was saved.',
            // Only the page before the click, when the frame was still on the web.
            evidence: ['evidence/06/01-step2-click.png'],
          });
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'blocks a case whose page never finishes loading, at the step that opened it',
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
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const ledger = yield* engine.awaitRun(
            yield* engine.startRun({
              version: 1,
              url,
              cases: [
                {
                  id: 'hang',
                  title: 'A link to a page that never answers',
                  steps: [
                    { action: 'goto', url: '/late' },
                    { action: 'click', target: { role: 'link', name: 'Hang' } },
                    { action: 'expectText', text: 'Late' },
                  ],
                },
              ],
            }),
          );
          expect(ledger.cases.map((c) => [c.status, c.step, c.reason])).toEqual([
            [
              'blocked',
              2,
              'Step 2 (click link "Hang"): The page it opened did not finish loading within 15 s.',
            ],
          ]);

          // The load is stopped once judged, so the evidence is gathered from the page the click
          // left, at once, instead of every read waiting on the load.
          const hang = ledger.cases[0]!;
          expect(hang.shots?.some((shot) => shot.kind === 'failure')).toBe(true);
          expect(hang.facts).toMatchObject({ url: `${url}late`, text: 'Late Hang' });
          // Evidence comes right after the 15 s wait for the load, not some 20 s later.
          const clicked = hang.steps!.find((step) => step.index === 2)!;
          expect(hang.endMs! - clicked.endMs).toBeLessThan(20_000);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'judges every page load of every tab, whenever it starts, and never blames a failed click on one',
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
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const on = (id: string, page: string, steps: ReadonlyArray<Record<string, unknown>>) => ({
            id,
            title: id,
            steps: [{ action: 'goto', url: page }, ...steps] as never,
          });
          const ledger = yield* engine.awaitRun(
            yield* engine.startRun({
              version: 1,
              url,
              cases: [
                on('disabled', '/disabled', [
                  { action: 'click', target: { role: 'button', name: 'Go' } },
                ]),
                on('popup-late', '/popup-late', [
                  { action: 'click', target: { role: 'button', name: 'Open' } },
                  { action: 'expectText', text: 'Ready' },
                ]),
                on('unsafe-port', '/popup-dead', [
                  { action: 'click', target: { role: 'button', name: 'Unsafe port' } },
                ]),
                on('closed-port', '/popup-dead', [
                  { action: 'click', target: { role: 'link', name: 'Closed port' } },
                ]),
                on('download', '/download', [
                  { action: 'click', target: { role: 'link', name: 'Get the file' } },
                  { action: 'expectUrl', includes: '/download' },
                ]),
              ],
            }),
          );
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            [
              'disabled',
              'blocked',
              'Step 2 (click button "Go"): The element was found but could not be clicked within 5 s.',
            ],
            [
              'popup-late',
              'failed',
              'Step 3 (expectText "Ready"): A page load in a new tab or window that started during this step returned HTTP 404.',
            ],
            [
              'unsafe-port',
              'blocked',
              'Step 2 (click button "Unsafe port"): The page it opened in a new tab or window could not be loaded: net::ERR_UNSAFE_PORT.',
            ],
            [
              'closed-port',
              'blocked',
              'Step 2 (click link "Closed port"): The page it opened in a new tab or window could not be loaded: net::ERR_CONNECTION_REFUSED.',
            ],
            ['download', 'passed', undefined],
          ]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
});
