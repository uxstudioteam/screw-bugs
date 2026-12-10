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
import {
  folderOf,
  LOG_FILE,
  ReportServer,
  servesSameRoot,
  startReportServer,
  systemdRunArgs,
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

/** The report servers' log of the runs folder `runs`, empty when there is none. */
const logOf = (runs: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs
      .readFileString(path.join(path.dirname(runs), LOG_FILE))
      .pipe(Effect.catch(() => Effect.succeed('')));
  });

/**
 * Waits (real time) until the log of `runs` has `text`: a log line's write gives up after a second
 * on the Effect clock, so a test moves the test clock on only once the line it checks is written.
 */
const logged = (runs: string, text: string) =>
  TestClock.withLive(
    Effect.gen(function* () {
      for (let i = 0; i < 200 && !(yield* logOf(runs)).includes(text); i++) {
        yield* Effect.sleep('10 millis');
      }
    }),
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
) => {
  const launched: Array<string> = [];
  return {
    launched,
    layer: Layer.succeed(ReportServerLauncher, {
      launch: (root) =>
        Effect.sync(() => launched.push(root)).pipe(
          Effect.andThen(launch(root)),
          Effect.as({ description: 'in this test' }),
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

  it.effect('the detached server serves on the stable port and stops after idling', () =>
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
      yield* logged(runs, `report server started at http://127.0.0.1:${port}\n`);
      // Each request (the identity check too) restarts the idle time.
      const almost = Duration.subtract(IDLE_TIMEOUT, Duration.minutes(1));
      yield* TestClock.adjust(almost);
      expect(yield* fetchText(url)).toBe('<title>report</title>');
      yield* TestClock.adjust(almost);
      expect(served.pollUnsafe()).toBeUndefined();
      // Exactly to the idle deadline, no further: the stop line's write must not time out.
      yield* TestClock.adjust(Duration.minutes(1));
      expect(yield* Fiber.join(served)).toBe(true);
      // Its socket is closed: nothing answers.
      expect(yield* fetchText(url)).toBeUndefined();
      // The log says when it started and why it stopped.
      const log = yield* logOf(runs);
      expect(log).toContain(`report server started at http://127.0.0.1:${port}\n`);
      expect(log).toContain(`report server at http://127.0.0.1:${port} stopped: idle for 2h\n`);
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
      yield* logged(runs, 'report server started at');
      yield* Deferred.succeed(stop, undefined);
      // It still answers the request that stopped it.
      expect(yield* fetchText(url)).toBe('<title>report</title>');
      yield* TestClock.adjust(STOP_GRACE);
      expect(yield* Fiber.join(served)).toBe(true);
      expect(yield* fetchText(url)).toBeUndefined();
      expect(yield* logOf(runs)).toContain('stopped: it can no longer share runs');
    }),
  );

  it.effect('the detached server ends at once when the port is taken or on Windows', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const scope = yield* Scope.make();
      const taken = yield* startReportServer(runs, { port: 0 }).pipe(Scope.provide(scope));
      const port = Number(new URL(taken.base).port);
      expect(yield* serveDetached(runs, { preferredPort: port })).toBe(false);
      expect(yield* logOf(runs)).toContain(`report server not started: port ${port} is taken\n`);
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
        const { pid } = yield* ReportServerLauncher.use((launcher) => launcher.launch(root)).pipe(
          Effect.provide(
            ReportServerLauncher.layer(process.execPath, [
              '-e',
              'setTimeout(() => {}, 20000)',
            ]).pipe(Layer.provide(NodeServices.layer)),
          ),
        );
        const alive = () => {
          try {
            process.kill(pid!, 0);
            return true;
          } catch {
            return false;
          }
        };
        yield* Effect.sleep('200 millis').pipe(
          Effect.map(alive),
          Effect.ensuring(
            Effect.sync(() => {
              if (alive()) process.kill(pid!, 'SIGKILL');
            }),
          ),
          Effect.map((wasAlive) => expect(wasAlive).toBe(true)),
        );
      }),
    ),
  );

  it.effect('systemd-run starts the server as a user unit, with the names of the environment', () =>
    Effect.sync(() => {
      expect(
        systemdRunArgs({
          unit: 'screw-bugs-reports-1a2b3c4d',
          root: '/p/.screw-bugs/runs',
          env: ['PATH', 'SCREW_BUGS_REPORT_HOST', 'NOTIFY_SOCKET', 'INVOCATION_ID', 'bad name'],
          command: '/usr/bin/node',
          args: ['main.js', '__serve-reports'],
        }),
      ).toEqual([
        '--user',
        '--quiet',
        '--collect',
        '--expand-environment=no',
        '--unit=screw-bugs-reports-1a2b3c4d',
        '--description=screw-bugs report server for /p/.screw-bugs/runs',
        '--working-directory=/p/.screw-bugs/runs',
        '--setenv=PATH',
        '--setenv=SCREW_BUGS_REPORT_HOST',
        '--',
        '/usr/bin/node',
        'main.js',
        '__serve-reports',
        '/p/.screw-bugs/runs',
      ]);
    }),
  );

  it.effect('the launcher uses systemd-run when it works, and spawns when it does not', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Stands in for systemd-run: records its arguments, then exits with the code given.
        const fake = (code: number) =>
          Effect.gen(function* () {
            const script = path.join(root, `systemd-run-${code}`);
            yield* fs.writeFileString(
              script,
              `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.args"\nexit ${code}\n`,
              { mode: 0o755 },
            );
            return script;
          });
        const launch = (systemdRun: string) =>
          ReportServerLauncher.use((launcher) => launcher.launch(root)).pipe(
            Effect.provide(
              ReportServerLauncher.layer(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
                systemdRun: { command: systemdRun, env: ['PATH'] },
              }).pipe(Layer.provide(NodeServices.layer)),
            ),
          );
        const works = yield* fake(0);
        const unit = yield* launch(works);
        expect(unit.description).toMatch(/^systemd unit screw-bugs-reports-[0-9a-f]{8}$/);
        expect(unit.pid).toBeUndefined();
        const args = (yield* fs.readFileString(`${works}.args`)).split('\n');
        expect(args).toContain('--user');
        expect(args).toContain('--setenv=PATH');
        expect(args.slice(-4, -1)).toEqual(['-e', 'setTimeout(() => {}, 20000)', root]);
        for (const fails of [yield* fake(1), path.join(root, 'missing-systemd-run')]) {
          const spawned = yield* launch(fails);
          expect(spawned.description).toBe(
            `process ${spawned.pid} (systemd-run could not start it)`,
          );
          // Boundary (test): ends the plain Node child it spawned instead.
          process.kill(spawned.pid!, 'SIGKILL');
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
    },
  ) =>
    Layer.buildWithScope(
      ReportServer.layer(projectRoot, {
        preferredPort: options.preferredPort,
        ...(options.windows === undefined ? {} : { windows: options.windows }),
      }).pipe(
        Layer.provide(launcher),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))),
      ),
      scope,
    ).pipe(Effect.map(Context.get(ReportServer)));

  it.effect('the MCP server gives the detached server’s URLs, which outlive it', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report, walkthrough } = yield* project;
        const port = yield* freePort;
        const detached = yield* Scope.make();
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(detached), Effect.asVoid),
        );
        const mcp = yield* Scope.make();
        const server = yield* mcpServer(projectRoot, launcher.layer, mcp, { preferredPort: port });
        const base = `http://127.0.0.1:${port}`;
        expect(yield* server.urlOf(report)).toBe(`${base}/job-1/report.html`);
        expect(yield* server.urlOf(walkthrough)).toBe(`${base}/job-1/walkthrough.html`);
        expect(launcher.launched).toEqual([runs]);
        expect(yield* server.detached!).toBe(true);
        // The MCP server stops or restarts: its links keep working.
        yield* Scope.close(mcp, Exit.void);
        expect(yield* fetchText(`${base}/job-1/report.html`)).toBe('<title>report</title>');
        yield* Scope.close(detached, Exit.void);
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

  it.effect('a starting MCP server brings back the links earlier ones gave', () =>
    TestClock.withLive(
      Effect.gen(function* () {
        const { projectRoot, runs, report } = yield* project;
        const port = yield* freePort;
        // Each detached server in a scope of its own: closing it is its host killing it.
        let detached = yield* Scope.make();
        const launcher = fakeLauncher((root) =>
          serveDetached(root, { preferredPort: port }).pipe(Effect.forkIn(detached), Effect.asVoid),
        );
        // No links given yet (no secret): nothing to bring back, nothing started.
        const first = yield* Scope.make();
        const none = yield* mcpServer(projectRoot, launcher.layer, first, { preferredPort: port });
        yield* none.restore!;
        expect(launcher.launched).toEqual([]);
        // One gives a link, then ends; its host ends the report server with it.
        const url = yield* none.urlOf(report);
        expect(url).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
        yield* Scope.close(first, Exit.void);
        yield* Scope.close(detached, Exit.void);
        detached = yield* Scope.make();
        expect(yield* fetchText(url!)).toBeUndefined();
        // The next MCP server brings the link back as it starts, before any call gives one.
        const again = yield* Scope.make();
        const next = yield* mcpServer(projectRoot, launcher.layer, again, { preferredPort: port });
        yield* next.restore!;
        expect(launcher.launched).toEqual([runs, runs]);
        expect(yield* fetchText(url!)).toBe('<title>report</title>');
        expect(yield* logOf(runs)).toContain(
          `launched a report server for port ${port} (in this test): none answered there`,
        );
        yield* Scope.close(again, Exit.void);
        yield* Scope.close(detached, Exit.void);
      }),
    ),
  );

  it.effect(
    'a starting MCP server keeps trying when the report server does not start at once',
    () =>
      TestClock.withLive(
        Effect.gen(function* () {
          const { projectRoot, runs, report } = yield* project;
          const port = yield* freePort;
          // Links were given before: the folder has its secret.
          yield* folderOf(runs);
          const scope = yield* Scope.make();
          let starts = 0;
          // The first launch fails; later ones serve.
          const launcher = fakeLauncher((root) =>
            starts++ === 0
              ? Effect.fail('not now')
              : serveDetached(root, { preferredPort: port }).pipe(
                  Effect.forkIn(scope),
                  Effect.asVoid,
                ),
          );
          const mcp = yield* Scope.make();
          const server = yield* mcpServer(projectRoot, launcher.layer, mcp, {
            preferredPort: port,
          });
          yield* server.restore!;
          let page: string | undefined;
          for (let i = 0; i < 60 && page === undefined; i++) {
            yield* Effect.sleep('100 millis');
            page = yield* fetchText(`http://127.0.0.1:${port}/job-1/report.html`);
          }
          expect(page).toBe('<title>report</title>');
          expect(launcher.launched.length).toBeGreaterThanOrEqual(2);
          expect(launcher.launched.every((root) => root === runs)).toBe(true);
          expect(yield* server.urlOf(report)).toBe(`http://127.0.0.1:${port}/job-1/report.html`);
          yield* Scope.close(mcp, Exit.void);
          yield* Scope.close(scope, Exit.void);
        }),
      ),
  );

  it.effect('the MCP server logs when it serves links in its own process', () =>
    Effect.gen(function* () {
      const { projectRoot, runs, report } = yield* project;
      const launcher = fakeLauncher(() => Effect.die('must not start'));
      const mcp = yield* Scope.make();
      const port = yield* freePort;
      const server = yield* mcpServer(projectRoot, launcher.layer, mcp, {
        env: { CI: 'true' },
        preferredPort: port,
      });
      yield* server.urlOf(report);
      yield* server.urlOf(report);
      const lines = (yield* logOf(runs))
        .split('\n')
        .filter((line) => line.includes('serving links in this process'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`at http://127.0.0.1:${port}; they end with it`);
      yield* Scope.close(mcp, Exit.void);
    }),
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
