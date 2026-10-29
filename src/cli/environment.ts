import { Config, Effect, Stdio } from 'effect';

/** How an on/off environment variable reads as on: `1`, `true`, `yes` or `on`, in any case. */
export const isTruthy = (value: string | undefined): boolean =>
  value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());

/** An on/off environment variable, read through `Config`; unset is off. */
const flag = (name: string): Effect.Effect<boolean> =>
  Config.String(name).pipe(
    Config.map(isTruthy),
    Config.withDefault(false),
    // A plain string with a default cannot fail to read.
    Effect.orDie,
  );

/**
 * Non-interactive when running in CI or when there is no terminal to ask in. In that mode
 * screw-bugs never waits for input: anything it would ask for becomes a clear error.
 */
export const isNonInteractive = Effect.gen(function* () {
  const ci = yield* flag('CI');
  const stdinIsTerminal = yield* Stdio.Stdio.use((stdio) => stdio.stdinIsTerminal);
  return ci || !stdinIsTerminal;
});

/**
 * Anonymous usage analytics are off unless `SCREW_BUGS_ANALYTICS=1`. `DO_NOT_TRACK=1` always
 * wins. Nothing is collected yet; this is the switch future collection must respect.
 */
export const analyticsEnabled = Effect.all([
  flag('SCREW_BUGS_ANALYTICS'),
  flag('DO_NOT_TRACK'),
]).pipe(Effect.map(([optedIn, doNotTrack]) => optedIn && !doNotTrack));
