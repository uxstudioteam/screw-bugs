import { Effect, FileSystem, Option, Path, Result, Schema, SemVer } from 'effect';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** How the running copy of screw-bugs was installed, worked out from where it lives. */
export type InstallMethod =
  /** A clone of the repository, run from its `dist/`. */
  | { readonly kind: 'git'; readonly root: string }
  /** `screw-bugs install`: a version in the user's screw-bugs folder, `home` (`user-install.ts`). */
  | { readonly kind: 'user'; readonly home: string }
  /** npx's cache (`~/.npm/_npx/…`): the MCP config runs `npx screw-bugs …`. */
  | { readonly kind: 'npx' }
  | { readonly kind: 'global'; readonly manager: 'npm' | 'pnpm' }
  /**
   * A dependency of the project in `project`, installed with `manager`, listed in the project's
   * package.json under `section` (missing when it is not listed there).
   */
  | {
      readonly kind: 'project';
      readonly manager: PackageManager;
      readonly project: string;
      readonly section?: DependencySection;
    }
  /** Somewhere else: the npm command is the best guess. */
  | { readonly kind: 'unknown' };

/** The file `screw-bugs install` leaves in a version's folder once that version is whole. */
export const VERSION_MARK = 'screw-bugs-version';

/** Where a project's package.json lists a dependency. */
export type DependencySection = 'dependencies' | 'devDependencies' | 'optionalDependencies';

/** The sections in the order they decide: npm lets `optionalDependencies` win over `dependencies`. */
const SECTIONS: ReadonlyArray<DependencySection> = [
  'optionalDependencies',
  'dependencies',
  'devDependencies',
];

const Dependencies = Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown));

/** The parts of a project's package.json that say where a dependency is listed. */
const ProjectManifest = Schema.Struct({
  dependencies: Dependencies,
  devDependencies: Dependencies,
  optionalDependencies: Dependencies,
});

/** Where the project's package.json lists `name`; none when it does not, or cannot be read. */
export const dependencySection = (project: string, name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifest = yield* fs
      .readFileString(path.join(project, 'package.json'))
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectManifest))),
        Effect.option,
      );
    return Option.match(manifest, {
      onNone: () => undefined,
      onSome: (found) => SECTIONS.find((section) => Object.hasOwn(found[section] ?? {}, name)),
    });
  });

/** Lock files, in the order they decide a project's package manager. */
const LOCK_FILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

/**
 * Where a package folder sits, from its path alone (`/` or `\` separated). `git` is decided before
 * this, by a `.git` in the folder; the project's package manager after it, by its lock file.
 */
export const classifyInstallPath = (
  packageRoot: string,
):
  | { readonly kind: 'npx' }
  | { readonly kind: 'global'; readonly manager: 'npm' | 'pnpm' }
  | { readonly kind: 'project'; readonly project: string }
  | { readonly kind: 'unknown' } => {
  const parts = packageRoot.split(/[\\/]+/);
  const lower = parts.map((part) => part.toLowerCase());
  if (lower.includes('_npx')) return { kind: 'npx' };
  const pnpmAt = lower.findIndex((part, i) => part === 'pnpm' && lower[i + 1] === 'global');
  if (pnpmAt >= 0) return { kind: 'global', manager: 'pnpm' };
  const modulesAt = lower.indexOf('node_modules');
  if (modulesAt < 0) return { kind: 'unknown' };
  // npm's global folder: `<prefix>/lib/node_modules` (macOS, Linux, nvm) or `…\npm\node_modules`
  // (Windows), with the package right in it.
  const before = lower[modulesAt - 1];
  if ((before === 'lib' || before === 'npm') && modulesAt === lower.length - 2) {
    return { kind: 'global', manager: 'npm' };
  }
  if (modulesAt === 0) return { kind: 'unknown' };
  // The project is the folder that holds the outermost node_modules.
  const separator = packageRoot.includes('/') ? '/' : '\\';
  return {
    kind: 'project',
    project: parts.slice(0, modulesAt).join(separator),
  };
};

/**
 * How the copy of `name` in `packageRoot` (the folder of its package.json) was installed.
 */
export const detectInstall = (packageRoot: string, name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
    // A `.git` folder (or, in a worktree, a file) next to package.json: a checkout.
    if (yield* exists(path.join(packageRoot, '.git'))) {
      return { kind: 'git', root: packageRoot } satisfies InstallMethod;
    }
    // Node loads modules from their real paths, so a pnpm dependency is seen in the project's
    // `node_modules/.pnpm/…`: its outermost node_modules is still the project's.
    const where = classifyInstallPath(packageRoot);
    if (where.kind !== 'project') return where satisfies InstallMethod;
    // `<home>/versions/<version>/node_modules/screw-bugs`, with `install`'s mark in the version's
    // folder.
    if (yield* exists(path.join(where.project, VERSION_MARK))) {
      const home = path.dirname(path.dirname(where.project));
      return { kind: 'user', home } satisfies InstallMethod;
    }
    let manager: PackageManager = 'npm';
    for (const [file, locked] of LOCK_FILES) {
      if (yield* exists(path.join(where.project, file))) {
        manager = locked;
        break;
      }
    }
    const section = yield* dependencySection(where.project, name);
    return {
      kind: 'project',
      manager,
      project: where.project,
      ...(section ? { section } : {}),
    } satisfies InstallMethod;
  });

/** What every shell takes literally without quotes. No `~` (a home folder at the start), no `\`. */
const PLAIN_WORD = /^[A-Za-z0-9_./:@+,=-]+$/;

/** A path with a drive letter (`C:\…`, `C:/…`) or a UNC path (`\\server\…`). */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/**
 * A POSIX path as one shell word, quoted only when it needs to be: single quotes (`'` as `'\''`),
 * inside which a POSIX shell expands nothing, so `$()`, backticks and `$VAR` stay text.
 */
export const shellWord = (word: string): string =>
  PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/**
 * `command` to run in `folder`: `cd <folder> && command` for a POSIX path; for a Windows path, the
 * command alone with the folder to run it in.
 *
 * A Windows path never gets a `cd`: in cmd, `cd "D:\app"` from a prompt on C: only changes D:'s
 * folder and stays on C:, so the command would run in the wrong project; `cd /d` is not understood
 * by PowerShell or Git Bash; and no quoting of a path is literal in all three.
 */
export const inFolder = (
  folder: string,
  command: string,
): { readonly command: string; readonly cwd?: string } =>
  WINDOWS_PATH.test(folder)
    ? { command, cwd: folder }
    : { command: `cd ${shellWord(folder)} && ${command}` };

/** The command that brings this copy up to date, and where it goes. */
export interface UpdateCommand {
  readonly command: string;
  /** `config`: the command goes in the MCP config instead of being run. */
  readonly runs: 'shell' | 'config';
  /** The folder to run it in, when it is not in the command (see `inFolder`). */
  readonly cwd?: string;
}

/** The flag that adds a dependency to `section` again (`-D` when it is not listed). */
const addFlag = (manager: PackageManager, section: DependencySection | undefined): string => {
  if (section === 'dependencies') return '';
  if (section === 'optionalDependencies') return manager === 'bun' ? ' --optional' : ' -O';
  return ' -D';
};

/**
 * The npm dist-tag a copy follows: `next` for a prerelease of the `next` channel (a version like
 * `0.1.1-next.57.gfa82ee8`, published from main by `next.yml`), else `latest`.
 */
export type Channel = 'latest' | 'next';

/** The channel of `version`: `next` when its prerelease starts with `next`, else `latest`. */
export const channelOf = (version: string): Channel => {
  const parsed = SemVer.parse(version);
  return Result.isSuccess(parsed) && parsed.success.prerelease[0] === 'next' ? 'next' : 'latest';
};

/**
 * The exact command that updates `name` installed this way, to the newest version on `channel`.
 * screw-bugs never runs it.
 */
export const updateCommandFor = (
  method: InstallMethod,
  name: string,
  channel: Channel = 'latest',
): UpdateCommand => {
  const latest = `${name}@${channel}`;
  switch (method.kind) {
    case 'git':
      return {
        ...inFolder(method.root, 'git pull && pnpm build'),
        runs: 'shell',
      };
    case 'user':
      // It keeps the channel itself.
      return { command: `${name} update`, runs: 'shell' };
    case 'npx':
      return { command: `npx -y ${latest} mcp`, runs: 'config' };
    case 'global':
      return {
        command: method.manager === 'pnpm' ? `pnpm add -g ${latest}` : `npm i -g ${latest}`,
        runs: 'shell',
      };
    case 'project':
      return {
        ...inFolder(
          method.project,
          `${method.manager} add${addFlag(method.manager, method.section)} ${latest}`,
        ),
        runs: 'shell',
      };
    case 'unknown':
      return { command: `npm i -g ${latest}`, runs: 'shell' };
  }
};
