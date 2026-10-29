import { Effect, FileSystem, Path, Schema, SchemaGetter, SchemaIssue } from 'effect';
import { ProjectConfig } from '../schema/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';

export const CONFIG_FILE = 'screw-bugs.json';

/** The project config, or undefined when the project has none. Invalid config is an error. */
export const loadConfig = (projectRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(projectRoot, CONFIG_FILE);
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
    if (text === undefined) return undefined;
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectConfig))(text).pipe(
      Effect.mapError(
        (error) =>
          new Failure({
            code: ExitCode.Config,
            reason: 'invalid_config',
            message: `${file} is not valid: ${error.message}`,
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

/**
 * Any JSON text. Like `Schema.fromJsonString(Schema.Unknown)`, except that a parse error keeps the
 * parser's own message, which tells the user where their file breaks.
 */
const JsonText = Schema.String.pipe(
  Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.transformEffect((text: string) =>
      Effect.try({
        // Boundary: inside a Schema getter, only to keep the parser's message (see above).
        try: (): unknown => JSON.parse(text),
        catch: (error) =>
          new SchemaIssue.InvalidValue(
            { message: error instanceof Error ? error.message : String(error) },
            text,
          ),
      }),
    ),
    encode: SchemaGetter.stringifyJson(),
  }),
);

/** Reads a `--spec` file as JSON. Its contents are checked when the run starts. */
export const readSpecFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file).pipe(
      Effect.mapError(
        () =>
          new Failure({
            code: ExitCode.Usage,
            reason: 'spec_not_found',
            message: `Could not read the job spec ${file}.`,
          }),
      ),
    );
    return yield* Schema.decodeUnknownEffect(JsonText)(text).pipe(
      Effect.mapError(
        (error) =>
          new Failure({
            code: ExitCode.Usage,
            reason: 'invalid_job',
            message: `${file} is not valid JSON: ${error.message}`,
          }),
      ),
    );
  });
