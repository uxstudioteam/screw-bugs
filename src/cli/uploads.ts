import { Effect, FileSystem, Option, Path } from 'effect';
import {
  contentMatches,
  type FileNeeded,
  type FileProblem,
  fileProblemText,
  formatFilesNeeded,
  UPLOAD_HEAD_BYTES,
  UPLOAD_TAIL_BYTES,
  type UploadSource,
  uploadTypeOf,
} from '../core/index.js';
import { casesOf, type JobSpec, UPLOAD_MAX_BYTES, uploadFilesOf } from '../schema/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';

/** The first and last bytes of an open file, as `contentMatches` reads them. */
const sample = (file: FileSystem.File, size: number) =>
  Effect.gen(function* () {
    const read = (length: number, position: number) =>
      length <= 0
        ? Effect.succeed(new Uint8Array())
        : file
            .readAlloc(length, { position: BigInt(position) })
            .pipe(Effect.map(Option.getOrElse(() => new Uint8Array())));
    const head = yield* read(Math.min(size, UPLOAD_HEAD_BYTES), 0);
    const tailLength = Math.min(size, UPLOAD_TAIL_BYTES);
    const tail = yield* read(tailLength, size - tailLength);
    return { head, tail, size };
  });

/**
 * Checks every file the job's upload steps give against the project folder: it must be a file
 * inside the project (links resolved), neither empty nor over `UPLOAD_MAX_BYTES`, with content
 * that fits its extension (`contentMatches`) unless the job allows a mismatch for it. Nothing is copied or kept but names, sizes and
 * where the files really are.
 */
export const checkUploads = (projectRoot: string, spec: JobSpec) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(projectRoot).pipe(Effect.orElseSucceed(() => projectRoot));
    const sources: Array<UploadSource> = [];
    const needed: Array<FileNeeded> = [];
    for (const { path: relative, about, allowMismatch } of uploadFilesOf(casesOf(spec))) {
      const type = uploadTypeOf(relative);
      const problem = (
        kind: FileProblem,
        details: { readonly size?: number; readonly error?: string } = {},
      ) =>
        needed.push({
          path: relative,
          type,
          ...(about?.trim() ? { about } : {}),
          ...(allowMismatch === true ? { allowMismatch } : {}),
          problem: kind,
          reason: fileProblemText(kind, { type, ...details }),
        });
      const real = yield* fs.realPath(path.resolve(root, relative)).pipe(Effect.option);
      if (Option.isNone(real)) {
        problem('missing');
        continue;
      }
      const inside = path.relative(root, real.value);
      if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) {
        problem('outside_project');
        continue;
      }
      const checked = yield* Effect.scoped(
        Effect.gen(function* () {
          const info = yield* fs.stat(real.value);
          if (info.type !== 'File') return { problem: 'not_a_file' } as const;
          const size = Number(info.size);
          if (size === 0) return { problem: 'empty' } as const;
          if (size > UPLOAD_MAX_BYTES) return { problem: 'too_big', size } as const;
          if (allowMismatch === true) return { size };
          const file = yield* fs.open(real.value, { flag: 'r' });
          const matches = contentMatches(relative, yield* sample(file, size));
          return matches ? { size } : ({ problem: 'wrong_type' } as const);
        }),
      ).pipe(
        Effect.catch((error) =>
          Effect.succeed({ problem: 'unreadable', error: error.message } as const),
        ),
      );
      if ('problem' in checked) {
        problem(checked.problem, checked);
        continue;
      }
      sources.push({ path: relative, absolute: real.value, size: checked.size });
    }
    return { sources, needed };
  });

/** Nothing started: the files a job needs, for the caller's agent to create (`formatFilesNeeded`). */
export const filesNeeded = (projectRoot: string, files: ReadonlyArray<FileNeeded>) =>
  new Failure({
    code: ExitCode.FilesNeeded,
    reason: 'files_needed',
    message: formatFilesNeeded(files),
    paths: [projectRoot],
    details: { projectRoot, files },
  });
