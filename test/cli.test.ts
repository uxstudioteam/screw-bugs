import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { runCli } from '../src/cli/app.js';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Operations } from '../src/cli/operations.js';
import { Engine } from '../src/core/index.js';
import { AccountBookLocal, StorageLocal } from '../src/store-local/index.js';
import { BrowserFound, NotifierSilent } from './fakes.js';

const testApp = (root: string) =>
  Layer.mergeAll(
    Operations.layer(root).pipe(
      Layer.provide(Engine.layer),
      Layer.provide(
        Layer.mergeAll(BrowserFound, StorageLocal(root), AccountBookLocal(root), NotifierSilent),
      ),
    ),
    NodeServices.layer,
  );

const exitCodeOf = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'screw-bugs-')));
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      return yield* runCli(args).pipe(Effect.provide(testApp(root)));
    } finally {
      process.env = saved;
    }
  });

describe('cli', () => {
  it.effect('doctor exits 0 when ready', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['doctor', '--json'])).toBe(ExitCode.Ok);
    }),
  );

  it.effect('stubs exit with the not-implemented code', () =>
    Effect.gen(function* () {
      for (const command of ['init', 'accounts', 'report', 'share', 'runs']) {
        expect(yield* exitCodeOf([command, '--json'])).toBe(ExitCode.NotImplemented);
      }
    }),
  );

  it.effect('run in CI without screw-bugs.json is a config error', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['run', '--url', 'https://a.dev'], { CI: 'true' })).toBe(
        ExitCode.Config,
      );
    }),
  );

  it.effect('unknown commands are usage errors', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['bogus'])).toBe(ExitCode.Usage);
    }),
  );
});
