import { randomBytes } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Clock, Effect, Layer, Schema } from 'effect';
import {
  RunNotFound,
  type RunSummary,
  Storage,
  StorageFailed,
  withLiveness,
} from '../core/index.js';
import { CaseLedger, JobId, JobRecord, type JobSpec, runFiles } from '../schema/index.js';
import { ensureDataDir, runsDir } from './paths.js';

export const JOB_FILE = runFiles.job;
export const LEDGER_FILE = runFiles.ledger;
export const REPORT_FILE = runFiles.html;
export const EVIDENCE_DIR = runFiles.evidenceDir;

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * `YYYYMMDD-HHMMSS-xxxx` in UTC: sorts by creation time as plain text, and is a valid folder
 * name on every OS. The random suffix keeps IDs unique within the same second.
 */
export const newJobId = (date: Date = new Date()): JobId =>
  JobId.make(
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
      `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-` +
      randomBytes(2).toString('hex'),
  );

const isMissing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Writes to a temporary file first, so a reader in another process never sees half a file. */
const writeAtomic = (path: string, text: string) =>
  Effect.tryPromise({
    try: async () => {
      const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`;
      await writeFile(temporary, text);
      await rename(temporary, path);
    },
    catch: (cause) => new StorageFailed({ message: `Could not write ${path}.`, cause }),
  });

const writeJson = (path: string, value: unknown) =>
  writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);

const readJson = <S extends Schema.Codec<unknown, unknown, never, never>>(
  path: string,
  schema: S,
) =>
  Effect.tryPromise({
    try: () => readFile(path, 'utf8'),
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap((text) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)),
    Effect.mapError((cause) =>
      isMissing(cause)
        ? ('missing' as const)
        : new StorageFailed({ message: `${path} is unreadable or not valid.`, cause }),
    ),
  );

/**
 * A ledger as it should be reported now. A job whose process died (killed, crashed) is reported
 * errored once its heartbeat goes stale. The file itself is left alone: reads never write, so a
 * slow but live process (or one woken from sleep) is never overwritten, and its next heartbeat
 * makes it report as running again.
 */
const readLedgerFile = (path: string) =>
  Effect.all([readJson(path, CaseLedger), Clock.currentTimeMillis]).pipe(
    Effect.map(([ledger, now]) => withLiveness(ledger, now)),
  );

/**
 * Runs and evidence on disk: `.screw-bugs/runs/<jobId>/` holds `job.json`, `ledger.json` and
 * `evidence/` with the screenshots.
 */
export const StorageLocal = (projectRoot: string) => {
  const runDir = (jobId: JobId) => join(runsDir(projectRoot), jobId);

  const orNotFound =
    (jobId: JobId) =>
    <A, E>(effect: Effect.Effect<A, E | 'missing'>) =>
      effect.pipe(
        Effect.catchIf(
          (error): error is 'missing' => error === 'missing',
          () => Effect.fail(new RunNotFound({ jobId })),
        ),
      );

  return Layer.succeed(Storage, {
    createRun: (spec: JobSpec) =>
      Effect.gen(function* () {
        yield* ensureDataDir(projectRoot).pipe(
          Effect.mapError(
            (cause) =>
              new StorageFailed({ message: `Could not create ${runsDir(projectRoot)}.`, cause }),
          ),
        );
        const date = new Date();
        const jobId = newJobId(date);
        const dir = runDir(jobId);
        yield* Effect.tryPromise({
          try: () => mkdir(join(dir, EVIDENCE_DIR), { recursive: true }),
          catch: (cause) => new StorageFailed({ message: `Could not create ${dir}.`, cause }),
        });
        const record: JobRecord = { jobId, spec, createdAt: date.toISOString() };
        yield* writeJson(join(dir, JOB_FILE), record);
        return jobId;
      }),

    readJob: (jobId) => readJson(join(runDir(jobId), JOB_FILE), JobRecord).pipe(orNotFound(jobId)),

    readLedger: (jobId) => readLedgerFile(join(runDir(jobId), LEDGER_FILE)).pipe(orNotFound(jobId)),

    writeLedger: (ledger) => writeJson(join(runDir(ledger.jobId), LEDGER_FILE), ledger),

    listRuns: (limit) =>
      Effect.gen(function* () {
        const names = yield* Effect.tryPromise({
          try: () => readdir(runsDir(projectRoot)),
          catch: (cause) => cause,
        }).pipe(
          Effect.catch((cause) =>
            isMissing(cause)
              ? Effect.succeed<Array<string>>([])
              : Effect.fail(
                  new StorageFailed({ message: `Could not list ${runsDir(projectRoot)}.`, cause }),
                ),
          ),
        );
        const ids = names
          .filter((name) => Schema.is(JobId)(name))
          .sort()
          .reverse();
        const runs: Array<RunSummary> = [];
        for (const id of ids) {
          if (runs.length >= limit) break;
          const dir = join(runsDir(projectRoot), id);
          // A folder that is not a run (or a damaged one) is skipped rather than failing the list.
          const job = yield* readJson(join(dir, JOB_FILE), JobRecord).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          if (!job) continue;
          const ledger = yield* readLedgerFile(join(dir, LEDGER_FILE)).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          runs.push({ job, ledger });
        }
        return runs;
      }),

    writeReport: (jobId, html) =>
      Effect.gen(function* () {
        const path = join(runDir(jobId), REPORT_FILE);
        yield* writeAtomic(path, html);
        return path;
      }),

    hasReport: (jobId) =>
      Effect.tryPromise(() => access(join(runDir(jobId), REPORT_FILE))).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),

    runDir,
    reportPath: (jobId) => join(runDir(jobId), REPORT_FILE),
    evidencePath: (jobId, fileName) => join(runDir(jobId), EVIDENCE_DIR, fileName),
  });
};
