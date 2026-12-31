import * as NodeServices from '@effect/platform-node/NodeServices';
import { Deferred, Effect, Layer, Option, Path, Schema, Stdio } from 'effect';
import { ExitCode } from './exit-codes.js';
import { ProcessIdLive } from './process-id.js';
import { ACTIVATE_COMMAND } from './hidden-commands.js';
import { SERVE_REPORTS_COMMAND, serveDetached } from './report-links.js';
import { detachedShareLayer } from './serve-reports.js';
import { SERVE_LINKS_COMMAND, serveLinks } from './link-service.js';
import { PackageInfo } from './package-info.js';
import { runMain } from './signals.js';
import { TailnetCertificatesLive } from './tailnet.js';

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
      );
      return ExitCode.Ok;
    }
    // The link service (see `link-service.ts`): the absolute path of the user's screw-bugs folder,
    // nothing else. As above, nothing here imports `app.js`.
    if (args[0] === SERVE_LINKS_COMMAND) {
      const home = args.length === 2 && path.isAbsolute(args[1]!) ? args[1]! : undefined;
      if (home === undefined) return ExitCode.Usage;
      const { version } = yield* PackageInfo.pipe(Effect.provide(PackageInfo.layer));
      const stop = yield* Deferred.make<void>();
      yield* serveLinks(home, {
        version,
        shareOf: (projectRoot) => detachedShareLayer(projectRoot, stop),
        stop: Deferred.await(stop),
      }).pipe(Effect.provide(TailnetCertificatesLive));
      return ExitCode.Ok;
    }
    // With no arguments, `resolve` is the working directory: the project screw-bugs runs in.
    const projectRoot = path.resolve();
    // Imported here, not at the top, so the report server above never loads it.
    const { appLayer, runActivate, runCli } = yield* Effect.promise(() => import('./app.js'));
    // What `install` and `update` run the version they downloaded with (see `user-install.ts`).
    if (args[0] === ACTIVATE_COMMAND)
      return yield* runActivate(args.slice(1)).pipe(Effect.provide(appLayer(projectRoot)));
    return yield* runCli(args).pipe(Effect.provide(appLayer(projectRoot)));
    // The process ID is for the report servers' log.
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ProcessIdLive))),
);
