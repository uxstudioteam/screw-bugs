import { Cause, Context, Effect, Fiber, Layer } from 'effect';
import {
  type Answer,
  type CaseEntry,
  type CaseLedger,
  casesOf,
  type JobId,
  type JobSpec,
} from '../schema/index.js';
import { NotImplemented, type RunNotFound, type StorageFailed } from './errors.js';
import { AccountBook, Browser, Notifier, Storage } from './services.js';
import { runCase } from './steps.js';

/** Executes runs. The CLI and the MCP server are thin callers of this. */
export class Engine extends Context.Service<
  Engine,
  {
    /** Returns as soon as the job is recorded; the run continues in the background. */
    readonly startRun: (spec: JobSpec) => Effect.Effect<JobId, NotImplemented | StorageFailed>;
    /** Waits for a run this process started, then returns its final ledger. */
    readonly awaitRun: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    readonly status: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    readonly answer: (answer: Answer) => Effect.Effect<void, RunNotFound | NotImplemented>;
  }
>()('screw-bugs/Engine') {
  static readonly layer = Layer.effect(
    Engine,
    Effect.gen(function* () {
      const browser = yield* Browser;
      const storage = yield* Storage;
      yield* AccountBook;
      const notifier = yield* Notifier;
      // Runs live as long as the engine: one command, or the whole MCP server process.
      const scope = yield* Effect.scope;
      const running = new Map<JobId, Fiber.Fiber<void>>();

      const now = Effect.sync(() => new Date().toISOString());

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
          };
          const save = (next: CaseLedger) =>
            Effect.suspend(() => {
              ledger = next;
              return storage.writeLedger(next);
            });

          /** Ends the job early: whatever has not run stays not verified, with this reason. */
          const stop = (error: string) =>
            Effect.gen(function* () {
              yield* save({
                ...ledger,
                state: 'errored',
                finishedAt: yield* now,
                error,
                cases: ledger.cases.map((c) =>
                  c.status === 'not_verified'
                    ? { ...c, reason: 'The run stopped before this case.' }
                    : c,
                ),
              });
              yield* notifier.notify({ jobId, state: 'errored', message: error });
            });

          const runAll = Effect.scoped(
            Effect.gen(function* () {
              yield* save(ledger);
              yield* notifier.notify({ jobId, state: 'running', message: 'Run started.' });
              const session = yield* browser.open({ headed: false });
              for (const [index, caseSpec] of cases.entries()) {
                const entry = yield* Effect.scoped(
                  Effect.gen(function* () {
                    const page = yield* session.newPage({ device: spec.device ?? 'desktop' });
                    return yield* runCase(page, caseSpec, {
                      jobUrl: spec.url,
                      evidenceFile: (fileName) => ({
                        path: storage.evidencePath(jobId, fileName),
                        relative: `evidence/${fileName}`,
                      }),
                    });
                  }),
                );
                yield* save({ ...ledger, cases: ledger.cases.with(index, entry) });
              }
              yield* save({ ...ledger, state: 'finished', finishedAt: yield* now });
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
            Effect.onInterrupt(() =>
              stop('The run was stopped before it finished.').pipe(Effect.ignore),
            ),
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
            yield* storage.writeLedger({
              jobId,
              state: 'queued',
              cases: notVerified(spec),
            });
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

        status,
        answer: () => Effect.fail(new NotImplemented({ feature: 'Answering questions' })),
      });
    }),
  );
}
