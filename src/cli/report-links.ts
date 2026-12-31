import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  identity,
  Layer,
  Option,
  Path,
  Ref,
} from 'effect';
import { runsDir } from '../store-local/index.js';
import { logServer } from './report-log.js';
import {
  detachedServer,
  fileUrl,
  folderOf,
  listen,
  LinkService,
  ReportServerLauncher,
  serviceUrl,
  stablePortOf,
} from './report-server.js';

// Shared with the MCP server's `ReportServer`, which uses the same detached server.
export { LINK_POLL, LINK_WAIT, ReportServerLauncher } from './report-server.js';

/**
 * Report URLs for CLI commands (`run`, `status`, `report`, `findings`, `walkthrough`), which end
 * long before anyone opens the page. The project's report server on its stable port (see
 * `STABLE_PORTS`) is used when one that proves it serves the folder (an MCP server's, or one an
 * earlier command started) is there; otherwise the command starts one in a detached process of its
 * own (`SERVE_REPORTS_COMMAND`), which serves only on that port, with the same code, identity check
 * and secret as the MCP server's, and stops after `IDLE_TIMEOUT` without a request. The project's
 * MCP servers use the same detached server (see `ReportServer`), and start it again while they
 * run. The command waits for it at most `LINK_WAIT`, then gives the path instead.
 * None in CI, with `SCREW_BUGS_SERVE=0` or on Windows (no secret, so no server can be reused).
 */

/** The hidden command a detached report server runs as: `screw-bugs __serve-reports <runs folder>`. */
export const SERVE_REPORTS_COMMAND = '__serve-reports';

/** How long a detached report server runs without a request before it stops. */
export const IDLE_TIMEOUT = Duration.hours(2);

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

/** How long the detached report server keeps serving after it was told to stop: for the answer. */
export const STOP_GRACE = Duration.seconds(1);

/**
 * The detached report server: serves the runs folder `root` on its stable port until
 * `IDLE_TIMEOUT` passes without a request, `stop` ends (then `STOP_GRACE` later, so the request
 * that stopped it gets its answer) or the process is stopped. Ends at once when the folder
 * has no secret (Windows, see `noProofs`; nothing could reuse it) or the port is taken (the server
 * there is this folder's, started at the same time, or something else's: the command that started
 * this one then gives paths). Its start and end, with why, go to the log (`logServer`).
 * `preferredPort` is for tests.
 */
export const serveDetached = (
  root: string,
  options: {
    readonly preferredPort?: number;
    readonly windows?: boolean;
    readonly stop?: Effect.Effect<void>;
  } = {},
) =>
  Effect.gen(function* () {
    const folder = yield* folderOf(root, options);
    if (Option.isNone(folder.secret)) return false;
    const timer = yield* makeIdleTimer(IDLE_TIMEOUT);
    const port = options.preferredPort ?? stablePortOf(folder.rootId);
    const bound = yield* listen(root, port, folder.secret.value, { onRequest: timer.touch }).pipe(
      Effect.option,
    );
    if (Option.isNone(bound)) {
      yield* logServer(root, `report server not started: could not listen on port ${port}`);
      return false;
    }
    const idle = `${Duration.format(IDLE_TIMEOUT)} without a request`;
    yield* logServer(root, `report server started at ${bound.value}; it stops after ${idle}`);
    const ended = (why: string) =>
      logServer(root, `report server at ${bound.value} stopped: ${why}`);
    const why = yield* Effect.raceFirst(
      timer.idle.pipe(Effect.as(idle)),
      (options.stop ?? Effect.never).pipe(
        Effect.andThen(Effect.sleep(STOP_GRACE)),
        Effect.as('it cannot share runs any more, as screw-bugs changed on disk'),
      ),
    ).pipe(Effect.onInterrupt(() => ended('it was told to end (such as by SIGTERM)')));
    yield* ended(why);
    return true;
  }).pipe(
    Effect.scoped,
    Effect.catch(() => Effect.succeed(false)),
  );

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
        const path = yield* Path.Path;
        const launcher = yield* ReportServerLauncher;
        const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
        const root = yield* runsDir(projectRoot);

        const findOrStart = detachedServer(root, launcher, options).pipe(
          Effect.map(({ server }) => server?.base),
          Effect.provide(services),
        );
        // Once per command: every page it names is on the same server.
        const base = yield* Effect.cached(findOrStart);
        const service = yield* Effect.serviceOption(LinkService);
        const fromService = (file: string) =>
          serviceUrl(path, root, file).pipe(
            Option.isSome(service) ? Effect.provideService(LinkService, service.value) : identity,
          );
        let missed = false;

        return {
          urlOf: (file: string) =>
            Effect.gen(function* () {
              // Once per command too: a service that does not answer is waited for only once.
              const served = missed ? undefined : yield* fromService(file);
              if (served !== undefined) return served;
              missed = true;
              const url = yield* base;
              return url === undefined ? undefined : fileUrl(path, url, root, file);
            }),
        };
      }),
    );
}
