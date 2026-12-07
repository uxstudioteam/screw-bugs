import { inflateSync } from 'node:zlib';
import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Clock, Effect, FileSystem, Path } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { findFfmpeg } from '../src/browser-playwright/launch.js';
import { deviceScale, newSession, videoSize } from '../src/browser-playwright/page.js';
import { VIDEO_FPS } from '../src/browser-playwright/recorder.js';
import { grayPng, type GrayImage } from '../src/core/index.js';
import { found, useFixtureSite } from './browser-fixture.js';
import { launchedFor, recording, servedPage } from './browser-input.js';

/**
 * The video at `file` from `fromS` seconds on, `VIDEO_FPS` frames a second, in grey, at full
 * size; `input` tells ffmpeg what else the file is.
 */
const framesOf = (file: string, fromS: number, input: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-frames-' });
    const ffmpeg = (yield* findFfmpeg).path!;
    const code = yield* spawner.exitCode(
      ChildProcess.make(
        ffmpeg,
        [
          ...'-hide_banner -loglevel error -nostdin'.split(' '),
          ...input,
          '-i',
          file,
          // Sampled at the most frames a second it has: it has a frame only where the page changed,
          // so each is repeated until the next (`cfr`), also over a long still stretch, which an
          // image sequence's own mode would leave out.
          ...`-ss ${fromS} -r ${VIDEO_FPS} -fps_mode cfr -pix_fmt gray -f image2`.split(' '),
          path.join(dir, 'f%05d.png'),
        ],
        { stdin: 'ignore', stdout: 'ignore', stderr: 'inherit' },
      ),
    );
    expect(code).toBe(0);
    const names = (yield* fs.readDirectory(dir)).toSorted();
    const frames: Array<GrayImage> = [];
    // Boundary: zlib has no Effect service, and PNG frames are zlib-compressed.
    for (const name of names)
      frames.push(grayPng(yield* fs.readFile(path.join(dir, name)), (d) => inflateSync(d))!);
    return frames;
  });

/** How many pixels of `a` differ from `b`'s at the same place by more than a codec's noise. */
const changed = (a: GrayImage, b: GrayImage) => {
  let count = 0;
  for (let y = 0; y < Math.min(a.height, b.height); y++)
    for (let x = 0; x < Math.min(a.width, b.width); x++)
      if (Math.abs(a.pixels[y * a.width + x]! - b.pixels[y * b.width + x]!) > 24) count++;
  return count;
};

describe.skipIf(!found)('the video of an emulated phone in a real browser', () => {
  useFixtureSite();

  it.live.each([
    {
      browser: "a run's, rendering at the phone's scale",
      launch: 'mobile',
      scale: deviceScale('mobile'),
    },
    { browser: 'one rendering at 1x', launch: 'desktop', scale: 1 },
  ] as const)(
    'in $browser: records at that scale, and never shows what a step screenshot does to the page',
    ({ launch, scale }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-phone-video-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launchedFor(launch);
        // Still text, small and large, that a device-pixel capture renders crisper for a moment.
        const url = servedPage(
          `<style>body { margin: 16px; font: 13px/1.4 monospace; color: #555 }` +
            ` h1 { font: 28px monospace; letter-spacing: 1px }</style>` +
            `<h1>Which flag is it?</h1>` +
            `<p>${'Pale grey text that must look the same in every frame. '.repeat(8)}</p>`,
        );
        const { settledS, viewport } = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* newSession(
              browser,
              'mobile',
              yield* recording(dir, file),
              true,
              undefined,
              scale,
            );
            yield* session.page.goto(url);
            yield* Effect.sleep('1 second');
            const settledS = ((yield* Clock.currentTimeMillis) - session.videoStartedAt) / 1000;
            // Step screenshots: of the viewport, at the phone's device pixels.
            for (let n = 0; n < 4; n++) {
              yield* session.page.screenshot(path.join(dir, `shot-${n}.png`), { fullPage: false });
              yield* Effect.sleep('400 millis');
            }
            const pw = browser.contexts().at(-1)!.pages()[0]!;
            const viewport = pw.viewportSize()!;
            // The page as a screenshot shows it, as JPEG, which Playwright's ffmpeg can read. Not
            // held, so only where captures do not disturb the video.
            if (scale === 3)
              yield* Effect.tryPromise(() =>
                pw.screenshot({ path: path.join(dir, 'page.jpg'), type: 'jpeg', quality: 100 }),
              );
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
            return { settledS, viewport };
          }),
        );
        const frames = yield* framesOf(file, settledS);
        // Four screenshots, 400 ms apart, at 25 frames a second.
        expect(frames.length).toBeGreaterThan((4 * 0.4 * VIDEO_FPS) / 2);
        // At the scale the browser renders at, never scaled: the phone's device pixels in a run.
        const size = videoSize(viewport, scale);
        expect(size.width).toBe(viewport.width * scale);
        if (scale === 3) {
          // The video shows the page pixel for pixel as a screenshot does: never resampled.
          // Playwright's ffmpeg reads a JPEG only as a stream of them.
          const asJpeg = '-f image2pipe -c:v mjpeg'.split(' ');
          const [shot] = yield* framesOf(path.join(dir, 'page.jpg'), 0, asJpeg);
          expect(shot!.width).toBe(viewport.width * 3);
          expect(changed(shot!, frames[0]!)).toBeLessThan(shot!.width * 4);
          // Its last row is the page's, not padding.
          const row = (image: GrayImage, y: number) =>
            ({
              width: image.width,
              height: 1,
              pixels: image.pixels.subarray(y * image.width, (y + 1) * image.width),
            }) as GrayImage;
          const lastRow = frames[0]!.height - 1;
          expect(changed(row(shot!, lastRow), row(frames[0]!, lastRow))).toBeLessThan(
            shot!.width / 20,
          );
        }
        for (const frame of frames) {
          expect([frame.width, frame.height]).toEqual([size.width, size.height]);
          // Once the page has settled it never changes on the video, but for a few pixels of the
          // codec's (a flicker re-renders all its text: thousands).
          expect(changed(frames[0]!, frame)).toBeLessThan((frame.width * frame.height) / 10_000);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live.each([
    { device: 'desktop', launch: 'desktop', scale: 1 },
    { device: 'mobile', launch: 'mobile', scale: deviceScale('mobile') },
  ] as const)(
    'on a $device, never shows the scrolling before a full-page screenshot',
    ({ device, launch, scale }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-full-page-video-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launchedFor(launch);
        // A tall page, white at the top and black below, under an open dialog (as a command
        // palette): any scrolling shows on the video as a page gone dark. The page notes how far
        // it was scrolled, to show the reveal ran.
        const url = servedPage(
          `<style>body { margin: 0 } .top { height: 100vh; background: #fff }` +
            ` .rest { height: 3000px; background: #000 }` +
            ` dialog { position: fixed; top: 40px; width: 60%; font: 16px sans-serif }</style>` +
            `<div class="top"></div><div class="rest"></div>` +
            `<dialog open>Search repositories, pages and actions</dialog>` +
            `<script>window.deepest = 0; addEventListener('scroll', () => ` +
            `{ window.deepest = Math.max(window.deepest, scrollY) })</script>`,
        );
        const { settledS, deepest, height } = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* newSession(
              browser,
              device,
              yield* recording(dir, file),
              true,
              undefined,
              scale,
            );
            yield* session.page.goto(url);
            yield* Effect.sleep('1 second');
            const settledS = ((yield* Clock.currentTimeMillis) - session.videoStartedAt) / 1000;
            const shot = path.join(dir, 'full.png');
            yield* session.page.screenshot(shot, { fullPage: true });
            yield* Effect.sleep('600 millis');
            const pw = browser.contexts().at(-1)!.pages()[0]!;
            const deepest = yield* Effect.tryPromise(
              () => pw.evaluate('window.deepest') as Promise<number>,
            );
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
            const bytes = yield* fs.readFile(shot);
            // A PNG's height, from its header.
            const height = new DataView(bytes.buffer, bytes.byteOffset).getUint32(20);
            return { settledS, deepest, height };
          }),
        );
        // The page was scrolled through, and the image is the whole page.
        expect(deepest).toBeGreaterThan(1000);
        expect(height).toBeGreaterThan(3000 * scale);
        const frames = yield* framesOf(file, settledS);
        expect(frames.length).toBeGreaterThan(VIDEO_FPS);
        // The video shows the page as nobody scrolled it: the same frame throughout.
        for (const frame of frames)
          expect(changed(frames[0]!, frame)).toBeLessThan((frame.width * frame.height) / 10_000);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'holds the page until it is scrolled back, also after the step stopped waiting for it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-slow-reveal-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launchedFor('desktop');
        // Every scroll keeps the page busy, so the reveal takes longer than the step waits for it
        // (`REVEAL`) and the page is scrolled back only after the step went on.
        const url = servedPage(
          `<style>body { margin: 0 } .top { height: 100vh; background: #fff }` +
            ` .rest { height: 3000px; background: #000 }</style>` +
            `<div class="top"></div><div class="rest"></div>` +
            `<script>addEventListener('scroll', () => {` +
            ` const end = Date.now() + 1500; while (Date.now() < end); })</script>`,
        );
        const settledS = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* newSession(
              browser,
              'desktop',
              yield* recording(dir, file),
              true,
              undefined,
              1,
            );
            yield* session.page.goto(url);
            yield* Effect.sleep('1 second');
            const settledS = ((yield* Clock.currentTimeMillis) - session.videoStartedAt) / 1000;
            yield* session.page.screenshot(path.join(dir, 'full.png'), { fullPage: true });
            // Until the page was scrolled back, and a while after.
            yield* Effect.sleep('6 seconds');
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
            return settledS;
          }),
        );
        const frames = yield* framesOf(file, settledS);
        expect(frames.length).toBeGreaterThan(5 * VIDEO_FPS);
        for (const frame of frames)
          expect(changed(frames[0]!, frame)).toBeLessThan((frame.width * frame.height) / 10_000);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'fails, and runs nothing unrecorded, when ffmpeg cannot write the video',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-readonly-' });
        const video = path.join(dir, 'video');
        yield* fs.makeDirectory(video);
        yield* fs.chmod(video, 0o555);
        const browser = yield* launchedFor('mobile');
        const error = yield* Effect.scoped(
          newSession(
            browser,
            'mobile',
            yield* recording(video, path.join(video, 'session-1.webm')),
            true,
            undefined,
            deviceScale('mobile'),
          ),
        ).pipe(Effect.flip);
        yield* fs.chmod(video, 0o755);
        expect(error.message).toContain('could not be recorded as video');
        expect(error.message).toContain('ffmpeg ended with code');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
