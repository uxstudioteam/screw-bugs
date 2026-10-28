import { NodeServices } from '@effect/platform-node';
import { Cause, Effect, Exit, Layer } from 'effect';
import { appLayer, runCli } from './app.js';
import { ExitCode } from './exit-codes.js';

const program = runCli(process.argv.slice(2)).pipe(
  Effect.provide(Layer.mergeAll(appLayer(process.cwd()), NodeServices.layer)),
);

const exit = await Effect.runPromiseExit(program);
if (Exit.isSuccess(exit)) {
  process.exitCode = exit.value;
} else {
  console.error(`screw-bugs hit an internal error. Please report it.\n${Cause.pretty(exit.cause)}`);
  process.exitCode = ExitCode.Internal;
}
