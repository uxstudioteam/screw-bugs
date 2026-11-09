import {
  Config,
  Console,
  Context,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Random,
  Result,
  Schema,
  SemVer,
  Stdio,
} from 'effect';
import { HttpClient, HttpClientResponse, HttpIncomingMessage } from 'effect/http';
import type { ChildProcessSpawner } from 'effect/process';
import type { DoctorCheck } from '../schema/index.js';
import { type BuildProblem, buildProblem, RunningBuild } from './build-info.js';
import { updateCheckEnabled } from './environment.js';
import {
  type Channel,
  channelOf,
  detectInstall,
  inFolder,
  type InstallMethod,
  type UpdateCommand,
  updateCommandFor,
} from './install-method.js';
import { PackageInfo } from './package-info.js';

/** A check is due when the last one that got an answer is this old. */
export const CHECK_EVERY = Duration.hours(24);
/** A running MCP server tries again this long after a check that got no answer. */
export const RETRY_AFTER = Duration.hours(1);
/** How long a check waits for the registry. */
export const CHECK_TIMEOUT = Duration.seconds(3);
/**
 * How long a CLI command waits, after its output, for a check it started because one was due,
 * counted from when the check started.
 */
export const CLI_WAIT = Duration.seconds(3);
/** A running MCP server never waits less than this between checks, whatever the cache says. */
export const MIN_WAIT = Duration.minutes(1);
/** The CLI's line about a newer version is printed at most this often. */
export const NOTICE_EVERY = Duration.hours(24);

/**
 * What the last checks found, shared by every screw-bugs process of the user (times in ms since
 * the epoch). A check that got no answer only moves `lastAttemptMs`.
 */
export const UpdateCache = Schema.Struct({
  lastAttemptMs: Schema.optionalKey(Schema.Number),
  lastSuccessMs: Schema.optionalKey(Schema.Number),
  /**
   * The registry's newest version on the cache's channel at the last success; missing when it
   * knows none (404).
   */
  latest: Schema.optionalKey(Schema.String),
  /** When the CLI last printed its line about a newer version. */
  notifiedMs: Schema.optionalKey(Schema.Number),
});
export type UpdateCache = typeof UpdateCache.Type;

export const CACHE_FILE = 'update-check.json';

/**
 * The cache file of a channel: `update-check.json` for `latest` (as it always was) and
 * `update-check-next.json` for `next`, so the two channels' answers can never mix, even with a
 * stable copy and a `next` one in use side by side.
 */
export const cacheFileName = (channel: Channel): string =>
  channel === 'latest' ? CACHE_FILE : `update-check-${channel}.json`;

const ms = Duration.toMillis;

/** Due when no check has got an answer in the last 24 hours: what a process checks on start. */
export const isDue = (cache: UpdateCache, now: number): boolean =>
  cache.lastSuccessMs === undefined || now - cache.lastSuccessMs >= ms(CHECK_EVERY);

/** In a running server, a failed check is also not tried again for an hour. */
export const isDueInServer = (cache: UpdateCache, now: number): boolean =>
  isDue(cache, now) &&
  (cache.lastAttemptMs === undefined || now - cache.lastAttemptMs >= ms(RETRY_AFTER));

/**
 * How long a running server waits before it checks again: at least `MIN_WAIT`, so that no cache
 * (one that was never written, or holds odd times) can make the server check in a busy loop.
 */
export const nextCheckIn = (cache: UpdateCache, now: number): Duration.Duration => {
  const at = isDue(cache, now)
    ? (cache.lastAttemptMs ?? -Infinity) + ms(RETRY_AFTER)
    : (cache.lastSuccessMs ?? 0) + ms(CHECK_EVERY);
  const wait = at - now;
  return Duration.millis(Number.isFinite(wait) ? Math.max(ms(MIN_WAIT), wait) : ms(MIN_WAIT));
};

/**
 * The user's cache folder, as each system has it: `$XDG_CACHE_HOME` or `~/.cache` on Linux and
 * the like, `~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows. None when there is no home.
 */
export const cacheDirFor = (platform: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const env = (name: string) =>
      Config.String(name).pipe(
        Config.map((value) => value.trim()),
        Config.option,
        Effect.map(Option.filter((value) => value !== '')),
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
    const home = (yield* env('HOME')) ?? (yield* env('USERPROFILE'));
    if (platform === 'win32') {
      const local = yield* env('LOCALAPPDATA');
      return local ?? (home ? path.join(home, 'AppData', 'Local') : undefined);
    }
    if (platform === 'darwin') return home ? path.join(home, 'Library', 'Caches') : undefined;
    const xdg = yield* env('XDG_CACHE_HOME');
    // The spec says to ignore a relative XDG_CACHE_HOME.
    if (xdg && path.isAbsolute(xdg)) return xdg;
    return home ? path.join(home, '.cache') : undefined;
  });

/** The cache file, `<cache folder>/screw-bugs/update-check.json` (see `cacheFileName`). */
export const cacheFileFor = (platform: string, channel: Channel = 'latest') =>
  cacheDirFor(platform).pipe(
    Effect.flatMap((dir) =>
      Path.Path.useSync((path) =>
        dir ? path.join(dir, 'screw-bugs', cacheFileName(channel)) : undefined,
      ),
    ),
  );

/** The cache as saved; a missing or broken file is an empty cache. */
export const readCache = (file: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(UpdateCache))),
    Effect.orElseSucceed((): UpdateCache => ({})),
  );

/** A temporary file of the cache this old is left from a write that was cut short: removed. */
export const STALE_TEMPORARY = Duration.hours(1);

/**
 * Saves the cache through a temporary file and a rename, so a process reading it never sees half
 * a file. Several processes may write at once (each with its own temporary file); the last one
 * wins. Never fails: a cache that cannot be written only means the next start checks again.
 *
 * Interruptible throughout, so a filesystem that stalls (a network home that went away) never
 * holds up the CLI's capped wait, the MCP server's shutdown or the process's exit. A write cut
 * short may leave its temporary file; nothing reads those, and the next write removes any older
 * than `STALE_TEMPORARY`.
 */
export const writeCache = (file: string, cache: UpdateCache) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(file);
    yield* fs.makeDirectory(dir, { recursive: true });
    const suffix = (yield* Random.nextIntBetween(0, 2 ** 32 - 1)).toString(16);
    const temporary = `${file}.${suffix}.tmp`;
    yield* fs.writeFileString(temporary, `${JSON.stringify(cache)}\n`);
    yield* fs
      .rename(temporary, file)
      .pipe(Effect.tapError(() => fs.remove(temporary).pipe(Effect.ignore)));
    yield* removeStaleTemporaries(file);
  }).pipe(Effect.ignore);

/** Removes the temporary files of `file` older than `STALE_TEMPORARY`. Never fails. */
const removeStaleTemporaries = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(file);
    const prefix = `${path.basename(file)}.`;
    const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
    for (const name of yield* fs.readDirectory(dir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const temporary = path.join(dir, name);
      const info = yield* fs.stat(temporary).pipe(Effect.option);
      const modified = Option.flatMap(info, (found) => found.mtime);
      if (Option.isNone(modified)) continue;
      if (now - modified.value.getTime() < ms(STALE_TEMPORARY)) continue;
      yield* fs.remove(temporary).pipe(Effect.ignore);
    }
  }).pipe(Effect.ignore);

const Latest = Schema.Struct({ version: Schema.String });

/**
 * The npm registry's URL for the newest version of `name` on `channel`, its dist-tag (a scoped
 * name keeps its `@`).
 */
export const registryUrl = (name: string, channel: Channel = 'latest') =>
  `https://registry.npmjs.org/${name.replace('/', '%2F')}/${channel}`;

/**
 * The newest version on npm on `channel`: `Some(version)`, or `None` when the registry does not
 * know the package or the tag (404: not published yet). Fails when there is no answer (offline,
 * timeout, another status, a body that is not a version).
 */
export const fetchLatest = (name: string, channel: Channel = 'latest') =>
  HttpClient.get(registryUrl(name, channel), { acceptJson: true }).pipe(
    Effect.flatMap((response) =>
      response.status === 404
        ? Effect.succeed(Option.none<string>())
        : HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap(HttpIncomingMessage.schemaBodyJson(Latest)),
            Effect.map((body) => Option.some(body.version)),
          ),
    ),
    Effect.scoped,
    Effect.timeout(CHECK_TIMEOUT),
  );

/** `latest` when it is a newer version than `current`. */
export const newerThan = (latest: string | undefined, current: string): string | undefined => {
  if (latest === undefined) return undefined;
  const a = SemVer.parse(latest);
  const b = SemVer.parse(current);
  if (Result.isFailure(a) || Result.isFailure(b)) return undefined;
  return SemVer.isGreaterThan(a.success, b.success) ? latest : undefined;
};

/** The sentence telling the agent a newer version exists and exactly how to get it. */
export const updateSentence = (
  latest: string,
  current: string,
  update: UpdateCommand,
  options: { readonly name?: string; readonly restart?: string } = {},
): string => {
  const name = options.name ?? 'screw-bugs';
  const restart = options.restart ?? 'the MCP server';
  const where = update.cwd === undefined ? '' : ` in the folder ${update.cwd}`;
  const how =
    update.runs === 'config'
      ? `make the ${name} MCP server's command \`${update.command}\` in your MCP config (ask the user first)`
      : `run \`${update.command}\`${where} (ask the user first)`;
  return `${name} ${latest} is available (you have ${current}). To update, ${how}, then restart ${restart}.`;
};

const RESTART_HOW = 'in Claude Code: run /mcp, pick screw-bugs, then Reconnect';

/** The doctor check for a build problem (see `buildProblem`). */
export const checkBuild = (problem: BuildProblem, name = 'screw-bugs'): DoctorCheck => {
  if (problem.kind === 'rebuild') {
    const rebuild = inFolder(problem.root, 'pnpm build');
    const where = rebuild.cwd === undefined ? '' : ` in the folder ${rebuild.cwd}`;
    return {
      id: 'update',
      ok: false,
      severity: 'warning',
      detail: `dist/ was built from commit ${problem.built}, but the checkout in ${problem.root} is at ${problem.head}.`,
      fix: {
        action: `Rebuild screw-bugs${where} (ask the user first), then restart the MCP server.`,
        command: rebuild.command,
        why: 'The CLI and the MCP server run dist/, not the source; ask the user first, then restart the MCP server',
      },
    };
  }
  return {
    id: 'update',
    ok: false,
    severity: 'warning',
    detail: `This ${name} process runs an older build (${problem.loaded}) than the one installed now (${problem.installed}).`,
    fix: {
      action: `Restart the ${name} MCP server (${RESTART_HOW}).`,
      why: 'It keeps running the code it started with until it restarts.',
    },
  };
};

/**
 * The doctor check for a newer version on the channel of `current` (see `channelOf`), from what
 * that channel's cache knows. When there is none it says only that: doctor's `version` check
 * already names the version running.
 */
export const checkVersion = (
  current: string,
  cache: UpdateCache,
  install: InstallMethod,
  options: { readonly enabled: boolean; readonly name?: string },
): DoctorCheck => {
  const name = options.name ?? 'screw-bugs';
  const channel = channelOf(current);
  const newer = newerThan(cache.latest, current);
  if (newer === undefined) {
    const on = channel === 'latest' ? '' : ` on the ${channel} channel`;
    const detail = !options.enabled
      ? 'Update check off'
      : cache.latest !== undefined && cache.lastSuccessMs !== undefined
        ? `Up to date${on}`
        : `No newer version known${on}`;
    return { id: 'update', ok: true, detail };
  }
  const update = updateCommandFor(install, name, channel);
  return {
    id: 'update',
    ok: false,
    severity: 'warning',
    detail: `${name} ${newer} is available (you have ${current}).`,
    fix:
      update.runs === 'config'
        ? {
            action: `Make the ${name} MCP server's command \`${update.command}\` in your MCP config (ask the user first), then restart the MCP server`,
            why:
              channel === 'latest'
                ? 'npx keeps running the version it cached until the command asks for the latest.'
                : `npx keeps running the version it cached until the command asks for the newest ${channel} build.`,
          }
        : {
            action: `Update with the command${update.cwd === undefined ? '' : ` in the folder ${update.cwd}`} (ask the user first), then restart the MCP server.`,
            command: update.command,
            why: 'Ask the user first, then restart the MCP server, which runs the old version until then',
          },
  };
};

type Needs =
  | HttpClient.HttpClient
  | FileSystem.FileSystem
  | Path.Path
  | PackageInfo
  | RunningBuild
  | ChildProcessSpawner.ChildProcessSpawner
  | Stdio.Stdio;

/**
 * The check for a newer screw-bugs on npm, once a day, in the background. screw-bugs only says
 * so (doctor, the MCP server's instructions, one CLI line a day); it never installs anything.
 */
export class UpdateCheck extends Context.Service<
  UpdateCheck,
  {
    /** Off in CI and with `SCREW_BUGS_UPDATE_CHECK=0`: nothing is fetched, read or said. */
    readonly enabled: boolean;
    /** On and with a cache folder to keep its results in: only then does anything check. */
    readonly active: boolean;
    readonly install: InstallMethod;
    /** The cache as saved (empty when off or unreadable). */
    readonly read: Effect.Effect<UpdateCache>;
    /**
     * Asks the registry when a check is due (`start`: `isDue`; `server`: `isDueInServer`) and
     * saves what it found. Returns the cache as it now stands. Never fails.
     */
    readonly checkIfDue: (rule: 'start' | 'server') => Effect.Effect<UpdateCache>;
    /**
     * A start check, then one whenever the next is due, for as long as the server runs. Ends at
     * once when not `active`.
     */
    readonly serverLoop: Effect.Effect<void>;
    /**
     * For a CLI command, before it runs: starts, in the background, a check if one is due
     * (`isDue`), and returns the wait for it, which ends when the check does (at once when none is
     * due) or `CLI_WAIT` after it started, whichever is first, whatever the filesystem does. When
     * not `active`, the wait is nothing.
     */
    readonly startCliCheck: Effect.Effect<Effect.Effect<void>>;
    /** The sentence about a newer version known from the cache, if there is one. */
    readonly notice: Effect.Effect<string | undefined>;
    /** Doctor's `update` check: a build to restart or rebuild, else a newer version. */
    readonly doctorCheck: Effect.Effect<DoctorCheck>;
    /**
     * The CLI's line about a newer version, on stderr: at most once a day, only to a terminal,
     * never with `--json` (or for `mcp`, whose stderr is the client's log). Gives up after
     * `CLI_WAIT` when the filesystem stalls.
     */
    readonly cliNotice: (args: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()('screw-bugs/UpdateCheck') {
  /** `platform` is the operating system's name (`process.platform`), for the cache folder. */
  static readonly layer = (platform: string): Layer.Layer<UpdateCheck, never, Needs> =>
    Layer.effect(
      UpdateCheck,
      Effect.gen(function* () {
        const context = yield* Effect.context<Needs>();
        const { name, version, root } = yield* PackageInfo;
        const enabled = yield* updateCheckEnabled;
        // A `next` build asks for, caches and suggests `next`; a stable one, `latest`.
        const channel = channelOf(version);
        const file = enabled ? yield* cacheFileFor(platform, channel) : undefined;
        const install = yield* detectInstall(root, name);
        const update = updateCommandFor(install, name, channel);
        const provide = <A>(effect: Effect.Effect<A, never, Needs>) =>
          Effect.provide(effect, context);

        const read =
          file === undefined ? Effect.succeed<UpdateCache>({}) : provide(readCache(file));

        const checkIfDue = (rule: 'start' | 'server') =>
          Effect.gen(function* () {
            if (file === undefined) return {};
            const before = yield* readCache(file);
            const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
            if (!(rule === 'start' ? isDue : isDueInServer)(before, now)) return before;
            const found = yield* fetchLatest(name, channel).pipe(Effect.option);
            // Read again: another process may have written while this one waited.
            const current = yield* readCache(file);
            const next: UpdateCache = Option.match(found, {
              onNone: () => ({ ...current, lastAttemptMs: now }),
              onSome: (latest) => {
                const { latest: _old, ...rest } = current;
                return {
                  ...rest,
                  lastAttemptMs: now,
                  lastSuccessMs: now,
                  ...(Option.isSome(latest) ? { latest: latest.value } : {}),
                };
              },
            });
            yield* writeCache(file, next);
            return next;
          }).pipe(provide);

        const serverLoop =
          file === undefined
            ? Effect.void
            : Effect.gen(function* () {
                let cache = yield* checkIfDue('start');
                while (true) {
                  const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
                  yield* Effect.sleep(nextCheckIn(cache, now));
                  cache = yield* checkIfDue('server');
                }
              });

        // Nothing here touches the filesystem before the fork: a stalled one cannot hold up the
        // command, and the wait is capped however it behaves (all of it is interruptible).
        const startCliCheck = Effect.gen(function* () {
          if (file === undefined) return Effect.void;
          // The cap counts from here, so the wait after the command is what is left of it.
          const check = yield* Effect.forkChild(
            Effect.gen(function* () {
              const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
              if (isDue(yield* readCache(file), now)) yield* checkIfDue('start');
            }).pipe(Effect.timeout(CLI_WAIT), Effect.ignore),
          );
          return Fiber.await(check).pipe(Effect.asVoid);
        }).pipe(provide);

        const newer = read.pipe(Effect.map((cache) => newerThan(cache.latest, version)));

        const notice = newer.pipe(
          Effect.map((latest) =>
            latest === undefined ? undefined : updateSentence(latest, version, update, { name }),
          ),
        );

        const doctorCheck = Effect.gen(function* () {
          const problem = yield* buildProblem(install);
          if (problem) return checkBuild(problem, name);
          return checkVersion(version, yield* read, install, { enabled, name });
        }).pipe(provide);

        const cliNotice = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            if (file === undefined || args.includes('--json') || args[0] === 'mcp') return;
            if (!(yield* Stdio.Stdio.use((stdio) => stdio.stderrIsTerminal))) return;
            const cache = yield* readCache(file);
            const latest = newerThan(cache.latest, version);
            const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
            if (latest === undefined) return;
            if (cache.notifiedMs !== undefined && now - cache.notifiedMs < ms(NOTICE_EVERY)) return;
            yield* Console.error(
              updateSentence(latest, version, update, {
                name,
                restart: 'any running MCP server',
              }),
            );
            yield* writeCache(file, { ...cache, notifiedMs: now });
          }).pipe(
            // A stalled filesystem only costs the line (or, once printed, its once-a-day mark).
            Effect.timeout(CLI_WAIT),
            Effect.ignore,
            provide,
          );

        return UpdateCheck.of({
          enabled,
          active: file !== undefined,
          install,
          read,
          checkIfDue,
          serverLoop,
          startCliCheck,
          notice,
          doctorCheck,
          cliNotice,
        });
      }),
    );
}
