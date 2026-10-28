import { Context, Effect, Layer } from 'effect';
import type { Answer, CaseLedger, JobId, JobSpec } from '../schema/index.js';
import { NotImplemented, type RunNotFound } from './errors.js';
import { AccountBook, Browser, Notifier, Storage } from './services.js';

/** Plans and executes runs. The CLI and the MCP server are thin callers of this. */
export class Engine extends Context.Service<
  Engine,
  {
    /** Returns as soon as the job is recorded; the run continues in the background. */
    readonly startRun: (spec: JobSpec) => Effect.Effect<JobId, NotImplemented>;
    readonly status: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | NotImplemented>;
    readonly answer: (answer: Answer) => Effect.Effect<void, RunNotFound | NotImplemented>;
  }
>()('screw-bugs/Engine') {
  static readonly layer = Layer.effect(
    Engine,
    Effect.gen(function* () {
      // Acquired now so the dependency graph is fixed; used once runs are implemented.
      yield* Browser;
      yield* Storage;
      yield* AccountBook;
      yield* Notifier;
      return Engine.of({
        startRun: () => Effect.fail(new NotImplemented({ feature: 'Starting a run' })),
        status: () => Effect.fail(new NotImplemented({ feature: 'Run status' })),
        answer: () => Effect.fail(new NotImplemented({ feature: 'Answering questions' })),
      });
    }),
  );
}
