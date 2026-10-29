import { NodeServices } from '@effect/platform-node';
import { Effect, Path, Stdio } from 'effect';
import { appLayer, runCli } from './app.js';
import { runMain } from './signals.js';

runMain(
  Effect.gen(function* () {
    const args = yield* Stdio.Stdio.use((stdio) => stdio.args);
    // With no arguments, `resolve` is the working directory: the project screw-bugs runs in.
    const projectRoot = yield* Path.Path.useSync((path) => path.resolve());
    return yield* runCli(args).pipe(Effect.provide(appLayer(projectRoot)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
