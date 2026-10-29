import { Cause, Effect, Exit, Fiber } from 'effect';
import { ExitCode } from './exit-codes.js';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/** Where signals come from and how to quit at once; `process` in production, fakes in tests. */
export interface SignalHost {
  readonly on: (signal: (typeof SIGNALS)[number], listener: () => void) => unknown;
  readonly off: (signal: (typeof SIGNALS)[number], listener: () => void) => unknown;
  readonly forceExit: (code: ExitCode) => void;
  /** Says what is happening, on stderr. */
  readonly tell: (message: string) => void;
}

export const processSignals: SignalHost = {
  on: (signal, listener) => process.on(signal, listener),
  off: (signal, listener) => process.off(signal, listener),
  forceExit: (code) => process.exit(code),
  tell: (message) => console.error(message),
};

/**
 * Runs the CLI program and resolves to the process exit code. The first SIGINT or SIGTERM
 * interrupts the program instead of killing the process, so running jobs are marked errored, the
 * browser closes and the final ledger is written; the code is then `ExitCode.Interrupted`. A
 * second signal quits at once.
 */
export const runUntilSignal = async (
  program: Effect.Effect<ExitCode, unknown>,
  host: SignalHost = processSignals,
): Promise<ExitCode> => {
  const fiber = Effect.runFork(program);
  let interrupted = false;
  const onSignal = () => {
    if (interrupted) return host.forceExit(ExitCode.Interrupted);
    interrupted = true;
    host.tell('screw-bugs: Stopping. Press Ctrl+C again to quit at once.');
    Effect.runFork(Fiber.interrupt(fiber));
  };
  for (const signal of SIGNALS) host.on(signal, onSignal);
  const exit = await Effect.runPromise(Fiber.await(fiber)).finally(() => {
    for (const signal of SIGNALS) host.off(signal, onSignal);
  });
  // A signal decides the code, however the program ended while it was being stopped.
  if (interrupted) return ExitCode.Interrupted;
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasInterruptsOnly(exit.cause)) return ExitCode.Interrupted;
  host.tell(`screw-bugs hit an internal error. Please report it.\n${Cause.pretty(exit.cause)}`);
  return ExitCode.Internal;
};
