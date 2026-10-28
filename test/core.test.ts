import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { Engine } from '../src/core/index.js';
import { StorageLocal } from '../src/store-local/index.js';
import { AccountBookEmpty, BrowserFound, NotifierSilent } from './fakes.js';

const TestEngine = Engine.layer.pipe(
  Layer.provide(
    Layer.mergeAll(BrowserFound, StorageLocal('/tmp/p'), AccountBookEmpty, NotifierSilent),
  ),
);

describe('Engine', () => {
  it.effect('reports starting a run as not implemented', () =>
    Effect.gen(function* () {
      const engine = yield* Engine;
      const error = yield* Effect.flip(engine.startRun({ version: 1, url: 'https://a.dev' }));
      expect(error._tag).toBe('NotImplemented');
    }).pipe(Effect.provide(TestEngine)),
  );
});
