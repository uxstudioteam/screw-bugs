import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
} from 'effect';
import {
  type CompletedShare,
  JobId,
  type ReportBundle,
  type ShareRequestCreated,
} from '../schema/index.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';
import {
  claimInterval,
  claimShare,
  pairingSecret,
  requestShare,
  SHARE_WAIT_MS,
  type ShareFailed,
  ShareSource,
  uploadShare,
} from './share.js';

/*
 * `screw-bugs share <run> [--ticket <ticket>]`: shares a run on screw-bugs Cloud.
 *
 * With `--ticket`, an upload ticket a coding agent got from Cloud's MCP tool `create_upload_ticket`
 * (Cloud's `docs/upload-protocol.md`, section 1c). The person allowed that agent on Cloud's consent
 * screen, and Cloud checked their limits when it gave the ticket.
 *
 * Without one, the Share button's pairing hand-off (see `ShareRequestCreated`), much as `stripe
 * login`: the command asks Cloud for a share request with the challenge of a secret it keeps,
 * prints the pairing code and the link to Cloud's confirm page, which shows the same code for the
 * person to compare before they approve, and claims the request with the secret every `interval`
 * seconds until Cloud gives the ticket.
 *
 * Everything after the ticket is the Share button's own upload (`uploadShare`): the same scrubbed
 * bundle (`scrubBundle`), the same files (`shareFiles`, each checked to be the very file inside the
 * run folder), the same requests. Only the screenshots stay PNG, as there is no browser page here
 * to encode them as WebP.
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

/**
 * A share that failed, as the CLI's one-sentence failure (exit `ShareFailed`). `ticket` says where
 * the ticket came from: `given` with `--ticket`, `claimed` from the pairing hand-off.
 */
export const shareFailure = (
  error: ShareFailed,
  cloud: string,
  ticket: 'given' | 'claimed' = 'given',
): Failure => {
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
  if (ticket === 'claimed' && (error.code === 'ticket_used' || error.status === 401))
    return fail(
      'ticket_rejected',
      `Screw Bugs Cloud at ${cloud} did not take the upload ticket it gave; run the command again.`,
    );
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

/** The report bundle of the run at `location`, once it has ended. */
const endedBundle = (location: RunLocation) =>
  Effect.gen(function* () {
    const { projectRoot, runs, jobId } = location;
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
    return bundle;
  });

/** Uploads `bundle`, the run at `location`, with `ticket`, as the Share button does. */
const upload = (input: {
  readonly location: RunLocation;
  readonly bundle: ReportBundle;
  readonly ticket: string;
  readonly cloud: string;
  readonly from: 'given' | 'claimed';
}) =>
  uploadShare({
    root: input.location.runs,
    jobId: input.location.jobId,
    ticket: input.ticket,
    cloud: input.cloud,
    progress: () => Effect.void,
  }).pipe(
    // The bundle read before: the one checked to have ended is the one shared.
    Effect.provideService(ShareSource, { bundle: () => Effect.succeed(input.bundle) }),
    Effect.catchTag('ShareFailed', (error) =>
      Effect.fail(shareFailure(error, input.cloud, input.from)),
    ),
  );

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
    const bundle = yield* endedBundle(input.location);
    return yield* upload({ ...input, bundle, from: 'given' });
  });

/**
 * Shares the run at `location` on the Cloud at `cloud` through the pairing hand-off, once the run
 * has ended: asks Cloud for a share request, gives it to `announce` (to print its code and confirm
 * link), claims it every `interval` seconds until the person approved it on Cloud (an unreachable
 * Cloud, a 5xx or a slow answer is tried again; Cloud's refusal, such as an expired or cancelled
 * request, ends it), for at most `SHARE_WAIT_MS` (a claim in flight included), then tells `approved` and uploads as the Share
 * button does; Cloud's completion.
 */
export const shareByPairing = (input: {
  readonly location: RunLocation;
  readonly cloud: string;
  readonly announce: (request: ShareRequestCreated) => Effect.Effect<void>;
  readonly approved: Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const { cloud } = input;
    const bundle = yield* endedBundle(input.location);
    const refused = (reason: string, message: string, error?: ShareFailed) =>
      new Failure({
        code: ExitCode.ShareFailed,
        reason,
        message,
        details: {
          ...(error?.status === undefined ? {} : { status: error.status }),
          ...(error?.code === undefined ? {} : { cloudError: error.code }),
        },
      });
    const secret = yield* pairingSecret;
    const request = yield* requestShare(
      cloud,
      secret,
      `Screw Bugs Cloud at ${cloud} cannot take a share from the command line without a ticket yet; share from the report's Share button instead.`,
    ).pipe(
      Effect.mapError((error) =>
        refused(
          error.status === undefined ? 'share_failed' : 'cloud_refused',
          error.message,
          error,
        ),
      ),
    );
    yield* input.announce(request);
    const started = yield* Clock.currentTimeMillis;
    const interval = Duration.seconds(claimInterval(request));
    const late = refused(
      'share_not_approved',
      'The share was not approved on Screw Bugs Cloud in time; run the command again to share it.',
    );
    const timeLeft = Clock.currentTimeMillis.pipe(
      Effect.map((now) => SHARE_WAIT_MS - (now - started)),
    );
    while (true) {
      // Never sleeps past the deadline.
      yield* Effect.sleep(Duration.min(interval, Duration.millis(Math.max(0, yield* timeLeft))));
      const left = yield* timeLeft;
      if (left <= 0) return yield* late;
      // A claim still waiting for its answer at the deadline ends the wait too: no ticket is taken
      // after it.
      const outcome = yield* claimShare(cloud, request, secret).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(left),
          orElse: () => Effect.succeed(undefined),
        }),
      );
      if (outcome === undefined) return yield* late;
      if (outcome._tag === 'pending') continue;
      if (outcome._tag === 'refused') return yield* refused('share_not_approved', outcome.message);
      yield* input.approved;
      return yield* upload({ ...input, bundle, ticket: outcome.ticket, from: 'claimed' });
    }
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
