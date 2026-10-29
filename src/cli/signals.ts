import { NodeRuntime } from '@effect/platform-node';
import { Cause, Effect, Exit } from 'effect';
import { ExitCode } from './exit-codes.js';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
type Signal = (typeof SIGNALS)[number];

/**
 * The process, as far as `runMain` below uses it beyond `NodeRuntime.runMain`: `process` in
 * production, fakes in tests.
 */
export interface ProcessHost {
  readonly on: (signal: Signal, listener: () => void) => unknown;
  readonly off: (signal: Signal, listener: () => void) => unknown;
  /** Quits at once, without waiting for cleanup. */
  readonly forceExit: (code: ExitCode) => void;
  /** The code the process ends with when it ends on its own, once its output is written. */
  readonly setExitCode: (code: ExitCode) => void;
  /** Says what is happening, on stderr. */
  readonly tell: (message: string) => void;
}

/** Boundary: the real process, for the two things `NodeRuntime.runMain` does not do (below). */
export const processHost: ProcessHost = {
  on: (signal, listener) => process.on(signal, listener),
  off: (signal, listener) => process.off(signal, listener),
  forceExit: (code) => process.exit(code),
  setExitCode: (code) => {
    process.exitCode = code;
  },
  tell: (message) => console.error(message),
};

/** Anything but an interrupt is a bug: report it and exit with `ExitCode.Internal`. */
const reportInternalErrors = <R>(program: Effect.Effect<ExitCode, unknown, R>, host: ProcessHost) =>
  program.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.failCause(cause)
        : Effect.sync(() => {
            host.tell(
              `screw-bugs hit an internal error. Please report it.\n${Cause.pretty(cause)}`,
            );
            return ExitCode.Internal;
          }),
    ),
  );

/**
 * Runs the CLI as the process's main program, with `NodeRuntime.runMain`. The first SIGINT or
 * SIGTERM interrupts the program (that is `runMain`'s own handling) instead of killing the
 * process, so running jobs are marked errored, the browser closes and the final ledger is
 * written; the code is then `ExitCode.Interrupted`.
 *
 * Two things `runMain` does not do are added here. Its signal listener only interrupts again on a
 * second signal, so quitting at once needs a listener of our own, which also says what is going
 * on. And it exits with `process.exit` as soon as the program ends with a non-zero code, which can
 * cut off output still on its way to a pipe; a program that ended on its own instead sets the
 * code and lets Node exit when its output is written, as before.
 *
 * `run` is `NodeRuntime.runMain` except in tests.
 */
export const runMain = (
  program: Effect.Effect<ExitCode, unknown>,
  host: ProcessHost = processHost,
  run: typeof NodeRuntime.runMain = NodeRuntime.runMain,
): void => {
  // Plain state shared by a signal listener and the teardown, both called by Node, not Effect.
  let signals = 0;
  const onSignal = () => {
    signals += 1;
    if (signals === 1) host.tell('screw-bugs: Stopping. Press Ctrl+C again to quit at once.');
    else host.forceExit(ExitCode.Interrupted);
  };
  // Released last, after the program's own cleanup, so a second signal can cut that short.
  const quitOnSecondSignal = Effect.acquireRelease(
    Effect.sync(() => SIGNALS.forEach((signal) => host.on(signal, onSignal))),
    () => Effect.sync(() => SIGNALS.forEach((signal) => host.off(signal, onSignal))),
  );
  run(Effect.scoped(Effect.andThen(quitOnSecondSignal, reportInternalErrors(program, host))), {
    // Internal errors are reported above, in our own words.
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      // A signal decides the code, however the program ended while it was being stopped.
      if (signals > 0 || Exit.isFailure(exit)) return onExit(ExitCode.Interrupted);
      host.setExitCode(exit.value as ExitCode);
    },
  });
};
