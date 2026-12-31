import { Context, Data, Duration, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { envPath, writeAtomically } from './link-registry.js';

/**
 * One program the operating system starts when the user logs in and starts again when it ends: the
 * link service (`src/cli/link-service.ts`), as a systemd user service on Linux or a launchd agent on
 * macOS. Nowhere else: a container or a system without a user manager has `available` false.
 */

/** What to run. */
export interface ServiceProgram {
  /** The program and its arguments; the program as an absolute path. */
  readonly command: ReadonlyArray<string>;
  readonly environment: Readonly<Record<string, string>>;
}

/** The service manager refused, in its own words. */
export class LoginServiceFailed extends Data.TaggedError('LoginServiceFailed')<{
  readonly message: string;
}> {}

/** How long the program may take to end when told to: the uploads it finishes first. */
export const STOP_TIMEOUT = Duration.minutes(2);

/** How long a question to the service manager may take, and a restart, which waits for the end. */
const ASK_TIMEOUT = Duration.seconds(5);
const RESTART_TIMEOUT = Duration.sum(STOP_TIMEOUT, Duration.seconds(15));

export const SYSTEMD_UNIT = 'screw-bugs-links.service';
export const LAUNCHD_LABEL = 'dev.screwbugs.links';

/** A word of a systemd unit file, in quotes: nothing in it is expanded or splits it. */
const systemdWord = (text: string) =>
  `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;

/** The systemd user unit for `program`. */
export const systemdUnit = (program: ServiceProgram) =>
  [
    '# Written by `screw-bugs install`; `screw-bugs uninstall` removes it.',
    '[Unit]',
    'Description=screw-bugs report links',
    // Never given up on; one that keeps ending is started less and less often.
    'StartLimitIntervalSec=0',
    '',
    '[Service]',
    // Only the command line expands `$NAME`.
    `ExecStart=${program.command.map((word) => systemdWord(word).replaceAll('$', '$$$$')).join(' ')}`,
    ...Object.entries(program.environment).map(
      ([name, value]) => `Environment=${systemdWord(`${name}=${value}`)}`,
    ),
    'Restart=always',
    'RestartSec=1',
    'RestartSteps=5',
    'RestartMaxDelaySec=60',
    // What screw-bugs ends with when it was told to stop (`ExitCode.Interrupted`).
    'SuccessExitStatus=130',
    `TimeoutStopSec=${Duration.toSeconds(STOP_TIMEOUT)}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');

const xml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The launchd agent for `program`. */
export const launchdPlist = (program: ServiceProgram) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<!-- Written by `screw-bugs install`; `screw-bugs uninstall` removes it. -->',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${LAUNCHD_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...program.command.map((word) => `    <string>${xml(word)}</string>`),
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...Object.entries(program.environment).map(
      ([name, value]) => `    <key>${xml(name)}</key><string>${xml(value)}</string>`,
    ),
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    '  <key>ProcessType</key><string>Background</string>',
    `  <key>ExitTimeOut</key><integer>${Duration.toSeconds(STOP_TIMEOUT)}</integer>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');

export class LoginService extends Context.Service<
  LoginService,
  {
    /** Whether this machine has a service manager for the user, which answers. */
    readonly available: Effect.Effect<boolean>;
    /** Writes the service's file, has it start at login, and starts it (again) now. */
    readonly install: (program: ServiceProgram) => Effect.Effect<void, LoginServiceFailed>;
    /** Asks for it to run, not waiting until it does; nothing when it runs already. */
    readonly start: Effect.Effect<void>;
    /** Stops it and removes its file; nothing when there is none. */
    readonly remove: Effect.Effect<void, LoginServiceFailed>;
    readonly running: Effect.Effect<boolean>;
    /**
     * The command that keeps it running while the user is logged out, when it ends then and there
     * is such a command (systemd's lingering).
     */
    readonly lingerCommand: Effect.Effect<string | undefined>;
  }
>()('screw-bugs/LoginService') {
  /** `platform` is `process.platform`; `commands` are for tests. */
  static readonly layer = (
    platform: string,
    commands = { systemctl: 'systemctl', loginctl: 'loginctl', launchctl: 'launchctl' },
  ) =>
    Layer.effect(
      LoginService,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* envPath('HOME');
        const config = (yield* envPath('XDG_CONFIG_HOME')) ?? (home && path.join(home, '.config'));

        /** Runs a command: its exit code and everything it printed; none when it cannot run. */
        const ask = (command: string, args: ReadonlyArray<string>, timeout = ASK_TIMEOUT) =>
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(command, args, { stdin: 'ignore', killSignal: 'SIGKILL' }),
            );
            const [text, code] = yield* Effect.all(
              [handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode] as const,
              { concurrency: 'unbounded' },
            );
            return { ok: code === 0, text: text.trim() };
          }).pipe(Effect.scoped, Effect.timeout(timeout), Effect.option);
        const must = (command: string, args: ReadonlyArray<string>, timeout?: Duration.Duration) =>
          ask(command, args, timeout).pipe(
            Effect.flatMap((answer) =>
              Option.isSome(answer) && answer.value.ok
                ? Effect.succeed(answer.value.text)
                : Effect.fail(
                    new LoginServiceFailed({
                      message:
                        `\`${[command, ...args].join(' ')}\` ` +
                        (Option.isNone(answer)
                          ? 'did not run or did not end in time'
                          : `failed${answer.value.text && `: ${answer.value.text}`}`),
                    }),
                  ),
            ),
          );
        const succeeds = (command: string, args: ReadonlyArray<string>) =>
          ask(command, args).pipe(Effect.map((answer) => Option.isSome(answer) && answer.value.ok));
        const write = (file: string, text: string) =>
          Effect.gen(function* () {
            yield* fs.makeDirectory(path.dirname(file), { recursive: true });
            // For the user only: a proxy's address may have a password in it.
            yield* writeAtomically(file, text);
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.mapError(
              (error) =>
                new LoginServiceFailed({ message: `could not write ${file}: ${error.message}` }),
            ),
          );
        const erase = (file: string) =>
          fs
            .remove(file, { force: true })
            .pipe(
              Effect.mapError(
                (error) =>
                  new LoginServiceFailed({ message: `could not remove ${file}: ${error.message}` }),
              ),
            );
        const there = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));

        if (platform === 'linux' && config !== undefined) {
          const file = path.join(config, 'systemd', 'user', SYSTEMD_UNIT);
          const systemctl = (...args: ReadonlyArray<string>) => ['--user', ...args];
          return {
            available: succeeds(commands.systemctl, systemctl('show', '--property=Version')),
            install: (program) =>
              Effect.gen(function* () {
                yield* write(file, systemdUnit(program));
                yield* must(commands.systemctl, systemctl('daemon-reload'));
                yield* must(commands.systemctl, systemctl('enable', '--quiet', SYSTEMD_UNIT));
                yield* must(
                  commands.systemctl,
                  systemctl('restart', SYSTEMD_UNIT),
                  RESTART_TIMEOUT,
                );
              }),
            start: Effect.asVoid(
              ask(commands.systemctl, systemctl('start', '--no-block', SYSTEMD_UNIT)),
            ),
            remove: Effect.gen(function* () {
              if (!(yield* there(file))) return;
              yield* must(
                commands.systemctl,
                systemctl('disable', '--quiet', '--now', SYSTEMD_UNIT),
                RESTART_TIMEOUT,
              );
              yield* erase(file);
              yield* must(commands.systemctl, systemctl('daemon-reload'));
            }),
            running: succeeds(commands.systemctl, systemctl('is-active', '--quiet', SYSTEMD_UNIT)),
            lingerCommand: Effect.gen(function* () {
              const user = yield* ask('id', ['-un']);
              if (Option.isNone(user)) return undefined;
              const linger = yield* ask(commands.loginctl, [
                'show-user',
                user.value.text,
                '--property=Linger',
              ]);
              return Option.isSome(linger) && linger.value.text === 'Linger=no'
                ? 'loginctl enable-linger'
                : undefined;
            }),
          };
        }

        if (platform === 'darwin' && home !== undefined) {
          const file = path.join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
          const domain = yield* Effect.cached(
            must('id', ['-u']).pipe(Effect.map((uid) => `gui/${uid}`)),
          );
          const inDomain = <A>(use: (domain: string) => Effect.Effect<A>, otherwise: A) =>
            domain.pipe(
              Effect.flatMap(use),
              Effect.orElseSucceed(() => otherwise),
            );
          const service = (gui: string) => `${gui}/${LAUNCHD_LABEL}`;
          const loaded = inDomain(
            (gui) => succeeds(commands.launchctl, ['print', service(gui)]),
            false,
          );
          /** Unloads it, and waits until it is gone: launchd refuses to load it before. */
          const unload = Effect.gen(function* () {
            if (!(yield* loaded)) return;
            yield* must(
              commands.launchctl,
              ['bootout', service(yield* domain)],
              RESTART_TIMEOUT,
            ).pipe(
              // It says so while the program still ends.
              Effect.ignore,
            );
            while (yield* loaded) yield* Effect.sleep(Duration.millis(200));
          }).pipe(
            Effect.timeout(RESTART_TIMEOUT),
            Effect.catchTag('TimeoutError', () =>
              Effect.fail(
                new LoginServiceFailed({ message: 'launchd did not stop the link service' }),
              ),
            ),
          );
          return {
            available: inDomain((gui) => succeeds(commands.launchctl, ['print', gui]), false),
            install: (program) =>
              Effect.gen(function* () {
                yield* unload;
                yield* write(file, launchdPlist(program));
                const gui = yield* domain;
                yield* must(commands.launchctl, ['enable', service(gui)]);
                yield* must(commands.launchctl, ['bootstrap', gui, file]);
              }),
            start: inDomain(
              (gui) => Effect.asVoid(ask(commands.launchctl, ['kickstart', service(gui)])),
              undefined,
            ),
            remove: Effect.gen(function* () {
              if (!(yield* there(file))) return;
              yield* unload;
              yield* erase(file);
            }),
            running: inDomain(
              (gui) =>
                ask(commands.launchctl, ['print', service(gui)]).pipe(
                  Effect.map(
                    (answer) =>
                      Option.isSome(answer) && /^\s*state = running$/m.test(answer.value.text),
                  ),
                ),
              false,
            ),
            // An agent of the login session: launchd ends it with the session, always.
            lingerCommand: Effect.succeed(undefined),
          };
        }

        return {
          available: Effect.succeed(false),
          install: () =>
            Effect.fail(new LoginServiceFailed({ message: 'there is no service manager here' })),
          start: Effect.void,
          remove: Effect.void,
          running: Effect.succeed(false),
          lingerCommand: Effect.succeed(undefined),
        };
      }),
    );
}
