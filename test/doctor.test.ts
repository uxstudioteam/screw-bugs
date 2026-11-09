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
  checkVideo,
  MIN_FREE_BYTES,
  runDoctor,
} from '../src/cli/doctor.js';
import { isAtLeast } from '../src/cli/node-version.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { BrowserFound, BrowserMissing } from './fakes.js';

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

  it('flags low disk space', () => {
    expect(checkDisk('/p', MIN_FREE_BYTES).ok).toBe(true);
    expect(checkDisk('/p', MIN_FREE_BYTES - 1).ok).toBe(false);
    expect(checkDisk('/p', undefined).ok).toBe(false);
  });

  it.effect('is ok when every check passes', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd(), ffmpegFound);
      expect(report.checks.map((c) => c.id)).toEqual(['node', 'browser', 'video', 'disk']);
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
