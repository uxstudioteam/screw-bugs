import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { installBrowserCommand } from '../src/browser-playwright/index.js';
import {
  checkBrowser,
  checkDisk,
  checkNode,
  MIN_FREE_BYTES,
  runDoctor,
} from '../src/cli/doctor.js';
import { isAtLeast } from '../src/cli/node-version.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { BrowserFound, BrowserMissing } from './fakes.js';

const platform = PackageInfo.layer.pipe(Layer.provideMerge(NodeServices.layer));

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
      const report = yield* runDoctor(process.cwd());
      expect(report.checks.map((c) => c.id)).toEqual(['node', 'browser', 'disk']);
      expect(report.ok).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(BrowserFound, platform))),
  );

  it.effect('is not ok without a browser', () =>
    Effect.gen(function* () {
      const report = yield* runDoctor(process.cwd());
      expect(report.ok).toBe(false);
      expect(report.checks.find((c) => c.id === 'browser')?.fix?.command).toMatch(
        /^npx -y playwright-core@\d+\.\d+\.\d+ install chromium$/,
      );
    }).pipe(Effect.provide(Layer.mergeAll(BrowserMissing, platform))),
  );
});
