import { Cause, Context, DateTime, Effect, Fiber, Layer, Semaphore } from 'effect';
import {
  type Answer,
  type CaseEntry,
  type CaseLedger,
  casesOf,
  type JobId,
  type JobRecord,
  type JobSpec,
  type ReportBundle,
  reportBundleOf,
} from '../schema/index.js';
import { NotImplemented, type RunNotFound, StorageFailed } from './errors.js';
import { HEARTBEAT_INTERVAL_MS, markUnreached, ProcessId, RUN_INTERRUPTED } from './liveness.js';
import { AccountBook, Browser, Notifier, ReportRenderer, Storage } from './services.js';
import { runCase } from './steps.js';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * The longest one write of `report.html` or `ledger.json` (or removing a report) may take. A run's
 * writes are uninterruptible, so its final state is never half recorded; this bound keeps a hung
 * disk from holding up the first Ctrl+C forever. A write that times out never leaves a half-written
 * file: storage writes a temporary file, then renames it.
 */
export const WRITE_TIMEOUT_MS = 5_000;

/** `write`, failing with StorageFailed if it takes longer than `WRITE_TIMEOUT_MS`. */
const bounded = <A>(what: string, write: Effect.Effect<A, StorageFailed>) =>
  write.pipe(
    Effect.timeoutOrElse({
      duration: WRITE_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          new StorageFailed({
            message: `Writing ${what} took longer than ${WRITE_TIMEOUT_MS / 1000} s.`,
          }),
        ),
    }),
  );

/** Executes runs. The CLI and the MCP server are thin callers of this. */
export class Engine extends Context.Service<
  Engine,
  {
    /** Returns as soon as the job is recorded; the run continues in the background. */
    readonly startRun: (spec: JobSpec) => Effect.Effect<JobId, NotImplemented | StorageFailed>;
    /** Waits for a run this process started, then returns its final ledger. */
    readonly awaitRun: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    /**
     * Stops a run this process started, as Ctrl+C does, and waits until its final report and
     * ledger are written (or their writes time out). Does nothing for any other run.
     */
    readonly stopRun: (jobId: JobId) => Effect.Effect<void>;
    readonly status: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    readonly answer: (answer: Answer) => Effect.Effect<void, RunNotFound | NotImplemented>;
    /**
     * (Re)writes a run's `report.html` from its current ledger; returns its path and contents.
     * `revision` marks the page (see `Storage.removeReport`).
     */
    readonly writeReport: (
      jobId: JobId,
      options?: { readonly revision?: string },
    ) => Effect.Effect<
      { readonly path: string; readonly bundle: ReportBundle },
      RunNotFound | StorageFailed
    >;
  }
>()('screw-bugs/Engine') {
  static readonly layer = Layer.effect(
    Engine,
    Effect.gen(function* () {
      const browser = yield* Browser;
      const storage = yield* Storage;
      yield* AccountBook;
      const notifier = yield* Notifier;
      const renderer = yield* ReportRenderer;
      const pid = yield* ProcessId;
      // Runs live as long as the engine: one command, or the whole MCP server process.
      const scope = yield* Effect.scope;
      const running = new Map<JobId, Fiber.Fiber<void>>();

      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

      /** Every ledger write says which process wrote it and that it was alive just now. */
      const stamped = (ledger: CaseLedger) =>
        now.pipe(
          Effect.map((heartbeatAt): CaseLedger => ({
            ...ledger,
            heartbeatAt,
            ...(pid !== undefined ? { pid } : {}),
          })),
        );

      const renderReport = (job: JobRecord, ledger: CaseLedger, revision?: string) =>
        Effect.suspend(() => {
          const bundle = reportBundleOf(job, ledger);
          const html = renderer.html(bundle, { revision });
          return bounded('report.html', storage.writeReport(job.jobId, html)).pipe(
            Effect.map((path) => ({ path, bundle })),
          );
        });

      /**
       * Writes the report of a run that just ended. The report is derived from the ledger and can
       * be rewritten with `screw-bugs report`, so failing to write it never changes the run's
       * result: the notifier says so, and the run reports no report path. A report already there
       * describes the run as it was before (one a status read wrote while this process looked
       * gone), so it is removed rather than left to contradict the ledger.
       */
      const reportOnEnd = (ledger: CaseLedger) =>
        storage.readJob(ledger.jobId).pipe(
          Effect.flatMap((job) => renderReport(job, ledger)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : bounded('report.html', storage.removeReport(ledger.jobId)).pipe(
                  Effect.ignore,
                  Effect.andThen(
                    notifier.notify({
                      jobId: ledger.jobId,
                      state: ledger.state,
                      message:
                        `The run ended, but report.html could not be written: ${messageOf(Cause.squash(cause)).replace(/\.$/, '')}. ` +
                        `Run \`screw-bugs report ${ledger.jobId}\` to try again.`,
                    }),
                  ),
                ),
          ),
        );

      const device = (spec: JobSpec) => ({
        deviceLabel: browser.deviceLabel(spec.device ?? 'desktop'),
      });

      const notVerified = (spec: JobSpec): Array<CaseEntry> =>
        casesOf(spec).map((c) => ({
          id: c.id,
          title: c.title,
          status: 'not_verified',
          evidence: [],
        }));

      /** Every case starts not verified; each is replaced by its result as soon as it ends. */
      const execute = (jobId: JobId, spec: JobSpec) =>
        Effect.gen(function* () {
          const cases = casesOf(spec);
          let ledger: CaseLedger = {
            jobId,
            state: 'running',
            startedAt: yield* now,
            cases: notVerified(spec),
            ...device(spec),
          };
          /**
           * One write at a time, each finished even when interrupted (but bounded, see
           * `WRITE_TIMEOUT_MS`), so a heartbeat never lands over a newer ledger such as the final one.
           */
          const writes = yield* Semaphore.make(1);
          const write = (change: (current: CaseLedger) => CaseLedger, ends: boolean) =>
            writes.withPermits(1)(
              Effect.uninterruptible(
                Effect.gen(function* () {
                  const next = yield* stamped(change(ledger));
                  // The report goes first, so whoever sees the run end in the ledger can open it.
                  if (ends) yield* reportOnEnd(next);
                  ledger = next;
                  yield* bounded('ledger.json', storage.writeLedger(next));
                }),
              ),
            );
          const update = (change: (current: CaseLedger) => CaseLedger) => write(change, false);
          const save = (next: CaseLedger) => update(() => next);
          /** The final write: report.html, then the ended ledger. */
          const end = (next: CaseLedger) => write(() => next, true);

          /** Ends the job early: whatever has not run stays not verified, with this reason. */
          const stop = (error: string) =>
            Effect.gen(function* () {
              yield* end({
                ...ledger,
                state: 'errored',
                finishedAt: yield* now,
                error,
                cases: markUnreached(ledger.cases),
              });
              yield* notifier.notify({ jobId, state: 'errored', message: error });
            });

          const runAll = Effect.scoped(
            Effect.gen(function* () {
              yield* save(ledger);
              // Proof of life for other processes reading the ledger; stops with this scope.
              yield* Effect.sleep(HEARTBEAT_INTERVAL_MS).pipe(
                Effect.andThen(update((current) => current)),
                Effect.ignore,
                Effect.forever,
                Effect.forkScoped,
              );
              yield* notifier.notify({ jobId, state: 'running', message: 'Run started.' });
              const session = yield* browser.open({ headed: false });
              for (const [index, caseSpec] of cases.entries()) {
                const entry = yield* Effect.scoped(
                  Effect.gen(function* () {
                    const page = yield* session.newPage({ device: spec.device ?? 'desktop' });
                    return yield* runCase(page, caseSpec, {
                      jobUrl: spec.url,
                      caseNumber: index + 1,
                      evidenceFile: (fileName) => ({
                        path: storage.evidencePath(jobId, fileName),
                        relative: `evidence/${fileName}`,
                      }),
                    });
                  }),
                );
                yield* update((current) => ({
                  ...current,
                  cases: current.cases.with(index, entry),
                }));
              }
              yield* end({ ...ledger, state: 'finished', finishedAt: yield* now });
              yield* notifier.notify({ jobId, state: 'finished', message: 'Run finished.' });
            }),
          );

          yield* runAll.pipe(
            Effect.catchTags({
              BrowserNotFound: () =>
                stop(
                  'No browser could be launched. Run `npx screw-bugs doctor` to see what is missing.',
                ),
              // The browser stopped answering, so later cases cannot run either.
              PageActionFailed: (e) => stop(`The browser stopped working: ${e.message}`),
            }),
            Effect.onInterrupt(() => stop(RUN_INTERRUPTED).pipe(Effect.ignore)),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : stop('The run hit an internal error. Please report it.').pipe(Effect.ignore),
            ),
          );
        });

      const status = (jobId: JobId) => storage.readLedger(jobId);

      return Engine.of({
        startRun: (spec) =>
          Effect.gen(function* () {
            if (spec.account !== undefined)
              return yield* new NotImplemented({ feature: 'Logging in with a saved account' });
            const jobId = yield* storage.createRun(spec);
            yield* storage.writeLedger(
              yield* stamped({ jobId, state: 'queued', cases: notVerified(spec), ...device(spec) }),
            );
            const fiber = yield* execute(jobId, spec).pipe(
              Effect.ensuring(Effect.sync(() => running.delete(jobId))),
              Effect.forkIn(scope),
            );
            running.set(jobId, fiber);
            return jobId;
          }),

        awaitRun: (jobId) =>
          Effect.gen(function* () {
            const fiber = running.get(jobId);
            if (fiber) yield* Fiber.await(fiber);
            return yield* status(jobId);
          }),

        stopRun: (jobId) =>
          Effect.suspend(() => {
            const fiber = running.get(jobId);
            return fiber ? Fiber.interrupt(fiber) : Effect.void;
          }),

        status,
        answer: () => Effect.fail(new NotImplemented({ feature: 'Answering questions' })),

        writeReport: (jobId, options) =>
          Effect.gen(function* () {
            const job = yield* storage.readJob(jobId);
            return yield* renderReport(job, yield* status(jobId), options?.revision);
          }),
      });
    }),
  );
}
