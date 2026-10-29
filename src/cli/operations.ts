import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Random,
  Schedule,
  Schema,
} from 'effect';
import {
  Browser,
  Engine,
  REPORT_STALE_MS,
  type RunNotFound,
  type RunSummary,
  staleFor,
  Storage,
  type StorageFailed,
} from '../core/index.js';
import {
  type CaseLedger,
  type Device,
  type DoctorReport,
  JobId,
  type JobRecord,
  NewJobSpec,
  ProjectConfig,
  type ReportBundle,
} from '../schema/index.js';
import { CONFIG_FILE, loadConfig, missingConfig } from './config.js';
import { runDoctor } from './doctor.js';
import { ExitCode } from './exit-codes.js';
import { Failure, fromNotImplemented } from './failure.js';
import { PackageInfo } from './package-info.js';

/** How often a status call that waits rereads the ledger. */
export const STATUS_POLL_MS = 500;

/** The longest a status call may wait for a run to end. */
export const MAX_WAIT_SECONDS = 60;

/** Whether a run is past queued and running: it ended, or it waits for an answer. */
const hasEnded = (ledger: CaseLedger) => ledger.state !== 'queued' && ledger.state !== 'running';

export interface StartRunInput {
  /** A JobSpec, or part of one, as parsed JSON (from `--spec` or the MCP tool input). */
  readonly spec?: unknown;
  /** Overrides the spec's URL. */
  readonly url?: string | undefined;
  readonly device?: Device | undefined;
  /** Overrides the spec's instructions. */
  readonly instructions?: string | undefined;
  /** Overrides the spec's summary. */
  readonly summary?: string | undefined;
}

export interface AnswerInput {
  readonly jobId: string;
  readonly questionId: string;
  readonly text: string;
}

export interface InitInput {
  readonly baseUrl?: string | undefined;
  /** Overwrite an existing screw-bugs.json. */
  readonly force: boolean;
}

export interface RunResult {
  readonly ledger: CaseLedger;
  readonly runDir: string;
  /** The run's `report.html`, once the run has ended and the report was written. */
  readonly reportPath: string | undefined;
}

/**
 * Everything the CLI and the MCP server can do. Both are thin front ends over these, so the MCP
 * server has no logic of its own.
 */
export class Operations extends Context.Service<
  Operations,
  {
    readonly doctor: Effect.Effect<DoctorReport>;
    readonly init: (input: InitInput) => Effect.Effect<{ readonly path: string }, Failure>;
    readonly startRun: (
      input: StartRunInput,
      options: { readonly requireConfig: boolean },
    ) => Effect.Effect<{ readonly jobId: JobId; readonly runDir: string }, Failure>;
    /** Waits for a run started by this process to end. */
    readonly awaitRun: (jobId: JobId) => Effect.Effect<RunResult, Failure>;
    /** Stops a run started by this process and waits for its final report and ledger. */
    readonly stopRun: (jobId: JobId) => Effect.Effect<RunResult, Failure>;
    /**
     * The ledger, plus the job record for what was asked (such as its summary and instructions).
     * With `waitSeconds`, a queued or running run is given up to that long to end first; it works
     * for runs of any process, since it rereads the ledger.
     */
    readonly runStatus: (
      jobId: string,
      options?: { readonly waitSeconds?: number | undefined },
    ) => Effect.Effect<RunResult & { readonly job: JobRecord }, Failure>;
    /** (Re)writes `report.html` for a run, from its ledger as it is now. */
    readonly report: (
      jobId: string,
    ) => Effect.Effect<{ readonly path: string; readonly bundle: ReportBundle }, Failure>;
    readonly listRuns: (limit: number) => Effect.Effect<ReadonlyArray<RunSummary>, Failure>;
    readonly answer: (input: AnswerInput) => Effect.Effect<void, Failure>;
  }
>()('screw-bugs/Operations') {
  static readonly layer = (projectRoot: string) =>
    Layer.effect(
      Operations,
      Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const browser = yield* Browser;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const packageInfo = yield* PackageInfo;
        /** What the operations below read and write the project with. */
        const platform = <A, E>(
          effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | PackageInfo>,
        ) =>
          effect.pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.provideService(PackageInfo, packageInfo),
          );

        const decodeJobId = (raw: string) =>
          Schema.decodeUnknownEffect(JobId)(raw).pipe(
            Effect.mapError(
              () =>
                new Failure({
                  code: ExitCode.Usage,
                  reason: 'invalid_job_id',
                  message: `"${raw}" is not a job ID.`,
                }),
            ),
          );

        const runNotFound = (jobId: string) =>
          new Failure({
            code: ExitCode.Usage,
            reason: 'run_not_found',
            message: `No run with job ID ${jobId} in ${projectRoot}.`,
          });

        const orRunNotFound =
          (jobId: JobId) =>
          <A, R>(effect: Effect.Effect<A, RunNotFound | StorageFailed, R>) =>
            effect.pipe(
              Effect.catchTags({
                RunNotFound: () => Effect.fail(runNotFound(jobId)),
                StorageFailed: (e) => Effect.fail(storageFailure(e)),
              }),
            );

        /**
         * The ledger once the run is no longer queued or running, or as it is after
         * `waitSeconds`. Polls storage rather than waiting on the engine, so a run started by
         * another process counts too (and one whose process died ends when it goes stale).
         */
        const waitForEnd = (jobId: JobId, waitSeconds: number) =>
          engine
            .status(jobId)
            .pipe(
              Effect.repeat({ until: hasEnded, schedule: Schedule.spaced(STATUS_POLL_MS) }),
              Effect.timeoutOption(Duration.seconds(waitSeconds)),
              Effect.flatMap(
                Option.match({ onNone: () => engine.status(jobId), onSome: Effect.succeed }),
              ),
            );

        /** Runs whose report a status read failed to write; reads in this process don't retry. */
        const reportFailed = new Set<JobId>();

        /** Writes the report from the ledger as it is now; undefined when that fails. */
        const tryWriteReport = (jobId: JobId, revision?: string) =>
          engine.writeReport(jobId, revision === undefined ? {} : { revision }).pipe(
            Effect.map(({ path }): string | undefined => path),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.sync(() => {
                    reportFailed.add(jobId);
                    return undefined;
                  }),
            ),
          );

        /**
         * The report of an ended run, written now if its process did not: the write failed, or the
         * process is gone. A process whose heartbeat is merely stale may only be paused, so its
         * report waits until the heartbeat is `REPORT_STALE_MS` old. Best effort, once per process.
         */
        const reportOf = (jobId: JobId, ledger: CaseLedger) =>
          Effect.gen(function* () {
            if (yield* storage.hasReport(jobId)) return storage.reportPath(jobId);
            if (reportFailed.has(jobId)) return undefined;
            const stale = staleFor(ledger, yield* Clock.currentTimeMillis);
            if (stale !== undefined && stale <= REPORT_STALE_MS) return undefined;
            if (stale === undefined) return yield* tryWriteReport(jobId);
            // The process may come back while this report is written, and write its own final
            // report at any moment. Marking ours lets us take back exactly ours, never its.
            const revision = (yield* Random.nextIntBetween(0, 2 ** 32 - 1)).toString(16);
            const written = yield* tryWriteReport(jobId, revision);
            if (written === undefined) return undefined;
            const now = yield* engine.status(jobId).pipe(Effect.option);
            if (Option.isNone(now) || now.value.heartbeatAt === ledger.heartbeatAt) return written;
            // It came back: our report says it errored, which is no longer true.
            yield* storage.removeReport(jobId, { revision }).pipe(Effect.ignore);
            if (now.value.state !== 'finished' && now.value.state !== 'errored') return undefined;
            // It has ended since. It writes its report before its ledger, so its report is there
            // unless writing it failed; then the report is written from its final ledger.
            if (yield* storage.hasReport(jobId)) return storage.reportPath(jobId);
            return yield* tryWriteReport(jobId);
          });

        /**
         * The ledger read by `read`, and the report path of an ended run. Unless `writeReport` is
         * false, a missing report is written now (see `reportOf`).
         */
        const ledgerOf = (jobId: JobId, read: typeof engine.status, writeReport = true) =>
          Effect.gen(function* () {
            const ledger = yield* read(jobId).pipe(orRunNotFound(jobId));
            const ended = ledger.state === 'finished' || ledger.state === 'errored';
            const reportPath = !ended
              ? undefined
              : writeReport
                ? yield* reportOf(jobId, ledger)
                : (yield* storage.hasReport(jobId))
                  ? storage.reportPath(jobId)
                  : undefined;
            return { ledger, runDir: storage.runDir(jobId), reportPath } satisfies RunResult;
          });

        return Operations.of({
          doctor: runDoctor(projectRoot).pipe(Effect.provideService(Browser, browser), platform),

          init: (input) =>
            Effect.gen(function* () {
              const file = path.join(projectRoot, CONFIG_FILE);
              const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
              if (exists && !input.force) {
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'config_exists',
                  message: `${file} already exists. Pass --force to overwrite it.`,
                });
              }
              const config = yield* Schema.decodeUnknownEffect(ProjectConfig)({
                version: 1,
                ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
              }).pipe(Effect.mapError(invalidInput));
              yield* fs.writeFileString(file, `${JSON.stringify(config, null, 2)}\n`).pipe(
                Effect.mapError(
                  () =>
                    new Failure({
                      code: ExitCode.Config,
                      reason: 'config_not_written',
                      message: `Could not write ${file}.`,
                    }),
                ),
              );
              return { path: file };
            }),

          startRun: (input, options) =>
            Effect.gen(function* () {
              const config = yield* platform(loadConfig(projectRoot));
              if (!config && options.requireConfig) return yield* missingConfig(projectRoot);
              const fromSpec = Predicate.isObject(input.spec) ? input.spec : {};
              if (input.spec !== undefined && !Predicate.isObject(input.spec)) {
                return yield* invalidInput({ message: 'The job spec must be a JSON object.' });
              }
              const url =
                input.url ??
                (Predicate.hasProperty(fromSpec, 'url') ? fromSpec.url : undefined) ??
                config?.baseUrl;
              if (!url) {
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'missing_url',
                  message: 'No URL to test. Pass a URL, or set baseUrl in screw-bugs.json.',
                });
              }
              const spec = yield* Schema.decodeUnknownEffect(NewJobSpec)({
                version: 1,
                ...fromSpec,
                url,
                ...(input.device ? { device: input.device } : {}),
                ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
                ...(input.summary !== undefined ? { summary: input.summary } : {}),
              }).pipe(Effect.mapError(invalidInput));
              const jobId = yield* engine.startRun(spec).pipe(
                Effect.catchTags({
                  NotImplemented: (e) => Effect.fail(fromNotImplemented(e)),
                  StorageFailed: (e) => Effect.fail(storageFailure(e)),
                }),
              );
              return { jobId, runDir: storage.runDir(jobId) };
            }),

          awaitRun: (jobId) => ledgerOf(jobId, engine.awaitRun),

          // The run has just tried to write its report; when that failed, trying again here
          // would only hold up Ctrl+C.
          stopRun: (jobId) =>
            ledgerOf(
              jobId,
              (id) => engine.stopRun(id).pipe(Effect.andThen(engine.status(id))),
              false,
            ),

          runStatus: (raw, options) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const waitSeconds = options?.waitSeconds ?? 0;
              const result = yield* ledgerOf(jobId, (id) =>
                waitSeconds > 0 ? waitForEnd(id, waitSeconds) : engine.status(id),
              );
              const job = yield* storage.readJob(jobId).pipe(orRunNotFound(jobId));
              return { ...result, job };
            }),

          report: (raw) =>
            decodeJobId(raw).pipe(
              Effect.flatMap((jobId) => engine.writeReport(jobId).pipe(orRunNotFound(jobId))),
            ),

          listRuns: (limit) => storage.listRuns(limit).pipe(Effect.mapError(storageFailure)),

          answer: (input) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(input.jobId);
              yield* engine.answer({ jobId, questionId: input.questionId, text: input.text }).pipe(
                Effect.catchTags({
                  NotImplemented: (e) => Effect.fail(fromNotImplemented(e)),
                  RunNotFound: () => Effect.fail(runNotFound(jobId)),
                }),
              );
            }),
        });
      }),
    );
}

const invalidInput = (error: { readonly message: string }) =>
  new Failure({ code: ExitCode.Usage, reason: 'invalid_job', message: error.message });

const storageFailure = (error: StorageFailed) =>
  new Failure({ code: ExitCode.Internal, reason: 'storage_failed', message: error.message });
