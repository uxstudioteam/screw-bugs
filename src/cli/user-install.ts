import {
  Clock,
  Config,
  Console,
  Context,
  Duration,
  Effect,
  FileSystem,
  identity,
  Layer,
  Option,
  Path,
  Result,
  Schema,
  SemVer,
  Stream,
} from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import type { DoctorReport } from '../schema/index.js';
import { isCi } from './environment.js';
import { ACTIVATE_COMMAND } from './hidden-commands.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';
import { type Channel, channelOf, shellWord, VERSION_MARK } from './install-method.js';
import { envPath, linkAtomically, linkRegistry, writeAtomically } from './link-registry.js';
import { SERVE_LINKS_COMMAND } from './link-service.js';
import { LoginService, type ServiceProgram } from './login-service.js';
import { Operations } from './operations.js';
import { PackageInfo } from './package-info.js';
import { processes } from './process-id.js';
import { UNIT_ENVIRONMENT } from './report-server.js';
import { downloadMissing, PlaywrightDownloads, type SetupResult } from './setup.js';

/*
 * `screw-bugs install`, `update` and `uninstall`: one copy of screw-bugs for the user, whichever
 * project they are in, and the link service that needs a copy which stays where it is.
 *
 *   <home>/versions/<version>/        a package folder npm installed screw-bugs into
 *   <home>/current                    symbolic link to the version in use
 *   <home>/install.json               what `install` did, for the next `update` and `uninstall`
 *   <home>/links/                     see `link-registry.ts`
 *   ~/.local/bin/screw-bugs           symbolic link to the command of `current`
 *
 * The copy that runs `install` or `update` only downloads the new version. The new version then
 * switches to itself (`ACTIVATE_COMMAND`), so each version sets up what it needs. The switch is one
 * rename of `current`, after all that can fail before it, and is undone when the link service does
 * not start on the new version.
 */

/** How long a version that was replaced is kept, for processes that still run it. */
export const REPLACED_KEPT = Duration.days(7);

/** How long to wait for the link service to run on the new version. */
export const SERVICE_START_WAIT = Duration.seconds(20);

/** A version's folder, such as `1.2.3` or `1.2.3-mb2x`: one name, never `.` or `..`. */
const VERSION_FOLDER = /^\d[^/\\]*$/;

/** The file in the lock that names its owner: its process ID, and when it was made. */
const LOCK_OWNER = /^\d+-[0-9a-z]+$/;

const Receipt = Schema.Struct({
  version: Schema.String,
  /** The user's answer: whether the link service keeps report links open. */
  links: Schema.optionalKey(Schema.Boolean),
  /** The command's symbolic link, when it could be made. */
  launcher: Schema.optionalKey(Schema.String),
  /** When each version folder that is no longer used was replaced, in ms since the epoch. */
  replaced: Schema.Record(Schema.String, Schema.Number),
});
type Receipt = typeof Receipt.Type;
const ReceiptJson = Schema.fromJsonString(Receipt);

const Activation = Schema.Struct({
  home: Schema.String,
  /** Whether links are to be kept open; missing: as before, off when never asked. */
  links: Schema.optionalKey(Schema.Boolean),
  downloads: Schema.Boolean,
  json: Schema.Boolean,
  /**
   * The owner of the lock, which the version takes over while it activates itself: so it is held
   * also when the installer that started it is killed. Missing: it takes the lock itself.
   */
  lock: Schema.optionalKey(Schema.String.check(Schema.isPattern(LOCK_OWNER))),
});
export type Activation = typeof Activation.Type;
export const ActivationJson = Schema.fromJsonString(Activation);

/** What became of the link service. */
export type LinksResult =
  /** It runs; `lingerCommand` as `LoginService.lingerCommand`. */
  | { readonly state: 'on'; readonly lingerCommand?: string }
  /** The user does not want it. */
  | { readonly state: 'off' }
  /** Nobody was asked yet. */
  | { readonly state: 'undecided' }
  /** They want it, but this machine cannot have one (no service manager, or CI). */
  | { readonly state: 'unavailable' };

export interface InstallResult {
  readonly version: string;
  /** The version that was in use before, when it is another one. */
  readonly previous?: string;
  readonly folder: string;
  readonly launcher: {
    readonly path: string;
    /** `kept`: something else is there, which was left alone. */
    readonly change: 'linked' | 'kept' | 'failed';
    /** Whether typing `screw-bugs` runs it; if not, what is run instead, when anything is. */
    readonly onPath: boolean;
    readonly shadowedBy?: string;
  };
  readonly links: LinksResult;
  readonly downloads: SetupResult['downloads'];
  readonly doctor: DoctorReport;
}

export interface UninstallResult {
  readonly installed: boolean;
  readonly version?: string;
  readonly removed: ReadonlyArray<string>;
  /** Project folders whose runs had links on the link service; nothing in them is removed. */
  readonly projects: ReadonlyArray<string>;
}

const failed = (message: string, reason = 'install_failed') =>
  new Failure({ code: ExitCode.InstallFailed, reason, message });

/** A folder of the PATH that only exists for, or in, one package manager's run of a command. */
const isRunFolder = (folder: string) =>
  /[\\/]node_modules[\\/]\.bin[\\/]?$|node-gyp-bin/.test(folder);

/**
 * Homebrew's Node is run from a folder of its version, which its next upgrade removes; the path
 * that stays (`<prefix>/opt/<formula>/bin/node`) for one, any other as it is.
 */
export const lastingNode = (execPath: string) =>
  execPath.replace(/^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/, '$1/opt/$2/bin/node');

export class UserInstall extends Context.Service<
  UserInstall,
  {
    /** Whether `install` should ask the user about the link service: it can have one, and nobody was asked. */
    readonly undecided: Effect.Effect<boolean>;
    /**
     * Installs this copy's version for the user (`install`), or the newest one on the installed
     * one's channel (`update`), and has it activate itself, which prints the outcome. The exit
     * code, or `undefined` when there was nothing to update to.
     */
    readonly install: (
      input: Omit<Activation, 'home' | 'lock'> & { readonly update?: boolean },
    ) => Effect.Effect<{ readonly code: ExitCode } | { readonly upToDate: string }, Failure>;
    readonly activate: (input: Activation) => Effect.Effect<InstallResult, Failure>;
    readonly uninstall: Effect.Effect<UninstallResult, Failure>;
  }
>()('screw-bugs/UserInstall') {
  /** `home` is the user's screw-bugs folder (`userHome`), undefined where there is none (Windows). */
  static readonly layer = (
    home: string | undefined,
    options: {
      /** The running Node executable. */
      readonly node: string;
      /** For tests. */
      readonly npm?: string;
      readonly startWait?: Duration.Duration;
      readonly processes?: typeof processes;
    },
  ) =>
    Layer.effect(
      UserInstall,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const manager = yield* LoginService;
        const operations = yield* Operations;
        const downloads = yield* PlaywrightDownloads;
        const { name, version, root } = yield* PackageInfo;
        const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
        const userFolder = yield* envPath('HOME');
        const searchPath = (yield* Config.String('PATH').pipe(Config.withDefault(''), Effect.orDie))
          .split(':')
          .filter((folder) => path.isAbsolute(folder) && !isRunFolder(folder));
        const npm = options.npm ?? 'npm';

        const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
        const readLink = (file: string) =>
          fs.readLink(file).pipe(Effect.option, Effect.map(Option.getOrUndefined));
        /** Any file problem, as a failure that says what was being done. */
        const doing =
          (what: string) =>
          <A, R>(effect: Effect.Effect<A, { readonly message: string }, R>) =>
            effect.pipe(Effect.mapError((error) => failed(`Could not ${what}: ${error.message}`)));

        const inHome = Effect.suspend(() =>
          home === undefined || userFolder === undefined
            ? Effect.fail(
                new Failure({
                  code: ExitCode.Usage,
                  reason: 'unsupported',
                  message:
                    `\`${name} install\` works on macOS and Linux only. ` +
                    `Here, run \`npm i -g ${name}@${channelOf(version)}\` to install or update it.`,
                }),
              )
            : Effect.succeed({
                ...placesIn(path, home),
                launcher: path.join(userFolder, '.local', 'bin', name),
              }),
        );
        type Places = Effect.Success<typeof inHome>;

        const readReceipt = (places: Places) =>
          fs
            .readFileString(places.receipt)
            .pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(ReceiptJson)),
              Effect.option,
              Effect.map(Option.getOrUndefined),
            );
        const writeReceipt = (places: Places, receipt: Receipt) =>
          writeAtomically(places.receipt, `${JSON.stringify(receipt, null, 2)}\n`).pipe(
            Effect.provide(services),
            doing(`write ${places.receipt}`),
          );

        /**
         * One `install`, `update` or `uninstall` at a time: the lock is a folder with one file in
         * it, named for its owner (`LOCK_OWNER`; no two owners ever have the same name). It is made
         * with that file in it, and changes hands by renaming the file, so of all that want it from
         * one owner only one gets it, however long ago they looked. `from` is the owner that hands
         * it over (an installer to the version it installed), which gets it back afterwards.
         *
         * Node cannot take back a change of a file it was asked for, so whoever has the lock lets
         * none be interrupted: it could still happen once another has the lock.
         */
        const { id: pid, isRunning } = options.processes ?? processes;
        const locked =
          (places: Places, from?: string) =>
          <A, E, R>(use: (owner: string) => Effect.Effect<A, E, R>) =>
            Effect.gen(function* () {
              const lock = path.join(places.home, 'install.lock');
              const me = `${pid}-${(yield* Clock.currentTimeNanos).toString(36)}`;
              /** The lock before it is there, and once it no longer is. */
              const aside = `${lock}.${me}`;
              const discard = Effect.ignore(fs.remove(aside, { recursive: true, force: true }));
              const pass = (one: string, other: string) =>
                fs.rename(path.join(lock, one), path.join(lock, other));
              const make = Effect.gen(function* () {
                yield* fs.makeDirectory(aside, { mode: 0o700 });
                yield* fs.writeFileString(path.join(aside, me), '');
              }).pipe(doing(`write to ${places.home}`));
              // Fails while there is a lock: a folder with a file in it is never replaced.
              const take = fs.rename(aside, lock);
              /** From one that was killed. */
              const reclaim = Effect.gen(function* () {
                const owner = (yield* fs.readDirectory(lock)).find((file) => LOCK_OWNER.test(file));
                if (owner === undefined || isRunning(Number.parseInt(owner, 10)))
                  return yield* Effect.fail('it is in use');
                yield* pass(owner, me);
                yield* discard;
              });
              const busy = () =>
                failed(
                  `Another \`${name} install\`, \`update\` or \`uninstall\` is running. ` +
                    `If none is, remove the folder ${lock} and run this again.`,
                  'busy',
                );
              const acquire =
                from === undefined
                  ? fs.makeDirectory(places.home, { recursive: true, mode: 0o700 }).pipe(
                      doing(`make the folder ${places.home}`),
                      Effect.andThen(make),
                      Effect.andThen(
                        take.pipe(
                          Effect.catch(() => reclaim),
                          Effect.mapError(busy),
                        ),
                      ),
                      Effect.tapError(() => discard),
                    )
                  : pass(from, me).pipe(Effect.mapError(busy));
              const release =
                from === undefined
                  ? Effect.gen(function* () {
                      // Not when the version it was handed to was killed and never gave it back.
                      if (!(yield* exists(path.join(lock, me)))) return;
                      yield* Effect.ignore(fs.rename(lock, aside));
                      yield* discard;
                    })
                  : Effect.ignore(pass(me, from));
              return yield* Effect.acquireUseRelease(
                acquire,
                () => use(me),
                () => release,
              );
            });

        /** Runs npm in `cwd`, its errors shown as they come; what it printed, when it worked. */
        const runNpm = (cwd: string, args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(npm, args, { cwd, stdin: 'ignore', stderr: 'inherit' }),
            );
            const [text, code] = yield* Effect.all(
              [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode] as const,
              { concurrency: 'unbounded' },
            );
            return code === 0 ? text.trim() : undefined;
          }).pipe(
            Effect.scoped,
            Effect.mapError((error) => failed(`npm could not be run: ${error.message}`)),
          );

        /** Whether the version in `folder` is whole and runs. */
        const works = (folder: string, wanted: string) =>
          Effect.gen(function* () {
            if (!(yield* exists(path.join(folder, VERSION_MARK)))) return false;
            const bin = path.join(folder, 'node_modules', name, 'bin', `${name}.js`);
            const text = yield* spawner.string(
              ChildProcess.make(options.node, [bin, '--version', '--json'], { stdin: 'ignore' }),
            );
            return text.includes(`"version": "${wanted}"`);
          }).pipe(
            Effect.timeoutOption(Duration.seconds(30)),
            Effect.map(Option.getOrElse(() => false)),
            Effect.orElseSucceed(() => false),
          );

        /** Downloads `wanted` with npm into a folder of its own, unless it is there; that folder. */
        const stage = (places: Places, wanted: string) =>
          Effect.gen(function* () {
            const first = path.join(places.versions, wanted);
            if (yield* works(first, wanted)) return first;
            // One that is broken may still be in use: it is left, and replaced by the switch.
            const inUse = yield* readLink(places.current);
            const again = `${wanted}-${(yield* Clock.currentTimeMillis).toString(36)}`;
            const folder =
              inUse === path.join('versions', wanted) ? path.join(places.versions, again) : first;
            yield* Effect.gen(function* () {
              yield* fs.remove(folder, { recursive: true, force: true });
              yield* fs.makeDirectory(folder, { recursive: true });
              yield* fs.writeFileString(
                path.join(folder, 'package.json'),
                `${JSON.stringify({ private: true, dependencies: { [name]: wanted } }, null, 2)}\n`,
              );
            }).pipe(doing(`write to ${folder}`), Effect.uninterruptible);
            yield* Console.error(`Downloading ${name} ${wanted} with npm…`);
            const discard = fs
              .remove(folder, { recursive: true, force: true })
              .pipe(Effect.ignore, Effect.uninterruptible);
            yield* Effect.gen(function* () {
              const done = yield* runNpm(folder, [
                'install',
                // The folder is said outright, as the npm that runs this may have settings for
                // its own (`npx`, a workspace, `npm i -g`).
                `--prefix=${folder}`,
                '--global=false',
                '--workspaces=false',
                '--omit=dev',
                '--ignore-scripts',
                '--no-package-lock',
                '--no-audit',
                '--no-fund',
                '--loglevel=error',
              ]);
              if (done === undefined)
                return yield* failed(
                  `npm could not install ${name}@${wanted} (its messages are above). ` +
                    'Nothing was changed.',
                );
              yield* fs
                .writeFileString(path.join(folder, VERSION_MARK), `${wanted}\n`)
                .pipe(doing(`write to ${folder}`), Effect.uninterruptible);
              if (!(yield* works(folder, wanted)))
                return yield* failed(
                  `${name} ${wanted} was downloaded but does not run. Nothing was changed.`,
                );
            }).pipe(
              Effect.tapError(() => discard),
              Effect.onInterrupt(() => discard),
            );
            return folder;
          });

        /** The newest version on `channel`. */
        const newest = (places: Places, channel: Channel) =>
          runNpm(places.home, ['view', `${name}@${channel}`, 'version', '--loglevel=error']).pipe(
            Effect.flatMap((text) =>
              text !== undefined && Result.isSuccess(SemVer.parse(text))
                ? Effect.succeed(text)
                : Effect.fail(
                    failed(`npm could not say which ${name} is the newest. Nothing was changed.`),
                  ),
            ),
          );

        /** What the link service runs as: the version in use, whichever that is when it starts. */
        const program = (places: Places) =>
          Effect.gen(function* () {
            const environment: Record<string, string> = {};
            for (const variable of UNIT_ENVIRONMENT) {
              // Each project has its own settings. `NODE_OPTIONS` is left out: editors put
              // debuggers in it, from files that are gone later.
              if (/^SCREW_BUGS_|^CI$|^NODE_OPTIONS$/.test(variable)) continue;
              const value = yield* Config.String(variable).pipe(
                Config.withDefault(''),
                Effect.orDie,
              );
              if (value !== '') environment[variable] = value;
            }
            const lasting = lastingNode(options.node);
            return {
              command: [
                (yield* exists(lasting)) ? lasting : options.node,
                '--max-semi-space-size=1',
                path.join(places.current, 'node_modules', name, 'dist', 'cli', 'main.js'),
                SERVE_LINKS_COMMAND,
                places.home,
              ],
              environment: { ...environment, PATH: searchPath.join(':') },
            } satisfies ServiceProgram;
          });

        /**
         * Starts the link service on the version in use, `wanted`, and sees it run; `waiting` is
         * how to wait for that.
         */
        const startLinks = (
          places: Places,
          wanted: string,
          waiting: <A, E, R>(wait: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
        ) =>
          Effect.gen(function* () {
            const registry = yield* linkRegistry(places.home).pipe(Effect.provide(services));
            const before = yield* Clock.currentTimeMillis;
            yield* registry.turn(true).pipe(doing(`write to ${registry.dir}`));
            yield* manager
              .install(yield* program(places))
              .pipe(
                Effect.mapError((error) =>
                  failed(`The link service did not start: ${error.message}.`, 'link_service'),
                ),
              );
            yield* Effect.gen(function* () {
              while (true) {
                const now = Option.getOrUndefined(yield* registry.running);
                if (now?.version === wanted && now.startedAt >= before && (yield* manager.running))
                  return;
                yield* Effect.sleep(Duration.millis(200));
              }
            }).pipe(
              Effect.timeoutOrElse({
                duration: options.startWait ?? SERVICE_START_WAIT,
                orElse: () =>
                  Effect.fail(failed('The link service did not start.', 'link_service')),
              }),
              waiting,
            );
          });
        const stopLinks = (places: Places) =>
          Effect.gen(function* () {
            yield* manager.remove.pipe(
              Effect.mapError((error) =>
                failed(`Could not stop the link service: ${error.message}.`),
              ),
            );
            const registry = yield* linkRegistry(places.home).pipe(Effect.provide(services));
            yield* registry.turn(false).pipe(doing(`write to ${registry.dir}`));
          });

        const linkLauncher = (places: Places): Effect.Effect<InstallResult['launcher']> =>
          Effect.gen(function* () {
            const file = places.launcher;
            const target = path.join(places.current, 'node_modules', name, 'bin', `${name}.js`);
            const there = yield* readLink(file);
            const taken = there !== target && (there !== undefined || (yield* exists(file)));
            const change = taken
              ? 'kept'
              : yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(
                  Effect.andThen(linkAtomically(target, file)),
                  Effect.provide(services),
                  Effect.as('linked' as const),
                  Effect.orElseSucceed(() => 'failed' as const),
                );
            let first: string | undefined;
            for (const folder of searchPath) {
              if (!(yield* exists(path.join(folder, name)))) continue;
              first = path.join(folder, name);
              break;
            }
            const onPath = change === 'linked' && first === file;
            return {
              path: file,
              change,
              onPath,
              ...(!onPath && first !== undefined && first !== file ? { shadowedBy: first } : {}),
            };
          });

        return {
          undecided: Effect.gen(function* () {
            const places = yield* inHome.pipe(Effect.option);
            if (Option.isNone(places) || (yield* isCi)) return false;
            if ((yield* readReceipt(places.value))?.links !== undefined) return false;
            return yield* manager.available;
          }),

          install: ({ update, ...input }) =>
            Effect.gen(function* () {
              const places = yield* inHome;
              const installed = Effect.gen(function* () {
                const receipt = yield* readReceipt(places);
                if (update && receipt === undefined)
                  return yield* new Failure({
                    code: ExitCode.Usage,
                    reason: 'not_installed',
                    message:
                      `There is no ${name} installed with \`${name} install\` to update. ` +
                      `Install the newest one with \`npx -y ${name}@${channelOf(version)} install\`.`,
                  });
                return receipt;
              });
              // Before anything is made; what counts is what is installed once it has the lock.
              yield* installed;
              const run = Effect.fnUntraced(function* (lock: string) {
                const receipt = yield* installed;
                let wanted = version;
                if (receipt !== undefined && update) {
                  wanted = yield* newest(places, channelOf(receipt.version));
                  const [there, found] = [SemVer.parse(receipt.version), SemVer.parse(wanted)];
                  if (
                    Result.isSuccess(there) &&
                    Result.isSuccess(found) &&
                    !SemVer.isGreaterThan(found.success, there.success)
                  )
                    return { upToDate: receipt.version };
                }
                const folder = yield* stage(places, wanted);
                const code = yield* spawner
                  .exitCode(
                    ChildProcess.make(
                      options.node,
                      [
                        path.join(folder, 'node_modules', name, 'bin', `${name}.js`),
                        ACTIVATE_COMMAND,
                        JSON.stringify({ ...input, home: places.home, lock } satisfies Activation),
                      ],
                      { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
                    ),
                  )
                  .pipe(doing(`run ${name} ${wanted}`));
                // One that could not take over is not kept.
                if (
                  code === ExitCode.InstallFailed &&
                  (yield* readLink(places.current)) !== path.relative(places.home, folder)
                )
                  yield* fs
                    .remove(folder, { recursive: true, force: true })
                    .pipe(Effect.ignore, Effect.uninterruptible);
                return { code: code as number as ExitCode };
              });
              return yield* locked(places)(run);
            }),

          activate: (input) =>
            Effect.gen(function* () {
              const places: Places = { ...(yield* inHome), ...placesIn(path, input.home) };
              const run = Effect.gen(function* () {
                const folder = path.dirname(path.dirname(root));
                const mine = path.join('versions', path.basename(folder));
                if (
                  (yield* fs.realPath(places.versions).pipe(doing('find the new version'))) !==
                  path.dirname(folder)
                )
                  return yield* failed(`This copy of ${name} is not in ${places.versions}.`);
                const { doctor, downloads: done } = yield* downloadMissing(
                  input.downloads,
                  input.json,
                ).pipe(
                  Effect.provideService(Operations, operations),
                  Effect.provideService(PlaywrightDownloads, downloads),
                );

                const receipt = yield* readReceipt(places);
                const before = yield* readLink(places.current);
                const wantsLinks = input.links ?? receipt?.links;
                const reachable = !(yield* isCi) && (yield* manager.available);
                const canHaveLinks = wantsLinks === true && reachable;

                const use = (target: string) =>
                  linkAtomically(target, places.current).pipe(
                    Effect.provide(services),
                    doing(`switch to ${target}`),
                  );
                /** Brings the link service in line with the answer `wanted`, on version `running`. */
                const settle = (
                  wanted: boolean | undefined,
                  running: string,
                  waiting: Parameters<typeof startLinks>[2],
                ) =>
                  wanted !== true
                    ? stopLinks(places)
                    : reachable
                      ? startLinks(places, running, waiting)
                      : // Wanted, but out of reach from here (a session without the service manager):
                        // one that runs goes on, with the new version from its next start.
                        Effect.void;
                const hadLauncher = yield* readLink(places.launcher);
                /** Everything back as it was; without an install before, nothing in use. */
                const undo = Effect.gen(function* () {
                  if (before !== undefined && receipt !== undefined) {
                    yield* use(before);
                    return yield* settle(receipt.links, receipt.version, identity);
                  }
                  yield* Effect.ignore(stopLinks(places));
                  yield* fs.remove(places.current, { force: true });
                  if (hadLauncher === undefined && (yield* readLink(places.launcher)) !== undefined)
                    yield* fs.remove(places.launcher, { force: true });
                }).pipe(Effect.ignore);

                const previous = before === undefined ? undefined : path.basename(before);
                const old: Array<string> = [];
                // A change of a file goes on after an interruption, which then could end after it was
                // undone. So nothing here is interrupted but the wait for the link service, which
                // is all that takes long; once the receipt is there, it is done.
                const launcher = yield* Effect.uninterruptibleMask((restore) =>
                  Effect.gen(function* () {
                    yield* use(mine);
                    yield* settle(wantsLinks, version, restore);
                    const linked = yield* linkLauncher(places);
                    const now = yield* Clock.currentTimeMillis;
                    const replaced: Record<string, number> = {};
                    const all = {
                      ...receipt?.replaced,
                      ...(previous !== undefined && before !== mine ? { [previous]: now } : {}),
                    };
                    // The one before this one: replaced now, or longer ago when this one is
                    // installed again.
                    const others = Object.entries(all).filter(
                      ([folderName]) =>
                        folderName !== path.basename(folder) && VERSION_FOLDER.test(folderName),
                    );
                    const latest = Math.max(...others.map(([, at]) => at));
                    for (const [folderName, at] of others) {
                      if (at === latest || now - at < Duration.toMillis(REPLACED_KEPT))
                        replaced[folderName] = at;
                      else old.push(folderName);
                    }
                    yield* writeReceipt(places, {
                      version,
                      ...(wantsLinks === undefined ? {} : { links: wantsLinks }),
                      ...(linked.change === 'linked' ? { launcher: linked.path } : {}),
                      replaced,
                    });
                    return linked;
                  }).pipe(
                    // Also when it is told to stop halfway.
                    Effect.onError(() => undo),
                    Effect.mapError((failure) =>
                      failed(
                        `${failure.message} ` +
                          (receipt !== undefined
                            ? `${name} ${receipt.version} is still the one installed.`
                            : 'Nothing was installed' +
                              (failure.reason === 'link_service'
                                ? `; \`${name} install --no-keep-links\` does without it.`
                                : '.')),
                        failure.reason,
                      ),
                    ),
                    Effect.tap(() =>
                      Effect.forEach(
                        old,
                        (folderName) =>
                          Effect.ignore(
                            fs.remove(path.join(places.versions, folderName), {
                              recursive: true,
                              force: true,
                            }),
                          ),
                        { discard: true },
                      ),
                    ),
                  ),
                );

                const lingerCommand = canHaveLinks ? yield* manager.lingerCommand : undefined;
                const links: LinksResult = canHaveLinks
                  ? { state: 'on', ...(lingerCommand ? { lingerCommand } : {}) }
                  : {
                      state: wantsLinks
                        ? 'unavailable'
                        : wantsLinks === false
                          ? 'off'
                          : 'undecided',
                    };
                return {
                  version,
                  ...(receipt !== undefined && receipt.version !== version
                    ? { previous: receipt.version }
                    : {}),
                  folder,
                  launcher,
                  links,
                  downloads: done,
                  // Without the checks of the version and the link service, made before the switch:
                  // what they said is changed by it, and in this result.
                  doctor: {
                    ...doctor,
                    checks: doctor.checks.filter(({ id }) => id !== 'update' && id !== 'links'),
                  },
                } satisfies InstallResult;
              });
              return yield* locked(places, input.lock)(() => run);
            }),

          uninstall: Effect.gen(function* () {
            const places = yield* inHome;
            const installed = Effect.gen(function* () {
              const receipt = yield* readReceipt(places);
              return { receipt, any: receipt !== undefined || (yield* exists(places.versions)) };
            });
            const nothing: UninstallResult = { installed: false, removed: [], projects: [] };
            // Before anything is made; what counts is what is installed once it has the lock.
            if (!(yield* installed).any) return nothing;
            const run = Effect.fnUntraced(function* (lock: string) {
              const { receipt, any } = yield* installed;
              if (!any) return nothing;
              const registry = yield* linkRegistry(places.home).pipe(Effect.provide(services));
              const projects = (yield* registry.list).map(({ project }) =>
                path.dirname(path.dirname(project.root)),
              );
              yield* stopLinks(places);
              const removed: Array<string> = [];
              const target = path.join(places.current, 'node_modules', name, 'bin', `${name}.js`);
              if ((yield* readLink(places.launcher)) === target) removed.push(places.launcher);
              // This may be the copy that runs, so its files go last.
              removed.push(places.receipt, registry.dir, places.current, places.versions);
              yield* Effect.forEach(
                removed,
                (file) =>
                  fs.remove(file, { recursive: true, force: true }).pipe(doing(`remove ${file}`)),
                { discard: true },
              );
              // Gone too when nothing else is in it, with the lock still held: one that comes for it
              // now finds neither, and changes nothing.
              yield* Effect.gen(function* () {
                if ((yield* fs.readDirectory(places.home)).length > 1) return;
                const gone = `${places.home}.${lock}`;
                yield* fs.rename(places.home, gone);
                yield* fs.remove(gone, { recursive: true, force: true });
              }).pipe(Effect.ignore);
              return {
                installed: true,
                ...(receipt === undefined ? {} : { version: receipt.version }),
                removed,
                projects: [...new Set(projects)].sort(),
              } satisfies UninstallResult;
            }, Effect.uninterruptible);
            return yield* locked(places)(run);
          }),
        };
      }),
    );
}

/** Where things are in the user's screw-bugs folder `home`. */
const placesIn = (path: Path.Path, home: string) => ({
  home,
  versions: path.join(home, 'versions'),
  current: path.join(home, 'current'),
  receipt: path.join(home, 'install.json'),
});

/** The line that puts `folder` on the PATH in this and later terminals. */
export const pathLine = (folder: string) => `export PATH=${shellWord(folder)}:"$PATH"`;
