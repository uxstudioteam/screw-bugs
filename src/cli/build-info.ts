import { Context, DateTime, Effect, FileSystem, Layer, Path, Random, Schema } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import type { InstallMethod } from './install-method.js';
import { PackageInfo } from './package-info.js';

/** Written into `dist/` by `pnpm build`, after the compiler. */
export const BUILD_INFO_FILE = 'build-info.json';

/** What a build of `dist/` was made from. */
export const BuildInfo = Schema.Struct({
  /** Different for every build, so a running process can tell it was rebuilt under it. */
  id: Schema.String,
  builtAt: Schema.String,
  /** The checkout's HEAD when it was built; missing when it was not built in a git checkout. */
  commit: Schema.optionalKey(Schema.String),
});
export type BuildInfo = typeof BuildInfo.Type;

const GIT_COMMIT = /^[0-9a-f]{40}$/;

/** The commit a checkout in `root` is at, if it is one and git can tell. */
export const gitHead = (
  root: string,
): Effect.Effect<string | undefined, never, ChildProcessSpawner.ChildProcessSpawner> =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.string(ChildProcess.make('git', ['rev-parse', 'HEAD'], { cwd: root })),
  ).pipe(
    Effect.map((out) => (GIT_COMMIT.test(out.trim()) ? out.trim() : undefined)),
    Effect.orElseSucceed(() => undefined),
  );

const buildInfoPath = (root: string) =>
  Path.Path.useSync((path) => path.join(root, 'dist', BUILD_INFO_FILE));

/** The stamp of the build in `<root>/dist`, if it has a readable one. */
export const readBuildInfo = (
  root: string,
): Effect.Effect<BuildInfo | undefined, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(yield* buildInfoPath(root));
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(BuildInfo))(text);
  }).pipe(Effect.orElseSucceed(() => undefined));

/** Stamps `<root>/dist` with a new build ID, the time and the checkout's commit. */
export const stampBuild = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const commit = yield* gitHead(root);
    const id = (yield* Random.nextIntBetween(0, 2 ** 32 - 1)).toString(16).padStart(8, '0');
    const builtAt = DateTime.formatIso(yield* DateTime.now);
    const info: BuildInfo = { id: `${builtAt}-${id}`, builtAt, ...(commit ? { commit } : {}) };
    const file = yield* buildInfoPath(root);
    yield* fs.writeFileString(file, `${JSON.stringify(info, null, 2)}\n`);
    return file;
  });

/** What this process loaded when it started: its version and build. */
export class RunningBuild extends Context.Service<
  RunningBuild,
  { readonly version: string; readonly build: BuildInfo | undefined }
>()('screw-bugs/RunningBuild') {
  static readonly layer = Layer.effect(
    RunningBuild,
    Effect.gen(function* () {
      const { version, root } = yield* PackageInfo;
      return { version, build: yield* readBuildInfo(root) };
    }),
  );
}

const PackageVersion = Schema.Struct({ version: Schema.String });

/** What is on disk now: the version in package.json and the build in `dist/`. */
const installedNow = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const version = yield* fs.readFileString(path.join(root, 'package.json')).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(PackageVersion))),
      Effect.map((json) => json.version),
      Effect.orElseSucceed(() => undefined),
    );
    return { version, build: yield* readBuildInfo(root) };
  });

/** Something about the build that needs fixing; at most one is reported, the first that applies. */
export type BuildProblem =
  /** This process runs older code than is now installed: it must be restarted to use it. */
  | { readonly kind: 'restart'; readonly loaded: string; readonly installed: string }
  /** A checkout's `dist/` was built from another commit than the one checked out. */
  | {
      readonly kind: 'rebuild';
      readonly root: string;
      readonly built: string;
      readonly head: string;
    };

/** A commit's short form, as git shows it. */
export const short = (commit: string) => commit.slice(0, 7);

/** `2026-11-08T14:02:33.123Z` as `2026-11-08T14:02Z`; anything else as it is. */
const toTheMinute = (iso: string) => {
  const found = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::[\d.]+)?Z$/.exec(iso);
  return found ? `${found[1]}Z` : iso;
};

/**
 * What a build was made from, for people: `commit fa82ee8, built 2026-11-08T14:02Z` (no commit
 * when it was not built in a git checkout). None without a stamp.
 */
export const describeBuild = (build: BuildInfo | undefined): string | undefined =>
  build === undefined
    ? undefined
    : [
        ...(build.commit ? [`commit ${short(build.commit)}`] : []),
        `built ${toTheMinute(build.builtAt)}`,
      ].join(', ');

/**
 * Whether the code running differs from what is installed (any install: a rebuilt `dist/` or a
 * new version in package.json), and, for a git checkout, whether `dist/` is behind it. Works
 * offline. A build without a stamp (from before stamps, or not built with `pnpm build`) skips the
 * checks that need one.
 */
export const buildProblem = (
  install: InstallMethod,
): Effect.Effect<
  BuildProblem | undefined,
  never,
  | RunningBuild
  | PackageInfo
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.gen(function* () {
    const running = yield* RunningBuild;
    const { root, name } = yield* PackageInfo;
    const path = yield* Path.Path;
    // Each version of a user's install has a folder of its own: what is installed now is in the
    // one `screw-bugs update` switched to.
    const now = yield* installedNow(
      install.kind === 'user' ? path.join(install.home, 'current', 'node_modules', name) : root,
    );
    if (running.build && now.build && running.build.id !== now.build.id) {
      return {
        kind: 'restart',
        loaded: running.build.builtAt,
        installed: now.build.builtAt,
      } as const;
    }
    if (now.version !== undefined && now.version !== running.version) {
      return { kind: 'restart', loaded: running.version, installed: now.version } as const;
    }
    if (install.kind !== 'git' || now.build?.commit === undefined) return undefined;
    const head = yield* gitHead(install.root);
    if (head === undefined || head === now.build.commit) return undefined;
    return {
      kind: 'rebuild',
      root: install.root,
      built: short(now.build.commit),
      head: short(head),
    } as const;
  });
