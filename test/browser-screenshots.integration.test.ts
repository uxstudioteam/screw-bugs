import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path, Schema } from 'effect';
import { chromium } from 'playwright-core';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { captureState, revealPage } from '../src/browser-playwright/capture.js';
import { REVEAL } from '../src/browser-playwright/page.js';
import { Engine, resolveTarget } from '../src/core/index.js';
import { candidateKey, ShotPage } from '../src/schema/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, useFixtureSite } from './browser-fixture.js';
import { withoutGoogleFonts } from './web-fonts.js';

describe.skipIf(!found)('screenshots in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'scrolls to the element a step acts on before its screenshot, and says when it is off it',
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
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}tall`,
            cases: [
              {
                id: 'below',
                title: 'Saving below the fold',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Save below' } },
                  { action: 'expectText', text: 'Saved below' },
                ],
              },
              {
                id: 'reach',
                title: 'Out of reach',
                steps: [{ action: 'click', target: { role: 'button', name: 'Out of reach' } }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('passed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'step1-click')!;
          // On the image: the viewport was scrolled to the button before the screenshot.
          expect(shot.fullPage).toBe(false);
          expect(shot.target).toBeDefined();
          expect(shot.targetProblem).toBeUndefined();
          expect(shot.target!.y).toBeGreaterThanOrEqual(0);
          expect(shot.target!.y + shot.target!.height).toBeLessThanOrEqual(shot.height);
          // Measured before the image was taken, on the same clock.
          expect(shot.targetAtMs).toBeDefined();
          expect(shot.targetAtMs!).toBeLessThanOrEqual(shot.atMs!);

          const unreachable = ledger.cases[1]!.shots!.find((s) => s.name === 'step1-click')!;
          expect(unreachable.target).toBeUndefined();
          expect(unreachable.targetProblem).toBe('the element was outside this screenshot');
          expect(unreachable).not.toHaveProperty('targetAtMs');
          const { path } = yield* engine.writeReport(jobId);
          const html = yield* FileSystem.FileSystem.use((fs) => fs.readFileString(path));
          expect(html).toContain(
            'Step 1 acted on an element not drawn here <span class="note">(code; not drawn: the element was outside this screenshot)</span>',
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records in the page state when it saved fewer elements than the page had',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const capture = (max: number, height = 720) =>
          Effect.tryPromise(async () => {
            const page = await browser.newPage();
            await page.goto(`${url}many`);
            const state = await page.evaluate(captureState, {
              fullPage: false,
              max,
              textMax: 200,
              urlMax: 300,
              attrsMax: 12,
              attrValueMax: 120,
              nodesMax: 800,
            });
            await page.close();
            return Schema.decodeUnknownSync(ShotPage)({
              version: 1,
              url: `${url}many`,
              width: 1280,
              height,
              scale: state.scale,
              candidates: state.candidates,
              ...(state.truncated !== undefined ? { truncated: state.truncated } : {}),
            });
          });
        // Only the first few elements are kept: the second "Save" button is not.
        const cut = yield* capture(3);
        expect(cut.candidates).toHaveLength(3);
        expect(cut.truncated).toMatchObject({ found: 24, complete: true });
        expect(cut.truncated?.unsaved[candidateKey.roleName('button', 'Save')]).toBe(1);
        expect(resolveTarget({ role: 'button', name: 'Save' }, cut)).toMatchObject({
          _tag: 'ambiguous',
          reason: expect.stringContaining('1 more element that was not saved matches too'),
        });
        expect(resolveTarget({ role: 'button', name: 'Unique' }, cut)).toMatchObject({
          _tag: 'found',
        });
        // Everything kept: nothing to record. The second button is below the viewport, so on a
        // screenshot of it, the one on the image is the element.
        const whole = yield* capture(400);
        expect(whole.truncated).toBeUndefined();
        expect(resolveTarget({ role: 'button', name: 'Save' }, whole)).toMatchObject({
          _tag: 'found',
          ignored: '1 more match outside this screenshot was ignored',
        });
        // On an image tall enough to hold both, the two are told apart as before.
        const tall = yield* capture(400, 2_000);
        expect(resolveTarget({ role: 'button', name: 'Save' }, tall)).toMatchObject({
          _tag: 'ambiguous',
          reason: '2 elements match on this screenshot; name it more precisely',
        });
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'never covers a marked line of text, on a phone or a desktop, nor the button above it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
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
        const { dir, sidecar } = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'signup',
                title: 'Signing up',
                steps: [
                  { action: 'goto', url: '/signup-error' },
                  { action: 'expectText', text: 'Welcome' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('failed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.kind === 'failure')!;
          yield* engine.submitFindings(jobId, {
            headline: 'Signing up fails with an error.',
            fixes: [],
            cases: [
              {
                id: 'signup',
                highlights: [
                  {
                    shot: shot.id,
                    target: { text: 'Please enter a valid email address.' },
                    mark: 'red',
                  },
                ],
              },
            ],
          });
          yield* engine.writeReport(jobId);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          return { dir, sidecar: path.join(dir, shot.page!) };
        }).pipe(Effect.provide(engine));
        const page = Schema.decodeUnknownSync(Schema.fromJsonString(ShotPage))(
          yield* fs.readFileString(sidecar),
        );
        const button = page.candidates.find((c) => c.role === 'button')!.box;

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        type Rect = { x: number; y: number; width: number; height: number };
        const overlaps = (a: Rect, b: Rect) =>
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height;
        const look = (width: number, deviceScaleFactor: number) =>
          Effect.tryPromise(async () => {
            const context = await browser.newContext({
              viewport: { width, height: 900 },
              deviceScaleFactor,
            });
            const tab = await context.newPage();
            await withoutGoogleFonts(tab);
            await tab.goto(`file://${path.join(dir, 'report.html')}`);
            await tab.evaluate(
              `document.querySelectorAll('img').forEach((img) => (img.loading = 'eager'))`,
            );
            await tab.waitForFunction(
              `[...document.querySelectorAll('img')].every((img) => img.complete)`,
            );
            // The case's Actual: the page when it stopped, zoomed in on the marks.
            const figure = tab.locator('figure.thumb.role-actual');
            const frame = figure.locator('.frame:visible');
            await frame.scrollIntoViewIfNeeded();
            const box = (await frame.locator('.mk-red').boundingBox())!;
            const badge = (await frame.locator('.mk-red .mk-n').boundingBox())!;
            const image = (await frame.locator('img').boundingBox())!;
            // The button where the screenshot is drawn: image pixels to CSS pixels.
            const scale = image.width / page.width;
            const shownButton = {
              x: image.x + button.x * scale,
              y: image.y + button.y * scale,
              width: button.width * scale,
              height: button.height * scale,
            };
            // The marked line, less a pixel of edge for smoothing: the same with marks or without.
            const inside = {
              x: Math.ceil(box.x) + 1,
              y: Math.ceil(box.y) + 1,
              width: Math.floor(box.x + box.width) - Math.ceil(box.x) - 2,
              height: Math.floor(box.y + box.height) - Math.ceil(box.y) - 2,
            };
            const marked = await tab.screenshot({ clip: inside });
            // The same pixels with the marks hidden.
            await tab.evaluate(
              `document.querySelectorAll('.mk').forEach((m) => (m.style.display = 'none'))`,
            );
            await tab.waitForTimeout(100);
            const bare = await tab.screenshot({ clip: inside });
            // How far apart they are, in any channel of any pixel, compared in a blank tab.
            const blank = await context.newPage();
            const apart = await blank.evaluate<number>(`(async () => {
              const pixels = async (b64) => {
                const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
                const c = new OffscreenCanvas(image.width, image.height);
                const g = c.getContext('2d');
                g.drawImage(image, 0, 0);
                return g.getImageData(0, 0, image.width, image.height).data;
              };
              const a = await pixels('${marked.toString('base64')}');
              const b = await pixels('${bare.toString('base64')}');
              if (a.length !== b.length) return 255;
              let most = 0;
              for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
              return most;
            })()`);
            await context.close();
            // The same but for a level of the text's smoothing, which a layer above it can change
            // in Chrome; a mark drawn over the line differs by far more.
            return { box, badge, shownButton, same: apart <= 2 };
          });

        const phone = yield* look(390, 2);
        // Zoomed in: the line is readable, and nothing is drawn over it.
        expect(phone.box.height).toBeGreaterThanOrEqual(16);
        expect(phone.same).toBe(true);
        expect(overlaps(phone.badge, phone.box)).toBe(false);
        expect(overlaps(phone.badge, phone.shownButton)).toBe(false);

        const desktop = yield* look(1100, 1);
        expect(desktop.box.height).toBeGreaterThanOrEqual(14);
        expect(desktop.same).toBe(true);
        expect(overlaps(desktop.badge, desktop.box)).toBe(false);
        expect(overlaps(desktop.badge, desktop.shownButton)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'zooms a phone-width figure in on a full-width line around its text, centred or at the right',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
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
        const aligns = ['center', 'right'] as const;
        const { dir, sidecars } = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: aligns.map((align) => ({
              id: align,
              title: `An error at the ${align}`,
              steps: [
                { action: 'goto' as const, url: `/error-${align}` },
                { action: 'expectText' as const, text: 'Welcome' },
              ],
            })),
          });
          const ledger = yield* engine.awaitRun(jobId);
          const shots = ledger.cases.map((c) => c.shots!.find((s) => s.kind === 'failure')!);
          yield* engine.submitFindings(jobId, {
            headline: 'Signing up fails with an error.',
            fixes: [],
            cases: aligns.map((align, i) => ({
              id: align,
              highlights: [
                { shot: shots[i]!.id, target: { role: 'status' }, mark: 'red' as const },
              ],
            })),
          });
          yield* engine.writeReport(jobId);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          return { dir, sidecars: shots.map((shot) => path.join(dir, shot.page!)) };
        }).pipe(Effect.provide(engine));
        const texts = yield* Effect.forEach(sidecars, (sidecar) =>
          fs.readFileString(sidecar).pipe(
            Effect.map((json) => {
              const page = Schema.decodeUnknownSync(Schema.fromJsonString(ShotPage))(json);
              const status = page.candidates.find((c) => c.role === 'status')!;
              return { page, box: status.box, content: status.content! };
            }),
          ),
        );
        // The line goes across the page; its text was saved where the page put it.
        const [centre, right] = texts;
        for (const { page, box, content } of texts) {
          expect(box.width).toBeGreaterThan(page.width * 0.9);
          expect(content.width).toBeLessThan(box.width / 3);
        }
        expect(centre!.content.x + centre!.content.width / 2).toBeCloseTo(
          centre!.box.x + centre!.box.width / 2,
          -1,
        );
        expect(right!.content.x + right!.content.width).toBeCloseTo(
          right!.box.x + right!.box.width,
          -1,
        );

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const shown = yield* Effect.tryPromise(async () => {
          const context = await browser.newContext({
            viewport: { width: 390, height: 900 },
            deviceScaleFactor: 2,
          });
          const tab = await context.newPage();
          await withoutGoogleFonts(tab);
          await tab.goto(`file://${path.join(dir, 'report.html')}`);
          const figures = await Promise.all(
            aligns.map(async (align) => {
              const frame = tab.locator(`#issue-${align} figure.thumb.role-actual .frame:visible`);
              await frame.scrollIntoViewIfNeeded();
              return {
                narrow: (await frame.getAttribute('class'))!.includes('v-narrow'),
                frame: (await frame.boundingBox())!,
                image: (await frame.locator('img').boundingBox())!,
                mark: (await frame.locator('.mk-red').boundingBox())!,
              };
            }),
          );
          await context.close();
          return figures;
        });
        shown.forEach(({ narrow, frame, image, mark }, i) => {
          const { page, content } = texts[i]!;
          expect(narrow).toBe(true);
          // Zoomed in to read, and the marked text is in the frame, not cut off by its edges.
          expect(mark.height).toBeGreaterThanOrEqual(16);
          const scale = image.width / page.width;
          const [left, end] = [
            image.x + content.x * scale,
            image.x + (content.x + content.width) * scale,
          ];
          expect(left).toBeGreaterThanOrEqual(frame.x);
          expect(end).toBeLessThanOrEqual(frame.x + frame.width);
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'says in words when screenshots and the video cannot load, and hides the boxes over them',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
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
        const dir = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'login',
                title: 'Signing in',
                steps: [
                  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
                  { action: 'screenshot', name: 'filled' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'filled')!;
          yield* engine.submitFindings(jobId, {
            headline: 'Sign-in form works.',
            // A fix with evidence: its screenshot shows in the issue, marked.
            fixes: [
              {
                title: 'The email field reads as a heading',
                severity: 'low',
                caseIds: ['login'],
                why: 'Its label is set like a title.',
                evidence: [{ shot: shot.id, target: { text: 'Email' }, mark: 'red' }],
              },
            ],
            cases: [
              {
                id: 'login',
                highlights: [
                  { shot: shot.id, target: { text: 'Email' }, mark: 'red' },
                  { shot: shot.id, target: { label: 'Email' }, mark: 'green' },
                ],
              },
            ],
          });
          yield* engine.writeReport(jobId);
          return path.join(root, '.screw-bugs', 'runs', jobId);
        }).pipe(Effect.provide(engine));
        // The same page with nothing beside it, as in a viewer that shows only the HTML.
        const bare = path.join(root, 'bare');
        yield* fs.makeDirectory(bare);
        yield* fs.copyFile(path.join(dir, 'report.html'), path.join(bare, 'report.html'));

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // A lazy image shifted up inside a crop must reach into the frame before it loads,
        // or WebKit can leave it unrequested. Hold the PNGs back to check that first layout.
        const pending = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({
            viewport: { width: 393, height: 852 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
          });
          await withoutGoogleFonts(page);
          await page.route('**/report.html', (route) =>
            route.fulfill({ path: path.join(dir, 'report.html') }),
          );
          await page.route('**/*.png', () => {});
          await page.goto(new URL('/report.html', url).href, { waitUntil: 'domcontentloaded' });
          const result = await page.evaluate(
            `(() => {
              const frame = document.querySelector('.ev .frame.zoom');
              frame.scrollIntoView();
              const img = frame.querySelector('img');
              const box = img.getBoundingClientRect(), crop = frame.getBoundingClientRect();
              return {
                loading: img.loading, complete: img.complete,
                coversCrop: box.top <= crop.top && box.bottom >= crop.bottom,
                errorShown: frame.querySelector('.unloaded').offsetWidth > 0,
              };
            })()`,
          );
          await page.close();
          return result;
        });
        expect(pending).toEqual({
          loading: 'lazy',
          complete: false,
          coversCrop: true,
          errorShown: false,
        });

        const look = (file: string) =>
          Effect.tryPromise(async () => {
            const page = await browser.newPage();
            await withoutGoogleFonts(page);
            await page.goto(`file://${file}`);
            // Every image now, not when scrolled to. (Page code as text: the project has no DOM types.)
            await page.evaluate(
              `document.querySelectorAll('img').forEach((img) => (img.loading = 'eager'))`,
            );
            await page.waitForLoadState('load');
            await page.waitForFunction(
              `[...document.querySelectorAll('img')].every((img) => img.complete)`,
            );
            await page.waitForTimeout(300);
            const visible = async (selector: string) => {
              const all = await page.locator(selector).all();
              const shown = await Promise.all(all.map((l) => l.isVisible()));
              return { all: all.length, shown: shown.filter(Boolean).length };
            };
            const result = {
              shots: await page.locator('figure.shot').count(),
              broken: await page.locator('figure.shot.broken, figure.crop.broken').count(),
              boxes: await visible('.mk'),
              images: await visible('figure img'),
              // A figure can have a frame for wide and one for narrow widths; its width shows one.
              frames: await visible('figure .frame'),
              withImages: await page.locator('figure:has(img)').count(),
              // The messages a reader sees: shown, and not under an image that loaded.
              messages: await page.evaluate<ReadonlyArray<string>>(
                `[...document.querySelectorAll('.unloaded')].flatMap((el) => {
                  el.scrollIntoView({ block: 'center' });
                  const box = el.getBoundingClientRect();
                  if (box.width === 0) return [];
                  const top = document.elementFromPoint(box.x + box.width / 2, box.y + 4);
                  return top && el.contains(top) ? [el.textContent.replace(/\\s+/g, ' ').trim()] : [];
                })`,
              ),
              hiddenFromReaders: await page
                .locator('.frame > .unloaded[aria-hidden="true"]')
                .count(),
              video: await visible('video'),
            };
            // A screenshot opened in the viewer, with the boxes over it; then closed.
            await page.locator('[data-shot]').first().click();
            await page.locator('dialog.viewer[open] img').waitFor({ state: 'attached' });
            await page.waitForTimeout(300);
            const viewer = {
              boxes: await visible('dialog.viewer .mk'),
              broken: await page.locator('dialog.viewer figure.broken').count(),
            };
            await page.keyboard.press('Escape');
            // The one player loads its video's start at once; one that cannot load says so.
            const controls = page.locator('#rp-controls .play');
            if (await controls.isVisible()) await controls.click();
            await page.waitForTimeout(800);
            const played = {
              playerBroken: await page.locator('figure.player.broken').count(),
              videoMessage: await page.locator('#rp-unloaded').isVisible(),
              videoText: (await page.locator('#rp-unloaded').textContent())
                ?.replace(/\s+/g, ' ')
                .trim(),
              time: await page.evaluate<number>(`document.querySelector('video').currentTime`),
            };
            // Its button copies a prompt for the reader's coding agent: through the Clipboard API
            // when there is one, else by showing it selected in a box.
            const fixButton = page.locator('#rp-fix');
            const fix = (await fixButton.isVisible())
              ? await (async () => {
                  await page.evaluate(
                    `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.copied = t; return Promise.resolve(); } } })`,
                  );
                  await fixButton.click();
                  const copied = await page.evaluate<string>('window.copied');
                  const said = await page.locator('#rp-unloaded .fix-done').textContent();
                  const boxBefore = await page.locator('#rp-unloaded .fix-text').isVisible();
                  await page.evaluate(
                    `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })`,
                  );
                  await fixButton.click();
                  const box = page.locator('#rp-unloaded .fix-text');
                  return {
                    copied,
                    said,
                    boxBefore,
                    box: await box.isVisible(),
                    boxText: await box.inputValue(),
                    selected: await page.evaluate<number>(
                      `(() => { const t = document.querySelector('#rp-unloaded .fix-text'); return document.activeElement === t ? t.selectionEnd - t.selectionStart : -1; })()`,
                    ),
                  };
                })()
              : undefined;
            await page.close();
            return { ...result, viewer, played, fix };
          });

        const whole = yield* look(path.join(dir, 'report.html'));
        expect(whole.shots).toBeGreaterThan(0);
        expect(whole.broken).toBe(0);
        expect(whole.messages).toEqual([]);
        expect(whole.viewer.boxes.shown).toBeGreaterThan(0);
        expect(whole.viewer.broken).toBe(0);
        expect(whole.images.shown).toBe(whole.frames.shown);
        expect(whole.frames.shown).toBe(whole.withImages);
        expect(whole.video).toEqual({ all: 1, shown: 1 });
        // Played in place.
        expect(whole.played.playerBroken).toBe(0);
        expect(whole.played.videoMessage).toBe(false);
        expect(whole.played.time).toBeGreaterThan(0);

        const alone = yield* look(path.join(bare, 'report.html'));
        expect(alone.broken).toBe(alone.withImages);
        expect(alone.images.shown).toBe(0);
        expect(alone.viewer.boxes).toMatchObject({ shown: 0 });
        expect(alone.viewer.boxes.all).toBeGreaterThan(0);
        expect(alone.viewer.broken).toBe(1);
        expect(alone.hiddenFromReaders).toBe(0);
        expect(alone.messages).toContain(
          "Screenshot didn't load: evidence/01/02-filled.png. Open this report from its run folder in a browser.",
        );
        // The case's pile of screenshots says so too, in their place.
        expect(alone.messages).toContain("Screenshots didn't load");
        expect(alone.messages).toHaveLength(alone.frames.shown + 1);
        // The video says it cannot load, in the player's place.
        expect(alone.played.playerBroken).toBe(1);
        expect(alone.played.videoMessage).toBe(true);
        expect(alone.played.videoText).toBe(
          "Video didn't load: video/session-1.webm. Open this page from its run folder in a browser, or open the file directly. Copy a prompt for your coding agent",
        );
        expect(whole.fix).toBeUndefined();
        const fix = alone.fix!;
        expect(fix.said).toBe('Copied. Paste it into your coding agent.');
        expect(fix.boxBefore).toBe(false);
        expect(fix.copied).toContain('- Video: .screw-bugs/runs/');
        expect(fix.copied).toContain('/video/session-1.webm\n');
        expect(fix.copied).toMatch(/- Page I opened: file:\/\/.*\/report\.html\n/);
        expect(fix.copied).toMatch(/- Browser: Mozilla\/5\.0 .*\n/);
        expect(fix.copied).toMatch(/- What the browser said: error code \d/);
        expect(fix.copied).not.toMatch(/\{(video|page|browser|error)\}/);
        // Without the Clipboard API the same prompt shows in a box, selected for copying.
        expect(fix.box).toBe(true);
        expect(fix.boxText).toBe(fix.copied);
        expect(fix.selected).toBe(fix.copied.length);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'loads every screenshot from a static server without range requests, whatever the players do',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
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
        // More cases than a browser opens connections to one server, each played in turn.
        const dir = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}dashboard`,
            cases: Array.from({ length: 7 }, (_, i) => ({
              id: `case-${i + 1}`,
              title: `Case ${i + 1}`,
              steps: [{ action: 'screenshot' as const, name: 'page' }],
            })),
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => c.status)).toEqual(Array(7).fill('passed'));
          expect(ledger.sessions?.[0]?.video).toBe('video/session-1.webm');
          return path.join(root, '.screw-bugs', 'runs', jobId);
        }).pipe(Effect.provide(engine));
        const files = new Map<string, Uint8Array>();
        for (const file of yield* fs.readDirectory(dir, { recursive: true }))
          if ((yield* fs.stat(path.join(dir, file))).type === 'File')
            files.set(file, yield* fs.readFile(path.join(dir, file)));

        // Boundary: Node's HTTP server is callbacks. A static server that ignores range requests,
        // on a slow link: a video is sent whole, and never finishes. It serves at most 6
        // requests at once, as a browser opens at most 6 connections to one server; the rest wait.
        const stats = { videoRequests: 0, openVideos: 0 };
        const server = yield* Effect.acquireRelease(
          Effect.callback<Server>((resume) => {
            let open = 0;
            const waiting: Array<() => void> = [];
            const types: Record<string, string> = {
              html: 'text/html',
              png: 'image/png',
              json: 'application/json',
            };
            const server = createServer((request, response) => {
              const start = () => {
                open++;
                response.on('close', () => {
                  open--;
                  waiting.shift()?.();
                });
                const file = decodeURIComponent(
                  new URL(request.url ?? '/', 'http://x').pathname,
                ).slice(1);
                const body = files.get(file);
                if (body === undefined) {
                  response.writeHead(404);
                  return response.end();
                }
                if (file.endsWith('.webm')) {
                  stats.videoRequests++;
                  stats.openVideos++;
                  response.on('close', () => stats.openVideos--);
                  response.writeHead(200, {
                    'content-type': 'video/webm',
                    'content-length': body.length,
                  });
                  // Half of it: a short run's video is small enough to be sent whole at once.
                  response.write(body.subarray(0, Math.floor(body.length / 2)));
                  return;
                }
                response.writeHead(200, {
                  'content-type': types[file.split('.').at(-1) ?? ''] ?? 'text/plain',
                  'content-length': body.length,
                });
                response.end(body);
              };
              if (open < 6) start();
              else waiting.push(start);
            });
            server.listen(0, '127.0.0.1', () => resume(Effect.succeed(server)));
          }),
          (server) =>
            Effect.callback<void>((resume) => {
              server.closeAllConnections();
              server.close(() => resume(Effect.void));
            }),
        );
        const report = `http://127.0.0.1:${(server.address() as AddressInfo).port}/report.html`;

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // (Page code as text: the project has no DOM types.)
        // The cards' piles and any figure.
        const images = `[...document.querySelectorAll('figure img, .stack img')]`;
        const loaded = `${images}.filter((img) => img.complete && img.naturalWidth > 0).length`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage();
          await withoutGoogleFonts(page);
          await page.goto(report);
          await page.evaluate(`${images}.forEach((img) => (img.loading = 'eager'))`);
          const total = await page.evaluate<number>(`${images}.length`);
          await page
            .waitForFunction(`${loaded} === ${total}`, undefined, { timeout: 10_000 })
            .catch(() => undefined);
          const first = { total, loaded: await page.evaluate<number>(loaded) };
          // Every case played in turn: the one player (opened in place first, as its video card
          // starts closed) switches to it, and plays.
          await page.locator('#rp-open').click();
          for (const card of await page.locator('.case .case-go').all()) {
            await card.click();
            await page.locator('#rp-controls .play').click();
            await page.waitForTimeout(300);
          }
          await page.waitForTimeout(500);
          const afterPlays = { requested: stats.videoRequests, open: stats.openVideos };
          // A screenshot asked for now still loads.
          const again = await page.evaluate<boolean>(
            `new Promise((resolve) => {
              const img = new Image();
              img.onload = () => resolve(true);
              img.onerror = () => resolve(false);
              setTimeout(() => resolve(false), 5000);
              img.src = document.querySelector('figure img, .stack img').getAttribute('src') + '?again';
            })`,
          );
          const broken = await page.locator('figure.broken').count();
          await page.close();
          return { first, afterPlays, again, broken };
        });
        expect(result.first.total).toBeGreaterThanOrEqual(7);
        expect(result.first.loaded).toBe(result.first.total);
        // One player for the page: at most one video request is ever open.
        expect(result.afterPlays.requested).toBeGreaterThanOrEqual(1);
        expect(result.afterPlays.open).toBeLessThanOrEqual(1);
        expect(result.again).toBe(true);
        expect(result.broken).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  );

  it.live(
    'scrolls through a page before a full-page screenshot, and records what was not visible',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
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
        const { sidecar, html } = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}reveal`,
            cases: [
              {
                id: 'reveal',
                title: 'The whole landing page',
                steps: [{ action: 'screenshot', name: 'whole' }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('passed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'whole')!;
          expect(shot.fullPage).toBe(true);
          yield* engine.submitFindings(jobId, {
            headline: 'The landing page shows its sections.',
            fixes: [],
            cases: [
              {
                id: 'reveal',
                highlights: [
                  { shot: shot.id, target: { text: 'Join 1200+ UXers' }, mark: 'green' },
                  { shot: shot.id, target: { text: 'Never shown' }, mark: 'red' },
                ],
              },
            ],
          });
          const { path: report } = yield* engine.writeReport(jobId);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          return {
            sidecar: path.join(dir, shot.page!),
            html: yield* fs.readFileString(report),
          };
        }).pipe(Effect.provide(engine));
        const page = Schema.decodeUnknownSync(Schema.fromJsonString(ShotPage))(
          yield* fs.readFileString(sidecar),
        );
        const byText = (start: string) => page.candidates.find((c) => c.text?.startsWith(start));
        // Scrolled to, the section faded in and its lazy image loaded, so the counter counted.
        expect(byText('Join')?.text).toBe('Join 1200+ UXers');
        expect(byText('Join')).not.toHaveProperty('visible');
        expect(byText('Make your portfolio')).not.toHaveProperty('visible');
        // There, but not seen: transparent, or cut away by its box.
        expect(byText('Never shown')?.visible).toBe(false);
        expect(byText('Clipped away')?.visible).toBe(false);
        expect(html).toMatch(/class="mk mk-green/);
        expect(html).toContain(
          'not drawn: the element was not visible when the screenshot was taken',
        );

        // Bounded, and back where the page was.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const scrolled = yield* Effect.tryPromise(async () => {
          const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await tab.goto(`${url}reveal`);
          await tab.evaluate(`window.scrollTo(0, 300)`);
          const started = Date.now();
          await tab.evaluate(revealPage, REVEAL);
          const took = Date.now() - started;
          const at = await tab.evaluate<number>(`window.scrollY`);
          const shown = await tab.evaluate<boolean>(
            `document.getElementById('join').classList.contains('in')`,
          );
          await tab.close();
          return { took, at, shown };
        });
        expect(scrolled.at).toBe(300);
        expect(scrolled.shown).toBe(true);
        expect(scrolled.took).toBeLessThan(REVEAL.budgetMs + 500);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'leaves out a copy below a viewport screenshot when the element is on it, and says so',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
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
        const html = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}twice`,
            cases: [
              {
                id: 'generate',
                title: 'Generating',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Generate' } },
                  { action: 'expectText', text: 'Generating' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('passed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.kind === 'step')!;
          expect(shot.fullPage).toBe(false);
          yield* engine.submitFindings(jobId, {
            headline: 'Generating starts.',
            fixes: [],
            cases: [
              {
                id: 'generate',
                highlights: [
                  { shot: shot.id, target: { role: 'button', name: 'Generate' }, mark: 'green' },
                ],
              },
            ],
          });
          const { path } = yield* engine.writeReport(jobId);
          return yield* fs.readFileString(path);
        }).pipe(Effect.provide(engine));
        expect(html).toMatch(/class="mk mk-green/);
        expect(html).toContain(
          '(button &quot;Generate&quot;; 1 more match outside this screenshot was ignored)',
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
