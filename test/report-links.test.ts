import { NodeHttpClient, NodeHttpServer, NodeServices } from '@effect/platform-node';
import { expect, layer } from '@effect/vitest';
import {
  ConfigProvider,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Scope,
} from 'effect';
import { HttpClient } from 'effect/http';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { TestClock } from 'effect/testing';
import { createServer } from 'node:http';
import {
  IDLE_TIMEOUT,
  STOP_GRACE,
  makeIdleTimer,
  ReportLinks,
  ReportServerLauncher,
  serveDetached,
} from '../src/cli/report-links.js';
import { LOG_FILE } from '../src/cli/report-log.js';
import {
  folderOf,
  type Launched,
  ReportServer,
  reportUnitName,
  servesSameRoot,
  underUserManager,
  startReportServer,
  UNIT_ENVIRONMENT,
} from '../src/cli/report-server.js';
import { tempRoot } from './fakes.js';

/** A project with one run that has a report and a walkthrough. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectRoot = yield* tempRoot;
  const runs = path.join(projectRoot, '.screw-bugs', 'runs');
  const run = path.join(runs, 'job-1');
  yield* fs.makeDirectory(run, { recursive: true });
  const report = path.join(run, 'report.html');
  const walkthrough = path.join(run, 'walkthrough.html');
  yield* fs.writeFileString(report, '<title>report</title>');
  yield* fs.writeFileString(walkthrough, '<title>walkthrough</title>');
  return { projectRoot, runs, report, walkthrough };
});

/** A port nothing listens on: one the system just gave out and that was closed again. */
const freePort = Effect.scoped(
  NodeHttpServer.make(createServer, { port: 0, host: '127.0.0.1' }).pipe(
    Effect.map((server) => ('port' in server.address ? server.address.port : 0)),
  ),
);

/** The body `url` answers with, or undefined when nothing answers. */
const fetchText = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) => response.text),
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );

/** Whether this folder's server answers the identity check on `port`. */
const answers = (runs: string, port: number) =>
  Effect.gen(function* () {
    const folder = yield* folderOf(runs);
    return yield* servesSameRoot(port, folder.rootId, Option.getOrThrow(folder.secret));
  });

/**
 * A launcher that counts its launches and does `launch` for each: in tests it never starts a
 * process; it runs the detached server in this one, in the test's scope, or nothing at all.
 */
const fakeLauncher = (
  launch: (root: string) => Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path>,
  as: Launched = { pid: 0 },
) => {
  const launched: Array<string> = [];
  return {
    launched,
    layer: Layer.succeed(ReportServerLauncher, {
      units: 'unit' in as,
      launch: (root) =>
        Effect.sync(() => launched.push(root)).pipe(
          Effect.andThen(launch(root)),
          Effect.as(as),
          Effect.provide(NodeServices.layer),
        ),
    }),
  };
};

/** The URLs of the report and the walkthrough that `ReportLinks` gives. */
const urlsWith = (
  projectRoot: string,
  files: ReadonlyArray<string>,
  launcher: Layer.Layer<ReportServerLauncher>,
  options: {
    readonly env?: Record<string, string>;
    readonly preferredPort?: number;
    readonly windows?: boolean;
    readonly wait?: Duration.Duration;
    /** Instead of the real filesystem. */
    readonly fileSystem?: Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem>;
  } = {},
) =>
  Effect.forEach(files, (file) => ReportLinks.use((links) => links.urlOf(file))).pipe(
    Effect.provide(
      ReportLinks.layer(projectRoot, {
        ...(options.preferredPort === undefined ? {} : { preferredPort: options.preferredPort }),
        ...(options.windows === undefined ? {} : { windows: options.windows }),
        ...(options.wait === undefined ? {} : { wait: options.wait }),
      }).pipe(
        Layer.provide(launcher),
        Layer.provide(options.fileSystem ?? Layer.empty),
        Layer.provide(NodeServices.layer),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))),
      ),
    ),
  );

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))('report links', (it) => {
  it.effect('the idle timer ends IDLE_TIMEOUT after the last request', () =>
    Effect.gen(function* () {
      const timer = yield* makeIdleTimer(IDLE_TIMEOUT);
      const idle = yield* Effect.forkChild(timer.idle);
      const twoThirds = Duration.times(IDLE_TIMEOUT, 2 / 3);
      yield* TestClock.adjust(twoThirds);
      yield* timer.touch;
      yield* TestClock.adjust(twoThirds);
      // Past IDLE_TIMEOUT in all, but only two thirds of it since the last request.
      expect(idle.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(Duration.times(IDLE_TIMEOUT, 1 / 3));
      expect(Exit.isSuccess(yield* Fiber.await(idle))).toBe(true);
    }),
  );

  it.effect('the detached server stops after two hours without a request', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const port = yield* freePort;
      const served = yield* Effect.forkChild(serveDetached(runs, { preferredPort: port }));
      const url = `http://127.0.0.1:${port}/job-1/report.html`;
      // Real I/O: let it bind.
      let page: string | undefined;
      for (let i = 0; i < 100 && page === undefined; i++) {
        yield* TestClock.withLive(Effect.sleep('10 millis'));
        page = yield* fetchText(url);
      }
      expect(page).toBe('<title>report</title>');
      expect(yield* answers(runs, port)).toBe(true);
      // Each request (the identity check too) restarts the idle time.
      const almost = Duration.subtract(Duration.hours(2), Duration.millis(1));
      yield* TestClock.adjust(almost);
      expect(yield* fetchText(url)).toBe('<title>report</title>');
      yield* TestClock.adjust(almost);
      expect(served.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(Duration.millis(1));
      expect(yield* Fiber.join(served)).toBe(true);
      // Its socket is closed: nothing answers.
      expect(yield* fetchText(url)).toBeUndefined();
    }),
  );

  it.effect('the detached server ends a moment after it is told to stop, long before idling', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const port = yield* freePort;
      const stop = yield* Deferred.make<void>();
      const served = yield* Effect.forkChild(
        serveDetached(runs, { preferredPort: port, stop: Deferred.await(stop) }),
      );
      const url = `http://127.0.0.1:${port}/job-1/report.html`;
      let page: string | undefined;
      for (let i = 0; i < 100 && page === undefined; i++) {
        yield* TestClock.withLive(Effect.sleep('10 millis'));
        page = yield* fetchText(url);
      }
      expect(page).toBe('<title>report</title>');
      yield* Deferred.succeed(stop, undefined);
      // It still answers the request that stopped it.
      expect(yield* fetchText(url)).toBe('<title>report</title>');
      yield* TestClock.adjust(STOP_GRACE);
      expect(yield* Fiber.join(served)).toBe(true);
      expect(yield* fetchText(url)).toBeUndefined();
    }),
  );

  it.effect('the detached server ends at once when the port is taken or on Windows', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const scope = yield* Scope.make();
      const taken = yield* startReportServer(runs, { port: 0 }).pipe(Scope.provide(scope));
      const port = Number(new URL(taken.base).port);
      expect(yield* serveDetached(runs, { preferredPort: port })).toBe(false);
      yield* Scope.close(scope, Exit.void);
      expect(yield* serveDetached(runs, { preferredPort: port, windows: true })).toBe(false);
    }),
  );

  it.effect('reuses a server of the folder already on the port, starting nothing', () =>
    Effect.gen(function* () {
      const { projectRoot, runs, report, walkthrough } = yield* project;
      const { base } = yield* startReportServer(runs, { port: 0 });
      const launcher = fakeLauncher(() => Effect.void);
      const urls = yield* urlsWith(projectRoot, [report, walkthrough], launcher.layer, {
        preferredPort: Number(new URL(base).port),
      });
      expect(urls).toEqual([`${base}/job-1/report.html`, `${base}/job-1/walkthrough.html`]);
      expect(launcher.launched).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect('starts a detached server when none answers, once, and gives its URLs', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report, walkthrough } = yield* project;
        const port = yield* freePort;
        const scope = yield* Scope.make();
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(scope), Effect.asVoid),
        );
        const urls = yield* urlsWith(projectRoot, [report, walkthrough], launcher.layer, {
          preferredPort: port,
        });
        const base = `http://127.0.0.1:${port}`;
        expect(urls).toEqual([`${base}/job-1/report.html`, `${base}/job-1/walkthrough.html`]);
        expect(launcher.launched).toEqual([runs]);
        expect(yield* fetchText(urls[1]!)).toBe('<title>walkthrough</title>');
        yield* Scope.close(scope, Exit.void);
      }),
    ),
  );

  it.effect('gives no URL when the server it started does not answer in time', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, report } = yield* project;
        const launcher = fakeLauncher(() => Effect.void);
        const started = Date.now();
        const urls = yield* urlsWith(projectRoot, [report], launcher.layer, {
          preferredPort: yield* freePort,
          wait: Duration.millis(300),
        });
        expect(urls).toEqual([undefined]);
        expect(launcher.launched).toHaveLength(1);
        expect(Date.now() - started).toBeLessThan(2000);
      }),
    ),
  );

  it.effect('gives no URL within its wait while the filesystem stalls cleaning up', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, report } = yield* project;
        const launcher = fakeLauncher(() => Effect.die('must not start'));
        // The real filesystem, except that removing the secret's temporary file never ends.
        const stalled = Layer.effect(
          FileSystem.FileSystem,
          Effect.map(FileSystem.FileSystem, (fs) => ({
            ...fs,
            remove: ((file, options) =>
              file.endsWith('.tmp')
                ? Effect.never
                : fs.remove(file, options)) satisfies FileSystem.FileSystem['remove'],
          })),
        );
        const started = Date.now();
        const urls = yield* urlsWith(projectRoot, [report], launcher.layer, {
          preferredPort: yield* freePort,
          wait: Duration.millis(50),
          fileSystem: stalled,
        });
        expect(urls).toEqual([undefined]);
        expect(Date.now() - started).toBeLessThan(1000);
      }).pipe(Effect.timeout('5 seconds')),
    ),
  );

  it.effect('gives no URL when the start fails', () =>
    Effect.gen(function* () {
      const { projectRoot, report } = yield* project;
      const launcher = fakeLauncher(() => Effect.fail('spawn failed'));
      const urls = yield* urlsWith(projectRoot, [report], launcher.layer, {
        preferredPort: yield* freePort,
      });
      expect(urls).toEqual([undefined]);
      expect(launcher.launched).toHaveLength(1);
    }),
  );

  it.effect('starts nothing with SCREW_BUGS_SERVE=0, in CI, on Windows or without runs', () =>
    Effect.gen(function* () {
      const { projectRoot, report } = yield* project;
      const launcher = fakeLauncher(() => Effect.die('must not start'));
      const port = yield* freePort;
      for (const options of [
        { env: { SCREW_BUGS_SERVE: '0' } },
        { env: { CI: 'true' } },
        { windows: true },
      ]) {
        expect(
          yield* urlsWith(projectRoot, [report], launcher.layer, {
            ...options,
            preferredPort: port,
          }),
        ).toEqual([undefined]);
      }
      const empty = yield* tempRoot;
      expect(
        yield* urlsWith(empty, ['/nowhere/report.html'], launcher.layer, { preferredPort: port }),
      ).toEqual([undefined]);
      expect(launcher.launched).toEqual([]);
    }),
  );

  it.effect('the launcher starts a detached process that outlives its scope', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const root = yield* tempRoot;
        // Boundary (test): a plain Node child that waits, and signals to see whether it lives.
        const launched = yield* ReportServerLauncher.use((launcher) => launcher.launch(root)).pipe(
          Effect.provide(
            ReportServerLauncher.layer(process.execPath, [
              '-e',
              'setTimeout(() => {}, 20000)',
            ]).pipe(Layer.provide(NodeServices.layer)),
          ),
        );
        const pid = 'pid' in launched ? launched.pid : 0;
        expect(pid).toBeGreaterThan(0);
        const alive = () => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        // It leads a process group of its own (POSIX), so a signal to the group of the process
        // that started it (a client stopping its MCP server with `kill 0`) never reaches it.
        const leadsItsGroup = () => {
          try {
            process.kill(-pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        yield* Effect.sleep('200 millis').pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (process.platform !== 'win32') expect(leadsItsGroup()).toBe(true);
            }),
          ),
          Effect.map(alive),
          Effect.ensuring(
            Effect.sync(() => {
              if (alive()) process.kill(pid, 'SIGKILL');
            }),
          ),
          Effect.map((wasAlive) => expect(wasAlive).toBe(true)),
        );
      }),
    ),
  );

  /**
   * Launches through `ReportServerLauncher.layer` with a fake `systemd-run` (a shell script that
   * writes its arguments to `args`, the report settings it sees to `env`, and exits with `exit`, or
   * none at all, or hangs, deaf to SIGTERM) and a fake `systemctl` that says whether the unit is
   * `loaded`, whose plain spawn
   * writes `spawned` in the runs folder; with exactly the environment `env`.
   */
  const launchWith = (
    systemdExit: number | 'missing' | 'hangs',
    env: Record<string, string>,
    cgroup = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-t3code.slice/t3code-claude-1.scope\n',
    loaded = false,
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const bin = yield* tempRoot;
      const argsFile = path.join(bin, 'args');
      const envFile = path.join(bin, 'env');
      const systemdRun = path.join(bin, 'systemd-run');
      const systemctl = path.join(bin, 'systemctl');
      const cgroupFile = path.join(bin, 'cgroup');
      yield* fs.writeFileString(cgroupFile, cgroup);
      if (systemdExit !== 'missing') {
        yield* fs.writeFileString(
          systemdRun,
          `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n` +
            `env | grep '^SCREW_BUGS_' | grep -v '^SCREW_BUGS_HOME=' | sort > '${envFile}'\n` +
            (systemdExit === 'hangs' ? "trap '' TERM\nexec sleep 5\n" : `exit ${systemdExit}\n`),
        );
        yield* fs.chmod(systemdRun, 0o755);
      }
      yield* fs.writeFileString(systemctl, `#!/bin/sh\necho ${loaded ? 'loaded' : 'not-found'}\n`);
      yield* fs.chmod(systemctl, 0o755);
      // Boundary (test): a plain Node child that marks that it ran, in the folder it is given.
      const { launched, units } = yield* ReportServerLauncher.use((launcher) =>
        launcher.launch(root).pipe(Effect.map((launched) => ({ launched, units: launcher.units }))),
      ).pipe(
        Effect.provide(
          ReportServerLauncher.layer(
            process.execPath,
            ['-e', "require('fs').writeFileSync(process.argv[1] + '/spawned', '')"],
            { systemdRun, systemctl, cgroupFile },
          ).pipe(Layer.provide(NodeServices.layer)),
        ),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      );
      const spawned = path.join(root, 'spawned');
      for (let i = 0; i < 100 && 'pid' in launched && !(yield* fs.exists(spawned)); i++) {
        yield* Effect.sleep('20 millis');
      }
      const args = (yield* fs.exists(argsFile))
        ? (yield* fs.readFileString(argsFile)).trimEnd().split('\n')
        : undefined;
      const seen = (yield* fs.exists(envFile))
        ? (yield* fs.readFileString(envFile)).trimEnd().split('\n')
        : undefined;
      return { root, launched, units, args, seen, spawned: yield* fs.exists(spawned) };
    });

  it.effect.skipIf(process.platform === 'win32')(
    'the launcher starts the server as a systemd user unit, outside the caller’s scope',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          const { root, launched, units, args, seen, spawned } = yield* launchWith(0, {
            PATH: '/usr/bin:/bin',
            SCREW_BUGS_REPORT_HOST: 'pop-os',
            SCREW_BUGS_HTTPS: '0',
          });
          const unit = reportUnitName(root, 'pop-os');
          expect(launched).toEqual({ unit });
          expect(units).toBe(true);
          expect(spawned).toBe(false);
          expect(args).toEqual([
            '--user',
            '--quiet',
            '--collect',
            '--no-block',
            '--expand-environment=no',
            `--unit=${unit}`,
            `--working-directory=${root}`,
            '--property=StandardOutput=null',
            '--property=StandardError=null',
            // Each variable set here by name (values never go on a command line); every other
            // unset there, so the user manager's own value never takes its place.
            '--setenv=PATH',
            '--property=UnsetEnvironment=HOME',
            '--property=UnsetEnvironment=SCREW_BUGS_SERVE',
            '--setenv=SCREW_BUGS_REPORT_HOST',
            '--setenv=SCREW_BUGS_HTTPS',
            ...UNIT_ENVIRONMENT.slice(5).map((name) => `--property=UnsetEnvironment=${name}`),
            '--',
            process.execPath,
            '-e',
            "require('fs').writeFileSync(process.argv[1] + '/spawned', '')",
            root,
          ]);
          expect(seen).toEqual(['SCREW_BUGS_HTTPS=0', 'SCREW_BUGS_REPORT_HOST=pop-os']);
          expect(unit).toMatch(/^screw-bugs-reports-[0-9a-f]{16}$/);
          // Servers on two hosts can both have the folder's port, so each has a unit.
          expect(reportUnitName(root, '127.0.0.1')).not.toBe(unit);
        }),
      ),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'the launcher spawns nothing beside a unit of the folder that is already there',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          const { root, launched, spawned } = yield* launchWith(1, {}, undefined, true);
          expect(launched).toEqual({ unit: reportUnitName(root, '127.0.0.1') });
          expect(spawned).toBe(false);
        }),
      ),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'the launcher spawns nothing beside a unit systemd is slow about, and waits no longer for it',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          const started = Date.now();
          const { root, launched, spawned } = yield* launchWith('hangs', {
            PATH: '/usr/bin:/bin',
          });
          // `UNIT_START_TIMEOUT`, not the 5 seconds the command, deaf to SIGTERM, would take.
          expect(Date.now() - started).toBeLessThan(3000);
          expect(launched).toEqual({ unit: reportUnitName(root, '127.0.0.1') });
          expect(spawned).toBe(false);
        }),
      ),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'the launcher spawns the server itself from a login session, which may outlive a logout',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          const { launched, units, args, spawned } = yield* launchWith(
            0,
            {},
            '0::/user.slice/user-1000.slice/session-4.scope\n',
          );
          expect(args).toBeUndefined();
          expect(units).toBe(false);
          expect(launched).toHaveProperty('pid');
          expect(spawned).toBe(true);
        }),
      ),
  );

  it.effect('the launcher spawns the server with no working directory to check first', () =>
    Effect.gen(function* () {
      // The spawner checks a `cwd` on the filesystem before it spawns, which the MCP server's
      // handover as it ends must not wait on; this one only keeps the commands it is given.
      const commands: Array<ChildProcess.Command> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => commands.push(command)).pipe(Effect.andThen(Effect.die('not spawned'))),
      );
      yield* ReportServerLauncher.use((launcher) => launcher.launch('/runs')).pipe(
        Effect.provide(
          ReportServerLauncher.layer(process.execPath, ['main.js', '__serve-reports']).pipe(
            Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
          ),
        ),
        Effect.exit,
      );
      expect(commands).toHaveLength(1);
      const command = commands[0]!;
      expect(command._tag).toBe('StandardCommand');
      if (command._tag !== 'StandardCommand') return;
      expect([command.command, ...command.args]).toEqual([
        process.execPath,
        'main.js',
        '__serve-reports',
        '/runs',
      ]);
      expect(command.options.cwd).toBeUndefined();
      expect(command.options.detached).toBe(true);
    }),
  );

  it.effect('tells a scope under the user manager from a login session', () =>
    Effect.sync(() => {
      expect(
        underUserManager(
          '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-t3code.slice/t3code-claude-1.scope\n',
        ),
      ).toBe(true);
      expect(underUserManager('0::/user.slice/user-1000.slice/session-4.scope\n')).toBe(false);
      expect(underUserManager('0::/\n')).toBe(false);
    }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'the launcher spawns the server itself when systemd-run fails or is missing',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          for (const exit of [1, 'missing'] as const) {
            const { launched, spawned } = yield* launchWith(exit, {});
            expect(launched).toHaveProperty('pid');
            expect(spawned).toBe(true);
          }
        }),
      ),
  );

  /**
   * The MCP server's `ReportServer` for `projectRoot` with `launcher`, built in `scope` (the MCP
   * process: closing it is the process ending), with exactly the environment `env`.
   */
  const mcpServer = (
    projectRoot: string,
    launcher: Layer.Layer<ReportServerLauncher>,
    scope: Scope.Scope,
    options: {
      readonly preferredPort: number;
      readonly windows?: boolean;
      readonly env?: Record<string, string>;
      readonly wait?: Duration.Duration;
      readonly unitWait?: Duration.Duration;
      /** Instead of the real filesystem. */
      readonly fileSystem?: Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem>;
    },
  ) =>
    Layer.buildWithScope(
      ReportServer.layer(projectRoot, {
        preferredPort: options.preferredPort,
        ...(options.windows === undefined ? {} : { windows: options.windows }),
        ...(options.wait === undefined ? {} : { wait: options.wait }),
        ...(options.unitWait === undefined ? {} : { unitWait: options.unitWait }),
      }).pipe(
        Layer.provide(launcher),
        Layer.provide(options.fileSystem ?? Layer.empty),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))),
      ),
      scope,
    ).pipe(Effect.map(Context.get(ReportServer)));

  it.effect('URLs survive MCP exit and the CLI restores them after an external stop', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report, walkthrough } = yield* project;
        const port = yield* freePort;
        const scope = yield* Effect.scope;
        const detached = yield* Scope.fork(scope);
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(detached), Effect.asVoid),
        );
        const mcp = yield* Scope.fork(scope);
        const server = yield* mcpServer(projectRoot, launcher.layer, mcp, { preferredPort: port });
        const base = `http://127.0.0.1:${port}`;
        const reportUrl = `${base}/job-1/report.html`;
        const walkthroughUrl = `${base}/job-1/walkthrough.html`;
        expect(yield* server.urlOf(report)).toBe(reportUrl);
        expect(yield* server.urlOf(walkthrough)).toBe(walkthroughUrl);
        expect(launcher.launched).toEqual([runs]);
        expect(yield* server.detached!).toBe(true);
        // The MCP server stops or restarts: its links keep working.
        yield* Scope.close(mcp, Exit.void);
        expect(yield* fetchText(reportUrl)).toBe('<title>report</title>');
        expect(yield* fetchText(walkthroughUrl)).toBe('<title>walkthrough</title>');
        // The host also stops the detached process. No MCP watcher remains to restart it.
        yield* Scope.close(detached, Exit.void);
        expect(yield* fetchText(reportUrl)).toBeUndefined();
        const cli = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(scope), Effect.asVoid),
        );
        expect(
          yield* urlsWith(projectRoot, [report, walkthrough], cli.layer, { preferredPort: port }),
        ).toEqual([reportUrl, walkthroughUrl]);
        expect(cli.launched).toEqual([runs]);
        expect(yield* fetchText(reportUrl)).toBe('<title>report</title>');
        expect(yield* fetchText(walkthroughUrl)).toBe('<title>walkthrough</title>');
      }),
    ),
  );

  it.effect('the MCP server starts the detached server again once its port is free', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const all = yield* Scope.make();
        // The first detached server stops (idle, say) when `first` closes; later ones with `all`.
        const first = yield* Scope.make();
        let starts = 0;
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(
            Effect.forkIn(starts++ === 0 ? first : all),
            Effect.asVoid,
          ),
        );
        const mcp = yield* Scope.make();
        const server = yield* mcpServer(projectRoot, launcher.layer, mcp, { preferredPort: port });
        const url = yield* server.urlOf(report);
        expect(url).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
        yield* Scope.close(first, Exit.void);
        expect(yield* fetchText(url!)).toBeUndefined();
        // Within a takeover interval or two, it serves there again.
        for (let i = 0; i < 60 && launcher.launched.length < 2; i++) {
          yield* Effect.sleep('100 millis');
        }
        expect(launcher.launched).toEqual([runs, runs]);
        let page: string | undefined;
        for (let i = 0; i < 50 && page === undefined; i++) {
          page = yield* fetchText(url!);
          if (page === undefined) yield* Effect.sleep('20 millis');
        }
        expect(page).toBe('<title>report</title>');
        yield* Scope.close(mcp, Exit.void);
        yield* Scope.close(all, Exit.void);
      }),
    ),
  );

  it.effect(
    'the MCP server that served the port itself hands it to a detached server as it ends',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          const { projectRoot, runs, report } = yield* project;
          const port = yield* freePort;
          const detached = yield* Scope.make();
          // The first detached server never answers in time (a busy machine, say); the one started
          // as the MCP server ends serves.
          let starts = 0;
          const launcher = fakeLauncher((root) =>
            starts++ === 0
              ? Effect.void
              : serveDetached(root, { preferredPort: port }).pipe(
                  Effect.forkIn(detached),
                  Effect.asVoid,
                ),
          );
          // The real filesystem, until the MCP server ends: then no call to it ends, so the
          // handover must read no files.
          let stalled = false;
          const stalling = Layer.effect(
            FileSystem.FileSystem,
            Effect.map(
              FileSystem.FileSystem,
              (fs) =>
                Object.fromEntries(
                  Object.entries(fs).map(([name, value]) => [
                    name,
                    typeof value === 'function'
                      ? (...args: Array<unknown>) =>
                          Effect.suspend(() =>
                            stalled
                              ? Effect.never
                              : (value as (...a: Array<unknown>) => Effect.Effect<unknown>).apply(
                                  fs,
                                  args,
                                ),
                          )
                      : value,
                  ]),
                ) as unknown as FileSystem.FileSystem,
            ),
          );
          const mcp = yield* Scope.make();
          const server = yield* mcpServer(projectRoot, launcher.layer, mcp, {
            preferredPort: port,
            wait: Duration.millis(300),
            fileSystem: stalling,
          });
          const url = yield* server.urlOf(report);
          expect(url).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
          expect(yield* server.detached!).toBe(false);
          expect(launcher.launched).toEqual([runs]);
          // The MCP server stops or restarts: it starts the detached server, which takes the port.
          stalled = true;
          yield* Scope.close(mcp, Exit.void).pipe(Effect.timeout('3 seconds'));
          expect(launcher.launched).toEqual([runs, runs]);
          let page: string | undefined;
          for (let i = 0; i < 50 && page === undefined; i++) {
            page = yield* fetchText(url!);
            if (page === undefined) yield* Effect.sleep('20 millis');
          }
          expect(page).toBe('<title>report</title>');
          expect(yield* answers(runs, port)).toBe(true);
          yield* Scope.close(detached, Exit.void);
        }),
      ),
  );

  it.effect('the MCP server waits longer for a systemd unit, then gives its links', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const all = yield* Scope.make();
        const launcher = fakeLauncher(
          (root) =>
            Effect.sleep('600 millis').pipe(
              Effect.andThen(serveDetached(root, { preferredPort: port })),
              Effect.forkIn(all),
              Effect.asVoid,
            ),
          { unit: 'reports' },
        );
        const server = yield* mcpServer(projectRoot, launcher.layer, all, {
          preferredPort: port,
          wait: Duration.millis(200),
        });
        expect(yield* server.urlOf(report)).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
        expect(yield* server.detached!).toBe(true);
        expect(launcher.launched).toEqual([runs]);
        yield* Scope.close(all, Exit.void);
      }),
    ),
  );

  it.effect('the MCP server never takes the port of a systemd unit that does not answer', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const all = yield* Scope.make();
        const launcher = fakeLauncher(() => Effect.void, { unit: 'reports' });
        const server = yield* mcpServer(projectRoot, launcher.layer, all, {
          preferredPort: port,
          wait: Duration.millis(200),
          unitWait: Duration.millis(500),
        });
        const url = yield* server.urlOf(report);
        // A link that works, on a port of its own; the project's stays free for the unit.
        expect(yield* fetchText(url!)).toBe('<title>report</title>');
        expect(Number(new URL(url!).port)).not.toBe(port);
        expect(yield* server.detached!).toBe(false);
        // Late, the unit serves: the next call finds it there.
        yield* serveDetached(runs, { preferredPort: port }).pipe(Effect.forkIn(all));
        for (let i = 0; i < 50 && !(yield* answers(runs, port)); i++)
          yield* Effect.sleep('20 millis');
        expect(yield* server.urlOf(report)).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
        expect(yield* fetchText(url!)).toBe('<title>report</title>');
        yield* Scope.close(all, Exit.void);
      }),
    ),
  );

  it.effect('the MCP server leaves the port to a systemd unit whose launch has not ended', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const all = yield* Scope.make();
        // systemd was asked, and has not answered when the wait ends: it may still start the unit.
        const launcher = fakeLauncher(() => Effect.never, { unit: 'reports' });
        const server = yield* mcpServer(projectRoot, launcher.layer, all, {
          preferredPort: port,
          wait: Duration.millis(200),
          unitWait: Duration.millis(400),
        });
        const url = yield* server.urlOf(report);
        expect(launcher.launched).toEqual([runs]);
        expect(yield* fetchText(url!)).toBe('<title>report</title>');
        expect(Number(new URL(url!).port)).not.toBe(port);
        expect(yield* answers(runs, port)).toBe(false);
        yield* Scope.close(all, Exit.void);
      }),
    ),
  );

  it.effect('the MCP server waits for a systemd unit also when it got to launch it late', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const all = yield* Scope.make();
        const launcher = fakeLauncher(
          (root) =>
            serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(all), Effect.asVoid),
          { unit: 'reports' },
        );
        // The real filesystem, but slower to say the folder is there than the first wait.
        const slow = Layer.effect(
          FileSystem.FileSystem,
          Effect.map(FileSystem.FileSystem, (fs) => ({
            ...fs,
            exists: ((file) =>
              Effect.andThen(
                Effect.sleep('400 millis'),
                fs.exists(file),
              )) satisfies FileSystem.FileSystem['exists'],
          })),
        );
        const server = yield* mcpServer(projectRoot, launcher.layer, all, {
          preferredPort: port,
          wait: Duration.millis(200),
          fileSystem: slow,
        });
        expect(yield* server.urlOf(report)).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
        expect(yield* server.detached!).toBe(true);
        expect(launcher.launched).toEqual([runs]);
        yield* Scope.close(all, Exit.void);
      }),
    ),
  );

  it.effect('waits no longer for a systemd unit while something else answers on its port', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, report } = yield* project;
        const other = yield* project;
        const { base } = yield* startReportServer(other.runs, { port: 0 });
        const port = Number(new URL(base).port);
        const launcher = fakeLauncher(() => Effect.void, { unit: 'reports' });
        const server = yield* mcpServer(projectRoot, launcher.layer, yield* Effect.scope, {
          preferredPort: port,
          wait: Duration.millis(200),
          unitWait: Duration.minutes(1),
        });
        const url = yield* server.urlOf(report).pipe(Effect.timeout('5 seconds'));
        expect(Number(new URL(url!).port)).not.toBe(port);
        expect(yield* fetchText(url!)).toBe('<title>report</title>');
      }).pipe(Effect.scoped),
    ),
  );

  it.effect('logs when a report server starts and stops, and why', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const log = fs
          .readFileString(path.join(projectRoot, '.screw-bugs', LOG_FILE))
          .pipe(Effect.map((text) => text.trimEnd().split('\n')));
        const scope = yield* Scope.make();
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(scope), Effect.asVoid),
        );
        yield* urlsWith(projectRoot, [report], launcher.layer, { preferredPort: port });
        yield* serveDetached(runs, { preferredPort: port });
        yield* Scope.close(scope, Exit.void);
        const lines = yield* log;
        const has = (text: string) => lines.filter((line) => line.includes(text)).length;
        expect(has(`launched a report server (process 0): none answered on port ${port}`)).toBe(1);
        expect(has(`report server started at http://127.0.0.1:${port}; it stops after 2h`)).toBe(1);
        expect(has(`report server not started: could not listen on port ${port}`)).toBe(1);
        expect(has(`report server at http://127.0.0.1:${port} stopped: it was told to end`)).toBe(
          1,
        );
      }),
    ),
  );

  it.effect('the MCP server on the detached server starts nothing as it ends', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        const detached = yield* Scope.make();
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(detached), Effect.asVoid),
        );
        const mcp = yield* Scope.make();
        const server = yield* mcpServer(projectRoot, launcher.layer, mcp, { preferredPort: port });
        expect(yield* server.urlOf(report)).toBeDefined();
        yield* Scope.close(mcp, Exit.void);
        expect(launcher.launched).toEqual([runs]);
        yield* Scope.close(detached, Exit.void);
      }),
    ),
  );

  it.effect('the MCP server serves in its own process in CI and on Windows', () =>
    Effect.gen(function* () {
      const { projectRoot, report } = yield* project;
      const launcher = fakeLauncher(() => Effect.die('must not start'));
      for (const options of [{ env: { CI: 'true' } }, { windows: true }]) {
        const mcp = yield* Scope.make();
        const server = yield* mcpServer(projectRoot, launcher.layer, mcp, {
          ...options,
          preferredPort: yield* freePort,
        });
        const url = yield* server.urlOf(report);
        expect(url).toBeDefined();
        expect(yield* server.detached!).toBe(false);
        expect(yield* fetchText(url!)).toBe('<title>report</title>');
        yield* Scope.close(mcp, Exit.void);
        // Its server ended with it.
        expect(yield* fetchText(url!)).toBeUndefined();
      }
      expect(launcher.launched).toEqual([]);
    }),
  );
});
