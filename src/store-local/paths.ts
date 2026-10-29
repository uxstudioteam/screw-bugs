import { Effect, FileSystem, Path } from 'effect';

/**
 * Per-project data lives in `<project>/.screw-bugs/`. The directory ignores itself (a `.gitignore`
 * containing `*`), so runs, evidence and the account book never get committed, with no edits to
 * the project's own `.gitignore`.
 */
export const dataDir = (projectRoot: string) =>
  Path.Path.useSync((path) => path.join(projectRoot, '.screw-bugs'));

export const runsDir = (projectRoot: string) =>
  Path.Path.useSync((path) => path.join(projectRoot, '.screw-bugs', 'runs'));

export const accountBookPath = (projectRoot: string) =>
  Path.Path.useSync((path) => path.join(projectRoot, '.screw-bugs', 'accounts.sqlite'));

export const ensureDataDir = (projectRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* dataDir(projectRoot);
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, '.gitignore'), '*\n');
    return dir;
  });
