import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path } from 'effect';
import type { Browser as PlaywrightBrowser, BrowserContext, Page } from 'playwright-core';
import { BrowserPlaywright, findFfmpeg } from '../src/browser-playwright/index.js';
import { newSession } from '../src/browser-playwright/page.js';
import { RecordingFailed, startRecorder } from '../src/browser-playwright/recorder.js';
import { Browser } from '../src/core/index.js';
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

  it.live('left as it is, makes the recorder say which frames it got and which it needs', () =>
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
  );
});

describe.skipIf(!found)("doctor's test recording", () => {
  it.live('records a blank page as a run does, and reads the video back', () =>
    Effect.gen(function* () {
      const browser = yield* Browser;
      const result = yield* browser.checkRecording;
      expect(result).toEqual({
        ok: true,
        detail: 'Recorded a 1280×800 test video and played it back',
      });
    }).pipe(Effect.provide(BrowserPlaywright.pipe(Layer.provideMerge(NodeServices.layer)))),
  );
});
