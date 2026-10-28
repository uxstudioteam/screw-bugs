import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Schema } from 'effect';
import { CaseStatus, JobSpec } from '../src/schema/index.js';

describe('schema', () => {
  it('has exactly the four case statuses', () => {
    expect(CaseStatus.literals).toEqual(['passed', 'failed', 'blocked', 'not_verified']);
  });

  it.effect('decodes a minimal job spec', () =>
    Effect.gen(function* () {
      const spec = yield* Schema.decodeUnknownEffect(JobSpec)({ version: 1, url: 'https://a.dev' });
      expect(spec.url).toBe('https://a.dev');
    }),
  );

  it.effect('rejects a job spec without a URL', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Schema.decodeUnknownEffect(JobSpec)({ version: 1 }));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
