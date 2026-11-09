import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import {
  Clock,
  ConfigProvider,
  Console,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Scope,
  Stdio,
} from 'effect';
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { TestClock } from 'effect/testing';
import {
  BUILD_INFO_FILE,
  type BuildInfo,
  buildProblem,
  RunningBuild,
  stampBuild,
} from '../src/cli/build-info.js';
import { updateCheckEnabled } from '../src/cli/environment.js';
import {
  channelOf,
  classifyInstallPath,
  detectInstall,
  inFolder,
  shellWord,
  updateCommandFor,
} from '../src/cli/install-method.js';
import { formatDoctor } from '../src/cli/mcp.js';
import { PackageInfo } from '../src/cli/package-info.js';
import {
  CACHE_FILE,
  CLI_WAIT,
  cacheDirFor,
  cacheFileName,
  checkBuild,
  checkVersion,
  isDue,
  isDueInServer,
  newerThan,
  nextCheckIn,
  readCache,
  registryUrl,
  UpdateCheck,
  updateSentence,
  writeCache,
} from '../src/cli/update-check.js';
import { tempRoot } from './fakes.js';

const HOUR = Duration.toMillis(Duration.hours(1));
const DAY = 24 * HOUR;

/** A registry that answers every request with `status` and `body`, and counts the requests. */
const registry = (
  answer: () => { readonly status: number; readonly body?: unknown } | 'offline' | 'hang',
) => {
  const requests: Array<string> = [];
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    const reply = answer();
    if (reply === 'hang') return Effect.never;
    if (reply === 'offline') {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: 'offline' }),
        }),
      );
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
          status: reply.status,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
  });
  return { requests, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

const env = (vars: Record<string, string>) =>
  Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: vars }));

/**
 * An `UpdateCheck` for screw-bugs `version` installed in `root` (a temp folder: an unknown
 * install, so the npm command), with its cache in `cache`.
 */
const updateCheckIn = (
  root: string,
  cache: string,
  http: Layer.Layer<HttpClient.HttpClient>,
  options: {
    readonly version?: string;
    readonly vars?: Record<string, string>;
    readonly stderrIsTerminal?: boolean;
  } = {},
) =>
  UpdateCheck.layer('linux').pipe(
    Layer.provideMerge(RunningBuild.layer),
    Layer.provideMerge(
      Layer.succeed(PackageInfo, {
        name: 'screw-bugs',
        version: options.version ?? '0.3.2',
        engines: { node: '>=22.13.0' },
        root,
      }),
    ),
    Layer.provide(http),
    Layer.provide(
      Stdio.layerTest({ stderrIsTerminal: Effect.succeed(options.stderrIsTerminal ?? true) }),
    ),
    Layer.provide(env({ XDG_CACHE_HOME: cache, HOME: '/home/u', ...options.vars })),
  );

const cacheFile = (cache: string) =>
  Path.Path.useSync((path) => path.join(cache, 'screw-bugs', CACHE_FILE));

const withCheck = <A, E>(
  options: {
    readonly answer?: Parameters<typeof registry>[0];
    readonly version?: string;
    readonly vars?: Record<string, string>;
    readonly stderrIsTerminal?: boolean;
  },
  body: (
    check: UpdateCheck['Service'],
    context: { readonly requests: Array<string>; readonly file: string; readonly root: string },
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const root = yield* tempRoot;
    const cache = yield* tempRoot;
    const fake = registry(options.answer ?? (() => ({ status: 200, body: { version: '0.4.0' } })));
    const file = yield* cacheFile(cache);
    return yield* UpdateCheck.use((check) =>
      body(check, { requests: fake.requests, file, root }),
    ).pipe(Effect.provide(updateCheckIn(root, cache, fake.layer, options)));
  });

/** The real filesystem, except that writing a file or renaming one never ends. */
const stalledWrites = Layer.effect(
  FileSystem.FileSystem,
  FileSystem.FileSystem.useSync((real) => ({
    ...real,
    writeFile: () => Effect.never,
    writeFileString: () => Effect.never,
    rename: () => Effect.never,
  })),
);

/** Waits (in real time: the cache is on the real disk) until `done` holds, for at most 2 s. */
const until = (done: Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 200; i++) {
      if (yield* done) return;
      yield* TestClock.withLive(Effect.sleep(Duration.millis(10)));
    }
    throw new Error('Timed out waiting');
  });

describe('update check timing', () => {
  it('is due without a success, or when the last success is a day old', () => {
    expect(isDue({}, 0)).toBe(true);
    expect(isDue({ lastSuccessMs: 0 }, DAY - 1)).toBe(false);
    expect(isDue({ lastSuccessMs: 0 }, DAY)).toBe(true);
  });

  it('retries a failed check on the next start, but after an hour in a running server', () => {
    const failed = { lastSuccessMs: 0, lastAttemptMs: 2 * DAY };
    expect(isDue(failed, 2 * DAY + 1)).toBe(true);
    expect(isDueInServer(failed, 2 * DAY + 1)).toBe(false);
    expect(isDueInServer(failed, 2 * DAY + HOUR)).toBe(true);
    expect(Duration.toMillis(nextCheckIn(failed, 2 * DAY + 10))).toBe(HOUR - 10);
    expect(Duration.toMillis(nextCheckIn({ lastSuccessMs: 5, lastAttemptMs: 5 }, 5))).toBe(DAY);
    // Never less than a minute, whatever the cache says: a server cannot check in a busy loop.
    const MINUTE = 60_000;
    expect(Duration.toMillis(nextCheckIn({}, 0))).toBe(MINUTE);
    expect(Duration.toMillis(nextCheckIn({ lastAttemptMs: 0 }, 5 * HOUR))).toBe(MINUTE);
    expect(Duration.toMillis(nextCheckIn({ lastSuccessMs: 0 }, 5 * DAY))).toBe(MINUTE);
    expect(Duration.toMillis(nextCheckIn({ lastAttemptMs: 2 ** 60 }, 0))).toBeGreaterThan(DAY);
  });
});

layer(NodeServices.layer)('update check', (it) => {
  it.effect('checks on start, then not again for a day', () =>
    withCheck({}, (check, { requests, file }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(10 * DAY);
        const first = yield* check.checkIfDue('start');
        expect(first).toEqual({
          lastAttemptMs: 10 * DAY,
          lastSuccessMs: 10 * DAY,
          latest: '0.4.0',
        });
        expect(requests).toEqual(['https://registry.npmjs.org/screw-bugs/latest']);
        yield* TestClock.adjust(Duration.hours(23));
        yield* check.checkIfDue('start');
        expect(requests).toHaveLength(1);
        yield* TestClock.adjust(Duration.hours(1));
        yield* check.checkIfDue('start');
        expect(requests).toHaveLength(2);
        expect(yield* readCache(file)).toMatchObject({ lastSuccessMs: 11 * DAY });
        // Written through a temporary file that is gone again.
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        expect(yield* fs.readDirectory(path.dirname(file))).toEqual([CACHE_FILE]);
      }),
    ),
  );

  it.effect('a running server checks daily, and an hour after a check that failed', () => {
    let offline = true;
    return withCheck(
      { answer: () => (offline ? 'offline' : { status: 200, body: { version: '0.4.0' } }) },
      (check, { requests, file }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(10 * DAY);
          const saved = (expected: object) =>
            until(
              readCache(file).pipe(
                Effect.map((cache) => JSON.stringify(cache) === JSON.stringify(expected)),
              ),
            );
          const loop = yield* Effect.forkChild(check.serverLoop);
          // Failed: the attempt is saved, no success.
          yield* saved({ lastAttemptMs: 10 * DAY });
          expect(requests).toHaveLength(1);
          yield* TestClock.adjust(Duration.minutes(59));
          yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
          expect(requests).toHaveLength(1);
          offline = false;
          yield* TestClock.adjust(Duration.minutes(1));
          const hourLater = 10 * DAY + HOUR;
          yield* saved({ lastAttemptMs: hourLater, lastSuccessMs: hourLater, latest: '0.4.0' });
          expect(requests).toHaveLength(2);
          yield* TestClock.adjust(Duration.hours(23));
          yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
          expect(requests).toHaveLength(2);
          yield* TestClock.adjust(Duration.hours(1));
          const dayLater = hourLater + DAY;
          yield* saved({ lastAttemptMs: dayLater, lastSuccessMs: dayLater, latest: '0.4.0' });
          expect(requests).toHaveLength(3);
          yield* Fiber.interrupt(loop);
        }),
    );
  });

  it.effect('a check another process just made counts', () =>
    withCheck({}, (check, { requests, file }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(10 * DAY);
        yield* writeCache(file, { lastAttemptMs: 10 * DAY - HOUR, lastSuccessMs: 10 * DAY - HOUR });
        yield* check.checkIfDue('start');
        expect(requests).toHaveLength(0);
      }),
    ),
  );

  it.effect('a broken cache is an empty one, and is replaced by the next check', () =>
    withCheck({}, (check, { requests, file }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        for (const broken of ['{"lastSuccessMs":', '{"lastSuccessMs":"yesterday"}', '[]']) {
          yield* fs.writeFileString(file, broken);
          expect(yield* readCache(file)).toEqual({});
        }
        expect(yield* check.notice).toBeUndefined();
        yield* check.checkIfDue('start');
        expect(requests).toHaveLength(1);
        expect(yield* readCache(file)).toMatchObject({ latest: '0.4.0' });
      }),
    ),
  );

  it.effect('a package the registry does not know (404) is a success with nothing to say', () =>
    withCheck({ answer: () => ({ status: 404, body: 'Not found' }) }, (check, { file }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DAY);
        yield* check.checkIfDue('start');
        expect(yield* readCache(file)).toEqual({ lastAttemptMs: DAY, lastSuccessMs: DAY });
        expect(yield* check.notice).toBeUndefined();
        const doctor = yield* check.doctorCheck;
        expect(doctor).toEqual({ id: 'update', ok: true, detail: 'No newer version known' });
      }),
    ),
  );

  it.effect('another status or a body without a version is a failed check', () =>
    Effect.gen(function* () {
      for (const answer of [{ status: 500 }, { status: 200, body: { name: 'screw-bugs' } }]) {
        yield* withCheck({ answer: () => answer }, (check, { file }) =>
          Effect.gen(function* () {
            yield* TestClock.setTime(DAY);
            yield* check.checkIfDue('start');
            expect(yield* readCache(file)).toEqual({ lastAttemptMs: DAY });
          }),
        );
      }
    }),
  );

  it.effect('says nothing about the same or an older version', () =>
    withCheck({ version: '0.4.0' }, (check) =>
      Effect.gen(function* () {
        yield* check.checkIfDue('start');
        expect(yield* check.notice).toBeUndefined();
        expect((yield* check.doctorCheck).detail).toBe('Up to date');
      }),
    ),
  );

  it.effect('a next build asks for next, keeps its own cache and suggests @next', () =>
    withCheck(
      {
        version: '0.1.1-next.57.gfa82ee8',
        answer: () => ({ status: 200, body: { version: '0.1.1-next.58.g0123456' } }),
      },
      (check, { requests, file }) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const nextFile = path.join(path.dirname(file), 'update-check-next.json');
          // A stable copy's cache that knows a newer stable version: never read by a next build.
          yield* TestClock.setTime(10 * DAY);
          yield* writeCache(file, { lastSuccessMs: 10 * DAY, latest: '9.9.9' });
          expect(yield* check.notice).toBeUndefined();
          yield* check.checkIfDue('start');
          expect(requests).toEqual(['https://registry.npmjs.org/screw-bugs/next']);
          expect(yield* readCache(nextFile)).toEqual({
            lastAttemptMs: 10 * DAY,
            lastSuccessMs: 10 * DAY,
            latest: '0.1.1-next.58.g0123456',
          });
          // ...and the stable cache is left as it was.
          expect(yield* readCache(file)).toEqual({ lastSuccessMs: 10 * DAY, latest: '9.9.9' });
          expect(yield* check.notice).toBe(
            'screw-bugs 0.1.1-next.58.g0123456 is available (you have 0.1.1-next.57.gfa82ee8). ' +
              'To update, run `npm i -g screw-bugs@next` (ask the user first), then restart the ' +
              'MCP server.',
          );
          expect(yield* check.doctorCheck).toMatchObject({
            id: 'update',
            ok: false,
            fix: { command: 'npm i -g screw-bugs@next' },
          });
        }),
    ),
  );

  it.effect('a next build that is the newest says so', () =>
    withCheck(
      {
        version: '0.1.1-next.58.g0123456',
        answer: () => ({ status: 200, body: { version: '0.1.1-next.58.g0123456' } }),
      },
      (check) =>
        Effect.gen(function* () {
          yield* check.checkIfDue('start');
          expect(yield* check.notice).toBeUndefined();
          expect((yield* check.doctorCheck).detail).toBe('Up to date on the next channel');
        }),
    ),
  );

  it.effect('is off in CI and with SCREW_BUGS_UPDATE_CHECK=0: nothing fetched or said', () =>
    Effect.gen(function* () {
      for (const vars of [{ CI: 'true' }, { SCREW_BUGS_UPDATE_CHECK: '0' }]) {
        yield* withCheck({ vars }, (check, { requests, file }) =>
          Effect.gen(function* () {
            expect(check.enabled).toBe(false);
            yield* check.checkIfDue('start');
            expect(requests).toHaveLength(0);
            const fs = yield* FileSystem.FileSystem;
            expect(yield* fs.exists(file)).toBe(false);
            expect((yield* check.doctorCheck).detail).toBe('Update check off');
          }),
        );
      }
      const enabled = (vars: Record<string, string>) =>
        updateCheckEnabled.pipe(Effect.provide(env(vars)));
      expect(yield* enabled({})).toBe(true);
      expect(yield* enabled({ SCREW_BUGS_UPDATE_CHECK: '1' })).toBe(true);
      expect(yield* enabled({ SCREW_BUGS_UPDATE_CHECK: 'off' })).toBe(false);
      expect(yield* enabled({ CI: '1', SCREW_BUGS_UPDATE_CHECK: '1' })).toBe(false);
    }),
  );

  it.effect('tells doctor and the MCP server about a newer version, with the exact command', () =>
    withCheck({}, (check) =>
      Effect.gen(function* () {
        yield* check.checkIfDue('start');
        const sentence =
          'screw-bugs 0.4.0 is available (you have 0.3.2). To update, run ' +
          '`npm i -g screw-bugs@latest` (ask the user first), then restart the MCP server.';
        expect(yield* check.notice).toBe(sentence);
        const doctor = yield* check.doctorCheck;
        expect(doctor).toMatchObject({
          id: 'update',
          ok: false,
          severity: 'warning',
          detail: 'screw-bugs 0.4.0 is available (you have 0.3.2).',
          fix: { command: 'npm i -g screw-bugs@latest' },
        });
        // A warning: doctor stays ready, and says how to update in one more sentence.
        expect(
          formatDoctor({
            ok: true,
            checks: [{ id: 'node', ok: true, detail: 'Node 24.0.0' }, doctor],
          }),
        ).toBe(
          'Ready: Node 24.0.0. Warning: screw-bugs 0.4.0 is available (you have 0.3.2); to fix, ' +
            'run `npm i -g screw-bugs@latest` (Ask the user first, then restart the MCP server, ' +
            'which runs the old version until then).',
        );
      }),
    ),
  );

  it.effect('the CLI says it on stderr once a day, only to a terminal and never with --json', () =>
    Effect.gen(function* () {
      const said: Array<string> = [];
      const capture = {
        ...console,
        error: (...args: Array<unknown>) => said.push(args.join(' ')),
      };
      const saying = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provideService(Console.Console, capture));
      yield* saying(
        withCheck({}, (check) =>
          Effect.gen(function* () {
            yield* TestClock.setTime(DAY);
            yield* check.cliNotice(['runs']);
            expect(said).toEqual([]);
            yield* check.checkIfDue('start');
            yield* check.cliNotice(['runs', '--json']);
            yield* check.cliNotice(['mcp']);
            expect(said).toEqual([]);
            yield* check.cliNotice(['runs']);
            yield* check.cliNotice(['status', 'job-1']);
            expect(said).toEqual([
              'screw-bugs 0.4.0 is available (you have 0.3.2). To update, run ' +
                '`npm i -g screw-bugs@latest` (ask the user first), then restart any running ' +
                'MCP server.',
            ]);
            yield* TestClock.adjust(Duration.hours(24));
            yield* check.cliNotice(['runs']);
            expect(said).toHaveLength(2);
          }),
        ),
      );
      said.length = 0;
      yield* saying(
        withCheck({ stderrIsTerminal: false }, (check) =>
          Effect.gen(function* () {
            yield* check.checkIfDue('start');
            yield* check.cliNotice(['runs']);
            expect(said).toEqual([]);
          }),
        ),
      );
    }),
  );

  it.effect('the server loop never runs when the check is off or has no cache folder', () =>
    Effect.gen(function* () {
      const offs: ReadonlyArray<Record<string, string>> = [
        { CI: 'true' },
        { SCREW_BUGS_UPDATE_CHECK: '0' },
        // No cache folder: no XDG_CACHE_HOME and no home.
        { XDG_CACHE_HOME: '', HOME: '', USERPROFILE: '' },
      ];
      for (const vars of offs) {
        yield* withCheck({ vars }, (check, { requests }) =>
          Effect.gen(function* () {
            expect(check.active).toBe(false);
            const loop = yield* Effect.forkChild(check.serverLoop);
            // It ends at once, without the clock moving (a busy loop would never end).
            const ended = yield* Fiber.await(loop).pipe(
              Effect.timeoutOption(Duration.seconds(2)),
              TestClock.withLive,
            );
            expect(ended._tag).toBe('Some');
            expect(requests).toHaveLength(0);
            expect(yield* check.startCliCheck).toBe(Effect.void);
          }),
        );
      }
    }),
  );

  it.effect('a server whose cache cannot be written still waits between checks', () =>
    withCheck({ answer: () => 'offline' }, (check, { requests, file }) =>
      Effect.gen(function* () {
        // A file takes the cache folder's place: nothing can be saved.
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(path.dirname(file)), { recursive: true });
        yield* fs.writeFileString(path.dirname(file), '');
        yield* TestClock.setTime(10 * DAY);
        const loop = yield* Effect.forkChild(check.serverLoop);
        yield* until(Effect.sync(() => requests.length === 1));
        yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
        expect(requests).toHaveLength(1);
        yield* TestClock.adjust(Duration.hours(1));
        yield* until(Effect.sync(() => requests.length === 2));
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect('a CLI command waits for a due check until it ends, at most 3 s from its start', () =>
    Effect.gen(function* () {
      const ended = <A>(fiber: Fiber.Fiber<A>) =>
        until(Effect.sync(() => fiber.pollUnsafe() !== undefined));
      const stillWaiting = <A>(fiber: Fiber.Fiber<A>) =>
        Effect.gen(function* () {
          yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
          expect(fiber.pollUnsafe()).toBeUndefined();
        });

      // The registry answers at once: the wait ends with the check, without the clock moving.
      yield* withCheck({}, (check, { requests, file }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(10 * DAY);
          const wait = yield* check.startCliCheck;
          yield* Effect.forkChild(wait).pipe(Effect.flatMap(ended));
          expect(requests).toHaveLength(1);
          expect(yield* readCache(file)).toMatchObject({ lastSuccessMs: 10 * DAY });
        }),
      );

      // The registry never answers: the wait ends 3 s after the check started.
      yield* withCheck({ answer: () => 'hang' }, (check, { requests }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(10 * DAY);
          const wait = yield* check.startCliCheck;
          yield* until(Effect.sync(() => requests.length === 1));
          // The command took 2 s: 1 s of the wait is left.
          yield* TestClock.adjust(Duration.seconds(2));
          const waiting = yield* Effect.forkChild(wait);
          yield* stillWaiting(waiting);
          yield* TestClock.adjust(Duration.millis(Duration.toMillis(CLI_WAIT) - 2001));
          yield* stillWaiting(waiting);
          yield* TestClock.adjust(Duration.millis(1));
          yield* ended(waiting);
        }),
      );

      // No check due (the last success is under a day old): no check, and the wait ends as soon
      // as the cache is read, without the clock moving.
      yield* withCheck({}, (check, { requests, file }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(10 * DAY);
          yield* writeCache(file, { lastSuccessMs: 10 * DAY - HOUR, latest: '0.4.0' });
          const wait = yield* check.startCliCheck;
          yield* Effect.forkChild(wait).pipe(Effect.flatMap(ended));
          expect(requests).toHaveLength(0);
        }),
      );

      // Off: nothing starts.
      for (const vars of [{ CI: 'true' }, { SCREW_BUGS_UPDATE_CHECK: '0' }]) {
        yield* withCheck({ vars }, (check, { requests }) =>
          Effect.gen(function* () {
            expect(yield* check.startCliCheck).toBe(Effect.void);
            expect(requests).toHaveLength(0);
          }),
        );
      }
    }),
  );

  it.effect('a filesystem that stalls on writes never holds up the CLI past 3 s', () =>
    withCheck({}, (check, { requests }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(10 * DAY);
        const wait = yield* check.startCliCheck;
        yield* until(Effect.sync(() => requests.length === 1));
        const waiting = yield* Effect.forkChild(wait);
        // The registry has answered; the cache write never ends.
        yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(CLI_WAIT);
        yield* until(Effect.sync(() => waiting.pollUnsafe() !== undefined));
      }),
    ).pipe(Effect.provide(stalledWrites)),
  );

  it.effect('the CLI line gives up after 3 s when the filesystem stalls on writes', () =>
    Effect.gen(function* () {
      const real = yield* FileSystem.FileSystem;
      yield* withCheck({}, (check, { file }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(DAY);
          // The cache knows a newer version (written past the stalled filesystem).
          yield* writeCache(file, { lastSuccessMs: DAY, latest: '0.4.0' }).pipe(
            Effect.provideService(FileSystem.FileSystem, real),
          );
          const notice = yield* Effect.forkChild(check.cliNotice(['runs']));
          yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
          expect(notice.pollUnsafe()).toBeUndefined();
          yield* TestClock.adjust(CLI_WAIT);
          yield* until(Effect.sync(() => notice.pollUnsafe() !== undefined));
        }),
      ).pipe(Effect.provide(stalledWrites));
    }),
  );

  it.effect('an MCP server stops at once while its cache write stalls', () =>
    withCheck({}, (check, { requests }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(10 * DAY);
        const scope = yield* Scope.make();
        yield* Effect.forkIn(check.serverLoop, scope);
        yield* until(Effect.sync(() => requests.length === 1));
        yield* TestClock.withLive(Effect.sleep(Duration.millis(50)));
        // Shutting down interrupts the loop mid-write; it must not wait for the write.
        const closed = yield* Scope.close(scope, Exit.void).pipe(
          Effect.timeoutOption(Duration.seconds(2)),
          TestClock.withLive,
        );
        expect(closed._tag).toBe('Some');
      }),
    ).pipe(Effect.provide(stalledWrites)),
  );

  it.effect('a cache write cut short leaves no file a later check reads, and is cleaned up', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* tempRoot;
      const file = path.join(dir, CACHE_FILE);
      // Cut short after its temporary file was written, before the rename.
      const cut = yield* Effect.forkChild(
        writeCache(file, { lastSuccessMs: 1 }).pipe(
          Effect.provide(
            Layer.effect(
              FileSystem.FileSystem,
              FileSystem.FileSystem.useSync((real) => ({
                ...real,
                rename: () => Effect.never,
              })),
            ),
          ),
        ),
      );
      const temporaries = fs
        .readDirectory(dir)
        .pipe(Effect.map((names) => names.filter((name) => name.endsWith('.tmp'))));
      yield* until(
        temporaries.pipe(
          Effect.map((names) => names.length === 1),
          Effect.orDie,
        ),
      );
      yield* Fiber.interrupt(cut);
      expect(yield* readCache(file)).toEqual({});
      // A fresh one is kept (it may be another process's write in progress); an old one goes.
      yield* TestClock.setTime(yield* TestClock.withLive(Clock.currentTimeMillis));
      yield* writeCache(file, { lastSuccessMs: 2 });
      expect(yield* temporaries).toHaveLength(1);
      yield* TestClock.adjust(Duration.hours(2));
      yield* writeCache(file, { lastSuccessMs: 3 });
      expect(yield* temporaries).toHaveLength(0);
      expect(yield* readCache(file)).toEqual({ lastSuccessMs: 3 });
    }),
  );

  it.effect('finds the user cache folder for each system', () =>
    Effect.gen(function* () {
      const dir = (platform: string, vars: Record<string, string>) =>
        cacheDirFor(platform).pipe(Effect.provide(env(vars)));
      expect(yield* dir('linux', { XDG_CACHE_HOME: '/x/cache', HOME: '/home/u' })).toBe('/x/cache');
      expect(yield* dir('linux', { XDG_CACHE_HOME: 'relative', HOME: '/home/u' })).toBe(
        '/home/u/.cache',
      );
      expect(yield* dir('darwin', { HOME: '/Users/u' })).toBe('/Users/u/Library/Caches');
      expect(yield* dir('win32', { LOCALAPPDATA: 'C:/Users/u/AppData/Local' })).toBe(
        'C:/Users/u/AppData/Local',
      );
      expect(yield* dir('linux', {})).toBeUndefined();
    }),
  );

  it.effect('the cache folder lives outside the project and is made when needed', () =>
    withCheck({}, (check, { file, root }) =>
      Effect.gen(function* () {
        yield* check.checkIfDue('start');
        expect(file.startsWith(root)).toBe(false);
        const fs = yield* FileSystem.FileSystem;
        expect(yield* fs.exists(file)).toBe(true);
      }),
    ),
  );
});

describe('install method', () => {
  it('tells the install from where the package lives', () => {
    expect(classifyInstallPath('/home/u/.npm/_npx/1a2b/node_modules/screw-bugs')).toEqual({
      kind: 'npx',
    });
    expect(classifyInstallPath('/usr/local/lib/node_modules/screw-bugs')).toEqual({
      kind: 'global',
      manager: 'npm',
    });
    expect(
      classifyInstallPath('/home/u/.nvm/versions/node/v22.13.0/lib/node_modules/screw-bugs'),
    ).toEqual({ kind: 'global', manager: 'npm' });
    expect(
      classifyInstallPath('C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\screw-bugs'),
    ).toEqual({ kind: 'global', manager: 'npm' });
    expect(
      classifyInstallPath(
        '/home/u/.local/share/pnpm/global/5/.pnpm/screw-bugs@0.3.2/node_modules/screw-bugs',
      ),
    ).toEqual({ kind: 'global', manager: 'pnpm' });
    expect(classifyInstallPath('/work/app/node_modules/screw-bugs')).toEqual({
      kind: 'project',
      project: '/work/app',
    });
    expect(
      classifyInstallPath('/work/app/node_modules/.pnpm/screw-bugs@0.3.2/node_modules/screw-bugs'),
    ).toEqual({ kind: 'project', project: '/work/app' });
    expect(classifyInstallPath('C:\\work\\app\\node_modules\\screw-bugs')).toEqual({
      kind: 'project',
      project: 'C:\\work\\app',
    });
    expect(classifyInstallPath('/opt/screw-bugs')).toEqual({ kind: 'unknown' });
  });

  it('gives the exact command for each install, falling back to npm', () => {
    const command = (method: Parameters<typeof updateCommandFor>[0]) =>
      updateCommandFor(method, 'screw-bugs');
    expect(command({ kind: 'global', manager: 'npm' })).toEqual({
      command: 'npm i -g screw-bugs@latest',
      runs: 'shell',
    });
    expect(command({ kind: 'global', manager: 'pnpm' }).command).toBe(
      'pnpm add -g screw-bugs@latest',
    );
    expect(command({ kind: 'project', manager: 'pnpm', project: '/work/my app' }).command).toBe(
      "cd '/work/my app' && pnpm add -D screw-bugs@latest",
    );
    expect(command({ kind: 'npx' })).toEqual({
      command: 'npx -y screw-bugs@latest mcp',
      runs: 'config',
    });
    expect(command({ kind: 'git', root: '/src/screw-bugs' }).command).toBe(
      'cd /src/screw-bugs && git pull && pnpm build',
    );
    expect(command({ kind: 'unknown' }).command).toBe('npm i -g screw-bugs@latest');
    expect(registryUrl('@acme/screw-bugs')).toBe(
      'https://registry.npmjs.org/@acme%2Fscrew-bugs/latest',
    );
  });

  it('follows the next channel only for a next prerelease', () => {
    expect(channelOf('0.1.0')).toBe('latest');
    expect(channelOf('0.1.1-next.57.gfa82ee8')).toBe('next');
    expect(channelOf('0.1.1-next.57.g1234567')).toBe('next');
    expect(channelOf('0.2.0-rc.1')).toBe('latest');
    expect(channelOf('0.2.0-nextish.1')).toBe('latest');
    expect(channelOf('not a version')).toBe('latest');
    expect(cacheFileName('latest')).toBe(CACHE_FILE);
    expect(cacheFileName('next')).toBe('update-check-next.json');
    expect(registryUrl('screw-bugs', 'next')).toBe('https://registry.npmjs.org/screw-bugs/next');
    // Semver order: a later run number is newer, and the next patch's builds sort above the
    // stable version they come after.
    expect(newerThan('0.1.1-next.58.g0123456', '0.1.1-next.57.gfa82ee8')).toBe(
      '0.1.1-next.58.g0123456',
    );
    expect(newerThan('0.1.1-next.9.gaaaaaaa', '0.1.1-next.10.gbbbbbb')).toBeUndefined();
    expect(newerThan('0.1.1-next.1.gaaaaaaa', '0.1.0')).toBe('0.1.1-next.1.gaaaaaaa');
    expect(newerThan('0.1.1', '0.1.1-next.57.gfa82ee8')).toBe('0.1.1');
  });

  it('gives every command with @next for a next build', () => {
    const command = (method: Parameters<typeof updateCommandFor>[0]) =>
      updateCommandFor(method, 'screw-bugs', 'next');
    expect(command({ kind: 'npx' })).toEqual({
      command: 'npx -y screw-bugs@next mcp',
      runs: 'config',
    });
    expect(command({ kind: 'global', manager: 'npm' }).command).toBe('npm i -g screw-bugs@next');
    expect(command({ kind: 'global', manager: 'pnpm' }).command).toBe(
      'pnpm add -g screw-bugs@next',
    );
    expect(
      command({ kind: 'project', manager: 'pnpm', project: '/work/app', section: 'dependencies' })
        .command,
    ).toBe('cd /work/app && pnpm add screw-bugs@next');
    expect(command({ kind: 'unknown' }).command).toBe('npm i -g screw-bugs@next');
    expect(command({ kind: 'git', root: '/src/screw-bugs' }).command).toBe(
      'cd /src/screw-bugs && git pull && pnpm build',
    );
    const check = checkVersion(
      '0.1.1-next.57.gfa82ee8',
      { latest: '0.1.1-next.58.g0123456', lastSuccessMs: 1 },
      { kind: 'npx' },
      { enabled: true },
    );
    expect(check.fix?.action).toContain('`npx -y screw-bugs@next mcp`');
    expect(check.fix?.why).toBe(
      'npx keeps running the version it cached until the command asks for the newest next build.',
    );
  });

  it('words the npx case as a change to the MCP config', () => {
    const update = updateCommandFor({ kind: 'npx' }, 'screw-bugs');
    expect(updateSentence('0.4.0', '0.3.2', update)).toBe(
      "screw-bugs 0.4.0 is available (you have 0.3.2). To update, make the screw-bugs MCP server's " +
        'command `npx -y screw-bugs@latest mcp` in your MCP config (ask the user first), then ' +
        'restart the MCP server.',
    );
    const check = checkVersion(
      '0.3.2',
      { latest: '0.4.0', lastSuccessMs: 1 },
      { kind: 'npx' },
      {
        enabled: true,
      },
    );
    expect(check.fix?.command).toBeUndefined();
    expect(check.fix?.action).toContain('`npx -y screw-bugs@latest mcp`');
  });
});

describe('shell words', () => {
  it('quotes a POSIX path in single quotes, so nothing in it runs or expands', () => {
    expect(shellWord('/work/app')).toBe('/work/app');
    expect(shellWord('/work/my app')).toBe("'/work/my app'");
    expect(shellWord('/work/$(touch pwned)')).toBe("'/work/$(touch pwned)'");
    expect(shellWord('/work/`touch pwned`')).toBe("'/work/`touch pwned`'");
    expect(shellWord('/work/$HOME')).toBe("'/work/$HOME'");
    expect(shellWord("/work/it's")).toBe("'/work/it'\\''s'");
    expect(shellWord('/work/say "hi"')).toBe(`'/work/say "hi"'`);
    expect(shellWord('~/app')).toBe("'~/app'");
    expect(shellWord('/work/a\\b')).toBe("'/work/a\\b'");
  });

  it('runs the command in a POSIX folder with cd', () => {
    expect(updateCommandFor({ kind: 'git', root: '/src/$(touch pwned)' }, 'screw-bugs')).toEqual({
      command: "cd '/src/$(touch pwned)' && git pull && pnpm build",
      runs: 'shell',
    });
    expect(inFolder('/work/app', 'pnpm build')).toEqual({ command: 'cd /work/app && pnpm build' });
  });

  // In cmd, `cd "D:\app" && …` from a prompt on C: stays on C: and runs in the wrong project.
  it('never puts a Windows folder in the command: it names the folder to run it in', () => {
    for (const folder of [
      'D:\\work\\app',
      'D:\\work\\my app',
      'D:/work/app',
      "C:\\work\\it's & (more)",
      'C:\\work\\$(calc)',
      'C:\\work\\%PATH%',
      '\\\\server\\share\\app',
    ]) {
      expect(inFolder(folder, 'pnpm build')).toEqual({ command: 'pnpm build', cwd: folder });
    }

    const project = 'D:\\work\\my app';
    const method = { kind: 'project', manager: 'npm', project } as const;
    const update = updateCommandFor(method, 'screw-bugs');
    expect(update).toEqual({
      command: 'npm add -D screw-bugs@latest',
      cwd: project,
      runs: 'shell',
    });
    // The MCP server's instructions and the CLI's line.
    expect(updateSentence('0.4.0', '0.3.2', update)).toBe(
      'screw-bugs 0.4.0 is available (you have 0.3.2). To update, run ' +
        `\`npm add -D screw-bugs@latest\` in the folder ${project} (ask the user first), then ` +
        'restart the MCP server.',
    );
    // Doctor's fixes.
    const doctor = checkVersion('0.3.2', { latest: '0.4.0' }, method, { enabled: true });
    expect(doctor.fix?.command).toBe('npm add -D screw-bugs@latest');
    expect(doctor.fix?.action).toContain(`in the folder ${project}`);
    const rebuild = checkBuild({
      kind: 'rebuild',
      root: project,
      built: 'aaaaaaa',
      head: 'bbbbbbb',
    });
    expect(rebuild.fix?.command).toBe('pnpm build');
    expect(rebuild.fix?.action).toContain(`in the folder ${project}`);
    // A git checkout.
    expect(updateCommandFor({ kind: 'git', root: project }, 'screw-bugs')).toEqual({
      command: 'git pull && pnpm build',
      cwd: project,
      runs: 'shell',
    });
  });

  it('keeps the section of package.json the project lists screw-bugs in', () => {
    const add = (
      manager: 'npm' | 'pnpm' | 'yarn' | 'bun',
      section?: 'dependencies' | 'devDependencies' | 'optionalDependencies',
    ) =>
      updateCommandFor(
        { kind: 'project', manager, project: '/work/app', ...(section ? { section } : {}) },
        'screw-bugs',
      ).command;
    expect(add('pnpm', 'dependencies')).toBe('cd /work/app && pnpm add screw-bugs@latest');
    expect(add('pnpm', 'devDependencies')).toBe('cd /work/app && pnpm add -D screw-bugs@latest');
    expect(add('npm', 'optionalDependencies')).toBe('cd /work/app && npm add -O screw-bugs@latest');
    expect(add('yarn', 'optionalDependencies')).toBe(
      'cd /work/app && yarn add -O screw-bugs@latest',
    );
    expect(add('bun', 'optionalDependencies')).toBe(
      'cd /work/app && bun add --optional screw-bugs@latest',
    );
    // Not listed (installed by hand, or listed only by a workspace's root): a dev dependency.
    expect(add('npm')).toBe('cd /work/app && npm add -D screw-bugs@latest');
  });
});

layer(NodeServices.layer)('install detection', (it) => {
  it.effect('finds a checkout, and a project dependency with its package manager', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* fs.makeDirectory(path.join(root, '.git'));
      expect(yield* detectInstall(root, 'screw-bugs')).toEqual({ kind: 'git', root });

      const project = yield* tempRoot;
      const installed = path.join(project, 'node_modules', 'screw-bugs');
      yield* fs.makeDirectory(installed, { recursive: true });
      expect(yield* detectInstall(installed, 'screw-bugs')).toEqual({
        kind: 'project',
        manager: 'npm',
        project,
      });
      yield* fs.writeFileString(path.join(project, 'pnpm-lock.yaml'), '');
      expect(yield* detectInstall(installed, 'screw-bugs')).toEqual({
        kind: 'project',
        manager: 'pnpm',
        project,
      });
      const manifest = path.join(project, 'package.json');
      const sectionOf = (json: unknown) =>
        fs.writeFileString(manifest, JSON.stringify(json)).pipe(
          Effect.andThen(detectInstall(installed, 'screw-bugs')),
          Effect.map((method) => (method.kind === 'project' ? method.section : 'not a project')),
        );
      expect(yield* sectionOf({ dependencies: { 'screw-bugs': '^0.3.0' } })).toBe('dependencies');
      expect(yield* sectionOf({ devDependencies: { 'screw-bugs': '^0.3.0' } })).toBe(
        'devDependencies',
      );
      expect(
        yield* sectionOf({
          dependencies: { 'screw-bugs': '^0.3.0' },
          optionalDependencies: { 'screw-bugs': '^0.3.0' },
        }),
      ).toBe('optionalDependencies');
      expect(yield* sectionOf({ dependencies: { other: '1.0.0' } })).toBeUndefined();
      // A package.json that is not what it should be: as if screw-bugs were not listed.
      expect(yield* sectionOf({ dependencies: ['screw-bugs'] })).toBeUndefined();
      yield* fs.writeFileString(manifest, '{');
      expect(yield* detectInstall(installed, 'screw-bugs')).toEqual({
        kind: 'project',
        manager: 'pnpm',
        project,
      });
    }),
  );
});

const git = (cwd: string, ...args: Array<string>) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.string(
      ChildProcess.make(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { cwd },
      ),
    ),
  );

layer(NodeServices.layer)('stale builds', (it) => {
  const running = (version: string, build: BuildInfo | undefined) =>
    Layer.succeed(RunningBuild, { version, build });
  const info = (root: string, version: string) =>
    Layer.succeed(PackageInfo, { name: 'screw-bugs', version, engines: { node: '>=22' }, root });
  const writeBuild = (root: string, build: BuildInfo) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.join(root, 'dist'), { recursive: true });
      yield* fs.writeFileString(path.join(root, 'dist', BUILD_INFO_FILE), JSON.stringify(build));
    });
  const writeVersion = (root: string, version: string) =>
    Path.Path.use((path) =>
      FileSystem.FileSystem.use((fs) =>
        fs.writeFileString(path.join(root, 'package.json'), JSON.stringify({ version })),
      ),
    );

  it.effect('a server that loaded an older build must restart', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* writeVersion(root, '0.3.2');
      const old = { id: 'a', builtAt: '2026-11-04T10:00:00.000Z' };
      yield* writeBuild(root, old);
      const problem = (loaded: BuildInfo | undefined, version = '0.3.2') =>
        buildProblem({ kind: 'unknown' }).pipe(
          Effect.provide(Layer.merge(running(version, loaded), info(root, version))),
        );
      expect(yield* problem(old)).toBeUndefined();
      const rebuilt = { id: 'b', builtAt: '2026-11-04T12:00:00.000Z' };
      yield* writeBuild(root, rebuilt);
      const restart = yield* problem(old);
      expect(restart).toEqual({
        kind: 'restart',
        loaded: '2026-11-04T10:00:00.000Z',
        installed: '2026-11-04T12:00:00.000Z',
      });
      // Without stamps, a new version in package.json (an npm update under a running server).
      yield* writeVersion(root, '0.4.0');
      expect(yield* problem(undefined)).toEqual({
        kind: 'restart',
        loaded: '0.3.2',
        installed: '0.4.0',
      });
      const check = checkBuild(restart!);
      expect(check).toMatchObject({ id: 'update', ok: false, severity: 'warning' });
      expect(check.fix?.action).toBe(
        'Restart the screw-bugs MCP server (in Claude Code: run /mcp, pick screw-bugs, then Reconnect).',
      );
    }),
  );

  it.effect('a checkout whose dist/ was built from another commit needs pnpm build', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* writeVersion(root, '0.3.2');
      yield* git(root, 'init', '-q');
      yield* git(root, 'commit', '-q', '--allow-empty', '-m', 'one');
      const layers = Layer.merge(running('0.3.2', undefined), info(root, '0.3.2'));
      const problem = buildProblem({ kind: 'git', root }).pipe(Effect.provide(layers));
      // No stamp (built before stamps, or never built): nothing to compare.
      expect(yield* problem).toBeUndefined();
      yield* FileSystem.FileSystem.use((fs) =>
        fs.makeDirectory(`${root}/dist`, { recursive: true }),
      );
      yield* stampBuild(root);
      expect(yield* problem).toBeUndefined();
      yield* git(root, 'commit', '-q', '--allow-empty', '-m', 'two');
      const head = (yield* git(root, 'rev-parse', 'HEAD')).trim();
      const rebuild = yield* problem;
      expect(rebuild).toMatchObject({ kind: 'rebuild', root, head: head.slice(0, 7) });
      const check = checkBuild(rebuild!);
      expect(check.fix?.command).toBe(`cd ${root} && pnpm build`);
      expect(check.detail).toContain(`but the checkout in ${root} is at ${head.slice(0, 7)}`);
      // An npm install of a build stamped in a checkout is not compared with any checkout.
      expect(
        yield* buildProblem({ kind: 'global', manager: 'npm' }).pipe(Effect.provide(layers)),
      ).toBeUndefined();
    }),
  );
});
