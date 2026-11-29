import { Context, DateTime, Effect, FileSystem, Option, Path, Schema } from 'effect';
import { type CompletedShare, JobId, type ReportBundle } from '../schema/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';
import { type ShareFailed, ShareSource, uploadShare } from './share.js';

/*
 * `screw-bugs share <run> --ticket <ticket>`: shares a run on screw-bugs Cloud with an upload
 * ticket a coding agent got from Cloud's MCP tool `create_upload_ticket` (Cloud's
 * `docs/upload-protocol.md`, section 1c). The person allowed that agent on Cloud's consent screen,
 * and Cloud checked their limits when it gave the ticket. Everything after the ticket is the Share
 * button's own upload (`uploadShare`): the same scrubbed bundle (`scrubBundle`), the same files
 * (`shareFiles`, each checked to be the very file inside the run folder), the same requests. Only
 * the screenshots stay PNG, as there is no browser page here to encode them as WebP.
 */

/** Where the run folder's project is, for `share`, and how to read a run of any project. */
export class ProjectShares extends Context.Service<
  ProjectShares,
  {
    /** The project the CLI runs in, where a bare job ID is looked for. */
    readonly projectRoot: string;
    /** The report bundle of the run `jobId` of the project at `projectRoot`, as `report` builds it. */
    readonly bundle: (projectRoot: string, jobId: JobId) => Effect.Effect<ReportBundle, unknown>;
  }
>()('screw-bugs/ProjectShares') {}

/**
 * `share`'s arguments with each `--ticket <ticket>` joined into `--ticket=<ticket>`. A ticket is
 * base64url, so it can start with `-` (one in 64), and the parser would take `--ticket -vX…` for
 * flags; Cloud's `command` gives it as a separate word. Other commands' arguments are left alone.
 */
export const joinTicket = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (args[0] !== 'share') return args;
  const joined: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === '--ticket' && value !== undefined) {
      joined.push(`--ticket=${value}`);
      i++;
    } else joined.push(arg);
  }
  return joined;
};

/** A run folder found: its project, its runs folder (a real path) and its job ID. */
export interface RunLocation {
  readonly projectRoot: string;
  readonly runs: string;
  readonly jobId: JobId;
}

/**
 * The run folder `given` names: a path (relative to `projectRoot`), or a job ID of the project's
 * runs. It must be a folder `<project>/.screw-bugs/runs/<job-id>`, by its real path.
 */
export const locateRun = (given: string, projectRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const asPath = path.resolve(projectRoot, given);
    const asJobId = Schema.decodeUnknownOption(JobId)(given);
    const candidates = [
      asPath,
      ...(Option.isSome(asJobId) ? [path.join(projectRoot, '.screw-bugs', 'runs', given)] : []),
    ];
    let real: string | undefined;
    for (const candidate of candidates) {
      const info = yield* fs.stat(candidate).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== 'Directory') continue;
      real = yield* fs.realPath(candidate).pipe(Effect.orElseSucceed(() => undefined));
      if (real !== undefined) break;
    }
    if (real === undefined)
      return yield* new Failure({
        code: ExitCode.Usage,
        reason: 'run_not_found',
        message: `There is no run folder at ${asPath}.`,
      });
    const runs = path.dirname(real);
    const data = path.dirname(runs);
    const jobId = Schema.decodeUnknownOption(JobId)(path.basename(real));
    if (
      Option.isNone(jobId) ||
      path.basename(runs) !== 'runs' ||
      path.basename(data) !== '.screw-bugs'
    )
      return yield* new Failure({
        code: ExitCode.Usage,
        reason: 'not_a_run_folder',
        message: `${real} is not a screw-bugs run folder (<project>/.screw-bugs/runs/<job-id>).`,
      });
    return { projectRoot: path.dirname(data), runs, jobId: jobId.value } satisfies RunLocation;
  });

/** What the agent does about a ticket Cloud did not take. */
const NEW_TICKET =
  "get a new one with Screw Bugs Cloud's create_upload_ticket and run the command again";

/** A share that failed, as the CLI's one-sentence failure (exit `ShareFailed`). */
export const shareFailure = (error: ShareFailed, cloud: string): Failure => {
  const fail = (reason: string, message: string) =>
    new Failure({
      code: ExitCode.ShareFailed,
      reason,
      message,
      details: {
        ...(error.status === undefined ? {} : { status: error.status }),
        ...(error.code === undefined ? {} : { cloudError: error.code }),
      },
    });
  if (error.code === 'ticket_used')
    return fail('ticket_used', `This upload ticket was already used for a share; ${NEW_TICKET}.`);
  // Cloud answers 401 for a ticket it does not know: expired, done (a completed share ends it),
  // or never one of its own (a ticket from another Cloud).
  if (error.status === 401)
    return fail(
      'ticket_rejected',
      `Screw Bugs Cloud at ${cloud} did not take the upload ticket: it expired (a ticket lasts 30 minutes), was already used, or is from another Screw Bugs Cloud (give its api with --api); ${NEW_TICKET}.`,
    );
  // A limit (live shares, storage, shares a day, size) and every other refusal: Cloud's sentence.
  if (error.status !== undefined) return fail('cloud_refused', error.message);
  return fail('share_failed', error.message);
};

/**
 * Shares the run at `location` on the Cloud at `cloud` with `ticket`, as the Share button does
 * (`uploadShare`), once the run has ended; Cloud's completion.
 */
export const shareWithTicket = (input: {
  readonly location: RunLocation;
  readonly ticket: string;
  readonly cloud: string;
}) =>
  Effect.gen(function* () {
    const { projectRoot, runs, jobId } = input.location;
    const bundle = yield* (yield* ProjectShares).bundle(projectRoot, jobId).pipe(
      Effect.mapError(
        () =>
          new Failure({
            code: ExitCode.Usage,
            reason: 'run_not_found',
            message: `Could not read the run ${jobId} in ${runs}.`,
          }),
      ),
    );
    if (bundle.ledger.state !== 'finished' && bundle.ledger.state !== 'errored')
      return yield* new Failure({
        code: ExitCode.Usage,
        reason: 'run_not_ended',
        message: `Run ${jobId} has not ended yet; share it once it has.`,
      });
    return yield* uploadShare({
      root: runs,
      jobId,
      ticket: input.ticket,
      cloud: input.cloud,
      progress: () => Effect.void,
    }).pipe(
      // The bundle read above: the one checked to have ended is the one shared.
      Effect.provideService(ShareSource, { bundle: () => Effect.succeed(bundle) }),
      Effect.catchTag('ShareFailed', (error) => Effect.fail(shareFailure(error, input.cloud))),
    );
  });

/** The sentence before the link: how long it lasts. */
export const sharedSentence = (jobId: string, completed: CompletedShare) => {
  if (completed.permanent === true)
    return `Shared run ${jobId} on Screw Bugs Cloud: anyone with the link can open it, and it does not expire.`;
  const until = Option.match(DateTime.make(completed.expiresAt), {
    onNone: () => completed.expiresAt,
    onSome: (at) => `${DateTime.formatIso(at).slice(0, 16).replace('T', ' ')} UTC`,
  });
  return `Shared run ${jobId} on Screw Bugs Cloud: anyone with the link can open it until ${until}.`;
};
