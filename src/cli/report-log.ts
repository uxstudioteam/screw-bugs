import { DateTime, Duration, Effect, FileSystem, Path } from 'effect';
import { ProcessId } from '../core/index.js';

/** The report servers' log, beside the runs folder: when one starts and stops, and why. */
export const LOG_FILE = 'report-server.log';

/** How large the log grows before it is moved to `<LOG_FILE>.1` (replacing the one before). */
export const LOG_LIMIT = 256 * 1024;

/** How long writing a line may take before it is given up. */
const LOG_TIMEOUT = Duration.seconds(1);

/**
 * Adds a line to the report servers' log of the runs folder `root` (`LOG_FILE`): the time, this
 * process's ID when known, and `text`. Never fails, and holds nothing up past `LOG_TIMEOUT`: a
 * line that cannot be written is skipped. A server killed outright (SIGKILL) writes nothing, so a
 * start with no stop after it says that.
 */
export const logServer = (root: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(path.dirname(root), LOG_FILE);
    const size = yield* fs.stat(file).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.catch(() => Effect.succeed(0)),
    );
    if (size > LOG_LIMIT) yield* fs.rename(file, `${file}.1`);
    const now = DateTime.formatIso(yield* DateTime.now);
    const pid = yield* ProcessId;
    yield* fs.writeFileString(file, `${now}${pid === undefined ? '' : ` [${pid}]`} ${text}\n`, {
      flag: 'a',
      mode: 0o600,
    });
  }).pipe(Effect.timeoutOption(LOG_TIMEOUT), Effect.ignore);
