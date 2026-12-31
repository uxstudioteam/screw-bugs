import {
  Clock,
  ConfigProvider,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Scope,
  Stream,
} from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import { hex } from '../report/index.js';
import type { JobId } from '../schema/index.js';
import { isCi } from './environment.js';
import {
  linkRegistry,
  type LinkRegistry,
  linkSettings,
  portsFor,
  type Project,
} from './link-registry.js';
import { LoginService } from './login-service.js';
import { logServer } from './report-log.js';
import {
  folderOf,
  LINK_POLL,
  LINK_WAIT,
  LinkService,
  listen,
  provenBase,
  reportSetting,
  serveEnabled,
} from './report-server.js';
import { ShareSource, UploadsRunning } from './share.js';
import { lookupTailnet, Tailnet, type TailnetStatus } from './tailnet.js';

/*
 * The link service: one process per user that the operating system keeps running (`LoginService`),
 * serving the report links of every project, each at a port of its own that never changes. So links
 * keep working whatever happens to the process that gave them, for as long as the run is on disk.
 * `screw-bugs install --keep-links` turns it on; without it, links come from the report servers of
 * `report-server.ts`, which end with the session or when nobody opens a page for a while.
 *
 * It serves only runs whose links were given out (`linkRegistry`), with the same server, checks and
 * Share routes as those (`listen`). It never runs a job and never opens a browser.
 */

/** The hidden command the service runs as: `screw-bugs __serve-links <user's screw-bugs folder>`. */
export const SERVE_LINKS_COMMAND = '__serve-links';

/** How often the service looks at the registry when nothing says it changed. */
export const SWEEP_EVERY = Duration.seconds(30);

/** How often it asks Tailscale again: while it does not run (a login starts both), and after. */
export const TAILNET_EVERY = { down: Duration.seconds(10), up: Duration.minutes(1) } as const;

/** How long it goes on serving when told to stop, for uploads to finish; under `STOP_TIMEOUT`. */
export const DRAIN_WAIT = Duration.seconds(110);

/** How many ports to try for a new project. */
const PORT_TRIES = 50;

/** Whether an error of `listen` says that something else has the port. */
const portTaken = (error: unknown): boolean => {
  const cause = (error as { readonly cause?: unknown }).cause;
  return (
    (cause as { readonly code?: unknown } | undefined)?.code === 'EADDRINUSE' ||
    (cause !== undefined && portTaken(cause))
  );
};

/** Why it does not serve a project, for the log. */
const reasonOf = (error: unknown): string =>
  portTaken(error) ? 'something else has its port' : String((error as Error).message || error);

interface Listener {
  readonly scope: Scope.Closeable;
  /** What it was started with; a change starts it again. */
  readonly made: string;
}

/**
 * Serves every project of the registry in `home` until interrupted, then goes on until running
 * uploads end (`DRAIN_WAIT`). A project whose folder is gone, or whose port something else has,
 * is tried again on every sweep.
 */
export const serveLinks = (
  home: string,
  options: {
    readonly version: string;
    /** What the runs of the project in this folder are shared with. */
    readonly shareOf: (
      projectRoot: string,
    ) => Layer.Layer<
      ShareSource,
      never,
      FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
    >;
    /** For tests: instead of asking Tailscale. */
    readonly lookup?: Effect.Effect<TailnetStatus>;
    readonly tailnetEvery?: { readonly down: Duration.Duration; readonly up: Duration.Duration };
    readonly sweepEvery?: Duration.Duration;
    /** Ends the service (see `detachedShareLayer`); the operating system then starts it afresh. */
    readonly stop?: Effect.Effect<void>;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const registry = yield* linkRegistry(home);
    const scope = yield* Effect.scope;
    const uploads = yield* Ref.make(0);
    yield* fs.makeDirectory(registry.projects, { recursive: true, mode: 0o700 });

    // Tailscale may start after the service, or move to another tailnet while it runs. While it is
    // only down, links keep the address they had: it comes back with the same one.
    const lookup =
      options.lookup ??
      (yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>().pipe(
        Effect.map((context) => Effect.provide(lookupTailnet, context)),
      ));
    let tailnet = yield* lookup;
    const tailnetNow = {
      status: Effect.sync(() => tailnet),
      host: Effect.sync(() => (tailnet.running ? tailnet.host : undefined)),
    };

    const listeners = new Map<string, Listener>();
    /** Why a project is not served, so it is logged once. */
    const problems = new Map<string, string>();

    const close = (key: string) =>
      Effect.suspend(() => {
        const listener = listeners.get(key);
        listeners.delete(key);
        return listener === undefined ? Effect.void : Scope.close(listener.scope, Exit.void);
      });

    const open = (key: string, project: Project, made: string, secret: Uint8Array) =>
      Effect.gen(function* () {
        const saved = yield* registry.port(key);
        const others = new Set<number | undefined>();
        if (saved === undefined)
          for (const other of yield* registry.list) others.add(yield* registry.port(other.key));
        const ports =
          saved === undefined
            ? portsFor(key)
                .filter((port) => !others.has(port))
                .slice(0, PORT_TRIES)
            : [saved];
        const allows = (jobId: string) => registry.hasRun(key, jobId);
        // Only the source: the layer has the process's own lookup of Tailscale too.
        const source = yield* ShareSource.use(Effect.succeed).pipe(
          Effect.provide(options.shareOf(path.dirname(path.dirname(project.root)))),
        );
        const share = {
          // The run its folder really is, as for the files (`makeReportApp`): one that was replaced
          // by a link to another run never shares that one.
          bundle: (jobId: JobId) =>
            Effect.gen(function* () {
              const real = yield* fs.realPath(path.join(project.root, jobId));
              const known =
                path.dirname(real) === project.root &&
                (yield* allows(jobId)) &&
                (yield* allows(path.basename(real)));
              return yield* known
                ? source.bundle(jobId)
                : Effect.fail('its link was not given out');
            }),
        };
        let failure: unknown = 'every port it may have is taken';
        for (const port of ports) {
          const attempt = yield* Scope.fork(scope);
          const bound = yield* listen(project.root, port, secret, { allows }).pipe(
            Effect.provideService(ShareSource, share),
            // Without its port saved it is no use: it would be at another one next time.
            Effect.tap(() => (saved === undefined ? registry.setPort(key, port) : Effect.void)),
            Scope.provide(attempt),
            Effect.exit,
          );
          if (Exit.isSuccess(bound)) {
            listeners.set(key, { scope: attempt, made });
            problems.delete(key);
            return yield* logServer(project.root, `the link service serves runs at ${bound.value}`);
          }
          yield* Scope.close(attempt, Exit.void);
          failure = Option.getOrElse(Exit.findErrorOption(bound), () => 'it failed to start');
          if (!portTaken(failure)) break;
        }
        return yield* Effect.fail(failure);
      });

    /** Brings one project's listener in line with its folder, its settings and Tailscale. */
    const check = (key: string, project: Project) =>
      Effect.gen(function* () {
        const real = yield* fs.realPath(project.root).pipe(Effect.option);
        // Gone (a deleted worktree), or something else is in its place now.
        const there = Option.isSome(real) && real.value === project.root;
        yield* registry.setThere(key, there);
        if (!there) return yield* close(key);
        const { secret } = yield* folderOf(project.root);
        if (Option.isNone(secret)) return yield* close(key);
        const made = JSON.stringify([
          hex(secret.value),
          yield* reportSetting,
          tailnet.running && tailnet.https,
        ]);
        if (listeners.get(key)?.made === made) return;
        // Not while someone shares a run: the next sweep does it.
        if (listeners.has(key) && (yield* Ref.get(uploads)) > 0) return;
        yield* close(key);
        yield* open(key, project, made, secret.value);
      }).pipe(
        Effect.catch((error) => {
          const why = reasonOf(error);
          if (problems.get(key) === why) return Effect.void;
          problems.set(key, why);
          return logServer(project.root, `the link service does not serve this project: ${why}`);
        }),
        Effect.catchDefect((defect) => Effect.logWarning('screw-bugs link service', defect)),
        // Only the project's own settings: not what this process happened to start with.
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({ ...project.settings }),
        ),
      );

    const sweep = Effect.gen(function* () {
      const found = yield* registry.list;
      const known = new Set(found.map(({ key }) => key));
      for (const key of listeners.keys()) if (!known.has(key)) yield* close(key);
      // New projects one after another, so no two pick the same port; there are seldom many.
      const [ported, fresh] = [[] as typeof found, [] as typeof found];
      for (const one of found)
        ((yield* registry.port(one.key)) === undefined ? fresh : ported).push(one);
      yield* Effect.forEach(ported, ({ key, project }) => check(key, project), {
        concurrency: 8,
        discard: true,
      });
      yield* Effect.forEach(fresh, ({ key, project }) => check(key, project), { discard: true });
    });

    const work = Effect.gen(function* () {
      const wake = yield* Queue.sliding<true>(1);
      yield* fs.watch(registry.projects).pipe(
        Stream.runForEach(() => Queue.offer(wake, true)),
        Effect.ignore,
        // The sweeps go on without it, and it is tried again.
        Effect.andThen(Effect.sleep(SWEEP_EVERY)),
        Effect.forever,
        Effect.forkScoped,
      );
      yield* Effect.gen(function* () {
        const every = options.tailnetEvery ?? TAILNET_EVERY;
        while (true) {
          yield* Effect.sleep(tailnet.running ? every.up : every.down);
          const now = yield* lookup;
          if (!now.running || JSON.stringify(now) === JSON.stringify(tailnet)) continue;
          tailnet = now;
          yield* Queue.offer(wake, true);
        }
      }).pipe(Effect.forkScoped);
      yield* registry.setRunning({
        version: options.version,
        startedAt: yield* Clock.currentTimeMillis,
      });
      yield* sweep;
      while (true) {
        yield* Queue.take(wake).pipe(Effect.timeoutOption(options.sweepEvery ?? SWEEP_EVERY));
        yield* sweep;
      }
    });

    /** Told to stop: every listener still answers until the uploads are done. */
    const drain = Effect.gen(function* () {
      while ((yield* Ref.get(uploads)) > 0) yield* Effect.sleep(Duration.millis(200));
    }).pipe(Effect.timeoutOption(DRAIN_WAIT));

    return yield* work.pipe(
      Effect.raceFirst(options.stop ?? Effect.never),
      Effect.onInterrupt(() => drain),
      Effect.provideService(Tailnet, tailnetNow),
      Effect.provideService(UploadsRunning, uploads),
    );
  }).pipe(Effect.scoped);

/**
 * How long a process waits for the link service to serve a run, asking for the service to be
 * started when it does not answer at once; then the link comes from the other report servers.
 */
export const SERVICE_WAIT = Duration.seconds(4);

/** The link service, for a process that gives links: whether it serves them, and where. */
export const linkServiceLayer = (
  /** The user's screw-bugs folder (`userHome`); none: the service is never on. */
  home: string | undefined,
  options: { readonly wait?: Duration.Duration } = {},
) =>
  Layer.effect(
    LinkService,
    Effect.gen(function* () {
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const fs = yield* FileSystem.FileSystem;
      const manager = yield* LoginService;
      const registry = home === undefined ? undefined : yield* linkRegistry(home);
      /** Whether it did not answer the last time: then a long-lived process waits less. */
      let missed = false;

      const find = (links: LinkRegistry, root: string, jobId: string) =>
        Effect.gen(function* () {
          const project = { root: yield* fs.realPath(root), settings: yield* linkSettings };
          const folder = yield* folderOf(project.root);
          if (Option.isNone(folder.secret)) return undefined;
          const key = yield* links.add(project, jobId);
          let asked = false;
          while (true) {
            const port = yield* links.port(key);
            const base = port === undefined ? undefined : yield* provenBase(port, folder);
            if (base !== undefined) return base;
            if (!asked) {
              asked = true;
              yield* links.poke;
              yield* Effect.forkDetach(manager.start);
            }
            yield* Effect.sleep(LINK_POLL);
          }
        });

      return LinkService.of({
        baseOf: (root, jobId) =>
          Effect.gen(function* () {
            if (registry === undefined || !(yield* serveEnabled) || (yield* isCi)) return undefined;
            if (!(yield* registry.isOn)) return undefined;
            const base = yield* find(registry, root, jobId).pipe(
              Effect.timeoutOption(options.wait ?? (missed ? LINK_WAIT : SERVICE_WAIT)),
              Effect.map(Option.getOrUndefined),
              Effect.orElseSucceed(() => undefined),
            );
            missed = base === undefined;
            if (missed)
              yield* Effect.forkDetach(
                logServer(root, `the link service did not serve run ${jobId} in time`),
              );
            return base;
          }).pipe(Effect.provide(services)),
        state: Effect.gen(function* () {
          if (registry === undefined || !(yield* registry.isOn)) return undefined;
          const running = yield* manager.running;
          return {
            version: running ? Option.getOrUndefined(yield* registry.running)?.version : undefined,
            running,
            lingerCommand: yield* manager.lingerCommand,
          };
        }),
      });
    }),
  );
