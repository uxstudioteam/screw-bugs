import { Effect, FileSystem, Path } from 'effect';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** How the running copy of screw-bugs was installed, worked out from where it lives. */
export type InstallMethod =
  /** A clone of the repository, run from its `dist/`. */
  | { readonly kind: 'git'; readonly root: string }
  /** npx's cache (`~/.npm/_npx/…`): the MCP config runs `npx screw-bugs …`. */
  | { readonly kind: 'npx' }
  | { readonly kind: 'global'; readonly manager: 'npm' | 'pnpm' }
  /** A dependency of the project in `project`, installed with `manager`. */
  | { readonly kind: 'project'; readonly manager: PackageManager; readonly project: string }
  /** Somewhere else: the npm command is the best guess. */
  | { readonly kind: 'unknown' };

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
  return { kind: 'project', project: parts.slice(0, modulesAt).join(separator) };
};

/** How the copy in `packageRoot` (the folder of its package.json) was installed. */
export const detectInstall = (packageRoot: string) =>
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
    for (const [file, manager] of LOCK_FILES) {
      if (yield* exists(path.join(where.project, file))) {
        return { kind: 'project', manager, project: where.project } satisfies InstallMethod;
      }
    }
    return { kind: 'project', manager: 'npm', project: where.project } satisfies InstallMethod;
  });

/** A path as one shell word: quoted only when it needs to be. */
export const shellWord = (word: string): string =>
  /^[A-Za-z0-9_./:\\@~+-]+$/.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`;

/** The command that brings this copy up to date, and where it goes. */
export interface UpdateCommand {
  readonly command: string;
  /** `config`: the command goes in the MCP config instead of being run. */
  readonly runs: 'shell' | 'config';
}

/** The exact command that updates `name` installed this way. screw-bugs never runs it. */
export const updateCommandFor = (method: InstallMethod, name: string): UpdateCommand => {
  const latest = `${name}@latest`;
  switch (method.kind) {
    case 'git':
      return { command: `cd ${shellWord(method.root)} && git pull && pnpm build`, runs: 'shell' };
    case 'npx':
      return { command: `npx -y ${latest} mcp`, runs: 'config' };
    case 'global':
      return {
        command: method.manager === 'pnpm' ? `pnpm add -g ${latest}` : `npm i -g ${latest}`,
        runs: 'shell',
      };
    case 'project':
      return {
        command: `cd ${shellWord(method.project)} && ${method.manager} add -D ${latest}`,
        runs: 'shell',
      };
    case 'unknown':
      return { command: `npm i -g ${latest}`, runs: 'shell' };
  }
};
