import { NodeServices } from '@effect/platform-node';
import { Effect, Path, Stdio } from 'effect';
import { appLayer, runCli } from './app.js';
import { ExitCode } from './exit-codes.js';
import { SERVE_REPORTS_COMMAND, serveDetached } from './report-links.js';
import { runMain } from './signals.js';

runMain(
  Effect.gen(function* () {
    const args = yield* Stdio.Stdio.use((stdio) => stdio.args);
    const path = yield* Path.Path;
    // The hidden command a CLI command starts its detached report server with (see
    // `ReportLinks`): the absolute path of the runs folder, nothing else; no app layer.
    if (args[0] === SERVE_REPORTS_COMMAND) {
      const root = args[1];
      if (args.length !== 2 || root === undefined || !path.isAbsolute(root)) return ExitCode.Usage;
      yield* serveDetached(root);
      return ExitCode.Ok;
    }
    // With no arguments, `resolve` is the working directory: the project screw-bugs runs in.
    const projectRoot = path.resolve();
    return yield* runCli(args).pipe(Effect.provide(appLayer(projectRoot)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
