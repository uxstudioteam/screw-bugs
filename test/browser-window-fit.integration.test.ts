import { inflateSync } from 'node:zlib';
import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Clock, Effect, FileSystem, Layer, Option, Path } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import type { Browser as PlaywrightBrowser, BrowserContext, Page } from 'playwright-core';
import { BrowserPlaywright, findFfmpeg } from '../src/browser-playwright/index.js';
import { newSession } from '../src/browser-playwright/page.js';
import {
  type FrameSize,
  jpegSize,
  RecordingFailed,
  sizeText,
  startRecorder,
  VIDEO_FPS,
} from '../src/browser-playwright/recorder.js';
import { Browser, grayPng } from '../src/core/index.js';
import { found, useFixtureSite } from './browser-fixture.js';
import { launched, recording, servedPage } from './browser-input.js';

// Chrome's headless mode on macOS (158) gave a 1280×800 window only 713 px of contents, so the
// screencast sent 1280×713 frames for a 1280×800 viewport: the recorder left every one out and
// the run failed before its first step. A window shrunk the same way reproduces it here.

const VIEWPORT = { width: 1280, height: 800 };
const SHORT = { width: 1280, height: 713 };

/** Gives `page`'s window contents of `size`, as that window had. Boundary: Playwright promises. */
const shrink = async (page: Page, size: { readonly width: number; readonly height: number }) => {
  const session = await page.context().newCDPSession(page);
  const { windowId } = await session.send('Browser.getWindowForTarget');
  await session.send('Browser.setContentsSize', { windowId, ...size });
  await session.detach();
};

/** `browser`, whose new tabs come with their window's contents shrunk (see `shrink`). */
const shrinking = (browser: PlaywrightBrowser): PlaywrightBrowser =>
  new Proxy(browser, {
    get: (target, key) =>
      key === 'newContext'
        ? async (options: Parameters<PlaywrightBrowser['newContext']>[0]) => {
            const context = await target.newContext(options);
            return new Proxy(context, {
              get: (inner, name) =>
                name === 'newPage'
                  ? async () => {
                      const page = await inner.newPage();
                      await shrink(page, SHORT);
                      return page;
                    }
                  : Reflect.get(inner, name, inner),
            }) as BrowserContext;
          }
        : Reflect.get(target, key, target),
  });

/**
 * The size of the first frame the screencast sends from a tab whose window contents are shrunk to
 * `SHORT`, asked for as the recorder asks; undefined without a browser or a frame within 3 s.
 * Chrome's headless mode on macOS sends 1280×713. Chrome on Linux (in CI) records that tab whole, so
 * no window there shows less than the viewport and the test of one is skipped. Boundary: Playwright
 * promises.
 */
const shortWindowFrames: FrameSize | undefined = found
  ? await Effect.runPromise(
      Effect.gen(function* () {
        const browser = yield* launched;
        const page = yield* Effect.acquireRelease(
          Effect.tryPromise(async () => {
            const context = await browser.newContext({ viewport: VIEWPORT });
            const page = await context.newPage();
            await shrink(page, SHORT);
            return page;
          }),
          (page) => Effect.tryPromise(() => page.context().close()).pipe(Effect.ignore),
        );
        let sent!: (size: FrameSize | undefined) => void;
        const first = new Promise<FrameSize | undefined>((resolve) => (sent = resolve));
        yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            page.screencast.start({
              size: { width: VIEWPORT.width + 2, height: VIEWPORT.height + 2 },
              onFrame: ({ data }) => sent(jpegSize(data)),
            }),
          ),
          (cast) => Effect.tryPromise(() => cast.dispose()).pipe(Effect.ignore),
        );
        // Something to paint, for a frame.
        yield* Effect.tryPromise(() => page.setContent('<h1>Short</h1>'));
        return Option.getOrUndefined(
          yield* Effect.promise(() => first).pipe(Effect.timeoutOption('3 seconds')),
        );
      }).pipe(
        Effect.scoped,
        Effect.orElseSucceed(() => undefined),
      ),
    )
  : undefined;

const showsLess =
  shortWindowFrames !== undefined && sizeText(shortWindowFrames) === sizeText(SHORT);
if (found && !showsLess) {
  console.warn(
    `Skipping the test of a window left showing less than the viewport: this browser sent ${
      shortWindowFrames === undefined ? 'no frame' : `${sizeText(shortWindowFrames)} frames`
    } from a window shrunk to ${sizeText(SHORT)}, not ${sizeText(SHORT)}.`,
  );
}

/** The video's width and height, as the browser plays it. Boundary: Playwright promises. */
const playedSize = (browser: PlaywrightBrowser, video: Uint8Array) =>
  Effect.tryPromise(async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(
        `<video muted src="data:video/webm;base64,${Buffer.from(video).toString('base64')}"></video>`,
      );
      return await page.evaluate<[number, number]>(`(async () => {
        const v = document.querySelector('video');
        if (v.readyState < 1) await new Promise((done) => v.addEventListener('loadedmetadata', done));
        return [v.videoWidth, v.videoHeight];
      })()`);
    } finally {
      await context.close();
    }
  });

describe.skipIf(!found)('a window that shows less than the viewport', () => {
  useFixtureSite();

  it.live(
    'is fit to the viewport before the session is recorded, so the video is whole',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-fit-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launched;
        const url = servedPage(`<h1>Fit</h1>`);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* newSession(
              shrinking(browser),
              'desktop',
              yield* recording(dir, file),
            );
            // It reached its first step.
            yield* session.page.goto(url);
            yield* Effect.sleep('300 millis');
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
          }),
        );
        const video = yield* fs.readFile(file);
        expect(yield* playedSize(browser, video)).toEqual([VIEWPORT.width, VIEWPORT.height]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Room for a session that fails as it did (waiting for a frame that fits), to say so.
    20_000,
  );

  it.live.skipIf(!showsLess)(
    'left as it is, makes the recorder say which frames it got and which it needs',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-short-' });
        const browser = yield* launched;
        const page = yield* Effect.acquireRelease(
          Effect.tryPromise(async () => {
            const context = await browser.newContext({ viewport: VIEWPORT });
            const page = await context.newPage();
            await shrink(page, SHORT);
            return page;
          }),
          (page) => Effect.tryPromise(() => page.context().close()).pipe(Effect.ignore),
        );
        const ffmpeg = yield* findFfmpeg;
        const recorder = yield* startRecorder(page, {
          ffmpeg: ffmpeg.path!,
          file: path.join(dir, 'session-1.webm'),
          size: VIEWPORT,
        });
        // Boundary: Playwright promises. Something on the page to paint.
        yield* Effect.tryPromise(() => page.setContent('<h1>Short</h1>'));
        const error = yield* recorder.ready.pipe(Effect.flip);
        expect(error).toBeInstanceOf(RecordingFailed);
        expect(error.reason).toBe('frames_rejected');
        expect(error.message).toMatch(
          /^the browser sent 1280×713 frames, but the video needs 1280×800 \(\d+ frames? left out\), so ffmpeg got none\.$/,
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A browser, then up to `READY_TIMEOUT_MS` for frames that never fit.
    20_000,
  );
});

/**
 * The colour of the pixel at `x`, `y` at the end of the video (its last frame, once the page has
 * long been painted; its first may be the tab before), as the browser plays it.
 * Boundary: Playwright promises.
 */
const playedPixel = (browser: PlaywrightBrowser, video: Uint8Array, x: number, y: number) =>
  Effect.tryPromise(async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(
        `<video muted src="data:video/webm;base64,${Buffer.from(video).toString('base64')}"></video>`,
      );
      return await page.evaluate<[number, number, number]>(`(async () => {
        const v = document.querySelector('video');
        if (v.readyState < 2) await new Promise((done) => v.addEventListener('loadeddata', done));
        // Drawn once a frame is decoded and shown, not before (that draws nothing).
        const shown = new Promise((done) => v.requestVideoFrameCallback(done));
        v.currentTime = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.05) : 1e9;
        await shown;
        const c = document.createElement('canvas');
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        const g = c.getContext('2d');
        g.drawImage(v, 0, 0);
        return [...g.getImageData(${x}, ${y}, 1, 1).data.slice(0, 3)];
      })()`);
    } finally {
      await context.close();
    }
  });

// macOS keeps a headless window at least 500 wide, wider than a phone's 402: the screencast then
// sends the whole window's contents, the viewport in their top left corner. A window widened the
// same way reproduces it anywhere.

const PHONE = { width: 402, height: 680 };
const WIDE = { width: 500, height: 680 };

describe.skipIf(!found)('a window wider than the viewport', () => {
  it.live(
    'records the viewport from its corner, at its own size, not the window shrunk',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-wide-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launched;
        const { page, window } = yield* Effect.acquireRelease(
          Effect.tryPromise(async () => {
            const context = await browser.newContext({ viewport: PHONE });
            const page = await context.newPage();
            await shrink(page, WIDE);
            const session = await context.newCDPSession(page);
            const { bounds } = await session.send('Browser.getWindowForTarget');
            await session.detach();
            // A blue frame around the viewport, red inside it.
            await page.setContent(
              '<style>html,body{margin:0;height:100%;background:#c00}' +
                'div{position:fixed;inset:0;border:8px solid #00f}</style><div></div>',
            );
            return { page, window: { width: bounds.width!, height: bounds.height! } };
          }),
          ({ page }) => Effect.tryPromise(() => page.context().close()).pipe(Effect.ignore),
        );
        expect(window.width).toBeGreaterThanOrEqual(WIDE.width);
        const ffmpeg = yield* findFfmpeg;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const recorder = yield* startRecorder(page, {
              ffmpeg: ffmpeg.path!,
              file,
              size: PHONE,
              window,
            });
            // Boundary: Playwright promises. Something on the page to paint.
            yield* Effect.tryPromise(() => page.evaluate("document.body.dataset.n = '1'"));
            yield* recorder.ready;
            yield* Effect.sleep('300 millis');
            expect(yield* recorder.finish).toBeUndefined();
          }),
        );
        const video = yield* fs.readFile(file);
        expect(yield* playedSize(browser, video)).toEqual([PHONE.width, PHONE.height]);
        // The viewport's right edge is its blue frame (the window's contents shrunk would put it
        // further left, past red), and inside it is red.
        const [r, , b] = yield* playedPixel(browser, video, PHONE.width - 3, PHONE.height / 2);
        expect(b).toBeGreaterThan(180);
        expect(r).toBeLessThan(80);
        const [r2, , b2] = yield* playedPixel(browser, video, PHONE.width - 30, PHONE.height / 2);
        expect(r2).toBeGreaterThan(150);
        expect(b2).toBeLessThan(80);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  );
});

// Chrome's headless mode on macOS counts a toolbar's room in the window's size (1280×887 for a
// 1280×800 viewport), more than its contents show, and the screencast is asked for frames that
// large. A full-page screenshot lays the page out at its whole height for a moment, and the
// screencast sends frames of that: the size of the page, the page's top in its corner, which
// within that size was put on the video; or the viewport's size, the page's top in it, which only
// when it was painted tells apart. A session told of such a window reproduces it anywhere.

const TOOLBAR = { width: 1280, height: 887 };

/**
 * `browser`, whose tabs' windows say they are as much taller than their contents as `TOOLBAR` is
 * than `VIEWPORT`, as such a window does (see `fitWindow`). Boundary: Playwright promises.
 */
const toolbarred = (browser: PlaywrightBrowser): PlaywrightBrowser =>
  new Proxy(browser, {
    get: (target, key) =>
      key === 'newContext'
        ? async (options: Parameters<PlaywrightBrowser['newContext']>[0]) => {
            const context = await target.newContext(options);
            const open = context.newCDPSession.bind(context);
            context.newCDPSession = async (page) => {
              const session = await open(page);
              const send = session.send.bind(session);
              session.send = (async (method: string, params?: object) => {
                const reply = await send(method as 'Browser.getWindowForTarget', params);
                return method === 'Browser.getWindowForTarget' && reply.bounds.height !== undefined
                  ? {
                      ...reply,
                      bounds: {
                        ...reply.bounds,
                        height: reply.bounds.height + TOOLBAR.height - VIEWPORT.height,
                      },
                    }
                  : reply;
              }) as typeof session.send;
              return session;
            };
            return context;
          }
        : Reflect.get(target, key, target),
  });

/**
 * The grey of the pixel at `x`, `y` in each frame of the video at `file` from `fromS` seconds on,
 * as ffmpeg reads it.
 */
const cornerOfEveryFrame = (file: string, x: number, y: number, fromS: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-frames-' });
    const code = yield* spawner.exitCode(
      ChildProcess.make(
        (yield* findFfmpeg).path!,
        [
          ...'-hide_banner -loglevel error -nostdin -i'.split(' '),
          file,
          // Sampled at the most frames a second it has: it has a frame only where the page
          // changed, so each is repeated until the next.
          ...`-ss ${fromS} -r ${VIDEO_FPS} -fps_mode cfr -pix_fmt gray -f image2`.split(' '),
          path.join(dir, 'f%05d.png'),
        ],
        { stdin: 'ignore', stdout: 'ignore', stderr: 'inherit' },
      ),
    );
    expect(code).toBe(0);
    const greys: Array<number> = [];
    for (const name of (yield* fs.readDirectory(dir)).toSorted()) {
      // Boundary: zlib has no Effect service, and PNG frames are zlib-compressed.
      const frame = grayPng(yield* fs.readFile(path.join(dir, name)), (d) => inflateSync(d))!;
      greys.push(frame.pixels[y * frame.width + x]!);
    }
    return greys;
  });

describe.skipIf(!found)('a window whose size counts room its contents lack', () => {
  useFixtureSite();

  it.live(
    'keeps full-page screenshots’ frames off the video',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-toolbar-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launched;
        // A page 860 tall, white at its top and black below, to be scrolled to its bottom: the
        // viewport is all black.
        const url = servedPage(
          '<style>html,body{margin:0}div{height:60px;background:#fff}' +
            'p{margin:0;height:800px;background:#000}</style><div></div><p></p>',
        );
        const settledS = yield* Effect.scoped(
          Effect.gen(function* () {
            const video = yield* recording(dir, file);
            // The window the recorder was told of: the simulated one, or nothing is tested.
            let told: FrameSize | undefined;
            const session = yield* newSession(toolbarred(browser), 'desktop', {
              ...video,
              record: (page, size, window) => {
                told = window;
                return video.record(page, size, window);
              },
            });
            expect(told).toEqual(TOOLBAR);
            yield* session.page.goto(url);
            // Boundary: Playwright promises.
            const page = browser.contexts().at(-1)!.pages()[0]!;
            yield* Effect.tryPromise(() =>
              page.evaluate(
                'scrollTo(0, 60), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
              ),
            );
            yield* Effect.sleep('300 millis');
            const settledS = ((yield* Clock.currentTimeMillis) - session.videoStartedAt) / 1000;
            for (let shot = 0; shot < 5; shot++) {
              yield* session.page.screenshot(path.join(dir, `full-${shot}.png`), {
                fullPage: true,
              });
              yield* Effect.sleep('150 millis');
            }
            yield* Effect.sleep('300 millis');
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
            return settledS;
          }),
        );
        const greys = yield* cornerOfEveryFrame(file, 10, 10, settledS);
        expect(greys.length).toBeGreaterThan(0);
        // Every frame shows the viewport (black), none the page's top (white).
        expect(greys.filter((grey) => grey > 80)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  );
});

describe.skipIf(!found)("doctor's test recording", () => {
  it.live(
    'records a blank page on a desktop and a phone as a run does, and reads the videos back',
    () =>
      Effect.gen(function* () {
        const browser = yield* Browser;
        const result = yield* browser.checkRecording;
        expect(result).toEqual({
          ok: true,
          detail:
            'Recorded a 1280×800 desktop and a 1206×2042 phone test video and played them back',
        });
      }).pipe(Effect.provide(BrowserPlaywright.pipe(Layer.provideMerge(NodeServices.layer)))),
    20_000,
  );
});
