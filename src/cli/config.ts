import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Effect, Schema } from 'effect';
import { ProjectConfig } from '../schema/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';

export const CONFIG_FILE = 'screw-bugs.json';

/** The project config, or undefined when the project has none. Invalid config is an error. */
export const loadConfig = (projectRoot: string) =>
  Effect.gen(function* () {
    const path = join(projectRoot, CONFIG_FILE);
    const text = yield* Effect.tryPromise(() => readFile(path, 'utf8')).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (text === undefined) return undefined;
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectConfig))(text).pipe(
      Effect.mapError(
        (error) =>
          new Failure({
            code: ExitCode.Config,
            reason: 'invalid_config',
            message: `${path} is not valid: ${error.message}`,
          }),
      ),
    );
  });

export const missingConfig = (projectRoot: string) =>
  new Failure({
    code: ExitCode.Config,
    reason: 'missing_config',
    message:
      `No ${CONFIG_FILE} in ${projectRoot}. Without a terminal (as in CI) screw-bugs never asks ` +
      `questions, so it needs this file: run \`npx screw-bugs init\` on your machine and commit it.`,
  });

/** Reads a `--spec` file as JSON. Its contents are checked when the run starts. */
export const readSpecFile = (path: string) =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise(() => readFile(path, 'utf8')).pipe(
      Effect.mapError(
        () =>
          new Failure({
            code: ExitCode.Usage,
            reason: 'spec_not_found',
            message: `Could not read the job spec ${path}.`,
          }),
      ),
    );
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (error) =>
        new Failure({
          code: ExitCode.Usage,
          reason: 'invalid_job',
          message: `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        }),
    });
  });
