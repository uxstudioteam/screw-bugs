import { Config, Effect, Stdio } from 'effect';

/** How an on/off environment variable reads as on: `1`, `true`, `yes` or `on`, in any case. */
export const isTruthy = (value: string | undefined): boolean =>
  value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());

/** How an on/off environment variable reads as off: `0`, `false`, `no` or `off`, in any case. */
export const isFalsy = (value: string | undefined): boolean =>
  value !== undefined && ['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());

/** An on/off environment variable, read through `Config`; unset is `unset` (off by default). */
const flag = (name: string, unset = false): Effect.Effect<boolean> =>
  Config.String(name).pipe(
    Config.map((value) => (unset ? !isFalsy(value) : isTruthy(value))),
    Config.withDefault(unset),
    // A plain string with a default cannot fail to read.
    Effect.orDie,
  );

/** Running in CI: `CI=1` (or `true`, `yes`, `on`). */
export const isCi: Effect.Effect<boolean> = flag('CI');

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

/**
 * The daily check for a newer screw-bugs is on unless `SCREW_BUGS_UPDATE_CHECK=0` (or `false`,
 * `no`, `off`), and always off in CI.
 */
export const updateCheckEnabled = Effect.all([
  flag('CI'),
  flag('SCREW_BUGS_UPDATE_CHECK', true),
]).pipe(Effect.map(([ci, enabled]) => enabled && !ci));
