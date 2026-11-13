import { inflateSync } from 'node:zlib';
import { Effect, FileSystem, Path } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { grayPng, type GrayImage, STILL_FPS, STILL_WIDTH, stillStretches } from '../core/index.js';
import type { StillStretch } from '../schema/index.js';

/** How long measuring one video may take before it is given up (the run waits for it). */
export const STILL_TIMEOUT = '2 minutes';

/**
 * Boundary: zlib has no Effect service, and PNG frames are zlib-compressed. Only ever given the
 * small frames ffmpeg wrote for `stillVideo`.
 */
const inflate = (data: Uint8Array): Uint8Array => inflateSync(data);

/**
 * Where the video at `file` stands still: Playwright's ffmpeg (at `ffmpeg`, the one that recorded it) writes it
 * as small grey PNG frames into a temporary folder, removed afterwards, and `stillStretches`
 * compares them. Undefined when ffmpeg fails, takes longer than `STILL_TIMEOUT`, or
 * writes frames that cannot be read. Never changes the video.
 */
export const stillVideo = (
  ffmpeg: string,
  file: string,
): Effect.Effect<
  ReadonlyArray<StillStretch> | undefined,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-still-' });
      const code = yield* spawner.exitCode(
        ChildProcess.make(
          ffmpeg,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostdin',
            '-i',
            file,
            '-vf',
            `scale=${STILL_WIDTH}:-2`,
            '-r',
            String(STILL_FPS),
            '-pix_fmt',
            'gray',
            '-f',
            'image2',
            path.join(dir, 'f%06d.png'),
          ],
          { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
        ),
      );
      if (code !== 0) return undefined;
      const names = (yield* fs.readDirectory(dir)).filter((n) => n.endsWith('.png')).toSorted();
      const frames: Array<GrayImage> = [];
      for (const name of names) {
        const image = grayPng(yield* fs.readFile(path.join(dir, name)), inflate);
        if (image === undefined) return undefined;
        frames.push(image);
      }
      return frames.length === 0 ? undefined : stillStretches(frames, 1000 / STILL_FPS);
    }),
  ).pipe(
    Effect.timeout(STILL_TIMEOUT),
    Effect.orElseSucceed(() => undefined),
  );
