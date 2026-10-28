import { Context, Effect, Layer, Schema } from 'effect';
import { Browser, Engine, Storage } from '../core/index.js';
import {
  type CaseLedger,
  type Device,
  type DoctorReport,
  JobId,
  JobSpec,
} from '../schema/index.js';
import { loadConfig, missingConfig } from './config.js';
import { runDoctor } from './doctor.js';
import { ExitCode } from './exit-codes.js';
import { Failure, fromNotImplemented } from './failure.js';

export interface StartRunInput {
  readonly url?: string | undefined;
  readonly instructions?: string | undefined;
  readonly device?: Device | undefined;
}

export interface AnswerInput {
  readonly jobId: string;
  readonly questionId: string;
  readonly text: string;
}

/**
 * Everything the CLI and the MCP server can do. Both are thin front ends over these, so the MCP
 * server has no logic of its own.
 */
export class Operations extends Context.Service<
  Operations,
  {
    readonly doctor: Effect.Effect<DoctorReport>;
    readonly startRun: (
      input: StartRunInput,
      options: { readonly requireConfig: boolean },
    ) => Effect.Effect<{ readonly jobId: JobId; readonly runDir: string }, Failure>;
    readonly runStatus: (
      jobId: string,
    ) => Effect.Effect<{ readonly ledger: CaseLedger; readonly runDir: string }, Failure>;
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

        return Operations.of({
          doctor: runDoctor(projectRoot).pipe(Effect.provideService(Browser, browser)),

          startRun: (input, options) =>
            Effect.gen(function* () {
              const config = yield* loadConfig(projectRoot);
              if (!config && options.requireConfig) return yield* missingConfig(projectRoot);
              const url = input.url ?? config?.baseUrl;
              if (!url) {
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'missing_url',
                  message: 'No URL to test. Pass a URL, or set baseUrl in screw-bugs.json.',
                });
              }
              const spec = yield* Schema.decodeUnknownEffect(JobSpec)({
                version: 1,
                url,
                ...(input.instructions ? { instructions: input.instructions } : {}),
                ...(input.device ? { device: input.device } : {}),
              }).pipe(
                Effect.mapError(
                  (error) =>
                    new Failure({
                      code: ExitCode.Usage,
                      reason: 'invalid_job',
                      message: error.message,
                    }),
                ),
              );
              const jobId = yield* engine
                .startRun(spec)
                .pipe(Effect.catchTag('NotImplemented', (e) => Effect.fail(fromNotImplemented(e))));
              return { jobId, runDir: storage.runDir(jobId) };
            }),

          runStatus: (raw) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const ledger = yield* engine.status(jobId).pipe(
                Effect.catchTags({
                  NotImplemented: (e) => Effect.fail(fromNotImplemented(e)),
                  RunNotFound: () =>
                    Effect.fail(
                      new Failure({
                        code: ExitCode.Usage,
                        reason: 'run_not_found',
                        message: `No run with job ID ${jobId}.`,
                      }),
                    ),
                }),
              );
              return { ledger, runDir: storage.runDir(jobId) };
            }),

          answer: (input) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(input.jobId);
              yield* engine.answer({ jobId, questionId: input.questionId, text: input.text }).pipe(
                Effect.catchTags({
                  NotImplemented: (e) => Effect.fail(fromNotImplemented(e)),
                  RunNotFound: () =>
                    Effect.fail(
                      new Failure({
                        code: ExitCode.Usage,
                        reason: 'run_not_found',
                        message: `No run with job ID ${jobId}.`,
                      }),
                    ),
                }),
              );
            }),
        });
      }),
    );
}
