import { NodeServices } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { appLayer, runCli } from './app.js';
import { runUntilSignal } from './signals.js';

const program = runCli(process.argv.slice(2)).pipe(
  Effect.provide(appLayer(process.cwd()).pipe(Layer.provideMerge(NodeServices.layer))),
);

process.exitCode = await runUntilSignal(program);
