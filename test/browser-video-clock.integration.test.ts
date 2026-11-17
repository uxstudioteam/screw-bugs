import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Path } from 'effect';
import { newSession } from '../src/browser-playwright/page.js';
import { found, useFixtureSite } from './browser-fixture.js';
import { launched, recording, servedPage } from './browser-input.js';

/**
 * Whether the video shows the page red at each of `seconds`, read back by the browser itself
 * (Playwright's ffmpeg cannot write raw frames): a `<video>` seeked there, drawn on a canvas.
 * Boundary: Playwright's API is promises.
 */
const redAt = (
  browser: Effect.Success<typeof launched>,
  video: Uint8Array,
  seconds: ReadonlyArray<number>,
) =>
  Effect.tryPromise(async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(
        `<video muted src="data:video/webm;base64,${Buffer.from(video).toString('base64')}"></video>`,
      );
      return await page.evaluate<ReadonlyArray<boolean>>(`(async (times) => {
        const v = document.querySelector('video');
        if (v.readyState < 1) await new Promise((done) => v.addEventListener('loadedmetadata', done));
        const canvas = document.createElement('canvas');
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        const draw = canvas.getContext('2d', { willReadFrequently: true });
        const red = [];
        for (const t of times) {
          await new Promise((done) => {
            v.addEventListener('seeked', done, { once: true });
            v.currentTime = t;
          });
          draw.drawImage(v, 0, 0);
          const [r, g] = draw.getImageData(canvas.width / 2, canvas.height - 20, 1, 1).data;
          red.push(r > 160 && g < 90);
        }
        return red;
      })(${JSON.stringify(seconds)})`);
    } finally {
      await context.close();
    }
  });

describe.skipIf(!found)('the video clock in a real browser', () => {
  useFixtureSite();

  it.live(
    'times steps on the video’s own clock: a click is on the video when the page got it, not before',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-clock-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launched;
        // Turns red the moment it gets the press, and notes when on the same wall clock.
        const url = servedPage(
          `<style>html, body { margin: 0; height: 100%; background: #000 }</style>` +
            `<button style="font-size: 40px">Go</button>` +
            `<script>addEventListener('pointerdown', () => { window.pressedAt = Date.now();` +
            ` document.body.style.background = '#f00' }, true)</script>`,
        );
        const pressedAt = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* newSession(browser, 'desktop', yield* recording(dir, file));
            yield* session.page.goto(url);
            yield* Effect.sleep('800 millis');
            yield* session.page.click({ role: 'button', name: 'Go' });
            yield* Effect.sleep('600 millis');
            const pw = browser.contexts().at(-1)!.pages()[0]!;
            const at = yield* Effect.tryPromise(() => pw.evaluate<number>('window.pressedAt'));
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
            return (at - session.videoStartedAt) / 1000;
          }),
        );
        // Frames are 40 ms apart and ffmpeg may show one up to half a frame early.
        const [before, after] = yield* redAt(browser, yield* fs.readFile(file), [
          pressedAt - 0.03,
          pressedAt + 0.15,
        ]);
        expect(before).toBe(false);
        expect(after).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
