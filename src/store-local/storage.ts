import { DateTime, Effect, FileSystem, Layer, Path, PlatformError, Random, Schema } from 'effect';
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
export const INTERRUPTED_REPORT_FILE = runFiles.interruptedHtml;
export const EVIDENCE_DIR = runFiles.evidenceDir;

/** `n` random bytes as lowercase hex. */
const randomHex = (bytes: number) =>
  Random.nextIntBetween(0, 2 ** (8 * bytes) - 1).pipe(
    Effect.map((n) => n.toString(16).padStart(2 * bytes, '0')),
  );

/** Random bytes in a job ID: 8 hex digits, so two jobs in the same second rarely draw the same. */
const SUFFIX_BYTES = 4;
/** How many fresh IDs `createRun` tries when the folder of the one it drew already exists. */
const CREATE_ATTEMPTS = 5;

/**
 * `YYYYMMDD-HHMMSS-xxxxxxxx` in UTC: sorts by creation time as plain text, and is a valid folder
 * name on every OS. The random suffix tells apart jobs created in the same second.
 */
export const formatJobId = (at: DateTime.DateTime, suffix: string): JobId =>
  JobId.make(
    `${DateTime.formatIso(at).slice(0, 19).replaceAll('-', '').replaceAll(':', '').replace('T', '-')}-${suffix}`,
  );

/** A fresh job ID for the current time. */
export const newJobId = Effect.all([DateTime.now, randomHex(SUFFIX_BYTES)]).pipe(
  Effect.map(([now, suffix]) => formatJobId(now, suffix)),
);

const isMissing = (error: unknown) =>
  error instanceof PlatformError.PlatformError && error.reason._tag === 'NotFound';

const isTaken = (error: unknown) =>
  error instanceof PlatformError.PlatformError && error.reason._tag === 'AlreadyExists';

/**
 * Runs and evidence on disk: `.screw-bugs/runs/<jobId>/` holds `job.json`, `ledger.json` and
 * `evidence/<NN>/` with the screenshots of the NNth case.
 */
export const StorageLocal = (projectRoot: string) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runs = yield* runsDir(projectRoot);
      const runDir = (jobId: JobId) => path.join(runs, jobId);
      const ensureData = ensureDataDir(projectRoot).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );

      /**
       * A path inside the run folder, for a relative path the engine gave (`evidence/01/02.json`):
       * plain names joined by `/`, never absolute and never `..`.
       */
      const inRun = (jobId: JobId, relative: string) => {
        const parts = relative.split('/');
        if (!parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== '..' && part !== '.'))
          throw new Error(`Not a path inside a run folder: ${relative}`);
        return path.join(runDir(jobId), ...parts);
      };

      /** Writes to a temporary file first, so a reader in another process never sees half a file. */
      const writeAtomic = (file: string, text: string) =>
        Effect.gen(function* () {
          const temporary = `${file}.${yield* randomHex(4)}.tmp`;
          yield* fs.writeFileString(temporary, text);
          yield* fs.rename(temporary, file);
        }).pipe(
          Effect.mapError(
            (cause) => new StorageFailed({ message: `Could not write ${file}.`, cause }),
          ),
        );

      const writeJson = (file: string, value: unknown) =>
        writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);

      const readJson = <S extends Schema.Codec<unknown, unknown, never, never>>(
        file: string,
        schema: S,
      ) =>
        fs.readFileString(file).pipe(
          Effect.flatMap((text) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)),
          Effect.mapError((cause) =>
            isMissing(cause)
              ? ('missing' as const)
              : new StorageFailed({ message: `${file} is unreadable or not valid.`, cause }),
          ),
        );

      /**
       * A ledger as it should be reported now. A job whose process died (killed, crashed) is
       * reported errored once its heartbeat goes stale. The file itself is left alone: reads never
       * write, so a slow but live process (or one woken from sleep) is never overwritten, and its
       * next heartbeat makes it report as running again.
       */
      const readLedgerFile = (file: string) =>
        Effect.all([readJson(file, CaseLedger), DateTime.now]).pipe(
          Effect.map(([ledger, now]) => withLiveness(ledger, DateTime.toEpochMillis(now))),
        );

      const orNotFound =
        (jobId: JobId) =>
        <A, E>(effect: Effect.Effect<A, E | 'missing'>) =>
          effect.pipe(
            Effect.catchIf(
              (error): error is 'missing' => error === 'missing',
              () => Effect.fail(new RunNotFound({ jobId })),
            ),
          );

      return Storage.of({
        createRun: (spec: JobSpec) =>
          Effect.gen(function* () {
            yield* ensureData.pipe(
              Effect.mapError(
                (cause) => new StorageFailed({ message: `Could not create ${runs}.`, cause }),
              ),
            );
            const failed = (dir: string) => (cause: unknown) =>
              new StorageFailed({ message: `Could not create ${dir}.`, cause });
            yield* fs.makeDirectory(runs, { recursive: true }).pipe(Effect.mapError(failed(runs)));
            /**
             * Claims a fresh run folder. Creating it without `recursive` fails when it exists, and
             * the OS does that atomically, so of two jobs that drew the same ID (in this process or
             * another, such as the CLI and the MCP server) only one gets the folder; the other draws
             * again rather than writing over the first one's run.
             */
            const claim = (attempt: number): Effect.Effect<[DateTime.Utc, JobId], StorageFailed> =>
              Effect.gen(function* () {
                const now = yield* DateTime.now;
                const jobId = formatJobId(now, yield* randomHex(SUFFIX_BYTES));
                const dir = runDir(jobId);
                return yield* fs.makeDirectory(dir).pipe(
                  Effect.as<[DateTime.Utc, JobId]>([now, jobId]),
                  Effect.catch((cause) =>
                    isTaken(cause) && attempt < CREATE_ATTEMPTS
                      ? claim(attempt + 1)
                      : Effect.fail(failed(dir)(cause)),
                  ),
                );
              });
            const [now, jobId] = yield* claim(1);
            const dir = runDir(jobId);
            yield* fs
              .makeDirectory(path.join(dir, EVIDENCE_DIR))
              .pipe(Effect.mapError(failed(dir)));
            const record: JobRecord = { jobId, spec, createdAt: DateTime.formatIso(now) };
            yield* writeJson(path.join(dir, JOB_FILE), record);
            return jobId;
          }),

        readJob: (jobId) =>
          readJson(path.join(runDir(jobId), JOB_FILE), JobRecord).pipe(orNotFound(jobId)),

        readLedger: (jobId) =>
          readLedgerFile(path.join(runDir(jobId), LEDGER_FILE)).pipe(orNotFound(jobId)),

        writeLedger: (ledger) => writeJson(path.join(runDir(ledger.jobId), LEDGER_FILE), ledger),

        listRuns: (limit) =>
          Effect.gen(function* () {
            const names = yield* fs
              .readDirectory(runs)
              .pipe(
                Effect.catch((cause) =>
                  isMissing(cause)
                    ? Effect.succeed<ReadonlyArray<string>>([])
                    : Effect.fail(new StorageFailed({ message: `Could not list ${runs}.`, cause })),
                ),
              );
            const ids = names
              .filter((name) => Schema.is(JobId)(name))
              .sort()
              .reverse();
            const found: Array<RunSummary> = [];
            for (const id of ids) {
              if (found.length >= limit) break;
              const dir = path.join(runs, id);
              // A folder that is not a run (or a damaged one) is skipped rather than failing the list.
              const job = yield* readJson(path.join(dir, JOB_FILE), JobRecord).pipe(
                Effect.orElseSucceed(() => undefined),
              );
              if (!job) continue;
              const ledger = yield* readLedgerFile(path.join(dir, LEDGER_FILE)).pipe(
                Effect.orElseSucceed(() => undefined),
              );
              found.push({ job, ledger });
            }
            return found;
          }),

        writeReport: (jobId, html) =>
          Effect.gen(function* () {
            const file = path.join(runDir(jobId), REPORT_FILE);
            yield* writeAtomic(file, html);
            // The run's own report replaces one written while it looked gone.
            yield* fs
              .remove(path.join(runDir(jobId), INTERRUPTED_REPORT_FILE), { force: true })
              .pipe(Effect.ignore);
            return file;
          }),

        writeInterruptedReport: (jobId, html) =>
          Effect.gen(function* () {
            const file = path.join(runDir(jobId), INTERRUPTED_REPORT_FILE);
            yield* writeAtomic(file, html);
            return file;
          }),

        findReport: (jobId) =>
          Effect.gen(function* () {
            for (const name of [REPORT_FILE, INTERRUPTED_REPORT_FILE]) {
              const file = path.join(runDir(jobId), name);
              if (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))) return file;
            }
            return undefined;
          }),

        runDir,
        evidencePath: (jobId, fileName) => path.join(runDir(jobId), EVIDENCE_DIR, fileName),

        filePath: inRun,

        writeFile: (jobId, relative, text) =>
          Effect.gen(function* () {
            const file = inRun(jobId, relative);
            yield* fs
              .makeDirectory(path.dirname(file), { recursive: true })
              .pipe(
                Effect.mapError(
                  (cause) => new StorageFailed({ message: `Could not write ${file}.`, cause }),
                ),
              );
            yield* writeAtomic(file, text);
          }),

        readFile: (jobId, relative) =>
          Effect.suspend(() => {
            const file = inRun(jobId, relative);
            return fs
              .readFileString(file)
              .pipe(
                Effect.catch((cause) =>
                  isMissing(cause)
                    ? Effect.succeed(undefined)
                    : Effect.fail(new StorageFailed({ message: `Could not read ${file}.`, cause })),
                ),
              );
          }),

        probe: (jobId, relative, headBytes) =>
          Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fs.open(inRun(jobId, relative), { flag: 'r' });
              const size = Number((yield* file.stat).size);
              const head =
                headBytes > 0 && size > 0
                  ? yield* file.readAlloc(Math.min(headBytes, size))
                  : undefined;
              return {
                size,
                head: head?._tag === 'Some' ? head.value : new Uint8Array(),
              };
            }),
          ).pipe(Effect.orElseSucceed(() => undefined)),
      });
    }),
  );
