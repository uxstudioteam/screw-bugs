import * as NodeServices from '@effect/platform-node/NodeServices';
import { Deferred, Effect, Option, Path, Schema, Stdio } from 'effect';
import { ProcessId } from '../core/index.js';
import { ExitCode } from './exit-codes.js';
import { SERVE_REPORTS_COMMAND, serveDetached } from './report-links.js';
import { detachedShareLayer } from './serve-reports.js';
import { runMain } from './signals.js';

runMain(
  Effect.gen(function* () {
    const args = yield* Stdio.Stdio.use((stdio) => stdio.args);
    const path = yield* Path.Path;
    // The hidden command a CLI command starts its detached report server with (see
    // `ReportLinks`): the absolute path of the runs folder, nothing else; no app layer, only the
    // engine to share runs with (the runs folder is `<project>/.screw-bugs/runs`), loaded when a
    // share needs it (see `detachedShareLayer`). Nothing here imports `app.js`, so the server
    // never loads what only the CLI and the MCP server use.
    if (args[0] === SERVE_REPORTS_COMMAND) {
      const ServeReportsArgs = Schema.Tuple([
        Schema.Literal(SERVE_REPORTS_COMMAND),
        Schema.String.check(
          Schema.makeFilter((root: string) => path.isAbsolute(root) || 'an absolute path'),
        ),
      ]);
      const decoded = yield* Schema.decodeUnknownEffect(ServeReportsArgs)(args).pipe(Effect.option);
      if (Option.isNone(decoded)) return ExitCode.Usage;
      const runs = decoded.value[1];
      // Completed when the server cannot share any more (see `detachedShareLayer`): it then ends.
      const stop = yield* Deferred.make<void>();
      yield* serveDetached(runs, { stop: Deferred.await(stop) }).pipe(
        Effect.provide(detachedShareLayer(path.dirname(path.dirname(runs)), stop)),
        // Boundary: this process's ID, for the report servers' log, has no Effect service.
        Effect.provideService(ProcessId, process.pid),
      );
      return ExitCode.Ok;
    }
    // With no arguments, `resolve` is the working directory: the project screw-bugs runs in.
    const projectRoot = path.resolve();
    // Imported here, not at the top, so the report server above never loads it.
    const { appLayer, runCli } = yield* Effect.promise(() => import('./app.js'));
    return yield* runCli(args).pipe(Effect.provide(appLayer(projectRoot)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
