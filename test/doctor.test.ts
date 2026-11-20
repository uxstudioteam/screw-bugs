import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import {
  type FfmpegLookup,
  findFfmpeg,
  installBrowserCommand,
} from '../src/browser-playwright/index.js';
import {
  checkBrowser,
  checkDisk,
  checkNode,
  checkRecorded,
  checkRunning,
  checkVideo,
  MIN_FREE_BYTES,
  runDoctor,
} from '../src/cli/doctor.js';
import { RunningBuild } from '../src/cli/build-info.js';
import { isAtLeast } from '../src/cli/node-version.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { BrowserFound, BrowserMissing, browserWith } from './fakes.js';

const platform = PackageInfo.layer.pipe(Layer.provideMerge(NodeServices.layer));

/** Lookups that stand in for this machine's Playwright cache. */
const ffmpegFound = Effect.succeed<FfmpegLookup>({ found: true, path: '/cache/ffmpeg-1/ffmpeg' });
const ffmpegMissing = Effect.succeed<FfmpegLookup>({
  found: false,
  path: '/cache/ffmpeg-1/ffmpeg',
});
const ffmpegCommand = /^npx -y playwright-core@\d+\.\d+\.\d+ install ffmpeg$/;

describe('doctor', () => {
  it('compares Node versions numerically', () => {
    expect(isAtLeast('22.13.0', '22.13.0')).toBe(true);
    expect(isAtLeast('22.9.0', '22.13.0')).toBe(false);
    expect(isAtLeast('24.0.0', '22.13.0')).toBe(true);
  });

  it('explains an old Node with a fix', () => {
    const check = checkNode('20.10.0', '>=22.13.0');
    expect(check.ok).toBe(false);
    expect(check.fix?.why).toBeTruthy();
  });

  it.effect('suggests a pinned browser download without running it', () =>
    Effect.gen(function* () {
      const check = checkBrowser(undefined, yield* installBrowserCommand);
      expect(check.ok).toBe(false);
      expect(check.fix?.command).toMatch(/^npx -y playwright-core@\d+\.\d+\.\d+ install chromium$/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it('names the version running, with its build when it was stamped', () => {
    expect(checkRunning('screw-bugs', '0.1.0')).toEqual({
      id: 'version',
      ok: true,
      detail: 'screw-bugs 0.1.0',
    });
    const build = {
      id: 'x',
      builtAt: '2026-11-08T14:02:33.123Z',
      commit: 'fa82ee8d5c0b0e6c6b6a8a1e2f3d4c5b6a7e8f90',
    };
    expect(checkRunning('screw-bugs', '0.1.1-next.57.gfa82ee8', build).detail).toBe(
      'screw-bugs 0.1.1-next.57.gfa82ee8 (commit fa82ee8, built 2026-11-08T14:02Z)',
    );
    const { commit: _commit, ...outsideGit } = build;
    expect(checkRunning('screw-bugs', '0.1.0', outsideGit).detail).toBe(
      'screw-bugs 0.1.0 (built 2026-11-08T14:02Z)',
    );
  });

  it.effect('shows the build this process loaded', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegFound);
      expect(report.checks[0]).toEqual({
        id: 'version',
        ok: true,
        detail: 'screw-bugs 0.3.2 (commit 0123456, built 2026-11-08T14:02Z)',
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          BrowserFound,
          platform,
          Layer.succeed(RunningBuild, {
            version: '0.3.2',
            build: {
              id: 'b',
              builtAt: '2026-11-08T14:02:00.000Z',
              commit: '0123456789012345678901234567890123456789',
            },
          }),
        ),
      ),
    ),
  );

  it('flags low disk space', () => {
    expect(checkDisk('/p', MIN_FREE_BYTES).ok).toBe(true);
    expect(checkDisk('/p', MIN_FREE_BYTES - 1).ok).toBe(false);
    expect(checkDisk('/p', undefined).ok).toBe(false);
  });

  it.effect('is ok when every check passes', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegFound);
      expect(report.checks.map((c) => c.id)).toEqual([
        'version',
        'node',
        'browser',
        'video',
        'recording',
        'disk',
      ]);
      expect(report.checks.every((c) => c.ok)).toBe(true);
      expect(report.checks.find((c) => c.id === 'video')).toEqual({
        id: 'video',
        ok: true,
        detail: 'Video recording available',
      });
      expect(report.ok).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(BrowserFound, platform))),
  );

  it.effect('is not ok without a browser', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegFound);
      expect(report.ok).toBe(false);
      expect(report.checks.find((c) => c.id === 'browser')?.fix?.command).toMatch(
        /^npx -y playwright-core@\d+\.\d+\.\d+ install chromium$/,
      );
    }).pipe(Effect.provide(Layer.mergeAll(BrowserMissing, platform))),
  );

  it.effect('fails without ffmpeg, with the download command', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegMissing);
      const video = report.checks.find((c) => c.id === 'video');
      expect(video?.ok).toBe(false);
      // A failure, not a warning: runs need their video, and none starts without it.
      expect(video?.severity).toBeUndefined();
      expect(video?.detail).toBe(
        "Playwright's ffmpeg is missing (looked for /cache/ffmpeg-1/ffmpeg), so screw-bugs cannot record runs and will not start one.",
      );
      expect(video?.fix?.command).toMatch(ffmpegCommand);
      expect(video?.fix?.why).not.toMatch(/still work/);
      expect(report.ok).toBe(false);
    }).pipe(Effect.provide(Layer.mergeAll(BrowserFound, platform))),
  );

  it.effect('tries a recording only with a browser and ffmpeg there', () =>
    Effect.gen(function* () {
      const tried: Array<string> = [];
      const browser = browserWith({}, [], {
        checkRecording: Effect.sync(() => {
          tried.push('recording');
          return { ok: true, detail: 'Recorded' } as const;
        }),
      });
      const withFfmpeg = yield* runDoctor(process.cwd(), ffmpegFound).pipe(Effect.provide(browser));
      expect(withFfmpeg.checks.find((c) => c.id === 'recording')).toEqual({
        id: 'recording',
        ok: true,
        detail: 'Recorded',
      });
      const without = yield* runDoctor(process.cwd(), ffmpegMissing).pipe(Effect.provide(browser));
      expect(without.checks.map((c) => c.id)).not.toContain('recording');
      expect(tried).toEqual(['recording']);
      const noBrowser = yield* runDoctor(process.cwd(), ffmpegFound).pipe(
        Effect.provide(BrowserMissing),
      );
      expect(noBrowser.checks.map((c) => c.id)).not.toContain('recording');
    }).pipe(Effect.provide(platform)),
  );

  it.effect('fails a recording whose frames were all the wrong size, and says the sizes', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegFound).pipe(
        Effect.provide(
          browserWith({}, [], {
            checkRecording: Effect.succeed({
              ok: false,
              reason: 'frames_rejected',
              problem:
                'the browser sent 1280×713 frames, but the video needs 1280×800 (38 frames left out), so ffmpeg got none.',
            } as const),
          }),
        ),
      );
      const recording = report.checks.find((c) => c.id === 'recording');
      expect(recording?.ok).toBe(false);
      expect(recording?.severity).toBeUndefined();
      expect(recording?.detail).toBe(
        'A test recording got no frame of the right size: the browser sent 1280×713 frames, but the video needs 1280×800 (38 frames left out), so ffmpeg got none.',
      );
      expect(recording?.fix?.command).toBeUndefined();
      expect(report.ok).toBe(false);
    }).pipe(Effect.provide(platform)),
  );

  it('tells an encoder failure from a missing ffmpeg and a video that could not be saved', () => {
    const encoder = checkRecorded(
      { ok: false, reason: 'encoder', problem: 'ffmpeg ended with code 1.' },
      'npx install ffmpeg',
    );
    expect(encoder.detail).toBe(
      "Playwright's ffmpeg could not encode a test recording: ffmpeg ended with code 1.",
    );
    expect(encoder.fix?.command).toBe('npx install ffmpeg');
    const output = checkRecorded(
      { ok: false, reason: 'output', problem: 'The test video was not saved, or is empty.' },
      'npx install ffmpeg',
    );
    expect(output.detail).toBe(
      'A test recording could not be saved or read back: the test video was not saved, or is empty.',
    );
    expect(output.fix?.command).toBeUndefined();
    for (const reason of ['no_frames', 'browser'] as const)
      expect(checkRecorded({ ok: false, reason, problem: 'x' }, 'npx install ffmpeg').ok).toBe(
        false,
      );
  });

  it('fails when ffmpeg could not be looked up at all', () => {
    const check = checkVideo({ found: false, path: undefined }, 'npx install ffmpeg');
    expect(check.ok).toBe(false);
    expect(check.severity).toBeUndefined();
    expect(check.detail).toMatch(/could not be looked up/);
  });

  it.effect('a missing ffmpeg does not hide a missing browser', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegMissing);
      expect(report.ok).toBe(false);
    }).pipe(Effect.provide(Layer.mergeAll(BrowserMissing, platform))),
  );

  it.effect('finds ffmpeg where Playwright looks, without downloading it', () =>
    Effect.gen(function* () {
      const lookup = yield* findFfmpeg;
      // Whether it is there depends on this machine; where Playwright looks does not.
      expect(lookup.path).toMatch(/ffmpeg-\d+[\\/]ffmpeg/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
