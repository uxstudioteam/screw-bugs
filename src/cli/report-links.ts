import { Clock, Context, Duration, Effect, FileSystem, Layer, Option, Path, Ref } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { runsDir } from '../store-local/index.js';
import { isCi } from './environment.js';
import {
  fileUrl,
  folderOf,
  listen,
  reportHost,
  serveEnabled,
  servesSameRoot,
  stablePortOf,
  urlHost,
} from './report-server.js';

/**
 * Report URLs for CLI commands (`run`, `status`, `report`, `findings`, `walkthrough`), which end
 * long before anyone opens the page. The project's report server on its stable port (see
 * `STABLE_PORTS`) is used when one that proves it serves the folder (an MCP server's, or one an
 * earlier command started) is there; otherwise the command starts one in a detached process of its
 * own (`SERVE_REPORTS_COMMAND`), which serves only on that port, with the same code, identity check
 * and secret as the MCP server's, and stops after `IDLE_TIMEOUT` without a request. An MCP server
 * of the project finds it there, reuses it and takes the port over once it stops (see
 * `ReportServer`). The command waits for it at most `LINK_WAIT`, then gives the path instead.
 * None in CI, with `SCREW_BUGS_SERVE=0` or on Windows (no secret, so no server can be reused).
 */

/** The hidden command a detached report server runs as: `screw-bugs __serve-reports <runs folder>`. */
export const SERVE_REPORTS_COMMAND = '__serve-reports';

/** How long a detached report server runs without a request before it stops. */
export const IDLE_TIMEOUT = Duration.minutes(30);

/** The longest a CLI command waits to give report URLs, for the server's check and its start. */
export const LINK_WAIT = Duration.seconds(2);

/** How often a command checks whether the server it started answers yet. */
export const LINK_POLL = Duration.millis(100);

/**
 * A clock of the last request: `touch` on every request, and `idle` ends once `timeout` has passed
 * since the last one (or since it was made, when none came).
 */
export const makeIdleTimer = (timeout: Duration.Duration) =>
  Effect.gen(function* () {
    const last = yield* Ref.make(yield* Clock.currentTimeMillis);
    const touch = Clock.currentTimeMillis.pipe(Effect.flatMap((now) => Ref.set(last, now)));
    const idle = Effect.gen(function* () {
      while (true) {
        const left =
          (yield* Ref.get(last)) + Duration.toMillis(timeout) - (yield* Clock.currentTimeMillis);
        if (left <= 0) return;
        yield* Effect.sleep(Duration.millis(left));
      }
    });
    return { touch, idle };
  });

/**
 * The detached report server: serves the runs folder `root` on its stable port until
 * `IDLE_TIMEOUT` passes without a request (or the process is stopped). Ends at once when the folder
 * has no secret (Windows, see `noProofs`; nothing could reuse it) or the port is taken (the server
 * there is this folder's, started at the same time, or something else's: the command that started
 * this one then gives paths). `preferredPort` is for tests.
 */
export const serveDetached = (
  root: string,
  options: { readonly preferredPort?: number; readonly windows?: boolean } = {},
) =>
  Effect.gen(function* () {
    const folder = yield* folderOf(root, options);
    if (Option.isNone(folder.secret)) return false;
    const timer = yield* makeIdleTimer(IDLE_TIMEOUT);
    const port = options.preferredPort ?? stablePortOf(folder.rootId);
    const bound = yield* listen(root, port, folder.secret.value, { onRequest: timer.touch }).pipe(
      Effect.option,
    );
    if (Option.isNone(bound)) return false;
    yield* timer.idle;
    return true;
  }).pipe(
    Effect.scoped,
    Effect.catch(() => Effect.succeed(false)),
  );

/** Starts a detached report server for a runs folder; the process ID. */
export class ReportServerLauncher extends Context.Service<
  ReportServerLauncher,
  { readonly launch: (root: string) => Effect.Effect<number, unknown> }
>()('screw-bugs/ReportServerLauncher') {
  /**
   * Runs `command` with `args`, then the runs folder, as a detached process with no stdio,
   * unreferenced, so it outlives this one and does not keep it running: the spawner leaves an
   * unreferenced child alone when its scope closes.
   */
  static readonly layer = (command: string, args: ReadonlyArray<string>) =>
    Layer.effect(
      ReportServerLauncher,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        return {
          launch: (root: string) =>
            spawner
              .spawn(
                ChildProcess.make(command, [...args, root], {
                  cwd: root,
                  detached: true,
                  stdin: 'ignore',
                  stdout: 'ignore',
                  stderr: 'ignore',
                }),
              )
              .pipe(
                Effect.flatMap((handle) => handle.unref.pipe(Effect.as(Number(handle.pid)))),
                Effect.scoped,
              ),
        };
      }),
    );
}

/** Page URLs for CLI output, starting the project's report server when needed (see above). */
export class ReportLinks extends Context.Service<
  ReportLinks,
  {
    /** The URL of a file in the runs folder, or undefined when there is none (give the path). */
    readonly urlOf: (file: string) => Effect.Effect<string | undefined>;
  }
>()('screw-bugs/ReportLinks') {
  /** `preferredPort`, `windows` and `wait` are for tests. */
  static readonly layer = (
    projectRoot: string,
    options: {
      readonly preferredPort?: number;
      readonly windows?: boolean;
      readonly wait?: Duration.Duration;
    } = {},
  ) =>
    Layer.effect(
      ReportLinks,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const launcher = yield* ReportServerLauncher;
        const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
        const root = yield* runsDir(projectRoot);

        const findOrStart = Effect.gen(function* () {
          if (!(yield* serveEnabled) || (yield* isCi)) return undefined;
          if (!(yield* fs.exists(root))) return undefined;
          const folder = yield* folderOf(root, options);
          if (Option.isNone(folder.secret)) return undefined;
          const secret = folder.secret.value;
          const port = options.preferredPort ?? stablePortOf(folder.rootId);
          const base = `http://${urlHost(yield* reportHost)}:${port}`;
          const answers = servesSameRoot(port, folder.rootId, secret);
          if (yield* answers) return base;
          yield* launcher.launch(root);
          while (!(yield* answers)) yield* Effect.sleep(LINK_POLL);
          return base;
        }).pipe(
          Effect.timeoutOption(options.wait ?? LINK_WAIT),
          Effect.map(Option.getOrUndefined),
          Effect.catch(() => Effect.succeed(undefined)),
          Effect.provide(services),
        );
        // Once per command: every page it names is on the same server.
        const base = yield* Effect.cached(findOrStart);

        return {
          urlOf: (file: string) =>
            base.pipe(
              Effect.map((url) => (url === undefined ? undefined : fileUrl(path, url, root, file))),
            ),
        };
      }),
    );
}
