import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import {
  Clock,
  ConfigProvider,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Schema,
} from 'effect';
import { renameSync, writeFileSync } from 'node:fs';
import { ExitCode } from '../src/cli/exit-codes.js';
import { detectInstall, updateCommandFor, VERSION_MARK } from '../src/cli/install-method.js';
import { linkRegistry } from '../src/cli/link-registry.js';
import { LoginService, LoginServiceFailed, type ServiceProgram } from '../src/cli/login-service.js';
import { Operations } from '../src/cli/operations.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { processes } from '../src/cli/process-id.js';
import { PlaywrightDownloads } from '../src/cli/setup.js';
import { type Activation, lastingNode, pathLine, UserInstall } from '../src/cli/user-install.js';
import type { DoctorReport } from '../src/schema/index.js';
import { tempRoot } from './fakes.js';

const readJson = (file: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))),
  );

/**
 * What the `npm` below installs as screw-bugs: its command says its version, and writes down what
 * it is activated with (a real one switches to itself then, which `activate`'s tests do).
 */
const COMMAND = `
import { appendFileSync, readFileSync, symlinkSync } from 'node:fs';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (process.argv[2] === '--version') console.log(JSON.stringify({ version }, null, 2));
else {
  const input = JSON.parse(process.argv[3]);
  appendFileSync(input.home + '/activated', version + ' ' + JSON.stringify(input) + '\\n');
  process.exitCode = version === '3.0.0' ? 11 : 0;
}
`;

/** An `npm` with the newest version in `newest`; it cannot install 9.9.9. */
const fakeNpm = (newest: string) => `#!/usr/bin/env node
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
if (process.argv[2] === 'view') { console.log(${JSON.stringify(newest)}); process.exit(0); }
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
const version = dependencies['screw-bugs'];
if (version === '9.9.9') { process.exit(1); }
mkdirSync('node_modules/screw-bugs/bin', { recursive: true });
writeFileSync('node_modules/screw-bugs/package.json', JSON.stringify({ type: 'module', version }));
writeFileSync('node_modules/screw-bugs/bin/screw-bugs.js', ${JSON.stringify(COMMAND)});
`;

const ready: DoctorReport = {
  ok: true,
  checks: [
    { id: 'video', ok: true, detail: '' },
    { id: 'update', ok: false, severity: 'warning', detail: 'an older build' },
  ],
};

/** A user with a home folder, and the screw-bugs of `version` running as them. */
const user = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.realPath(yield* tempRoot);
  const home = path.join(folder, 'share', 'screw-bugs');
  const bin = path.join(folder, '.local', 'bin');
  const npm = path.join(folder, 'npm');
  const registry = yield* linkRegistry(home);
  /** The link service: what it runs, and which versions do not start. */
  const service = {
    program: undefined as ServiceProgram | undefined,
    available: true,
    broken: new Set<string>(),
    onInstall: Effect.void as Effect.Effect<void>,
  };

  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const manager = Layer.succeed(LoginService, {
    available: Effect.sync(() => service.available),
    install: (program) =>
      Effect.gen(function* () {
        service.program = program;
        const version = path.basename(yield* fs.readLink(path.join(home, 'current')));
        yield* service.onInstall;
        if (service.broken.has(version)) return;
        yield* registry.setRunning({ version, startedAt: yield* Clock.currentTimeMillis });
      }).pipe(
        Effect.provide(services),
        Effect.mapError((error) => new LoginServiceFailed({ message: error.message })),
      ),
    start: Effect.void,
    remove: Effect.sync(() => (service.program = undefined)),
    running: Effect.sync(() => service.program !== undefined),
    lingerCommand: Effect.succeed(undefined),
  });

  const as = (
    version: string,
    options: {
      readonly env?: Record<string, string>;
      readonly newest?: string;
      /** Whether a process runs, for the lock. */
      readonly isRunning?: (pid: number) => boolean;
      readonly files?: FileSystem.FileSystem;
    } = {},
  ) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(npm, fakeNpm(options.newest ?? version));
      yield* fs.chmod(npm, 0o755);
      // Exactly these variables, whatever the environment of the test process.
      const env = Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({
          env: {
            HOME: folder,
            PATH: `/x/node_modules/.bin:${bin}:/usr/bin`,
            SCREW_BUGS_REPORT_HOST: '127.0.0.1',
            NODE_OPTIONS: '--require /gone.js',
            HTTPS_PROXY: 'http://proxy',
            ...options.env,
          },
        }),
      );
      const service = yield* UserInstall.use(Effect.succeed).pipe(
        Effect.provide(
          UserInstall.layer(home, {
            node: process.execPath,
            npm,
            startWait: Duration.millis(500),
            processes: { ...processes, isRunning: options.isRunning ?? processes.isRunning },
          }).pipe(
            Layer.provide(
              Layer.mergeAll(
                manager,
                Layer.succeed(Operations, {
                  doctor: Effect.succeed(ready),
                } as unknown as Operations['Service']),
                Layer.succeed(PlaywrightDownloads, { download: () => Effect.succeed(true) }),
                Layer.succeed(FileSystem.FileSystem, options.files ?? fs),
                Layer.succeed(PackageInfo, {
                  name: 'screw-bugs',
                  version,
                  engines: { node: '>=22' },
                  root: path.join(home, 'versions', version, 'node_modules', 'screw-bugs'),
                }),
              ),
            ),
          ),
        ),
        env,
      );
      return {
        undecided: env(service.undecided),
        install: (input: Parameters<typeof service.install>[0]) => env(service.install(input)),
        activate: (input: Activation) => env(service.activate(input)),
        uninstall: env(service.uninstall),
      };
    });

  /** Puts the version there and has it switch to itself. */
  const activate = (
    version: string,
    input: Partial<Activation> = {},
    options: Parameters<typeof as>[1] = {},
  ) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.join(home, 'versions', version, 'node_modules', 'screw-bugs'), {
        recursive: true,
      });
      return yield* (yield* as(version, options)).activate({
        downloads: false,
        json: true,
        ...input,
        home,
      });
    });

  const current = fs.readLink(path.join(home, 'current')).pipe(
    Effect.map(path.basename),
    Effect.orElseSucceed(() => undefined),
  );
  const activated = fs.readFileString(path.join(home, 'activated')).pipe(
    Effect.map((text) =>
      text
        .trim()
        .split('\n')
        .map((line) => line.split(' ')[0]),
    ),
    Effect.orElseSucceed(() => []),
  );
  return { fs, path, folder, home, bin, registry, service, as, activate, current, activated };
});

const input = { downloads: false, json: true };

/**
 * `fs` whose renames to `target` say when they are asked for and happen a little later; as Node's,
 * also when nobody waits for them any more.
 */
const lateRename = (
  fs: FileSystem.FileSystem,
  target: string | RegExp,
  reached: Deferred.Deferred<void>,
): FileSystem.FileSystem => ({
  ...fs,
  rename: (from, to) =>
    (typeof target === 'string' ? to !== target : !target.test(to))
      ? fs.rename(from, to)
      : Effect.andThen(Effect.sleep(Duration.millis(200)), fs.rename(from, to)).pipe(
          Effect.forkDetach({ startImmediately: true }),
          Effect.tap(() => Deferred.succeed(reached, undefined)),
          Effect.flatMap(Fiber.join),
        ),
});

/** A lock's owner that was killed: no process has an ID this high. */
const KILLED = '2147483647-abc';

layer(NodeServices.layer, { excludeTestServices: true })('install and update', (it) => {
  it.effect.skipIf(process.platform === 'win32')(
    'downloads the version into a folder of its own once, and has it activate itself',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, as, activated } = yield* user;
        const install = yield* as('1.0.0');
        expect(yield* install.install({ ...input, links: true })).toEqual({ code: 0 });
        const folder = path.join(home, 'versions', '1.0.0');
        expect(yield* fs.exists(path.join(folder, VERSION_MARK))).toBe(true);
        const activation = yield* fs.readFileString(path.join(home, 'activated'));
        expect(activation).toContain(
          `1.0.0 {"downloads":false,"json":true,"links":true,"home":"${home}","lock":"${process.pid}-`,
        );
        // Again: the same folder, not downloaded a second time.
        yield* fs.writeFileString(path.join(folder, 'kept'), '');
        yield* install.install(input);
        expect(yield* fs.exists(path.join(folder, 'kept'))).toBe(true);
        expect(yield* activated).toEqual(['1.0.0', '1.0.0']);
        expect(yield* fs.exists(path.join(home, 'install.lock'))).toBe(false);
        // That copy knows how it was installed.
        const root = path.join(folder, 'node_modules', 'screw-bugs');
        const method = yield* detectInstall(root, 'screw-bugs');
        expect(method).toEqual({ kind: 'user', home });
        expect(updateCommandFor(method, 'screw-bugs').command).toBe('screw-bugs update');
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'downloads a copy that no longer runs again, beside the one in use',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, as, activate } = yield* user;
        yield* (yield* as('1.0.0')).install(input);
        yield* activate('1.0.0');
        const inUse = path.join(home, 'versions', '1.0.0');
        yield* fs.remove(path.join(inUse, 'node_modules', 'screw-bugs', 'package.json'));
        expect(yield* (yield* as('1.0.0')).install(input)).toEqual({ code: 0 });
        const versions = yield* fs.readDirectory(path.join(home, 'versions'));
        expect(versions).toHaveLength(2);
        expect(versions).toContain('1.0.0');
      }),
  );

  it.effect.skipIf(process.platform === 'win32')('changes nothing when npm fails', () =>
    Effect.gen(function* () {
      const { fs, path, home, as, activated } = yield* user;
      const error = yield* (yield* as('9.9.9')).install(input).pipe(Effect.flip);
      expect(error).toMatchObject({ code: ExitCode.InstallFailed });
      expect(error.message).toContain('npm could not install screw-bugs@9.9.9');
      expect(yield* fs.readDirectory(path.join(home, 'versions'))).toEqual([]);
      expect(yield* fs.exists(path.join(home, 'install.lock'))).toBe(false);
      expect(yield* activated).toEqual([]);
    }),
  );

  it.effect.skipIf(process.platform === 'win32')('update goes to a newer version only', () =>
    Effect.gen(function* () {
      const { fs, path, home, as, activate, activated } = yield* user;
      const missing = yield* (yield* as('1.0.0'))
        .install({ ...input, update: true })
        .pipe(Effect.flip);
      expect(missing).toMatchObject({ code: ExitCode.Usage, reason: 'not_installed' });
      expect(missing.message).toContain('npx -y screw-bugs@latest install');

      yield* activate('2.0.0');
      const update = (newest: string) =>
        Effect.flatMap(as('2.0.0', { newest }), (it) => it.install({ ...input, update: true }));
      expect(yield* update('2.0.0')).toEqual({ upToDate: '2.0.0' });
      // npm can still say an older one for a while after a release.
      expect(yield* update('1.9.0')).toEqual({ upToDate: '2.0.0' });
      expect(yield* activated).toEqual([]);
      expect(yield* update('2.1.0')).toEqual({ code: 0 });
      expect(yield* activated).toEqual(['2.1.0']);
      // One that could not take over is not kept.
      expect(yield* update('3.0.0')).toEqual({ code: ExitCode.InstallFailed });
      expect(yield* fs.exists(path.join(home, 'versions', '3.0.0'))).toBe(false);
    }),
  );

  it.effect.skipIf(process.platform === 'win32')('runs one at a time', () =>
    Effect.gen(function* () {
      const { fs, path, home, as } = yield* user;
      const lock = path.join(home, 'install.lock');
      yield* fs.makeDirectory(lock, { recursive: true });
      // One that runs, for however long.
      yield* fs.writeFileString(path.join(lock, `${process.pid}-abc`), '');
      const long = new Date(0);
      yield* fs.utimes(lock, long, long);
      const install = yield* as('1.0.0');
      const error = yield* install.install(input).pipe(Effect.flip);
      expect(error).toMatchObject({ reason: 'busy' });
      expect(error.message).toContain(lock);
      expect(yield* fs.readDirectory(lock)).toEqual([`${process.pid}-abc`]);
      // Left by one that was killed.
      yield* fs.rename(path.join(lock, `${process.pid}-abc`), path.join(lock, KILLED));
      const both = yield* Effect.all(
        [install.install(input).pipe(Effect.result), install.install(input).pipe(Effect.result)],
        { concurrency: 'unbounded' },
      );
      // Of two that find it, one goes ahead.
      expect(both.map((result) => result._tag).sort()).toEqual(['Failure', 'Success']);
      const left = (yield* fs.readDirectory(home)).filter((file) => file.includes('lock'));
      expect(left).toEqual([]);
    }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'leaves the lock of another alone when it saw the one before it',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, as } = yield* user;
        const lock = path.join(home, 'install.lock');
        yield* fs.makeDirectory(lock, { recursive: true });
        yield* fs.writeFileString(path.join(lock, KILLED), '');
        const live = `${process.pid}-live`;
        const install = yield* as('1.0.0', {
          // Between its look at the owner and its next step, that one is long replaced.
          isRunning: () => {
            renameSync(path.join(lock, KILLED), path.join(lock, live));
            return false;
          },
        });
        const error = yield* install.install(input).pipe(Effect.flip);
        expect(error).toMatchObject({ reason: 'busy' });
        expect(yield* fs.readDirectory(lock)).toEqual([live]);
        expect(yield* fs.readDirectory(home)).toEqual(['install.lock']);
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'updates what is installed once it has the lock, not what was before',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, as, activate, activated } = yield* user;
        yield* activate('1.0.0');
        const lock = path.join(home, 'install.lock');
        yield* fs.makeDirectory(lock);
        yield* fs.writeFileString(path.join(lock, KILLED), '');
        const receipt = JSON.stringify({ version: '2.0.0', replaced: {} });
        const install = yield* as('1.0.0', {
          newest: '1.1.0',
          isRunning: () => {
            writeFileSync(path.join(home, 'install.json'), receipt);
            return false;
          },
        });
        expect(yield* install.install({ ...input, update: true })).toEqual({ upToDate: '2.0.0' });
        expect(yield* activated).toEqual([]);
      }),
  );

  it.effect('says what to run where there is no user folder', () =>
    Effect.gen(function* () {
      const install = yield* UserInstall.use((user) => user.install(input)).pipe(
        Effect.provide(
          UserInstall.layer(undefined, { node: process.execPath }).pipe(
            Layer.provide(
              Layer.mergeAll(
                LoginService.layer('win32'),
                Layer.succeed(Operations, {} as Operations['Service']),
                Layer.succeed(PlaywrightDownloads, { download: () => Effect.succeed(true) }),
                PackageInfo.layer,
              ),
            ),
          ),
        ),
        Effect.flip,
      );
      expect(install.message).toContain('npm i -g screw-bugs@latest');
    }),
  );
});

layer(NodeServices.layer, { excludeTestServices: true })('activating a version', (it) => {
  it.effect.skipIf(process.platform === 'win32')(
    'switches to it, makes the command, starts the link service and remembers the answer',
    () =>
      Effect.gen(function* () {
        const { path, home, bin, fs, registry, service, as, activate, current } = yield* user;
        expect(yield* (yield* as('1.0.0')).undecided).toBe(true);
        const result = yield* activate('1.0.0', { links: true });
        expect(yield* current).toBe('1.0.0');
        const launcher = path.join(bin, 'screw-bugs');
        const main = path.join(home, 'current', 'node_modules', 'screw-bugs');
        expect(yield* fs.readLink(launcher)).toBe(path.join(main, 'bin', 'screw-bugs.js'));
        expect(result).toMatchObject({
          version: '1.0.0',
          launcher: { path: launcher, change: 'linked' },
          links: { state: 'on' },
        });
        // The checks made before the switch say nothing true about it.
        expect(result.doctor.checks.map(({ id }) => id)).toEqual(['video']);

        // It runs whichever version is in use, with this machine's settings and no project's.
        expect(service.program?.command.slice(-3)).toEqual([
          path.join(main, 'dist', 'cli', 'main.js'),
          '__serve-links',
          home,
        ]);
        expect(service.program?.environment).toEqual({
          HOME: path.dirname(path.dirname(bin)),
          PATH: `${bin}:/usr/bin`,
          HTTPS_PROXY: 'http://proxy',
        });
        expect(yield* registry.isOn).toBe(true);
        expect(yield* readJson(path.join(home, 'install.json'))).toEqual({
          version: '1.0.0',
          links: true,
          launcher,
          replaced: {},
        });
        expect(yield* (yield* as('1.0.0')).undecided).toBe(false);

        // An update keeps the answer, and the version it replaced for a while.
        const updated = yield* activate('1.1.0');
        expect(updated).toMatchObject({ previous: '1.0.0', links: { state: 'on' } });
        expect(yield* current).toBe('1.1.0');
        expect(yield* fs.exists(path.join(home, 'versions', '1.0.0'))).toBe(true);
        // Then the answer changes.
        expect((yield* activate('1.1.0', { links: false })).links).toEqual({ state: 'off' });
        expect(service.program).toBeUndefined();
        expect(yield* registry.isOn).toBe(false);
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'goes back to the version before when the link service does not start on it',
    () =>
      Effect.gen(function* () {
        const { path, home, registry, service, activate, current } = yield* user;
        yield* activate('1.0.0', { links: true });
        service.broken.add('2.0.0');
        const error = yield* activate('2.0.0').pipe(Effect.flip);
        expect(error).toMatchObject({ code: ExitCode.InstallFailed, reason: 'link_service' });
        expect(error.message).toContain('screw-bugs 1.0.0 is still the one installed');
        expect(yield* current).toBe('1.0.0');
        expect(service.program).toBeDefined();
        expect(yield* registry.isOn).toBe(true);
        expect(yield* readJson(path.join(home, 'install.json'))).toMatchObject({
          version: '1.0.0',
        });
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'goes back when it is told to stop halfway, or cannot write down what it did',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, service, activate, current } = yield* user;
        yield* activate('1.0.0', { links: true });
        service.broken.add('2.0.0');
        const halfway = yield* activate('2.0.0').pipe(Effect.forkScoped);
        while ((yield* current) !== '2.0.0') yield* Effect.sleep(Duration.millis(5));
        yield* Fiber.interrupt(halfway);
        expect(yield* current).toBe('1.0.0');
        expect(service.program).toBeDefined();

        // Something is in the receipt's place once the version is switched.
        const receipt = path.join(home, 'install.json');
        const text = yield* fs.readFileString(receipt);
        service.onInstall = Effect.suspend(() => {
          service.onInstall = Effect.void;
          return fs
            .remove(receipt)
            .pipe(
              Effect.andThen(fs.makeDirectory(path.join(receipt, 'x'), { recursive: true })),
              Effect.orDie,
            );
        });
        const error = yield* activate('3.0.0').pipe(Effect.flip);
        expect(error.message).toContain('screw-bugs 1.0.0 is still the one installed');
        expect(yield* current).toBe('1.0.0');
        yield* fs.remove(receipt, { recursive: true });
        yield* fs.writeFileString(receipt, text);
        expect((yield* activate('3.0.0')).previous).toBe('1.0.0');
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'is done or undone, never both, when it is told to stop as a file changes',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, activate, current } = yield* user;
        yield* activate('1.0.0');
        for (const file of ['current', 'install.json']) {
          const reached = yield* Deferred.make<void>();
          const files = lateRename(fs, path.join(home, file), reached);
          const running = yield* activate('2.0.0', {}, { files }).pipe(Effect.forkScoped);
          yield* Deferred.await(reached);
          yield* Fiber.interrupt(running);
          yield* Effect.sleep(Duration.millis(400));
          expect(yield* readJson(path.join(home, 'install.json'))).toMatchObject({
            version: yield* current,
          });
          yield* activate('1.0.0');
        }
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'holds the lock itself, also when the installer that started it was killed',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, service, as, activate, current } = yield* user;
        const lock = path.join(home, 'install.lock');
        yield* fs.makeDirectory(lock, { recursive: true });
        yield* fs.writeFileString(path.join(lock, KILLED), '');
        const [reached, go] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
        service.onInstall = Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Deferred.await(go)),
        );
        const activation = { links: true, lock: KILLED };
        const running = yield* activate('1.0.0', activation).pipe(Effect.forkScoped);
        yield* Deferred.await(reached);
        const other = yield* as('2.0.0');
        expect(yield* other.install(input).pipe(Effect.flip)).toMatchObject({ reason: 'busy' });
        expect(yield* other.uninstall.pipe(Effect.flip)).toMatchObject({ reason: 'busy' });
        yield* Deferred.succeed(go, undefined);
        yield* Fiber.join(running);
        expect(yield* current).toBe('1.0.0');
        // Back with the one that was killed, so the next takes it; then this one is too late.
        expect(yield* fs.readDirectory(lock)).toEqual([KILLED]);
        expect(yield* other.install(input)).toEqual({ code: 0 });
        const late = yield* activate('3.0.0', activation).pipe(Effect.flip);
        expect(late).toMatchObject({ reason: 'busy' });
        expect(yield* current).toBe('1.0.0');
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'leaves nothing on when the link service does not start on a first install',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, registry, service, activate, current } = yield* user;
        service.broken.add('1.0.0');
        const error = yield* activate('1.0.0', { links: true }).pipe(Effect.flip);
        expect(error.message).toContain('`screw-bugs install --no-keep-links`');
        expect(yield* current).toBeUndefined();
        expect(service.program).toBeUndefined();
        expect(yield* registry.isOn).toBe(false);
        expect(yield* fs.exists(path.join(home, 'install.json'))).toBe(false);
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'starts no link service unasked, in CI or without a service manager',
    () =>
      Effect.gen(function* () {
        const { registry, service, activate } = yield* user;
        expect((yield* activate('1.0.0')).links).toEqual({ state: 'undecided' });
        const ci = yield* activate('1.0.0', { links: true }, { env: { CI: 'true' } });
        expect(ci.links).toEqual({ state: 'unavailable' });
        service.available = false;
        expect((yield* activate('1.0.0')).links).toEqual({ state: 'unavailable' });
        expect(service.program).toBeUndefined();
        expect(yield* registry.isOn).toBe(false);
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'leaves a command that is not its own alone, and says which one runs',
    () =>
      Effect.gen(function* () {
        const { fs, path, bin, activate } = yield* user;
        const launcher = path.join(bin, 'screw-bugs');
        yield* fs.makeDirectory(bin, { recursive: true });
        yield* fs.writeFileString(launcher, 'mine');
        const result = yield* activate('1.0.0');
        expect(result.launcher).toEqual({ path: launcher, change: 'kept', onPath: false });
        expect(yield* fs.readFileString(launcher)).toBe('mine');
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'keeps the version before also when the one in use is installed again',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, activate } = yield* user;
        yield* activate('1.0.0');
        yield* activate('1.1.0');
        const receipt = path.join(home, 'install.json');
        const replaced = { '0.8.0': 1, '0.9.0': 2, '1.0.0': 3 };
        for (const version of Object.keys(replaced))
          yield* fs.makeDirectory(path.join(home, 'versions', version), { recursive: true });
        yield* fs.writeFileString(receipt, JSON.stringify({ version: '1.1.0', replaced }));
        yield* activate('1.1.0', { links: false });
        expect((yield* fs.readDirectory(path.join(home, 'versions'))).sort()).toEqual([
          '1.0.0',
          '1.1.0',
        ]);
        expect(yield* readJson(receipt)).toMatchObject({ replaced: { '1.0.0': 3 } });
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'removes versions replaced over a week ago, except the one before',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, activate } = yield* user;
        yield* activate('1.0.0');
        yield* activate('1.1.0');
        const receipt = path.join(home, 'install.json');
        yield* fs.writeFileString(
          receipt,
          JSON.stringify({
            version: '1.1.0',
            replaced: { '1.0.0': 1, '../../..': 1, '..': 1, '.': 1 },
          }),
        );
        yield* activate('1.2.0');
        expect((yield* fs.readDirectory(path.join(home, 'versions'))).sort()).toEqual([
          '1.1.0',
          '1.2.0',
        ]);
      }),
  );
});

layer(NodeServices.layer, { excludeTestServices: true })('uninstall', (it) => {
  it.effect.skipIf(process.platform === 'win32')(
    'removes what install made, keeps the runs and says where they are',
    () =>
      Effect.gen(function* () {
        const { fs, path, folder, home, bin, registry, service, as, activate } = yield* user;
        yield* activate('1.0.0', { links: true });
        const project = path.join(folder, 'project');
        const root = path.join(project, '.screw-bugs', 'runs');
        yield* fs.makeDirectory(root, { recursive: true });
        yield* registry.add({ root, settings: {} }, 'job');
        yield* registry.add({ root, settings: { SCREW_BUGS_HTTPS: '0' } }, 'job');
        const result = yield* (yield* as('1.0.0')).uninstall;
        expect(result).toMatchObject({ installed: true, version: '1.0.0', projects: [project] });
        expect(service.program).toBeUndefined();
        expect(yield* fs.exists(home)).toBe(false);
        expect(yield* fs.readDirectory(bin)).toEqual([]);
        expect(yield* fs.exists(root)).toBe(true);
        expect(yield* (yield* as('1.0.0')).uninstall).toEqual({
          installed: false,
          removed: [],
          projects: [],
        });
      }),
  );

  it.effect.skipIf(process.platform === 'win32')(
    'touches nothing of an install that follows one told to stop',
    () =>
      Effect.gen(function* () {
        const { fs, path, home, as, activate, current } = yield* user;
        yield* activate('1.0.0');
        const reached = yield* Deferred.make<void>();
        // The empty folder, moved away to be removed.
        const files = lateRename(fs, /screw-bugs\.\d+-[0-9a-z]+$/, reached);
        const running = yield* (yield* as('1.0.0', { files })).uninstall.pipe(Effect.forkScoped);
        yield* Deferred.await(reached);
        yield* Fiber.interrupt(running);
        yield* activate('2.0.0');
        yield* Effect.sleep(Duration.millis(400));
        expect(yield* current).toBe('2.0.0');
        expect(yield* fs.exists(path.join(home, 'install.json'))).toBe(true);
      }),
  );

  it.effect.skipIf(process.platform === 'win32')('keeps what it did not make', () =>
    Effect.gen(function* () {
      const { fs, path, home, bin, as, activate } = yield* user;
      yield* activate('1.0.0');
      const launcher = path.join(bin, 'screw-bugs');
      yield* fs.remove(launcher);
      yield* fs.writeFileString(launcher, 'mine');
      yield* fs.writeFileString(path.join(home, 'note'), 'mine');
      const { removed } = yield* (yield* as('1.0.0')).uninstall;
      expect(removed).not.toContain(launcher);
      expect(yield* fs.readFileString(launcher)).toBe('mine');
      expect(yield* fs.readDirectory(home)).toEqual(['note']);
    }),
  );
});

describe('paths that last', () => {
  it('names Homebrew’s Node by the path its upgrades keep', () => {
    expect(lastingNode('/opt/homebrew/Cellar/node/24.1.0/bin/node')).toBe(
      '/opt/homebrew/opt/node/bin/node',
    );
    expect(lastingNode('/usr/local/Cellar/node@22/22.1.0_1/bin/node')).toBe(
      '/usr/local/opt/node@22/bin/node',
    );
    expect(lastingNode('/usr/bin/node')).toBe('/usr/bin/node');
  });

  it('puts a folder on the PATH as one word', () => {
    expect(pathLine('/home/a b/.local/bin')).toBe(`export PATH='/home/a b/.local/bin':"$PATH"`);
  });
});
