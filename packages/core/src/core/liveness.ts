import { Context } from 'effect';
import type { CaseLedger } from '../schema/index.js';

/** How often a running job rewrites `heartbeatAt` in its ledger. */
export const HEARTBEAT_INTERVAL_MS = 5_000;

/**
 * A queued or running ledger whose heartbeat is older than this belongs to a process that is gone
 * (killed, crashed, or the machine lost power). Several intervals, so a busy process is not
 * mistaken for a dead one.
 */
export const HEARTBEAT_STALE_MS = 6 * HEARTBEAT_INTERVAL_MS;

/**
 * How long a run's heartbeat must have been stale before a status read writes its
 * `report-interrupted.html`, showing it errored. Far beyond `HEARTBEAT_STALE_MS`: a process that
 * is only paused (a laptop asleep) is still alive, and may resume and write its own report.
 */
export const REPORT_STALE_MS = 10 * 60_000;

/** The job error of a run whose process disappeared without finishing it. */
export const PROCESS_GONE = 'The process running this job stopped unexpectedly.';

/** The job error of a run that was interrupted, such as by Ctrl+C or SIGTERM. */
export const RUN_INTERRUPTED = 'The run was stopped before it finished.';

/** The reason a case gets when its run ended before reaching it. */
export const STOPPED_BEFORE_CASE = 'The run stopped before this case.';

/**
 * ID of the operating-system process running jobs, recorded in each ledger it writes. Core stays
 * platform-free, so the CLI provides it; undefined leaves it out of the ledger.
 */
export const ProcessId = Context.Reference<number | undefined>('screw-bugs/ProcessId', {
  defaultValue: () => undefined,
});

/**
 * The version of screw-bugs running jobs, recorded in each ledger. The CLI provides it from its
 * package.json; undefined leaves it out.
 */
export const AppVersion = Context.Reference<string | undefined>('screw-bugs/AppVersion', {
  defaultValue: () => undefined,
});

/** Marks every case that has no result yet as not verified because the run stopped first. */
export const markUnreached = (
  cases: CaseLedger['cases'],
  reason: string = STOPPED_BEFORE_CASE,
): CaseLedger['cases'] =>
  cases.map((c) => (c.status === 'not_verified' && c.reason === undefined ? { ...c, reason } : c));

/**
 * The ledger as it should be reported at `nowMs`: a queued or running job whose heartbeat is
 * stale (or missing) is reported errored, with its unreached cases not verified. Any other ledger
 * is returned unchanged.
 */
export const withLiveness = (ledger: CaseLedger, nowMs: number): CaseLedger => {
  if (ledger.state !== 'queued' && ledger.state !== 'running') return ledger;
  const beat = ledger.heartbeatAt === undefined ? Number.NaN : Date.parse(ledger.heartbeatAt);
  if (nowMs - beat <= HEARTBEAT_STALE_MS) return ledger;
  // Where it was is no longer where it is: only a running ledger has a progress.
  const { progress: _, ...rest } = ledger;
  return { ...rest, state: 'errored', error: PROCESS_GONE, cases: markUnreached(ledger.cases) };
};

/**
 * How long ago the heartbeat of a ledger that `withLiveness` reports errored was written; its
 * process may only be paused. Undefined for a ledger that its own process ended (or never ended).
 */
export const staleFor = (ledger: CaseLedger, nowMs: number): number | undefined => {
  if (
    ledger.state !== 'errored' ||
    ledger.error !== PROCESS_GONE ||
    ledger.finishedAt !== undefined
  )
    return undefined;
  // A ledger without a heartbeat counts as stale forever, as `withLiveness` treats it.
  return ledger.heartbeatAt === undefined
    ? Number.POSITIVE_INFINITY
    : nowMs - Date.parse(ledger.heartbeatAt);
};
