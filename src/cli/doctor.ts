import { statfs } from 'node:fs/promises';
import { Effect } from 'effect';
import { installBrowserCommand } from '../browser-playwright/index.js';
import { Browser, type BrowserInfo, type BrowserKind } from '../core/index.js';
import type { DoctorCheck, DoctorReport } from '../schema/index.js';
import { isAtLeast, minimumNode } from './node-version.js';
import { packageInfo } from './package-info.js';

/** Room for a few runs' screenshots, traces and videos. */
export const MIN_FREE_BYTES = 1024 ** 3;

const browserNames: Record<BrowserKind, string> = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  'playwright-chromium': "Playwright's Chromium",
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

export const checkBrowser = (found: BrowserInfo | undefined): DoctorCheck =>
  found
    ? { id: 'browser', ok: true, detail: `${browserNames[found.kind]} ${found.version}` }
    : {
        id: 'browser',
        ok: false,
        detail: "No browser found: tried Google Chrome, Microsoft Edge and Playwright's Chromium.",
        fix: {
          action: "Install Google Chrome, or download Playwright's Chromium with the command.",
          command: installBrowserCommand(),
          why: 'screw-bugs tests your app in a real browser.',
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

const freeBytes = (path: string) =>
  Effect.tryPromise(() => statfs(path)).pipe(
    Effect.map((stats) => stats.bavail * stats.bsize),
    Effect.orElseSucceed(() => undefined),
  );

/** Checks the machine without changing it: nothing is installed or downloaded. */
export const runDoctor = (projectRoot: string): Effect.Effect<DoctorReport, never, Browser> =>
  Effect.gen(function* () {
    const browser = yield* Browser;
    const [found, free] = yield* Effect.all(
      [browser.detect.pipe(Effect.orElseSucceed(() => undefined)), freeBytes(projectRoot)],
      { concurrency: 'unbounded' },
    );
    const checks = [
      checkNode(process.versions.node, packageInfo.engines.node),
      checkBrowser(found),
      checkDisk(projectRoot, free),
    ];
    return { ok: checks.every((check) => check.ok), checks };
  });
