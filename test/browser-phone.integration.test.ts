import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect';
import { type Browser as Chromium, chromium, devices } from 'playwright-core';
import { MOBILE_DEVICE } from '../src/browser-playwright/index.js';
import { ContentBox, widgetAtOrigin, newSession } from '../src/browser-playwright/page.js';
import { type CaseLedger, type JobRecord, reportBundleOf } from '../src/schema/index.js';
import { renderWalkthrough } from '../src/report/index.js';
import { tempRoot } from './fakes.js';
import { display, found, fixtureUrl, useFixtureSite } from './browser-fixture.js';
import {
  expectPressedAt,
  first,
  GOT,
  launched,
  type On,
  outcome,
  recorded,
  sessionOn,
  unchanged,
} from './browser-input.js';
import { withoutGoogleFonts } from './web-fonts.js';

describe.skipIf(!found)('phones and walkthroughs in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  /**
   * Where the pure magenta in a screenshot of the viewport is, at its middle, in CSS pixels of the
   * viewport Playwright set (what the video shows). Read by drawing the image in a page of its own.
   */
  const magentaIn = (browser: Chromium, png: Buffer) =>
    Effect.acquireUseRelease(
      Effect.tryPromise(() => browser.newPage()),
      (reader) =>
        Effect.tryPromise(() =>
          reader.evaluate<{ x: number; y: number } | null>(
            `(async (src) => {
              const image = new Image();
              image.src = src;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.width;
              canvas.height = image.height;
              const context = canvas.getContext('2d');
              context.drawImage(image, 0, 0);
              const { data } = context.getImageData(0, 0, image.width, image.height);
              let sx = 0, sy = 0, n = 0;
              for (let i = 0; i < data.length; i += 4)
                if (data[i] > 230 && data[i + 1] < 25 && data[i + 2] > 230) {
                  const p = i / 4;
                  sx += p % image.width;
                  sy += Math.floor(p / image.width);
                  n++;
                }
              return n === 0 ? null : { x: sx / n + 0.5, y: sy / n + 0.5 };
            })(${JSON.stringify(`data:image/png;base64,${png.toString('base64')}`)})`,
          ),
        ),
      (reader) => Effect.tryPromise(() => reader.close()).pipe(Effect.ignore),
    );

  it.live(
    'puts a press on a phone where the video shows it, whatever the page is laid out and zoomed to',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        // Chrome's and Edge's headless mode put a phone's press on the screen where it cannot be
        // placed (see `framePoint`): there, every press records no point.
        const atOrigin = yield* widgetAtOrigin(browser);
        const frame = devices[MOBILE_DEVICE]!.viewport;
        const button = (style: string) =>
          `<style>body { margin: 0 }</style><button id="b" style="position: absolute; ${style}; border: 0; outline: none; background: #f0f; color: #f0f">Go</button>`;
        // The visual viewport each page ends up with: offset, width and scale, as CDP gives it.
        const layout = (on: On) =>
          Effect.tryPromise(async () => {
            const cdp = await on.pw.context().newCDPSession(on.pw);
            const { cssVisualViewport: v } = await cdp.send('Page.getLayoutMetrics');
            await cdp.detach();
            return v;
          });
        const cases = [
          {
            name: 'no viewport meta tag: laid out 980 wide',
            html: `<div style="width: 980px; height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
            width: 980,
            scale: 402 / 980,
          },
          {
            name: 'a viewport meta tag at scale 1',
            html: `<meta name="viewport" content="width=device-width, initial-scale=1"><div style="height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
            width: 402,
            scale: 1,
          },
          {
            name: 'zoomed in twice by the page',
            html: `<meta name="viewport" content="width=device-width, initial-scale=2"><div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
            width: 201,
            scale: 2,
          },
          {
            name: 'zoomed in twice by the browser',
            html: `<meta name="viewport" content="width=device-width, initial-scale=1"><div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
            zoom: true,
            width: 201,
            scale: 2,
          },
        ];
        for (const c of cases) {
          const on = yield* sessionOn(c.html, true, browser, 'mobile');
          if (c.zoom === true)
            yield* Effect.tryPromise(async () => {
              const cdp = await on.pw.context().newCDPSession(on.pw);
              await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
              await cdp.detach();
            });
          const click = yield* on.session.page.click({ css: '#b' });
          const visual = yield* layout(on);
          expect(visual.clientWidth, c.name).toBeCloseTo(c.width, 0);
          expect(visual.scale, c.name).toBeCloseTo(c.scale, 2);
          // The point is in the frame the video shows: the viewport Playwright set.
          expect(click.viewport, c.name).toEqual(frame);
          const shot = yield* Effect.tryPromise(() => on.pw.screenshot({ scale: 'css' }));
          const shown = yield* magentaIn(browser, shot);
          expect(shown, c.name).not.toBeNull();
          if (!atOrigin) {
            expect(click.point, c.name).toBeUndefined();
            continue;
          }
          expect(click.point, c.name).toBeDefined();
          expect(Math.abs(click.point!.x - shown!.x), c.name).toBeLessThanOrEqual(2);
          expect(Math.abs(click.point!.y - shown!.y), c.name).toBeLessThanOrEqual(2);
        }

        // Zoomed in twice and the visual viewport moved: the page marks where it got the press,
        // at the point in the document, and that is where the press shows. (Playwright itself
        // presses off the middle of what it clicks once the visual viewport has moved, and
        // cannot click a smaller element at all: its own point is not where the press shows.)
        const on = yield* sessionOn(
          `<meta name="viewport" content="width=device-width, initial-scale=2"><style>body { margin: 0 }</style>` +
            `<button id="b" style="display: block; width: 402px; height: 400px; border: 0; outline: none; background: #ddd">Go</button>` +
            `<div style="height: 2000px"></div>` +
            `<script>addEventListener('pointerdown', (e) => { const m = document.createElement('i');` +
            ` m.style.cssText = 'position: absolute; width: 6px; height: 6px; background: #f0f; pointer-events: none; left: ' + (e.pageX - 3) + 'px; top: ' + (e.pageY - 3) + 'px';` +
            ` document.body.append(m) })</script>`,
          true,
          browser,
          'mobile',
        );
        yield* Effect.tryPromise(async () => {
          await on.pw.mouse.move(100, 100);
          await on.pw.mouse.wheel(60, 40);
        });
        yield* Effect.sleep('300 millis');
        const moved = yield* layout(on);
        expect(moved.offsetX).toBeGreaterThan(0);
        expect(moved.offsetY).toBeGreaterThan(0);
        const click = yield* on.session.page.click({ css: '#b' });
        const visual = yield* layout(on);
        expect(visual.offsetX).toBeGreaterThan(0);
        expect(visual.scale).toBeCloseTo(2, 2);
        const shown = yield* magentaIn(
          browser,
          yield* Effect.tryPromise(() => on.pw.screenshot({ scale: 'css' })),
        );
        expect(shown).not.toBeNull();
        if (!atOrigin) {
          expect(click.point).toBeUndefined();
          return;
        }
        expect(click.point).toBeDefined();
        expect(Math.abs(click.point!.x - shown!.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(click.point!.y - shown!.y)).toBeLessThanOrEqual(2);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  );

  /** Where the pure magenta in an image is, as a box in its pixels; null when there is none. */
  const magentaBoxIn = (browser: Chromium, png: Uint8Array) =>
    Effect.acquireUseRelease(
      Effect.tryPromise(() => browser.newPage()),
      (reader) =>
        Effect.tryPromise(() =>
          reader.evaluate<{ x: number; y: number; width: number; height: number } | null>(
            `(async (src) => {
              const image = new Image();
              image.src = src;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.width;
              canvas.height = image.height;
              const context = canvas.getContext('2d');
              context.drawImage(image, 0, 0);
              const { data } = context.getImageData(0, 0, image.width, image.height);
              let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
              for (let i = 0; i < data.length; i += 4)
                if (data[i] > 230 && data[i + 1] < 25 && data[i + 2] > 230) {
                  const p = i / 4, x = p % image.width, y = Math.floor(p / image.width);
                  left = Math.min(left, x); top = Math.min(top, y);
                  right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
                }
              return right < 0 ? null : { x: left, y: top, width: right - left, height: bottom - top };
            })(${JSON.stringify(`data:image/png;base64,${Buffer.from(png).toString('base64')}`)})`,
          ),
        ),
      (reader) => Effect.tryPromise(() => reader.close()).pipe(Effect.ignore),
    );

  /** Each side of `box` within `px` of `shown`'s, both scaled down by `scale` first. */
  const near = (
    box: { x: number; y: number; width: number; height: number } | undefined,
    shown: { x: number; y: number; width: number; height: number } | null,
    scale: number,
    what: string,
    px = 2,
  ) => {
    expect(shown, what).not.toBeNull();
    expect(box, what).toBeDefined();
    const sides = (b: { x: number; y: number; width: number; height: number }) =>
      [b.x, b.y, b.x + b.width, b.y + b.height].map((n) => n / scale);
    const [got, want] = [sides(box!), sides(shown!)];
    for (const [i, n] of got.entries())
      expect(Math.abs(n - want[i]!), `${what}: ${got} against ${want}`).toBeLessThanOrEqual(px);
  };

  it.live(
    'puts boxes on a phone where the screenshot shows their element, whatever the page is laid out and zoomed to',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const root = yield* tempRoot;
        const browser = yield* launched;
        const button = (style: string) =>
          `<style>body { margin: 0 }</style><button id="b" style="position: absolute; ${style}; border: 0; outline: none; background: #f0f; color: #f0f">Go</button>`;
        const meta = (scale: number) =>
          `<meta name="viewport" content="width=device-width, initial-scale=${scale}">`;
        const cases: ReadonlyArray<{
          name: string;
          html: string;
          zoom?: boolean;
          wheel?: boolean;
          scrolled?: boolean;
          frame?: boolean;
        }> = [
          {
            name: 'no viewport meta tag: laid out 980 wide',
            html: `<div style="width: 980px; height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
          },
          {
            name: 'no viewport meta tag, scrolled to an element far down',
            html: `<div style="width: 980px; height: 4000px"></div>${button('left: 610px; top: 2605px; width: 80px; height: 40px')}`,
            scrolled: true,
          },
          {
            name: 'a viewport meta tag at scale 1',
            html: `${meta(1)}<div style="height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
          },
          {
            name: 'zoomed in twice by the page',
            html: `${meta(2)}<div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
          },
          {
            name: 'zoomed in twice by the browser',
            html: `${meta(1)}<div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
            zoom: true,
          },
          {
            name: 'zoomed in twice, the visual viewport moved',
            html: `${meta(2)}<div style="width: 600px; height: 2000px"></div>${button('left: 100px; top: 100px; width: 80px; height: 40px')}`,
            wheel: true,
          },
          {
            name: 'in a frame, on a page laid out 980 wide',
            html:
              `<style>body { margin: 0 }</style><div style="width: 980px; height: 2000px"></div>` +
              `<iframe style="position: absolute; left: 300px; top: 300px; width: 400px; height: 300px; border: 0" srcdoc="${button(
                'left: 50px; top: 60px; width: 80px; height: 40px',
              ).replace(/"/g, '&quot;')}"></iframe>`,
            frame: true,
          },
        ];
        for (const [n, c] of cases.entries()) {
          const on = yield* sessionOn(c.html, true, browser, 'mobile');
          if (c.zoom === true)
            yield* Effect.tryPromise(async () => {
              const cdp = await on.pw.context().newCDPSession(on.pw);
              await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
              await cdp.detach();
            });
          if (c.wheel === true) {
            yield* Effect.tryPromise(async () => {
              await on.pw.mouse.move(100, 100);
              await on.pw.mouse.wheel(60, 40);
            });
            yield* Effect.sleep('300 millis');
            const moved = yield* on.read<[number, number]>(
              '[visualViewport.offsetLeft, visualViewport.offsetTop]',
            );
            expect(moved[0], c.name).toBeGreaterThan(0);
            expect(moved[1], c.name).toBeGreaterThan(0);
          }
          const target = c.frame === true ? { css: '#b', frame: { css: 'iframe' } } : { css: '#b' };
          if (c.scrolled === true) {
            // The scroll step's own box: where the element showed once scrolled to.
            const scrolled = yield* on.session.page.scroll({ _tag: 'target', target });
            const shown = yield* magentaBoxIn(
              browser,
              yield* Effect.tryPromise(() => on.pw.screenshot({ scale: 'css' })),
            );
            near(scrolled.target, shown, 1, `${c.name}: the scroll's box`);
            expect(scrolled.scale, c.name).toBeCloseTo(402 / 980, 3);
          }
          const file = path.join(root, `${n}.png`);
          const shot = yield* on.session.page.screenshot(file, { fullPage: false, target });
          const shown = yield* magentaBoxIn(browser, yield* fs.readFile(file));
          expect(shot.visual, c.name).toBeDefined();
          // The step's box, and the element as a highlight finds it, where the image shows it.
          near(shot.target, shown, shot.scale, `${c.name}: the step's box`);
          const named = shot.candidates.find(
            (candidate) =>
              candidate.id === 'b' && (candidate.frame !== undefined) === (c.frame === true),
          );
          near(named?.box, shown, shot.scale, `${c.name}: the element's saved box`);
        }

        // A full-page screenshot shows the layout itself: boxes as they are in it.
        const wide = yield* sessionOn(
          `<div style="width: 980px; height: 2000px"></div>${button('left: 210px; top: 1205px; width: 80px; height: 40px')}`,
          true,
          browser,
          'mobile',
        );
        const whole = path.join(root, 'whole.png');
        const full = yield* wide.session.page.screenshot(whole, {
          fullPage: true,
          target: { css: '#b' },
        });
        expect(full.visual).toBeDefined();
        near(
          full.target,
          yield* magentaBoxIn(browser, yield* fs.readFile(whole)),
          full.scale,
          'full page',
        );
        // Zoomed in, a full-page screenshot's boxes cannot be told for sure: none is placed.
        const zoomed = yield* sessionOn(
          `${meta(2)}<div style="height: 2000px"></div>${button('left: 60px; top: 1060px; width: 80px; height: 40px')}`,
          true,
          browser,
          'mobile',
        );
        const unsure = yield* zoomed.session.page.screenshot(path.join(root, 'zoomed.png'), {
          fullPage: true,
          target: { css: '#b' },
        });
        expect(unsure.visual).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  );

  it.live(
    'sees text in a clipped frame on a phone zoomed in and moved, and none where it is cut away',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        /**
         * A frame saying FORBIDDEN in a 150×150 box that clips it, at 300,100 in the layout; with
         * `away`, the frame sits past the box's right edge, so the box cuts all of it away.
         */
        const page = (scale: number | undefined, away: boolean) =>
          (scale === undefined
            ? ''
            : `<meta name="viewport" content="width=device-width, initial-scale=${scale}">`) +
          `<style>html, body { margin: 0; overflow-x: hidden }</style><p>Welcome</p><div style="height: 2000px"></div>` +
          `<div style="position: absolute; left: 300px; top: 100px; width: 150px; height: 150px; overflow: hidden">` +
          `<iframe style="${away ? 'margin-left: 200px; ' : ''}width: 150px; height: 150px; border: 0" srcdoc="<p style='margin: 0'>FORBIDDEN</p>"></iframe></div>`;
        const watch = (on: On) =>
          on.session.page.watchText('FORBIDDEN', { frames: [] }, 400, { timeoutMs: 2_000 });
        /**
         * Moves the phone's visual viewport at least 150 along, by a wheel, as a person's swipe
         * would: Chromium's headless shell moves it the wheel's 300 over the zoom (150), Chrome's
         * headless mode the whole 300, as far as it goes (249, to the layout's edge). The frame
         * shows from either.
         */
        const panned = (on: On) =>
          Effect.gen(function* () {
            yield* Effect.tryPromise(async () => {
              await on.pw.mouse.move(100, 100);
              await on.pw.mouse.wheel(300, 0);
            });
            yield* Effect.sleep('300 millis');
            const at = yield* on.read<[number, number, number]>(
              '[visualViewport.scale, visualViewport.offsetLeft, scrollX]',
            );
            // The visual viewport moved in the layout, which itself did not.
            expect(at[0]).toBe(2);
            expect(at[1]).toBeGreaterThanOrEqual(150);
            expect(at[1]).toBeLessThanOrEqual(249);
            expect(at[2]).toBe(0);
          });

        // On a phone zoomed in twice and moved along, the frame shows: never absent.
        const zoomed = yield* sessionOn(page(2, false), true, browser, 'mobile');
        yield* panned(zoomed);
        const seen = yield* watch(zoomed);
        expect(seen).toEqual({
          _tag: 'shown',
          seen: { as: 'text', value: 'FORBIDDEN', frames: [{ css: 'iframe' }] },
        });
        // Cut away by the box, it is absent there too.
        const cut = yield* sessionOn(page(2, true), true, browser, 'mobile');
        yield* panned(cut);
        expect(yield* watch(cut)).toEqual({ _tag: 'absent' });
        // Not zoomed, as before: shown where it shows, absent where it is cut away.
        const plain = yield* sessionOn(page(undefined, false), true, browser);
        expect((yield* watch(plain))._tag).toBe('shown');
        const plainCut = yield* sessionOn(page(undefined, true), true, browser);
        expect(yield* watch(plainCut)).toEqual({ _tag: 'absent' });
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'records a desktop press in a browser with windows of its own, and no phone press there',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. Chrome's headless mode, else Chromium's: both
        // lay their windows out as headed, with the browser's toolbar above the page.
        const windowed = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium
              .launch({ channel: 'chrome' })
              .catch(() => chromium.launch({ channel: 'chromium' })),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        expect(yield* widgetAtOrigin(windowed)).toBe(false);
        const html = `<button style="width: 120px; height: 40px; margin: 300px 0 0 200px">Save</button>${GOT}`;
        const desktop = yield* sessionOn(html, true, windowed);
        const click = yield* desktop.session.page.click({ role: 'button', name: 'Save' });
        const got = yield* desktop.read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        expectPressedAt(click.point, first(got, 'pointerdown'));
        expect(click.viewport).toEqual(desktop.viewport);
        // A phone: its time, and no point.
        const phone = yield* sessionOn(html, true, windowed, 'mobile');
        const tap = yield* phone.session.page.click({ role: 'button', name: 'Save' });
        const tapped = yield* phone.read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        expect(first(tapped, 'pointerdown')).toBeDefined();
        expect(tap.point).toBeUndefined();
        expect(tap.afterMs).toBeGreaterThanOrEqual(0);
        expect(tap.viewport).toEqual(phone.viewport);
        // Chromium's headless shell, where it is installed, draws at the screen's origin.
        const shell = yield* Effect.option(
          Effect.acquireRelease(
            Effect.tryPromise(() => chromium.launch()),
            (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
          ),
        );
        if (Option.isSome(shell)) expect(yield* widgetAtOrigin(shell.value)).toBe(true);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live.skipIf(display === undefined)(
    'records no point in a real headed browser on a phone zoomed in and moved',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. A window of its own, on the display there is.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium
              .launch({ channel: 'chrome', headless: false })
              .catch(() => chromium.launch({ headless: false })),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const on = yield* sessionOn(
          `<meta name="viewport" content="width=device-width, initial-scale=2">` +
            `<style>body { margin: 0 }</style><div style="height: 2000px"></div>` +
            `<button style="position: absolute; left: 100px; top: 200px; width: 200px; height: 400px">Save</button>`,
          true,
          browser,
          'mobile',
        );
        yield* Effect.tryPromise(async () => {
          await on.pw.mouse.move(100, 100);
          await on.pw.mouse.wheel(30, 100);
        });
        yield* Effect.sleep('300 millis');
        const click = yield* on.session.page.click({ role: 'button', name: 'Save' });
        expect(click.point).toBeUndefined();
        expect(click.afterMs).toBeGreaterThanOrEqual(0);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'leaves a page that follows its selection where it would be without recording',
    () =>
      Effect.gen(function* () {
        // The page shows where the selection is as it changes, and enables Save only while some
        // of the name is selected; Save says what was selected then.
        const { traces, on, plain } = yield* unchanged(
          `<label>Name <input id="n"></label><button id="s" disabled>Save</button>` +
            `<output id="o"></output><p id="d"></p>` +
            `<script>document.addEventListener('selectionchange', () => {` +
            ` const f = document.activeElement;` +
            ` o.textContent = f.id + ' ' + (f === n ? n.selectionStart + '-' + n.selectionEnd : '');` +
            ` if (f === n) s.disabled = n.selectionStart === n.selectionEnd });` +
            `s.addEventListener('click', () => { d.textContent = 'Saved ' + n.value.slice(n.selectionStart, n.selectionEnd) })</script>`,
          (on) =>
            Effect.gen(function* () {
              // Each step waits until the page has shown its selection. The browser sends
              // `selectionchange` from a queued task and merges changes made before that task
              // runs, so, on a busy machine, a press that comes before the fill's event is sent
              // gives the page one event for both, with or without recording (which only shifts
              // how often that race is lost), and two fewer changes to the page. Waiting makes
              // the page get one event per step, every time: each step here moves the selection
              // once, the fill too because the field is empty (its select-all moves nothing).
              // A fill into a field with text moves it twice, which these waits would not keep
              // apart. Boundary: Playwright's API is promises.
              const shows = (text: string) =>
                Effect.tryPromise(() =>
                  on.pw.waitForFunction(`o.textContent === ${JSON.stringify(text)}`),
                );
              const into = yield* on.session.page.click({ css: '#n' });
              yield* shows('n 0-0');
              yield* on.session.page.fill({ label: 'Name' }, 'Ada');
              yield* shows('n 3-3');
              const select = yield* on.session.page.press('Shift+ArrowLeft');
              yield* shows('n 2-3');
              const save = yield* on.session.page.click({ role: 'button', name: 'Save' });
              return { error: undefined, traces: { into, select, save } };
            }),
        );
        const shown = (of: On) =>
          of.read<ReadonlyArray<unknown>>(`[o.textContent, d.textContent, s.disabled]`);
        const watched = yield* shown(on);
        // Focus going to Save moves no selection, so the field's shows last.
        expect(watched).toEqual(['n 2-3', 'Saved a', false]);
        expect(watched).toEqual(yield* shown(plain));
        expect(traces.into.point).toBeDefined();
        expect(traces.select.afterMs).toBeGreaterThanOrEqual(0);
        expect(traces.save.point).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records nothing for a fill, rather than an edit the page made itself while the fill waited',
    () =>
      Effect.gen(function* () {
        // The field is disabled until 700 ms; at 150 ms the page types into another one itself,
        // which Chromium sends as trusted `beforeinput` and `input` events.
        const { trace, got, on } = yield* unchanged(
          `<label>Name <input id="n" disabled></label><label>Other <input id="o"></label>` +
            `<script>setTimeout(() => { o.focus(); document.execCommand('insertText', false, 'unrelated') }, 150);` +
            `setTimeout(() => { n.disabled = false }, 700)</script>`,
          (on) => outcome(on.session.page.fill({ label: 'Name' }, 'Ada')),
        );
        // The page's own edit came, and the fill worked, but nothing is recorded for it.
        expect(got.some((e) => e[0] === 'input' && e[4] === 'input#o')).toBe(true);
        expect(yield* on.read<ReadonlyArray<string>>('[n.value, o.value]')).toEqual([
          'Ada',
          'unrelated',
        ]);
        expect(trace).toEqual({});
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'takes a click only from its own press, not from what the page did meanwhile',
    () =>
      Effect.gen(function* () {
        // While the button is disabled, the page clicks, submits, activates a label, types and
        // dispatches a press of its own; none of it is a trusted mouse press.
        const { trace, got, called } = yield* unchanged(
          `<form id="f" onsubmit="event.preventDefault()"><button id="s">Send</button></form>` +
            `<label for="c">Check</label><input type="checkbox" id="c"><input id="o">` +
            `<button id="b" disabled style="position: absolute; left: 300px; top: 200px; width: 120px; height: 40px">Late</button>` +
            `<script>setTimeout(() => { s.click(); f.requestSubmit(); document.querySelector('label').click();` +
            `o.focus(); document.execCommand('insertText', false, 'x');` +
            `o.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));` +
            `o.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' })) }, 150);` +
            `setTimeout(() => { b.disabled = false }, 700)</script>`,
          (on) =>
            Effect.gen(function* () {
              const called = yield* Clock.currentTimeMillis;
              const result = yield* outcome(
                on.session.page.click({ role: 'button', name: 'Late' }),
              );
              return { ...result, called };
            }),
        );
        const pressed = got.find((e) => e[0] === 'pointerdown' && e[4] === 'button#b')!;
        expect(got.some((e) => e[0] === 'click' && e[4] === 'button#s')).toBe(true);
        expect(trace.afterMs).toBeGreaterThanOrEqual(600);
        expect(Math.abs(called + trace.afterMs! - (pressed[3] as number))).toBeLessThan(50);
        expectPressedAt(trace.point, { x: pressed[1] as number, y: pressed[2] as number });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'drops non-finite numbers a page gives from what a screenshot saves',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(url);
        const [pw] = browser.contexts()[0]!.pages();
        // A frame whose element says it is Infinity wide: left out of the shot, and counted.
        yield* Effect.tryPromise(() =>
          pw!.setContent(
            `<p>Page</p><iframe class="f" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>` +
              "<script>Object.defineProperty(document.querySelector('iframe'), 'offsetWidth', { get: () => Infinity });</script>",
          ),
        );
        const framed = yield* session.page.screenshot(path.join(root, 'a.png'), {
          fullPage: false,
        });
        expect(framed.frames).toBeUndefined();
        expect(framed.framesUnread).toBe(1);
        expect(framed.candidates.some((c) => c.text === 'Page')).toBe(true);
        // A page whose pixel ratio is Infinity: its state is dropped, the screenshot still taken.
        yield* Effect.tryPromise(() =>
          pw!.setContent(
            '<p>Page</p>' +
              "<script>Object.defineProperty(window, 'devicePixelRatio', { get: () => Infinity });</script>",
          ),
        );
        const scaled = yield* session.page.screenshot(path.join(root, 'b.png'), {
          fullPage: false,
        });
        expect(scaled.candidates).toEqual([]);
        expect(scaled.scale).toBe(1);
        expect(scaled.width).toBeGreaterThan(0);
        // Boxes and sizes: never NaN or ±Infinity, never negative sizes.
        for (const box of [
          { x: 0, y: 0, width: Number.NaN, height: 1 },
          { x: Number.POSITIVE_INFINITY, y: 0, width: 1, height: 1 },
          { x: 0, y: 0, width: -1, height: 1 },
        ])
          expect(Schema.decodeUnknownExit(ContentBox)(box)._tag).toBe('Failure');
        expect(
          Schema.decodeUnknownExit(ContentBox)({ x: -5, y: 0, width: 1, height: 1 })._tag,
        ).toBe('Success');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  /**
   * A real video of a 320 × 200 page, `ms` long, for the walkthrough's player. The page keeps
   * painting: Playwright writes frames only as the page paints, and when its encoder starts late
   * (as under load) it pads the last frame by just 1 s, so a page that stops painting can give a
   * video of about 1 s however long it was open.
   */
  it.live(
    'walkthrough: a session video that does not load keeps the others playing',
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
        // A real, short video for sessions 2 and 4; sessions 1 and 3 are not videos at all.
        const video = yield* fs.readFile(yield* recorded(browser, path.join(dir, 'raw'), 1200));
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        for (const n of [1, 3])
          yield* fs.writeFileString(path.join(dir, 'video', `session-${n}.webm`), 'not a video');
        for (const n of [2, 4])
          yield* fs.writeFile(path.join(dir, 'video', `session-${n}.webm`), video);
        const sessions = [1, 2, 3, 4];
        const job: JobRecord = {
          jobId: '20261103-101500-ab12' as never,
          createdAt: '2026-11-03T10:15:00.000Z',
          spec: {
            version: 1,
            url,
            cases: sessions.map((n) => ({
              id: `s${n}`,
              title: `Session ${n}`,
              steps: [{ action: 'scroll' as const, by: 100 }],
            })),
          },
        };
        const ledger: CaseLedger = {
          jobId: job.jobId,
          state: 'finished',
          sessions: sessions.map((n) => ({
            number: n,
            startedAt: '2026-11-03T10:15:01.000Z',
            video: `video/session-${n}.webm`,
          })),
          cases: sessions.map((n) => ({
            id: `s${n}`,
            title: `Session ${n}`,
            status: 'passed' as const,
            session: n,
            startMs: 100,
            endMs: 900,
            steps: [
              { index: 0, startMs: 100, endMs: 400 },
              { index: 1, startMs: 500, endMs: 900 },
            ],
            evidence: [],
          })),
        };
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(file, renderWalkthrough(reportBundleOf(job, ledger)));

        // (Page code as text: the project has no DOM types.)
        const state = `(() => {
          const v = document.getElementById('wt-video');
          const note = document.getElementById('wt-unloaded');
          return {
            session: v.dataset.session,
            broken: v.closest('.wt-player').classList.contains('broken'),
            note: note.hidden ? null : note.querySelector('a').getAttribute('href'),
            time: v.currentTime,
            href: location.href,
          };
        })()`;
        interface State {
          readonly session: string;
          readonly broken: boolean;
          readonly note: string | null;
          readonly time: number;
          readonly href: string;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage();
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          // Polled with `evaluate`: `waitForFunction` with text runs `eval`, which the CSP blocks.
          // At most 10 s each, then it fails saying where the player was.
          const until = async (check: (s: State) => boolean) => {
            const deadline = performance.now() + 10_000;
            for (;;) {
              const now = await page.evaluate<State>(state);
              if (check(now)) return now;
              if (performance.now() > deadline)
                throw new Error(`The player did not get there within 10 s: ${JSON.stringify(now)}`);
              await page.waitForTimeout(50);
            }
          };
          const pill = (n: number) => page.locator(`a.wt-pill[data-s="${n}"][data-t="0.5"]`);
          const first = await until((s) => s.broken);
          await pill(2).click();
          const second = await until((s) => s.session === '2' && !s.broken && s.time >= 0.5);
          await pill(1).click();
          const backToBroken = await until((s) => s.broken);
          await pill(2).click();
          const again = await until((s) => s.session === '2' && !s.broken);
          // Pills only seek while the video is paused; the big play button starts it.
          await page.locator('#wt-start').click();
          // Session 2 plays to its end; session 3 does not load, so the player goes on to 4.
          const ended = await until((s) => s.session === '4' && !s.broken && s.time > 0);
          return { first, second, backToBroken, again, ended };
        });
        const href = `file://${file}`;
        expect(result.first).toMatchObject({ session: '1', note: 'video/session-1.webm', href });
        expect(result.second).toMatchObject({ note: null, href });
        expect(result.backToBroken).toMatchObject({ note: 'video/session-1.webm', href });
        expect(result.again).toMatchObject({ note: null, href });
        expect(result.ended).toMatchObject({ note: null, href });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'walkthrough: draws the cursor, clicks and labels at whatever time the player is at',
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
        const job: JobRecord = {
          jobId: '20261103-101500-ab12' as never,
          createdAt: '2026-11-03T10:15:00.000Z',
          spec: {
            version: 1,
            url,
            cases: [
              {
                id: 'c',
                title: 'Clicks and typing',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'One' } },
                  { action: 'click', target: { role: 'button', name: 'Two' } },
                  { action: 'fill', target: { label: 'Name' }, value: 'Ada' },
                ],
              },
            ],
          },
        };
        const ledger: CaseLedger = {
          jobId: job.jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              id: 'c',
              title: 'Clicks and typing',
              status: 'passed',
              session: 1,
              startMs: 0,
              endMs: 3000,
              steps: [
                {
                  index: 1,
                  startMs: 100,
                  endMs: 1100,
                  action: { kind: 'click', atMs: 1000, point: { x: 80, y: 100 }, viewport },
                },
                {
                  index: 2,
                  startMs: 1100,
                  endMs: 2100,
                  action: { kind: 'click', atMs: 2000, point: { x: 240, y: 100 }, viewport },
                },
                {
                  index: 3,
                  startMs: 2100,
                  endMs: 2800,
                  // A fill records no time or element: its ring is the step's box.
                  action: { kind: 'fill' },
                },
              ],
              evidence: ['evidence/01/01-step3-fill.png'],
              shots: [
                {
                  id: '01-01',
                  path: 'evidence/01/01-step3-fill.png',
                  name: 'step3-fill',
                  kind: 'step',
                  step: 3,
                  fullPage: false,
                  width: 320,
                  height: 200,
                  target: { x: 32, y: 20, width: 160, height: 20 },
                  targetAtMs: 2400,
                  atMs: 2600,
                },
              ],
            },
          ],
        };
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(file, renderWalkthrough(reportBundleOf(job, ledger)));

        // Where things are, as shares of the video's picture: it is letterboxed in its element.
        // (Page code as text: the project has no DOM types.)
        const state = `(() => {
          const v = document.getElementById('wt-video');
          const r = v.getBoundingClientRect();
          const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
          const fx = r.left + (r.width - v.videoWidth * s) / 2, fy = r.top + (r.height - v.videoHeight * s) / 2;
          const share = (e, dx, dy) => {
            if (e.hidden) return null;
            const b = e.getBoundingClientRect();
            return [(b.left + dx(b) - fx) / (v.videoWidth * s), (b.top + dy(b) - fy) / (v.videoHeight * s)];
          };
          const ring = document.getElementById('wt-ring');
          const ripple = document.getElementById('wt-ripple');
          const act = document.getElementById('wt-act');
          return {
            time: v.currentTime,
            seeking: v.seeking,
            ready: v.readyState,
            letterboxed: Math.round(r.width - v.videoWidth * s) > 0,
            cursor: share(document.getElementById('wt-cursor'), () => 3, () => 2),
            ripple: share(ripple, (b) => b.width / 2, (b) => b.height / 2),
            ring: share(ring, () => 0, () => 0),
            label: act.hidden ? null : act.textContent,
            toggle: !document.getElementById('wt-cursor-toggle').hidden,
            on: document.getElementById('wt-cursor-on').checked,
          };
        })()`;
        interface State {
          readonly time: number;
          readonly seeking: boolean;
          readonly ready: number;
          readonly letterboxed: boolean;
          readonly cursor: [number, number] | null;
          readonly ripple: [number, number] | null;
          readonly ring: [number, number] | null;
          readonly label: string | null;
          readonly toggle: boolean;
          readonly on: boolean;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await withoutGoogleFonts(page);
          await page.goto(`file://${file}`);
          // The player takes the recording's own shape; a wider frame letterboxes it, as
          // fullscreen does, so what is drawn over it must allow for the bars.
          await page.evaluate(`document.querySelector('.screen').style.aspectRatio = '2 / 1'`);
          // Waited for in the page, at most 5 s, failing with where the video was. (Not with
          // `waitForFunction`: given text, it runs `eval`, which the CSP blocks.)
          const inPage = <A>(wait: string, then: string) =>
            page.evaluate<A>(`new Promise((resolve, reject) => {
              const v = document.getElementById('wt-video');
              const timer = setTimeout(() => reject(new Error('${wait} did not come within 5 s; the video is at ' +
                v.currentTime + ' of ' + v.duration + ', ready ' + v.readyState + (v.error ? ', error ' + v.error.code : ''))), 5000);
              const done = () => { clearTimeout(timer); resolve(${then}) };
              ${wait === 'loadedmetadata' ? 'if (v.readyState > 0) return done();' : ''}
              v.addEventListener('${wait}', done, { once: true });
              ${wait === 'seeked' ? 'v.currentTime = Number(v.dataset.to);' : ''}
            })`);
          // The video's length once it loaded: the times below are all inside it.
          const loaded = async () => {
            const duration = await inPage<number>('loadedmetadata', 'v.duration');
            expect(duration).toBeGreaterThan(3.05);
          };
          // The state once the player drew time `t`: its own `seeked` handler runs before this one.
          const at = async (t: number) => {
            await page.evaluate(`document.getElementById('wt-video').dataset.to = '${t}'`);
            return inPage<State>('seeked', state);
          };
          await loaded();
          const seen = {
            before: await at(0.2),
            clicked: await at(1.1),
            gliding: await at(1.7),
            second: await at(2.05),
            typing: await at(2.5),
            after: await at(3.0),
          };
          // Turned off, it stays off after a reload; seeking shows nothing.
          await page.locator('#wt-cursor-on').uncheck({ timeout: 5_000 });
          const off = await page.evaluate<State>(state);
          await page.reload({ timeout: 10_000 });
          await loaded();
          const reloaded = await at(1.1);
          await page.locator('#wt-cursor-on').check({ timeout: 5_000 });
          // With less motion: no glide, no ripple; the cursor is at the next point at once.
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const still = { clicked: await at(1.1), gliding: await at(1.7) };
          return { seen, off, reloaded, still };
        });
        const { seen } = result;
        const near = (got: [number, number] | null, want: [number, number]) => {
          expect(got).not.toBeNull();
          expect(got![0]).toBeCloseTo(want[0], 2);
          expect(got![1]).toBeCloseTo(want[1], 2);
        };
        expect(seen.before.letterboxed).toBe(true);
        expect(seen.before.toggle).toBe(true);
        expect(seen.before.cursor).toBeNull();
        expect(seen.before.label).toBeNull();
        // Just after the first click: the cursor at its point, a ripple there and its label.
        near(seen.clicked.cursor, [0.25, 0.5]);
        near(seen.clicked.ripple, [0.25, 0.5]);
        expect(seen.clicked.label).toBe('Click "One"');
        // Halfway through the glide to the second point (eased, so exactly halfway).
        near(seen.gliding.cursor, [0.5, 0.5]);
        expect(seen.gliding.ripple).toBeNull();
        // The label stays with what last happened, not the click the cursor is on its way to.
        expect(seen.gliding.label).toBe('Click "One"');
        near(seen.second.cursor, [0.75, 0.5]);
        near(seen.second.ripple, [0.75, 0.5]);
        expect(seen.second.label).toBe('Click "Two"');
        // Typing: a ring around the field, its label; the cursor rests where it last pressed.
        near(seen.typing.ring, [0.1, 0.1]);
        expect(seen.typing.label).toBe('Type "Ada"');
        near(seen.typing.cursor, [0.75, 0.5]);
        expect(seen.after.ring).toBeNull();
        near(seen.after.cursor, [0.75, 0.5]);
        // Off: nothing drawn, remembered across a reload.
        expect(result.off.on).toBe(false);
        expect(result.off.cursor).toBeNull();
        expect(result.off.label).toBeNull();
        expect(result.reloaded.on).toBe(false);
        expect(result.reloaded.cursor).toBeNull();
        expect(result.reloaded.ripple).toBeNull();
        // Less motion.
        near(result.still.clicked.cursor, [0.25, 0.5]);
        expect(result.still.clicked.ripple).toBeNull();
        near(result.still.gliding.cursor, [0.75, 0.5]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
