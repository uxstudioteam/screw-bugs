import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Effect } from 'effect';

/**
 * Per-project data lives in `<project>/.screw-bugs/`. The directory ignores itself (a `.gitignore`
 * containing `*`), so runs, evidence and the account book never get committed, with no edits to
 * the project's own `.gitignore`.
 */
export const dataDir = (projectRoot: string): string => join(projectRoot, '.screw-bugs');

export const runsDir = (projectRoot: string): string => join(dataDir(projectRoot), 'runs');

export const accountBookPath = (projectRoot: string): string =>
  join(dataDir(projectRoot), 'accounts.sqlite');

export const ensureDataDir = (projectRoot: string) =>
  Effect.tryPromise(async () => {
    const dir = dataDir(projectRoot);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '.gitignore'), '*\n');
    return dir;
  });
