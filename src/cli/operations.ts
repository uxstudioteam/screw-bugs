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
  reportBundleOf,
  runFiles,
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

const isOver = (ledger: CaseLedger) => ledger.state === 'finished' || ledger.state === 'errored';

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
  /**
   * Once the run has ended: its `report.html`, or else its `report-interrupted.html` (see
   * `Storage.findReport`), if either was written.
   */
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
    /**
     * (Re)writes a run's report from its ledger as it is now: `report.html` for a run that ended,
     * `report-interrupted.html` for one whose process has been gone for `REPORT_STALE_MS`, and
     * returns the report that takes precedence. Fails for a run still going or gone for less.
     */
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

        const ownReport = (jobId: JobId) => path.join(storage.runDir(jobId), runFiles.html);

        /** The run's own `report.html`, with its bundle from the ledger as it is now. */
        const ownReportNow = (jobId: JobId) =>
          Effect.gen(function* () {
            const job = yield* storage.readJob(jobId);
            return {
              path: ownReport(jobId),
              bundle: reportBundleOf(job, yield* engine.status(jobId)),
            };
          });

        /**
         * How long ago the process of a run reported errored stopped beating (see `staleFor`),
         * and whether that is past `REPORT_STALE_MS`, so its `report-interrupted.html` may be
         * written. Before that it may only be paused, and come back to write its own report.
         */
        const goneFor = (ledger: CaseLedger) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              const stale = staleFor(ledger, now);
              return { stale, due: stale !== undefined && stale > REPORT_STALE_MS };
            }),
          );

        /**
         * Writes `report-interrupted.html` from the ledger as it is now, then returns the report
         * that takes precedence on disk (see `Storage.findReport`) and its bundle: the run's own
         * `report.html` may have landed meanwhile, and deleted the interrupted one.
         */
        const writeInterrupted = (jobId: JobId) =>
          Effect.gen(function* () {
            const written = yield* engine.writeReport(jobId, { interrupted: true });
            const found = yield* storage.findReport(jobId);
            if (found === written.path) return written;
            return found === ownReport(jobId) ? yield* ownReportNow(jobId) : undefined;
          });

        /**
         * The report of an ended run (see `Storage.findReport`). `report.html` is the run's own:
         * only its process writes it. A run that `goneFor` says is due and that has no report gets
         * `report-interrupted.html` written now, unless `write` is false. Best effort, once per
         * process.
         */
        const reportOf = (jobId: JobId, ledger: CaseLedger, write: boolean) =>
          Effect.gen(function* () {
            const found = yield* storage.findReport(jobId);
            if (found !== undefined || !write || reportFailed.has(jobId)) return found;
            if (!(yield* goneFor(ledger)).due) return undefined;
            return yield* writeInterrupted(jobId).pipe(
              Effect.map((report) => report?.path),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.sync(() => {
                      reportFailed.add(jobId);
                      return undefined;
                    }),
              ),
            );
          });

        /**
         * The ledger read by `read`, and the report path of an ended run. Unless `writeReport` is
         * false, an interrupted run's report may be written now (see `reportOf`).
         */
        const ledgerOf = (jobId: JobId, read: typeof engine.status, writeReport = true) =>
          Effect.gen(function* () {
            const ledger = yield* read(jobId).pipe(orRunNotFound(jobId));
            const reportPath = isOver(ledger)
              ? yield* reportOf(jobId, ledger, writeReport)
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

          // The same ownership as status reads: `report.html` only for a run that ended by
          // itself, `report-interrupted.html` for one whose process is gone (see `goneFor`).
          report: (raw) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const ledger = yield* engine.status(jobId).pipe(orRunNotFound(jobId));
              const { stale, due } = yield* goneFor(ledger);
              if (stale === undefined) {
                if (!isOver(ledger))
                  return yield* new Failure({
                    code: ExitCode.Usage,
                    reason: 'run_not_ended',
                    message: `Run ${jobId} has not ended yet; it writes its report.html when it does.`,
                  });
                return yield* engine.writeReport(jobId).pipe(orRunNotFound(jobId));
              }
              // The run's own report, written once it came back, is never replaced.
              if ((yield* storage.findReport(jobId)) === ownReport(jobId))
                return yield* ownReportNow(jobId).pipe(orRunNotFound(jobId));
              if (!due)
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'run_not_responding',
                  message:
                    `Run ${jobId} stopped responding ${Math.round(stale / 1000)} s ago; ` +
                    `an interrupted report is written after ${REPORT_STALE_MS / 60_000} minutes.`,
                });
              const report = yield* writeInterrupted(jobId).pipe(orRunNotFound(jobId));
              if (report) return report;
              return yield* new Failure({
                code: ExitCode.Internal,
                reason: 'report_missing',
                message: `The report of run ${jobId} was removed while it was being written.`,
              });
            }),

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
