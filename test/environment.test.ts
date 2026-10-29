import { describe, expect, it } from '@effect/vitest';
import { ConfigProvider, Effect, Layer, Stdio } from 'effect';
import { analyticsEnabled, isNonInteractive, isTruthy } from '../src/cli/environment.js';

/** Runs `effect` with exactly these environment variables and a stdin that is (not) a TTY. */
const withEnv =
  (env: Record<string, string>, stdinIsTerminal = true) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provide(
        Layer.mergeAll(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
          Stdio.layerTest({ stdinIsTerminal: Effect.succeed(stdinIsTerminal) }),
        ),
      ),
    );

describe('environment', () => {
  it.effect('is non-interactive in CI or without a TTY', () =>
    Effect.gen(function* () {
      expect(yield* isNonInteractive.pipe(withEnv({ CI: 'true' }, true))).toBe(true);
      expect(yield* isNonInteractive.pipe(withEnv({}, false))).toBe(true);
      expect(yield* isNonInteractive.pipe(withEnv({}, true))).toBe(false);
    }),
  );

  it.effect('keeps analytics off unless opted in, and DO_NOT_TRACK wins', () =>
    Effect.gen(function* () {
      expect(yield* analyticsEnabled.pipe(withEnv({}))).toBe(false);
      expect(yield* analyticsEnabled.pipe(withEnv({ SCREW_BUGS_ANALYTICS: '1' }))).toBe(true);
      expect(
        yield* analyticsEnabled.pipe(withEnv({ SCREW_BUGS_ANALYTICS: '1', DO_NOT_TRACK: '1' })),
      ).toBe(false);
    }),
  );

  it.effect(
    'reads 1, true, yes and on as on, in any case and with spaces; anything else is off',
    () =>
      Effect.gen(function* () {
        for (const value of ['1', 'true', 'TRUE', 'Yes', 'on', ' on ', 'ON\n']) {
          expect(isTruthy(value)).toBe(true);
          expect(yield* isNonInteractive.pipe(withEnv({ CI: value }))).toBe(true);
          expect(yield* analyticsEnabled.pipe(withEnv({ SCREW_BUGS_ANALYTICS: value }))).toBe(true);
          expect(
            yield* analyticsEnabled.pipe(
              withEnv({ SCREW_BUGS_ANALYTICS: '1', DO_NOT_TRACK: value }),
            ),
          ).toBe(false);
        }
        for (const value of ['', ' ', '0', 'false', 'no', 'off', 'y', 'enabled']) {
          expect(isTruthy(value)).toBe(false);
          expect(yield* isNonInteractive.pipe(withEnv({ CI: value }))).toBe(false);
          expect(yield* analyticsEnabled.pipe(withEnv({ SCREW_BUGS_ANALYTICS: value }))).toBe(
            false,
          );
          expect(
            yield* analyticsEnabled.pipe(
              withEnv({ SCREW_BUGS_ANALYTICS: '1', DO_NOT_TRACK: value }),
            ),
          ).toBe(true);
        }
        expect(isTruthy(undefined)).toBe(false);
      }),
  );
});
