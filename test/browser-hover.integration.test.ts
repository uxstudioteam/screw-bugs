import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path } from 'effect';
import { chromium } from 'playwright-core';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { Engine } from '../src/core/index.js';
import { ReportRendererHtml, renderWalkthrough } from '../src/report/index.js';
import { type CaseLedger, type JobRecord, reportBundleOf } from '../src/schema/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, pages, useFixtureSite } from './browser-fixture.js';
import { recorded } from './browser-input.js';
import { withoutGoogleFonts } from './web-fonts.js';

// A chat whose messages show their Reply button only while the pointer is over them (by CSS
// `:hover`), and say so from a `mouseenter` handler of their own.
const chat = (out: string) =>
  `<style>.msg { width: 400px; padding: 16px } .msg .reply { visibility: hidden }
    .msg:hover .reply { visibility: visible }</style>
  <div class="msg" id="first"><span>Hi there</span>
    <button class="reply" onclick="document.getElementById('out').textContent = 'Replying to Hi there'">Reply</button></div>
  <div class="msg"><span>Second message</span></div>
  <p id="out">${out}</p>
  <script>document.getElementById('first').addEventListener('mouseenter', () =>
    document.body.append('The pointer is over the first message'))</script>`;
pages['/hover-chat'] = `<!doctype html><title>Chat</title>${chat('')}`;
pages['/hover-frame'] =
  `<!doctype html><title>Chat in a frame</title><p>Around the frame</p>` +
  `<iframe class="chat" style="width: 600px; height: 400px" srcdoc="${chat('').replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`;

// A message whose `mouseenter` handler opens a page that is missing, a moment after the hover.
pages['/hover-away'] = `<!doctype html><title>Hover away</title>
  <div class="msg" style="width: 400px; padding: 16px">Preview</div>
  <script>document.querySelector('.msg').addEventListener('mouseenter', () =>
    setTimeout(() => { location = '/hover-away-missing'; }, 100))</script>`;

describe.skipIf(!found)('a hover step in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'moves the pointer over an element, so a button shown only on hover can be clicked',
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
          const frame = { css: 'iframe.chat' };
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'no-hover',
                title: 'Reply without hovering',
                steps: [
                  { action: 'goto', url: '/hover-chat' },
                  {
                    action: 'click',
                    target: { role: 'button', name: 'Reply' },
                    timeoutMs: 1_000,
                  },
                ],
              },
              {
                id: 'hover',
                title: 'Reply after hovering',
                steps: [
                  { action: 'goto', url: '/hover-chat' },
                  { action: 'hover', target: { text: 'Hi there' } },
                  { action: 'expectText', text: 'The pointer is over the first message' },
                  { action: 'click', target: { role: 'button', name: 'Reply' } },
                  { action: 'expectText', text: 'Replying to Hi there' },
                ],
              },
              {
                id: 'hover-frame',
                title: 'Reply after hovering, in a frame',
                steps: [
                  { action: 'goto', url: '/hover-frame' },
                  { action: 'hover', target: { frame, text: 'Hi there' } },
                  { action: 'click', target: { frame, role: 'button', name: 'Reply' } },
                  { action: 'expectText', frame, text: 'Replying to Hi there' },
                ],
              },
              // The hover's own navigation 404s after it returned: judged as the hover's, as the
              // last step and before another one.
              {
                id: 'hover-away-last',
                title: 'Hover opens a missing page',
                steps: [
                  { action: 'goto', url: '/hover-away' },
                  { action: 'hover', target: { text: 'Preview' } },
                ],
              },
              {
                id: 'hover-away',
                title: 'Hover opens a missing page, then a screenshot',
                steps: [
                  { action: 'goto', url: '/hover-away' },
                  { action: 'hover', target: { text: 'Preview' } },
                  { action: 'screenshot', name: 'after' },
                ],
              },
              {
                id: 'hover-missing',
                title: 'Hover over nothing',
                steps: [
                  { action: 'goto', url: '/hover-chat' },
                  { action: 'hover', target: { text: 'No such message' }, timeoutMs: 1_000 },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['no-hover', 'blocked'],
            ['hover', 'passed'],
            ['hover-frame', 'passed'],
            ['hover-away-last', 'failed'],
            ['hover-away', 'failed'],
            ['hover-missing', 'blocked'],
          ]);
          for (const id of ['hover-away-last', 'hover-away'])
            expect(byId[id]?.reason).toBe(
              'Hovering over "Preview": The page it opened returned HTTP 404.',
            );
          expect(byId['hover-away']?.evidence.some((file) => file.includes('after'))).toBe(false);
          expect(byId['hover-missing']?.reason).toContain('Hovering over "No such message"');

          // The hover records no time or point, only what it was and when it returned; it is
          // measured, and its screenshot taken, after it.
          const hover = byId['hover']!.steps!.find((s) => s.index === 2)!;
          expect(hover.action).toEqual({ kind: 'hover', doneMs: expect.any(Number) });
          expect(hover.onScreen).toMatchObject({ shown: 1 });
          expect(hover.onScreen).not.toHaveProperty('problem');
          expect(byId['hover']!.shots?.some((s) => s.name === 'step2-hover' && s.step === 2)).toBe(
            true,
          );
          const framed = byId['hover-frame']!.steps!.find((s) => s.index === 2)!;
          expect(framed.action).toEqual({ kind: 'hover', doneMs: expect.any(Number) });
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );

  it.live(
    'walkthrough: hides the cursor from any hover that ran, failed ones too, until the next click',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // A real video of a 320 × 200 viewport, a little over 3 s long.
        const video = yield* recorded(browser, path.join(dir, 'raw'), 3300);
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(video, path.join(dir, 'video', 'session-1.webm'));
        const viewport = { width: 320, height: 200 };
        const click = (name: string) => ({
          action: 'click' as const,
          target: { role: 'button' as const, name },
        });
        const hover = { action: 'hover' as const, target: { text: 'Hi there' } };
        const job: JobRecord = {
          jobId: '20261116-101500-ab12' as never,
          createdAt: '2026-11-16T10:15:00.000Z',
          spec: {
            version: 1,
            url,
            cases: [
              {
                id: 'passed',
                title: 'Hover between clicks',
                steps: [click('One'), hover, click('Two')],
              },
              { id: 'failed', title: 'Hover that fails', steps: [click('Three'), hover] },
            ],
          },
        };
        const ledger: CaseLedger = {
          jobId: job.jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-16T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              id: 'passed',
              title: 'Hover between clicks',
              status: 'passed',
              session: 1,
              startMs: 0,
              endMs: 2000,
              steps: [
                {
                  index: 1,
                  startMs: 100,
                  endMs: 1000,
                  action: { kind: 'click', atMs: 500, point: { x: 80, y: 100 }, viewport },
                },
                { index: 2, startMs: 1000, endMs: 1300, action: { kind: 'hover' } },
                {
                  index: 3,
                  startMs: 1300,
                  endMs: 2000,
                  action: { kind: 'click', atMs: 1600, point: { x: 240, y: 100 }, viewport },
                },
              ],
              evidence: [],
            },
            {
              id: 'failed',
              title: 'Hover that fails',
              status: 'blocked',
              step: 2,
              reason: 'Hovering over "Hi there": The mouse could not be moved over it.',
              session: 1,
              startMs: 2000,
              endMs: 3200,
              steps: [
                {
                  index: 1,
                  startMs: 2000,
                  endMs: 2600,
                  action: { kind: 'click', atMs: 2400, point: { x: 160, y: 100 }, viewport },
                },
                // Failed: no action recorded, though the mouse may have moved.
                { index: 2, startMs: 2700, endMs: 3200 },
              ],
              evidence: [],
            },
          ],
        };
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(file, renderWalkthrough(reportBundleOf(job, ledger)));

        // The cursor's point as shares of the video's picture, or null when hidden. (Page code as
        // text: the project has no DOM types.)
        const cursor = `(() => {
          const v = document.getElementById('wt-video');
          const c = document.getElementById('wt-cursor');
          if (c.hidden) return null;
          const r = v.getBoundingClientRect();
          const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
          const fx = r.left + (r.width - v.videoWidth * s) / 2, fy = r.top + (r.height - v.videoHeight * s) / 2;
          const b = c.getBoundingClientRect();
          return [(b.left + 3 - fx) / (v.videoWidth * s), (b.top + 2 - fy) / (v.videoHeight * s)];
        })()`;
        const seen = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          // Waited for in the page, at most 5 s. (Not with `waitForFunction`: given text, it runs
          // `eval`, which the CSP blocks.)
          const inPage = <A>(wait: string, then: string) =>
            page.evaluate<A>(`new Promise((resolve, reject) => {
              const v = document.getElementById('wt-video');
              const timer = setTimeout(() => reject(new Error('${wait} did not come within 5 s')), 5000);
              const done = () => { clearTimeout(timer); resolve(${then}) };
              ${wait === 'loadedmetadata' ? 'if (v.readyState > 0) return done();' : ''}
              v.addEventListener('${wait}', done, { once: true });
              ${wait === 'seeked' ? 'v.currentTime = Number(v.dataset.to);' : ''}
            })`);
          await inPage<number>('loadedmetadata', 'v.duration');
          const at = async (t: number) => {
            await page.evaluate(`document.getElementById('wt-video').dataset.to = '${t}'`);
            return inPage<[number, number] | null>('seeked', cursor);
          };
          return {
            clicked: await at(0.7),
            hovered: await at(1.1),
            gliding: await at(1.45),
            next: await at(1.7),
            clickedAgain: await at(2.5),
            failedHover: await at(2.8),
            end: await at(3.05),
          };
        });
        const near = (got: [number, number] | null, want: [number, number]) => {
          expect(got).not.toBeNull();
          expect(got![0]).toBeCloseTo(want[0], 2);
          expect(got![1]).toBeCloseTo(want[1], 2);
        };
        near(seen.clicked, [0.25, 0.5]);
        // From the hover's step on, the mouse is somewhere the run did not record.
        expect(seen.hovered).toBeNull();
        // No glide from the old point toward the next click: it would show where the mouse is not.
        expect(seen.gliding).toBeNull();
        near(seen.next, [0.75, 0.5]);
        near(seen.clickedAgain, [0.5, 0.5]);
        // A hover that failed records no action, but may have moved the mouse all the same.
        expect(seen.failedHover).toBeNull();
        expect(seen.end).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
