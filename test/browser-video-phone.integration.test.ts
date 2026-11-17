import { inflateSync } from 'node:zlib';
import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Clock, Effect, FileSystem, Path } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { findFfmpeg } from '../src/browser-playwright/launch.js';
import { newSession, videoSize } from '../src/browser-playwright/page.js';
import { VIDEO_FPS } from '../src/browser-playwright/recorder.js';
import { grayPng, type GrayImage } from '../src/core/index.js';
import { found, useFixtureSite } from './browser-fixture.js';
import { launched, recording, servedPage } from './browser-input.js';

/** Every frame of the video at `file` from `fromS` seconds on, in grey, at full size. */
const framesOf = (file: string, fromS: number) =>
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
          ...'-hide_banner -loglevel error -nostdin -i'.split(' '),
          file,
          ...`-ss ${fromS} -pix_fmt gray -f image2`.split(' '),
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

/** How many pixels of `b` differ from `a`'s by more than a codec's noise. */
const changed = (a: GrayImage, b: GrayImage) => {
  let count = 0;
  for (let i = 0; i < a.pixels.length; i++) if (Math.abs(a.pixels[i]! - b.pixels[i]!) > 24) count++;
  return count;
};

describe.skipIf(!found)('the video of an emulated phone in a real browser', () => {
  useFixtureSite();

  it.live(
    'never shows what a step screenshot does to the page: no zoomed and no re-rendered frame',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-phone-video-' });
        const file = path.join(dir, 'session-1.webm');
        const browser = yield* launched;
        // Still text, small and large, that a device-pixel capture renders crisper for a moment.
        const url = servedPage(
          `<style>body { margin: 16px; font: 13px/1.4 monospace; color: #555 }` +
            ` h1 { font: 28px monospace; letter-spacing: 1px }</style>` +
            `<h1>Which flag is it?</h1>` +
            `<p>${'Pale grey text that must look the same in every frame. '.repeat(8)}</p>`,
        );
        const { settledS, viewport } = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* newSession(browser, 'mobile', yield* recording(dir, file));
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
            const { videoProblem } = yield* session.close;
            expect(videoProblem).toBeUndefined();
            return { settledS, viewport };
          }),
        );
        const frames = yield* framesOf(file, settledS);
        // Four screenshots, 400 ms apart, at 25 frames a second.
        expect(frames.length).toBeGreaterThan((4 * 0.4 * VIDEO_FPS) / 2);
        const size = videoSize(viewport);
        for (const frame of frames) {
          expect([frame.width, frame.height]).toEqual([size.width, size.height]);
          // Once the page has settled it never changes on the video.
          expect(changed(frames[0]!, frame)).toBe(0);
        }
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
        const browser = yield* launched;
        const error = yield* Effect.scoped(
          newSession(
            browser,
            'mobile',
            yield* recording(video, path.join(video, 'session-1.webm')),
          ),
        ).pipe(Effect.flip);
        yield* fs.chmod(video, 0o755);
        expect(error.message).toContain('could not be recorded as video');
        expect(error.message).toContain('ffmpeg ended with code');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
