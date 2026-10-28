import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { ensureDataDir } from '../src/store-local/index.js';

describe('store-local', () => {
  it.effect('creates a data directory that ignores itself', () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), 'screw-bugs-')));
      const dir = yield* ensureDataDir(root);
      expect(dir).toBe(join(root, '.screw-bugs'));
      expect(yield* Effect.promise(() => readFile(join(dir, '.gitignore'), 'utf8'))).toBe('*\n');
    }),
  );
});
