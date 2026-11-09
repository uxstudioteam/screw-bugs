// Boundary: Effect's FileSystem has no statfs, so free disk space is read with node:fs.
import { statfs } from 'node:fs/promises';
import { Effect, type FileSystem, Option, type Path } from 'effect';
import {
  type FfmpegLookup,
  findFfmpeg,
  installBrowserCommand,
  installFfmpegCommand,
} from '../browser-playwright/index.js';
import { Browser, type BrowserInfo, type BrowserKind } from '../core/index.js';
import type { DoctorCheck, DoctorReport } from '../schema/index.js';
import { type BuildInfo, describeBuild, RunningBuild } from './build-info.js';
import { isAtLeast, minimumNode } from './node-version.js';
import { PackageInfo } from './package-info.js';

/** Room for a few runs' screenshots, traces and videos. */
export const MIN_FREE_BYTES = 1024 ** 3;

const browserNames: Record<BrowserKind, string> = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  'playwright-chromium': "Playwright's Chromium",
};

/**
 * Always passes: which screw-bugs this process runs, with the commit and time of its build when
 * `dist/build-info.json` was stamped (`pnpm build`), so a report or bug says exactly what ran.
 */
export const checkRunning = (name: string, version: string, build?: BuildInfo): DoctorCheck => {
  const about = describeBuild(build);
  return {
    id: 'version',
    ok: true,
    detail: `${name} ${version}${about === undefined ? '' : ` (${about})`}`,
  };
};

export const checkNode = (current: string, range: string): DoctorCheck => {
  const minimum = minimumNode(range);
  return isAtLeast(current, minimum)
    ? { id: 'node', ok: true, detail: `Node ${current}` }
    : {
        id: 'node',
        ok: false,
        detail: `Node ${current} is too old; screw-bugs needs ${minimum} or newer.`,
        fix: {
          action: `Install Node ${minimum} or newer (the LTS release is fine) from https://nodejs.org.`,
          command: 'nvm install --lts',
          why: 'screw-bugs uses features of recent Node, such as the built-in SQLite module.',
        },
      };
};

/** `installCommand` is what downloads a browser when none is found. */
export const checkBrowser = (found: BrowserInfo | undefined, installCommand: string): DoctorCheck =>
  found
    ? { id: 'browser', ok: true, detail: `${browserNames[found.kind]} ${found.version}` }
    : {
        id: 'browser',
        ok: false,
        detail: "No browser found: tried Google Chrome, Microsoft Edge and Playwright's Chromium.",
        fix: {
          action: "Install Google Chrome, or download Playwright's Chromium with the command.",
          command: installCommand,
          why: 'screw-bugs tests your app in a real browser.',
        },
      };

/** A warning, not a failure: without ffmpeg runs still work, only without a video. */
export const checkVideo = (lookup: FfmpegLookup, installCommand: string): DoctorCheck =>
  lookup.found
    ? { id: 'video', ok: true, detail: 'Video recording available' }
    : {
        id: 'video',
        ok: false,
        severity: 'warning',
        detail:
          lookup.path === undefined
            ? "Playwright's ffmpeg could not be looked up, so runs may have no video."
            : `Playwright's ffmpeg is missing (looked for ${lookup.path}), so runs will have no video.`,
        fix: {
          action: "Download Playwright's ffmpeg with the command.",
          command: installCommand,
          why: 'screw-bugs records each browser session as a video with it; runs still work without one.',
        },
      };

export const checkDisk = (path: string, freeBytes: number | undefined): DoctorCheck => {
  if (freeBytes === undefined) {
    return {
      id: 'disk',
      ok: false,
      detail: `Could not read free disk space for ${path}.`,
      fix: {
        action: `Check that ${path} exists and is readable.`,
        why: 'Runs save screenshots and recordings in the project folder.',
      },
    };
  }
  return freeBytes >= MIN_FREE_BYTES
    ? { id: 'disk', ok: true, detail: `${formatGb(freeBytes)} free` }
    : {
        id: 'disk',
        ok: false,
        detail: `Only ${formatGb(freeBytes)} free where ${path} is stored.`,
        fix: {
          action: `Free at least ${formatGb(MIN_FREE_BYTES)} on that disk.`,
          why: 'Runs save screenshots and recordings in the project folder.',
        },
      };
};

const formatGb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** The statfs boundary: the only Node file system call left (see the import). */
const freeBytes = (path: string) =>
  Effect.tryPromise(() => statfs(path)).pipe(
    Effect.map((stats) => stats.bavail * stats.bsize),
    Effect.orElseSucceed(() => undefined),
  );

/** A check passes when it is ok; a warning never makes the report fail. */
const passes = (check: DoctorCheck) => check.ok || check.severity === 'warning';

/**
 * Checks the machine without changing it: nothing is installed or downloaded. `lookupFfmpeg` is
 * replaceable so tests need not depend on this machine's Playwright cache. `update` is the check
 * for a newer or stale screw-bugs (see `UpdateCheck`), last when given; a warning at most.
 */
export const runDoctor = (
  projectRoot: string,
  lookupFfmpeg: Effect.Effect<FfmpegLookup, never, FileSystem.FileSystem> = findFfmpeg,
  update?: Effect.Effect<DoctorCheck>,
): Effect.Effect<DoctorReport, never, Browser | PackageInfo | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const browser = yield* Browser;
    const { name, version, engines } = yield* PackageInfo;
    // What this process loaded when it started (an MCP server may run an older build than is on
    // disk now); without the service, the version alone.
    const running = yield* Effect.serviceOption(RunningBuild);
    const [found, ffmpeg, free, updateCheck] = yield* Effect.all(
      [
        browser.detect.pipe(Effect.orElseSucceed(() => undefined)),
        lookupFfmpeg,
        freeBytes(projectRoot),
        update ?? Effect.succeed(undefined),
      ],
      { concurrency: 'unbounded' },
    );
    const installCommand = found ? '' : yield* installBrowserCommand;
    const ffmpegCommand = ffmpeg.found ? '' : yield* installFfmpegCommand;
    const checks = [
      checkRunning(
        name,
        Option.match(running, { onNone: () => version, onSome: (found) => found.version }),
        Option.getOrUndefined(running)?.build,
      ),
      // Boundary: the version of the Node running us; there is no Effect service for it.
      checkNode(process.versions.node, engines.node),
      checkBrowser(found, installCommand),
      checkVideo(ffmpeg, ffmpegCommand),
      checkDisk(projectRoot, free),
      ...(updateCheck ? [updateCheck] : []),
    ];
    return { ok: checks.every(passes), checks };
  });
