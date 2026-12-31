import { NodeHttpClient, NodeHttpServer, NodeServices } from '@effect/platform-node';
import { expect, layer } from '@effect/vitest';
import {
  ConfigProvider,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Scope,
} from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import type { ChildProcessSpawner } from 'effect/process';
import { TestClock } from 'effect/testing';
import { createServer } from 'node:http';
import { checkLinks } from '../src/cli/doctor.js';
import {
  GONE_KEPT,
  LINK_PORTS,
  linkRegistry,
  portsFor,
  projectKey,
} from '../src/cli/link-registry.js';
import { linkServiceLayer, serveLinks } from '../src/cli/link-service.js';
import { LoginService } from '../src/cli/login-service.js';
import { ReportLinks, ReportServerLauncher } from '../src/cli/report-links.js';
import { LinkService, ReportServer } from '../src/cli/report-server.js';
import { SHARE_PATHS, ShareSource, UploadsRunning } from '../src/cli/share.js';
import type { TailnetStatus } from '../src/cli/tailnet.js';
import { tempRoot } from './fakes.js';

const JOB = '20261231-100000-aaaaaaaa';
const OTHER_JOB = '20261231-100000-bbbbbbbb';
/** Reports on this machine only, whatever Tailscale does here. */
const LOCAL = { SCREW_BUGS_REPORT_HOST: '127.0.0.1' };

const env = (variables: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: variables }));

/** A project with two runs that have a report. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectRoot = yield* fs.realPath(yield* tempRoot);
  const runs = path.join(projectRoot, '.screw-bugs', 'runs');
  for (const job of [JOB, OTHER_JOB]) {
    yield* fs.makeDirectory(path.join(runs, job), { recursive: true });
    yield* fs.writeFileString(path.join(runs, job, 'report.html'), `<title>${job}</title>`);
  }
  return { projectRoot, runs, report: path.join(runs, JOB, 'report.html') };
});

/** A user's screw-bugs folder with the service turned on. */
const turnedOn = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = path.join(yield* tempRoot, 'screw-bugs');
  const registry = yield* linkRegistry(home);
  yield* registry.turn(true);
  return { home, registry };
});

const down: TailnetStatus = { running: false, why: 'it is down' };

/** The service on `home`, in a scope of its own; `stop` ends it as the service manager does. */
const start = (
  home: string,
  options: { readonly lookup?: Effect.Effect<TailnetStatus>; readonly version?: string } = {},
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    yield* serveLinks(home, {
      version: options.version ?? '1.0.0',
      shareOf: () => Layer.succeed(ShareSource, { bundle: () => Effect.fail('no runs here') }),
      lookup: options.lookup ?? Effect.succeed(down),
      sweepEvery: Duration.millis(100),
      tailnetEvery: { down: Duration.millis(50), up: Duration.millis(50) },
    }).pipe(
      // What the service itself was started with counts for no project.
      env({ SCREW_BUGS_REPORT_HOST: '192.0.2.1', SCREW_BUGS_SERVE: '0' }),
      Effect.forkIn(scope),
    );
    return { stop: Scope.close(scope, Exit.void) };
  });

/** A service manager that only counts how often it was asked to start the service. */
const manager = (starts: { count: number }, onStart: Effect.Effect<void> = Effect.void) =>
  Layer.succeed(LoginService, {
    available: Effect.succeed(true),
    install: () => Effect.void,
    start: Effect.suspend(() => {
      starts.count += 1;
      return onStart;
    }),
    remove: Effect.void,
    running: Effect.succeed(true),
    lingerCommand: Effect.succeed(undefined),
  });

const links = (home: string | undefined, wait = Duration.seconds(5), starts = { count: 0 }) =>
  linkServiceLayer(home, { wait }).pipe(Layer.provide(manager(starts)));

const baseOf = (home: string, runs: string, job = JOB, variables: Record<string, string> = LOCAL) =>
  LinkService.use((service) => service.baseOf(runs, job)).pipe(
    Effect.provide(links(home)),
    env(variables),
  );

const answer = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({ status: response.status, text })),
    ),
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );

/** Waits until `check` gives something else than undefined or false; fails after 5 s. */
const eventually = <A, E, R>(check: Effect.Effect<A | undefined | false, E, R>) =>
  Effect.gen(function* () {
    while (true) {
      const found = yield* check;
      if (found !== undefined && found !== false) return found;
      yield* Effect.sleep(Duration.millis(20));
    }
  }).pipe(Effect.timeout(Duration.seconds(5)));

const holdPort = (port: number) =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    yield* NodeHttpServer.make(createServer, { port, host: '127.0.0.1' }).pipe(
      Scope.provide(scope),
    );
    return Scope.close(scope, Exit.void);
  });

const platform = Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp);

layer(platform)('the link registry', (it) => {
  it.effect('keeps projects by folder and settings, with their runs and port', () =>
    Effect.gen(function* () {
      const { registry } = yield* turnedOn;
      const one = { root: '/a/.screw-bugs/runs', settings: {} };
      const other = { root: '/a/.screw-bugs/runs', settings: LOCAL };
      const key = yield* registry.add(one, JOB);
      yield* registry.add(one, OTHER_JOB);
      const otherKey = yield* registry.add(other, JOB);
      expect(otherKey).not.toBe(key);
      expect((yield* registry.list).map((p) => p.key).sort()).toEqual([key, otherKey].sort());
      expect(yield* registry.hasRun(key, OTHER_JOB)).toBe(true);
      expect(yield* registry.hasRun(otherKey, OTHER_JOB)).toBe(false);
      expect(yield* registry.port(key)).toBeUndefined();
      yield* registry.setPort(key, 42001);
      expect(yield* registry.port(key)).toBe(42001);
    }),
  );

  it.effect('drops a project once its folder is gone for a week, not before', () =>
    Effect.gen(function* () {
      const { registry } = yield* turnedOn;
      const key = yield* registry.add({ root: '/a/.screw-bugs/runs', settings: {} }, JOB);
      yield* registry.setThere(key, false);
      yield* TestClock.adjust(Duration.subtract(GONE_KEPT, Duration.hours(1)));
      yield* registry.setThere(key, false);
      expect(yield* registry.list).toHaveLength(1);
      // Back for a moment: the week starts again.
      yield* registry.setThere(key, true);
      yield* registry.setThere(key, false);
      yield* TestClock.adjust(Duration.hours(2));
      yield* registry.setThere(key, false);
      expect(yield* registry.list).toHaveLength(1);
      yield* TestClock.adjust(GONE_KEPT);
      yield* registry.setThere(key, false);
      expect(yield* registry.list).toHaveLength(0);
    }),
  );

  it.effect('tries every port of its range once', () =>
    Effect.sync(() => {
      const ports = portsFor(projectKey({ root: '/a', settings: {} }));
      expect(new Set(ports).size).toBe(LINK_PORTS.count);
      expect(Math.min(...ports)).toBe(LINK_PORTS.first);
    }),
  );
});

// In real time: the service and its callers wait for real servers and files.
layer(platform, { excludeTestServices: true })('the link service', (it) => {
  it.effect('serves the runs whose links were given out, and no other', () =>
    Effect.gen(function* () {
      const { home, registry } = yield* turnedOn;
      const { runs } = yield* project;
      yield* start(home);
      const base = yield* baseOf(home, runs);
      expect(base).toMatch(/^http:\/\/127\.0\.0\.1:42\d{3}$/);
      expect((yield* answer(`${base}/${JOB}/report.html`))?.text).toContain(JOB);
      expect((yield* answer(`${base}/${OTHER_JOB}/report.html`))?.status).toBe(404);
      // Given out later: no new listener is needed.
      expect(yield* baseOf(home, runs, OTHER_JOB)).toBe(base);
      expect((yield* answer(`${base}/${OTHER_JOB}/report.html`))?.status).toBe(200);
      expect(Option.getOrUndefined(yield* registry.running)?.version).toBe('1.0.0');
    }),
  );

  it.effect('keeps a project’s address when it starts again, and gives each project its own', () =>
    Effect.gen(function* () {
      const { home } = yield* turnedOn;
      const [one, two] = [yield* project, yield* project];
      const first = yield* start(home);
      const base = yield* baseOf(home, one.runs);
      const otherBase = yield* baseOf(home, two.runs);
      expect(otherBase).not.toBe(base);
      yield* first.stop;
      expect(yield* answer(`${base}/${JOB}/report.html`)).toBeUndefined();
      yield* start(home, { version: '2.0.0' });
      // Nobody asks for a link again: it works as it was given.
      const back = yield* eventually(answer(`${base}/${JOB}/report.html`));
      expect(back.status).toBe(200);
    }),
  );

  it.effect('takes another port when something has the first, and waits for its own later', () =>
    Effect.gen(function* () {
      const { home, registry } = yield* turnedOn;
      const { runs } = yield* project;
      const key = projectKey({ root: runs, settings: LOCAL });
      const ports = portsFor(key);
      const letGo = yield* holdPort(ports[0]!);
      const first = yield* start(home);
      const base = yield* baseOf(home, runs);
      const port = yield* registry.port(key);
      expect(port).not.toBe(ports[0]);
      expect(base).toBe(`http://127.0.0.1:${port}`);
      yield* first.stop;
      yield* letGo;
      const letGoAgain = yield* holdPort(port!);
      yield* start(home);
      yield* Effect.sleep(Duration.millis(300));
      expect(yield* registry.port(key)).toBe(port);
      yield* letGoAgain;
      const back = yield* eventually(answer(`${base}/${JOB}/report.html`));
      expect(back.status).toBe(200);
    }),
  );

  it.effect('holds no port it could not save, and serves once it can', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, registry } = yield* turnedOn;
      const { runs } = yield* project;
      const key = yield* registry.add({ root: runs, settings: LOCAL }, JOB);
      // Something is where the port is to be written.
      const file = path.join(registry.projects, key, 'port');
      yield* fs.makeDirectory(path.join(file, 'x'), { recursive: true });
      yield* start(home);
      yield* Effect.sleep(Duration.millis(500));
      expect(yield* registry.port(key)).toBeUndefined();
      yield* fs.remove(file, { recursive: true });
      const port = yield* eventually(registry.port(key));
      // The first it may have, tried on every sweep: it never kept it, nor went on to others.
      expect(port).toBe(portsFor(key)[0]);
      const url = `http://127.0.0.1:${port}/${JOB}/report.html`;
      expect((yield* eventually(answer(url))).status).toBe(200);
    }),
  );

  it.effect('stops serving a folder that is gone, and one that is another now', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home } = yield* turnedOn;
      const { projectRoot, runs } = yield* project;
      yield* start(home);
      const base = yield* baseOf(home, runs);
      const url = `${base}/${JOB}/report.html`;
      yield* fs.rename(projectRoot, `${projectRoot}-moved`);
      yield* eventually(Effect.map(answer(url), (a) => a === undefined));
      const { projectRoot: another } = yield* project;
      yield* fs.symlink(another, projectRoot);
      yield* Effect.sleep(Duration.millis(300));
      expect(yield* answer(url)).toBeUndefined();
      yield* fs.remove(projectRoot);
      yield* fs.rename(`${projectRoot}-moved`, projectRoot);
      expect((yield* eventually(answer(url))).status).toBe(200);
    }),
  );

  it.effect('moves to the tailnet once Tailscale runs, and stays there when it goes down', () =>
    Effect.gen(function* () {
      const { home, registry } = yield* turnedOn;
      const { runs } = yield* project;
      let status: TailnetStatus = down;
      yield* start(home, { lookup: Effect.sync(() => status) });
      const base = yield* baseOf(home, runs, JOB, {});
      expect(base).toMatch(/^http:\/\/127\.0\.0\.1:/);
      // The host's name on the tailnet, which on this machine is any address it can bind.
      status = { running: true, host: '127.0.0.2' };
      const port = yield* registry.port(projectKey({ root: runs, settings: {} }));
      const url = `http://127.0.0.2:${port}/${JOB}/report.html`;
      expect((yield* eventually(answer(url))).status).toBe(200);
      status = down;
      yield* Effect.sleep(Duration.millis(300));
      expect((yield* answer(url))?.status).toBe(200);
    }),
  );

  it.effect('shares only runs whose links were given out, also through a link to another', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home } = yield* turnedOn;
      const { runs } = yield* project;
      const read: Array<string> = [];
      const cloud = 'http://127.0.0.1:1';
      yield* serveLinks(home, {
        version: '1.0.0',
        shareOf: () =>
          Layer.succeed(ShareSource, {
            bundle: (jobId) =>
              Effect.sync(() => read.push(jobId)).pipe(Effect.andThen(Effect.fail('x'))),
          }),
        lookup: Effect.succeed(down),
      }).pipe(env({}), Effect.forkScoped);
      const base = yield* baseOf(home, runs, JOB, { ...LOCAL, SCREW_BUGS_CLOUD_URL: cloud });
      const share = (jobId: string) =>
        HttpClient.execute(
          HttpClientRequest.get(`${base}${SHARE_PATHS.start}?run=${jobId}`, {
            headers: { 'sec-fetch-site': 'same-origin' },
          }),
        ).pipe(Effect.option);
      yield* share(JOB);
      expect(read).toEqual([JOB]);
      yield* share(OTHER_JOB);
      yield* fs.remove(path.join(runs, JOB), { recursive: true });
      yield* fs.symlink(path.join(runs, OTHER_JOB), path.join(runs, JOB));
      yield* share(JOB);
      expect(read).toEqual([JOB]);
    }),
  );

  it.effect('goes on until running uploads end when told to stop', () =>
    Effect.gen(function* () {
      const { home } = yield* turnedOn;
      const { runs } = yield* project;
      const uploads = yield* Effect.succeed({ ref: undefined as Ref.Ref<number> | undefined });
      const scope = yield* Scope.fork(yield* Effect.scope);
      yield* serveLinks(home, {
        version: '1.0.0',
        // Built for each project inside the service, so it sees the service's own count.
        shareOf: () =>
          Layer.effect(
            ShareSource,
            Effect.gen(function* () {
              uploads.ref = yield* UploadsRunning;
              return { bundle: () => Effect.fail('no runs here') };
            }),
          ),
        lookup: Effect.succeed(down),
      }).pipe(env({}), Effect.forkIn(scope));
      const url = `${yield* baseOf(home, runs)}/${JOB}/report.html`;
      yield* Ref.set(uploads.ref!, 1);
      let stopped = false;
      yield* Scope.close(scope, Exit.void).pipe(
        Effect.andThen(Effect.sync(() => (stopped = true))),
        Effect.forkScoped,
      );
      yield* Effect.sleep(Duration.millis(400));
      expect(stopped).toBe(false);
      expect((yield* answer(url))?.status).toBe(200);
      yield* Ref.set(uploads.ref!, 0);
      yield* eventually(Effect.sync(() => stopped));
      expect(yield* answer(url)).toBeUndefined();
    }),
  );
});

layer(platform, { excludeTestServices: true })('links from the link service', (it) => {
  it.effect('none when it is off, in CI, with serving off or without a user folder', () =>
    Effect.gen(function* () {
      const { home, registry } = yield* turnedOn;
      const { runs } = yield* project;
      yield* start(home);
      expect(yield* baseOf(home, runs, JOB, { ...LOCAL, CI: 'true' })).toBeUndefined();
      expect(yield* baseOf(home, runs, JOB, { ...LOCAL, SCREW_BUGS_SERVE: '0' })).toBeUndefined();
      const none = LinkService.use((service) => service.baseOf(runs, JOB)).pipe(
        Effect.provide(links(undefined)),
        env(LOCAL),
      );
      expect(yield* none).toBeUndefined();
      yield* registry.turn(false);
      expect(yield* baseOf(home, runs)).toBeUndefined();
      // Runs that are to stay private were never told to the service.
      expect(yield* registry.list).toEqual([]);
    }),
  );

  it.effect('asks for the service to be started when it does not answer', () =>
    Effect.gen(function* () {
      const { home } = yield* turnedOn;
      const { runs } = yield* project;
      const scope = yield* Effect.scope;
      const context = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
      >();
      const starts = { count: 0 };
      const onStart = start(home).pipe(
        Effect.asVoid,
        Effect.provide(context),
        Scope.provide(scope),
      );
      const base = yield* LinkService.use((service) => service.baseOf(runs, JOB)).pipe(
        Effect.provide(
          linkServiceLayer(home, { wait: Duration.seconds(5) }).pipe(
            Layer.provide(manager(starts, onStart)),
          ),
        ),
        env(LOCAL),
      );
      expect(starts.count).toBe(1);
      expect((yield* answer(`${base}/${JOB}/report.html`))?.status).toBe(200);
    }),
  );

  /** A launcher of report servers that counts and starts none. */
  const launcher = (launched: { count: number }) =>
    Layer.succeed(ReportServerLauncher, {
      units: false,
      launch: () =>
        Effect.sync(() => {
          launched.count += 1;
          return { pid: 1 };
        }),
    });

  it.effect('the CLI and the MCP server use it before starting a report server', () =>
    Effect.gen(function* () {
      const { home } = yield* turnedOn;
      const { projectRoot, runs, report } = yield* project;
      yield* start(home);
      const launched = { count: 0 };
      const given = yield* Effect.gen(function* () {
        const cli = yield* (yield* ReportLinks).urlOf(report);
        const server = yield* ReportServer;
        const mcp = yield* server.urlOf(report);
        return { cli, mcp, detached: yield* server.detached! };
      }).pipe(
        Effect.provide(
          Layer.merge(ReportLinks.layer(projectRoot), ReportServer.layer(projectRoot)).pipe(
            Layer.provide(launcher(launched)),
            Layer.provide(links(home)),
          ),
        ),
        env(LOCAL),
      );
      const base = yield* baseOf(home, runs);
      expect(given).toEqual({
        cli: `${base}/${JOB}/report.html`,
        mcp: `${base}/${JOB}/report.html`,
        detached: true,
      });
      expect(launched.count).toBe(0);
    }),
  );

  it.effect('the CLI falls back to a report server, waiting for the service only once', () =>
    Effect.gen(function* () {
      const { home } = yield* turnedOn;
      const { projectRoot, report } = yield* project;
      const [launched, starts] = [{ count: 0 }, { count: 0 }];
      const wait = Duration.millis(200);
      yield* Effect.gen(function* () {
        const cli = yield* ReportLinks;
        yield* cli.urlOf(report);
        yield* cli.urlOf(report);
      }).pipe(
        Effect.provide(
          ReportLinks.layer(projectRoot, { wait }).pipe(
            Layer.provide(launcher(launched)),
            Layer.provide(links(home, wait, starts)),
          ),
        ),
        env(LOCAL),
      );
      expect(starts.count).toBe(1);
      expect(launched.count).toBe(1);
    }),
  );

  it.effect('doctor says how it does, never failing for it', () =>
    Effect.sync(() => {
      const up = { running: true, version: '1.2.3', lingerCommand: undefined };
      expect(checkLinks(undefined)).toBeUndefined();
      expect(checkLinks(up)).toMatchObject({ ok: true });
      expect(checkLinks(up)?.detail).toContain('(1.2.3)');
      expect(checkLinks({ ...up, lingerCommand: 'loginctl enable-linger' })?.detail).toContain(
        '`loginctl enable-linger`',
      );
      expect(checkLinks({ ...up, running: false })).toMatchObject({
        ok: false,
        severity: 'warning',
        fix: { command: 'screw-bugs install --keep-links' },
      });
    }),
  );
});
