import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Schedule,
  Schema,
} from 'effect';
import {
  AccountBook,
  Browser,
  describeSignInWhy,
  Engine,
  originOf,
  type SignInNeeded,
  evidencePackOf,
  REPORT_STALE_MS,
  type RunNotFound,
  type RunSummary,
  staleFor,
  Storage,
  type StorageFailed,
} from '../core/index.js';
import {
  type AccountEntry,
  AccountAbout,
  AccountLabel,
  type CaseLedger,
  type Device,
  type DoctorReport,
  type EvidencePack,
  Findings,
  JobId,
  type JobRecord,
  type JudgedLedger,
  judgedLedger,
  NewJobSpec,
  ProjectConfig,
  type PlacedMark,
  type ReportBundle,
  runFiles,
} from '../schema/index.js';
import { CONFIG_FILE, loadConfig, missingConfig } from './config.js';
import { runDoctor } from './doctor.js';
import { ExitCode } from './exit-codes.js';
import { Failure, fromNotImplemented } from './failure.js';
import { PackageInfo } from './package-info.js';
import { UpdateCheck } from './update-check.js';
import { checkUploads, filesNeeded } from './uploads.js';
import { shellWord } from './install-method.js';
import { type SignInOutcome, SignIns } from './sign-in.js';

/** How often a status call that waits rereads the ledger. */
export const STATUS_POLL_MS = 500;

/** The longest a status call may wait for a run to end. */
export const MAX_WAIT_SECONDS = 60;

/**
 * The longest `start_run` may wait for a person to sign in to its test account. A person is
 * slower than a run: finding the tab, typing a password, a code from an email or a second factor.
 * Ten minutes covers that, stays under a sign-in's own `SIGN_IN_IDLE` (15 minutes), and bounds how
 * long an agent sits blocked; Claude Code's default MCP tool timeout is far longer.
 */
export const MAX_SIGN_IN_WAIT_SECONDS = 600;

/**
 * How long, once a sign-in wait's time is up, a save already in progress may take to finish and
 * count. A save that takes longer (a stalled disk, a browser not answering) is not waited for: the
 * call looks for a session once more and replies with the link.
 */
export const SAVE_SETTLE = Duration.seconds(5);

/** A sign-in `startRun` waits for: the account, and the link the person signs in at. */
export interface SignInWait {
  readonly label: string;
  readonly link: string;
}

/** Whether a run is past queued and running: it ended, or it waits for an answer. */
const hasEnded = (ledger: CaseLedger) => ledger.state !== 'queued' && ledger.state !== 'running';

const isOver = (ledger: CaseLedger) => ledger.state === 'finished' || ledger.state === 'errored';

export interface StartRunInput {
  /** A JobSpec, or part of one, as parsed JSON (from `--spec` or the MCP tool input). */
  readonly spec?: unknown;
  /** Overrides the spec's URL. */
  readonly url?: string | undefined;
  readonly device?: Device | undefined;
  /** Overrides the spec's title. */
  readonly title?: string | undefined;
  /** Overrides the parts of the spec's trigger it gives (source, prompt, url). */
  readonly trigger?:
    | {
        readonly source?: string | undefined;
        readonly prompt?: string | undefined;
        readonly url?: string | undefined;
      }
    | undefined;
  /** Overrides the spec's summary. */
  readonly summary?: string | undefined;
}

/**
 * The job's trigger: the spec's, with what the caller gave beside it (flags) in place of its parts.
 * Nothing when neither has one, so the job's schema says a trigger is missing.
 */
const triggerOf = (
  spec: object,
  given: StartRunInput['trigger'],
): { readonly trigger?: unknown } => {
  const fromSpec = Predicate.hasProperty(spec, 'trigger') ? spec.trigger : undefined;
  const parts = Object.fromEntries(
    Object.entries(given ?? {}).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(parts).length === 0) return fromSpec === undefined ? {} : { trigger: fromSpec };
  return { trigger: { ...(Predicate.isObject(fromSpec) ? fromSpec : {}), ...parts } };
};

export interface AnswerInput {
  readonly jobId: string;
  readonly questionId: string;
  readonly text: string;
}

export interface SignInInput {
  readonly label: string;
  /** Where the browser opens; the account is saved for its origin. */
  readonly url: string;
  readonly about?: string | undefined;
}

export interface InitInput {
  readonly baseUrl?: string | undefined;
  /** Overwrite an existing screw-bugs.json. */
  readonly force: boolean;
}

export interface FindingsResult {
  readonly jobId: JobId;
  /** Absolute path of `findings.json`. */
  readonly path: string;
  /** The report rewritten with the findings; undefined when the run may not get one yet. */
  readonly reportPath: string | undefined;
  /** The walkthrough rewritten with the report, when it was. */
  readonly walkthroughPath: string | undefined;
  /** Every highlight as placed, by screenshot ID. */
  readonly marks: Readonly<Record<string, ReadonlyArray<PlacedMark>>>;
  /** Absolute paths of the screenshots with the highlights drawn in. */
  readonly annotated: ReadonlyArray<string>;
  /** The run's ledger as results now show it, after these findings (see `judgedLedger`). */
  readonly judged: JudgedLedger;
}

export interface RunResult {
  readonly ledger: CaseLedger;
  readonly runDir: string;
  /**
   * Once the run has ended: its `report.html`, or else its `report-interrupted.html` (see
   * `Storage.findReport`), if either was written.
   */
  readonly reportPath: string | undefined;
  /**
   * Once the run has ended: its `walkthrough.html`, if one was written with its `report.html`
   * (never for an interrupted run's report).
   */
  readonly walkthroughPath: string | undefined;
  /**
   * While the run is queued or running: its `live.html`, the page to watch it on, once the run
   * wrote it. Only read: the run writes it.
   */
  readonly livePath: string | undefined;
  /**
   * The ledger as results show it: each case's status after the agent's saved findings, if any
   * (see `judgedLedger`). `ledger` keeps the code's statuses.
   */
  readonly judged: JudgedLedger;
}

/**
 * Everything the CLI and the MCP server can do. Both are thin front ends over these, so the MCP
 * server has no logic of its own.
 */
export class Operations extends Context.Service<
  Operations,
  {
    readonly doctor: Effect.Effect<DoctorReport>;
    readonly init: (input: InitInput) => Effect.Effect<{ readonly path: string }, Failure>;
    /**
     * Starts a run. A job whose test account needs a person to sign in first starts nothing and
     * fails with `SignInNeeded`: with `signIn: 'serve'` (a process that lives on, the MCP
     * server), a sign-in is opened and its link given; otherwise the command that opens one.
     * With `signIn: 'serve'` and `waitSeconds`, it first waits up to that long for the person to
     * save that sign-in, and then starts the run as if called afresh; `onSignInWait` runs for as
     * long as it waits (the MCP server sends progress with the link).
     */
    readonly startRun: (
      input: StartRunInput,
      options: {
        readonly requireConfig: boolean;
        readonly signIn?: 'serve' | 'command';
        readonly waitSeconds?: number | undefined;
        readonly onSignInWait?: ((wait: SignInWait) => Effect.Effect<void>) | undefined;
      },
    ) => Effect.Effect<{ readonly jobId: JobId; readonly runDir: string }, Failure>;
    /** The saved test accounts and the file that lists them. */
    readonly accounts: Effect.Effect<
      { readonly file: string; readonly accounts: ReadonlyArray<AccountEntry> },
      Failure
    >;
    /**
     * Opens a sign-in for an account (see `SignIns`): resolves with its link, and with the wait
     * until the person saves, cancels or leaves it.
     */
    readonly signIn: (
      input: SignInInput,
    ) => Effect.Effect<
      { readonly link: string; readonly done: Effect.Effect<SignInOutcome> },
      Failure
    >;
    /** Removes a saved account and its session; false when there was none. */
    readonly removeAccount: (label: string) => Effect.Effect<boolean, Failure>;
    /** Waits for a run started by this process to end. */
    readonly awaitRun: (jobId: JobId) => Effect.Effect<RunResult, Failure>;
    /** Stops a run started by this process and waits for its final report and ledger. */
    readonly stopRun: (jobId: JobId) => Effect.Effect<RunResult, Failure>;
    /**
     * The ledger, plus the job record for what was asked (such as its summary and instructions).
     * With `waitSeconds`, a queued or running run is given up to that long to end first; it works
     * for runs of any process, since it rereads the ledger.
     */
    readonly runStatus: (
      jobId: string,
      options?: { readonly waitSeconds?: number | undefined },
    ) => Effect.Effect<
      RunResult & {
        readonly job: JobRecord;
        /** The evidence pack, built from the job and ledger as they are now. */
        readonly evidence: EvidencePack;
        /** Absolute path of `evidence.json`, once the run wrote it. */
        readonly evidencePath: string | undefined;
      },
      Failure
    >;
    /**
     * (Re)writes a run's report from its ledger as it is now: `report.html` for a run that ended,
     * `report-interrupted.html` for one whose process has been gone for `REPORT_STALE_MS`, and
     * returns the report that takes precedence. Fails for a run still going or gone for less.
     */
    readonly report: (jobId: string) => Effect.Effect<
      {
        readonly path: string;
        readonly bundle: ReportBundle;
        /** The walkthrough written with it, when it was the run's own report. */
        readonly walkthroughPath: string | undefined;
      },
      Failure
    >;
    /**
     * (Re)writes only an ended run's walkthrough, never its report; returns the walkthrough's path
     * and the report's, if it has one. Fails for a run still going, and for an interrupted one,
     * which gets none.
     */
    readonly walkthrough: (
      jobId: string,
    ) => Effect.Effect<{ readonly path: string; readonly reportPath: string | undefined }, Failure>;
    /** Recent runs, each ledger also as results show it (`judged`, see `judgedLedger`). */
    readonly listRuns: (
      limit: number,
    ) => Effect.Effect<
      ReadonlyArray<RunSummary & { readonly judged: JudgedLedger | undefined }>,
      Failure
    >;
    /**
     * Checks an agent's findings (parsed JSON) against an ended run and saves them, draws their
     * highlights onto copies of the screenshots, then rewrites the run's report as `report` does,
     * so it shows them. Invalid findings save nothing and fail with `InvalidFindings`.
     */
    readonly submitFindings: (
      jobId: string,
      findings: unknown,
    ) => Effect.Effect<FindingsResult, Failure>;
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
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const packageInfo = yield* PackageInfo;
        const updateCheck = yield* Effect.serviceOption(UpdateCheck);
        const accountBook = yield* AccountBook;
        const signIns = yield* Effect.serviceOption(SignIns);
        /** What the operations below read and write the project with. */
        const platform = <A, E>(
          effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | PackageInfo>,
        ) =>
          effect.pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.provideService(PackageInfo, packageInfo),
          );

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

        const runNotFound = (jobId: string) =>
          new Failure({
            code: ExitCode.Usage,
            reason: 'run_not_found',
            message: `No run with job ID ${jobId} in ${projectRoot}.`,
          });

        const orRunNotFound =
          (jobId: JobId) =>
          <A, R>(effect: Effect.Effect<A, RunNotFound | StorageFailed, R>) =>
            effect.pipe(
              Effect.catchTags({
                RunNotFound: () => Effect.fail(runNotFound(jobId)),
                StorageFailed: (e) => Effect.fail(storageFailure(e)),
              }),
            );

        /**
         * The ledger once the run is no longer queued or running, or as it is after
         * `waitSeconds`. Polls storage rather than waiting on the engine, so a run started by
         * another process counts too (and one whose process died ends when it goes stale).
         */
        const waitForEnd = (jobId: JobId, waitSeconds: number) =>
          engine
            .status(jobId)
            .pipe(
              Effect.repeat({ until: hasEnded, schedule: Schedule.spaced(STATUS_POLL_MS) }),
              Effect.timeoutOption(Duration.seconds(waitSeconds)),
              Effect.flatMap(
                Option.match({ onNone: () => engine.status(jobId), onSome: Effect.succeed }),
              ),
            );

        /** Runs whose report a status read failed to write; reads in this process don't retry. */
        const reportFailed = new Set<JobId>();

        const ownReport = (jobId: JobId) => path.join(storage.runDir(jobId), runFiles.html);

        /**
         * The run's `walkthrough.html`, when its report is its own `report.html` and the
         * walkthrough is there. Only read: whoever writes the report writes it.
         */
        const walkthroughOf = (jobId: JobId, reportPath: string | undefined) =>
          reportPath !== ownReport(jobId)
            ? Effect.succeed(undefined)
            : storage
                .probe(jobId, runFiles.walkthrough, 0)
                .pipe(
                  Effect.map((file) =>
                    file === undefined ? undefined : storage.filePath(jobId, runFiles.walkthrough),
                  ),
                );

        /** The run's own `report.html`, with its bundle from the ledger as it is now. */
        const ownReportNow = (jobId: JobId) =>
          engine.bundle(jobId).pipe(Effect.map((bundle) => ({ path: ownReport(jobId), bundle })));

        /**
         * How long ago the process of a run reported errored stopped beating (see `staleFor`),
         * and whether that is past `REPORT_STALE_MS`, so its `report-interrupted.html` may be
         * written. Before that it may only be paused, and come back to write its own report.
         */
        const goneFor = (ledger: CaseLedger) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              const stale = staleFor(ledger, now);
              return { stale, due: stale !== undefined && stale > REPORT_STALE_MS };
            }),
          );

        /**
         * Writes `report-interrupted.html` from the ledger as it is now, then returns the report
         * that takes precedence on disk (see `Storage.findReport`) and its bundle: the run's own
         * `report.html` may have landed meanwhile, and deleted the interrupted one.
         */
        const writeInterrupted = (jobId: JobId) =>
          Effect.gen(function* () {
            const written = yield* engine.writeReport(jobId, { interrupted: true });
            const found = yield* storage.findReport(jobId);
            if (found === written.path) return written;
            return found === ownReport(jobId) ? yield* ownReportNow(jobId) : undefined;
          });

        /**
         * The report of an ended run (see `Storage.findReport`). `report.html` is the run's own:
         * only its process writes it. A run that `goneFor` says is due and that has no report gets
         * `report-interrupted.html` written now, unless `write` is false. Best effort, once per
         * process.
         */
        const reportOf = (jobId: JobId, ledger: CaseLedger, write: boolean) =>
          Effect.gen(function* () {
            const found = yield* storage.findReport(jobId);
            if (found !== undefined || !write || reportFailed.has(jobId)) return found;
            if (!(yield* goneFor(ledger)).due) return undefined;
            return yield* writeInterrupted(jobId).pipe(
              Effect.map((report) => report?.path),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.sync(() => {
                      reportFailed.add(jobId);
                      return undefined;
                    }),
              ),
            );
          });

        /**
         * The run's saved findings (`findings.json`); none when there are none, or the file
         * cannot be read or does not decode, as the report treats it.
         */
        const savedFindings = (jobId: JobId) =>
          storage.readFile(jobId, runFiles.findings).pipe(
            Effect.flatMap((text) =>
              text === undefined ? Effect.succeed(undefined) : decodeFindingsText(text),
            ),
            Effect.orElseSucceed(() => undefined),
          );

        /**
         * The ledger read by `read`, and the report path of an ended run. Unless `writeReport` is
         * false, an interrupted run's report may be written now (see `reportOf`).
         */
        const ledgerOf = (jobId: JobId, read: typeof engine.status, writeReport = true) =>
          Effect.gen(function* () {
            const ledger = yield* read(jobId).pipe(orRunNotFound(jobId));
            const findings = isOver(ledger) ? yield* savedFindings(jobId) : undefined;
            const reportPath = isOver(ledger)
              ? yield* reportOf(jobId, ledger, writeReport)
              : undefined;
            const walkthroughPath = yield* walkthroughOf(jobId, reportPath);
            const livePath =
              ledger.state === 'queued' || ledger.state === 'running'
                ? yield* storage
                    .probe(jobId, runFiles.live, 0)
                    .pipe(
                      Effect.map((file) =>
                        file === undefined ? undefined : storage.filePath(jobId, runFiles.live),
                      ),
                    )
                : undefined;
            return {
              ledger,
              runDir: storage.runDir(jobId),
              reportPath,
              walkthroughPath,
              livePath,
              judged: judgedLedger(ledger, findings),
            } satisfies RunResult;
          });

        /**
         * (Re)writes a run's report. The same ownership as status reads: `report.html` only for a
         * run that ended by itself, `report-interrupted.html` for one whose process is gone (see
         * `goneFor`).
         */
        const rewriteReport = (jobId: JobId) =>
          Effect.gen(function* () {
            const ledger = yield* engine.status(jobId).pipe(orRunNotFound(jobId));
            const { stale, due } = yield* goneFor(ledger);
            if (stale === undefined) {
              if (!isOver(ledger))
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'run_not_ended',
                  message: `Run ${jobId} has not ended yet; it writes its report.html when it does.`,
                });
              return yield* engine.writeReport(jobId).pipe(orRunNotFound(jobId));
            }
            // The run's own report, written once it came back, is never replaced.
            if ((yield* storage.findReport(jobId)) === ownReport(jobId))
              return yield* ownReportNow(jobId).pipe(orRunNotFound(jobId));
            if (!due)
              return yield* new Failure({
                code: ExitCode.Usage,
                reason: 'run_not_responding',
                message:
                  `Run ${jobId} stopped responding ${Math.round(stale / 1000)} s ago; ` +
                  `an interrupted report is written after ${REPORT_STALE_MS / 60_000} minutes.`,
              });
            const report = yield* writeInterrupted(jobId).pipe(orRunNotFound(jobId));
            if (report) return report;
            return yield* new Failure({
              code: ExitCode.Internal,
              reason: 'report_missing',
              message: `The report of run ${jobId} was removed while it was being written.`,
            });
          });

        const invalidFindings = (jobId: JobId, problems: ReadonlyArray<string>) =>
          new Failure({
            code: ExitCode.InvalidFindings,
            reason: 'invalid_findings',
            message: [
              `The findings were not saved; fix ${problems.length === 1 ? 'this' : 'these'} and submit them again for job ${jobId}:`,
              ...problems.map((problem) => `- ${problem}`),
            ].join('\n'),
          });

        /** Nothing started: the machine cannot record the run's video. */
        const videoUnavailable = (video: { readonly problem: string; readonly command: string }) =>
          new Failure({
            code: ExitCode.NotReady,
            reason: 'video_unavailable',
            message:
              `Nothing was started: ${video.problem}, and screw-bugs records every run as a video with it. ` +
              `Run \`${video.command}\` to download it, then start the run again.`,
            details: { command: video.command },
          });

        const decodeLabel = (raw: string) =>
          Schema.decodeUnknownEffect(AccountLabel)(raw).pipe(
            Effect.mapError(
              () =>
                new Failure({
                  code: ExitCode.Usage,
                  reason: 'invalid_account',
                  message: `"${raw}" is not an account label: use 1-40 lower-case letters, digits or dashes.`,
                }),
            ),
          );

        /** The command a person runs to sign in to the account a job needs. */
        const signInCommand = (needed: SignInNeeded) =>
          [
            'npx screw-bugs accounts sign-in',
            needed.label,
            '--url',
            shellWord(needed.url),
            ...(needed.about !== undefined ? ['--about', shellWord(needed.about)] : []),
          ].join(' ');

        /** `test account "trial-user" (On a trial)`. */
        const accountText = (needed: SignInNeeded) =>
          `test account "${needed.label}"` +
          (needed.about !== undefined ? ` (${needed.about})` : '');

        /**
         * Nothing started: a person has to sign in to the job's account first. A process that
         * stays (`serve`) opens the sign-in now (or gives the one already open) and its link;
         * otherwise the command. `waited`: the seconds it already waited for a save, in vain;
         * `link`: the link of the sign-in it waited on, still open, given again instead of
         * opening one.
         */
        const signInNeeded = (
          needed: SignInNeeded,
          mode: 'serve' | 'command',
          waited?: number,
          link?: string,
        ) =>
          Effect.gen(function* () {
            const account = accountText(needed);
            const why =
              describeSignInWhy(needed.why) +
              (waited !== undefined
                ? `, and the user did not save one within ${waited} seconds`
                : '');
            const details = {
              account: needed.label,
              ...(needed.about !== undefined ? { about: needed.about } : {}),
              origin: needed.origin,
              why: needed.why._tag,
              accountsFile: accountBook.file,
            };
            if (mode === 'serve' && Option.isSome(signIns)) {
              const signInUrl =
                link ??
                (yield* signIns.value.begin({
                  label: needed.label,
                  about: needed.about,
                  origin: needed.origin,
                  url: needed.url,
                })).link;
              return yield* new Failure({
                code: ExitCode.SignInNeeded,
                reason: 'sign_in_needed',
                message:
                  `Nothing was started: ${account} ${why}. Ask the user to open the link below, ` +
                  'sign in there as that user and press Save sign-in, then start the same job ' +
                  (waited !== undefined
                    ? 'again, with waitSeconds to wait for the save.'
                    : 'again.'),
                paths: [signInUrl, accountBook.file],
                details: {
                  ...details,
                  signInUrl,
                  ...(waited !== undefined ? { waitedSeconds: waited } : {}),
                },
              });
            }
            const command = signInCommand(needed);
            return yield* new Failure({
              code: ExitCode.SignInNeeded,
              reason: 'sign_in_needed',
              message:
                `Nothing was started: ${account} ${why}. Run \`${command}\`, sign in as that ` +
                'user in the page it links and press Save sign-in, then start the run again.',
              paths: [accountBook.file],
              details: { ...details, command },
            });
          });

        /**
         * Starts `start` (a run that may need a sign-in). With `serve`, a sign-in service and
         * `waitSeconds`, a run that needs one opens it and waits for the person to save it, then
         * starts as if called afresh; a cancel ends it. `waitSeconds` bounds the whole wait,
         * opening the sign-in included: a call never waits for a save past it. When the time runs
         * out it looks once more (a save may have landed just then), and then fails as
         * `signInNeeded` says, with the link of the sign-in it waited on while that is open.
         */
        const startSignedIn = <A>(
          start: Effect.Effect<A, SignInNeeded | Failure>,
          options: {
            readonly signIn?: 'serve' | 'command';
            readonly waitSeconds?: number | undefined;
            readonly onSignInWait?: ((wait: SignInWait) => Effect.Effect<void>) | undefined;
          },
          /** When the call began (ms): its checks before this count against the wait too. */
          since: number,
        ) =>
          Effect.gen(function* () {
            const mode = options.signIn ?? 'command';
            const waitSeconds = options.waitSeconds ?? 0;
            const deadline = since + waitSeconds * 1000;
            const left = Clock.currentTimeMillis.pipe(
              Effect.map((now) => Duration.millis(Math.max(0, deadline - now))),
            );
            /** Started, or the `SignInNeeded` that stopped it. */
            const attempt: Effect.Effect<
              { readonly started: A } | { readonly needed: SignInNeeded },
              Failure
            > = start.pipe(
              Effect.map((started) => ({ started })),
              Effect.catchTag('SignInNeeded', (needed) => Effect.succeed({ needed })),
            );
            let tried = yield* attempt;
            while (true) {
              if ('started' in tried) return tried.started;
              const needed = tried.needed;
              if (mode !== 'serve' || Option.isNone(signIns) || waitSeconds <= 0)
                return yield* signInNeeded(needed, mode);
              if (Duration.isZero(yield* left))
                return yield* signInNeeded(needed, mode, waitSeconds);
              // The opening counts against the deadline; the link is needed for any reply, so it is
              // never cut short, but no save is waited for past the deadline after it.
              const signIn = yield* signIns.value.begin({
                label: needed.label,
                about: needed.about,
                origin: needed.origin,
                url: needed.url,
              });
              const waiting = options.onSignInWait?.({ label: needed.label, link: signIn.link });
              const remaining = yield* left;
              const ended = yield* (
                Duration.isZero(remaining)
                  ? Effect.succeedNone
                  : signIn.done.pipe(Effect.timeoutOption(remaining))
              ).pipe(
                // Whatever the wait does meanwhile ends with it.
                waiting === undefined
                  ? (self) => self
                  : (self) => Effect.raceFirst(self, waiting.pipe(Effect.andThen(Effect.never))),
              );
              // At the deadline, a save in progress finishes first and counts, if it does so within
              // SAVE_SETTLE; one that stalls is treated as not done (the look below may still
              // find its session).
              const outcome = Option.isSome(ended)
                ? ended.value
                : yield* signIn.outcome.pipe(
                    Effect.timeoutOption(SAVE_SETTLE),
                    Effect.map(Option.getOrUndefined),
                  );
              if (outcome === 'cancelled')
                return yield* new Failure({
                  code: ExitCode.SignInNeeded,
                  reason: 'sign_in_cancelled',
                  message:
                    `Nothing was started: the sign-in to ${accountText(needed)} was cancelled. ` +
                    'Start the same job again only if the user wants to sign in; it gives a new link.',
                  paths: [accountBook.file],
                  details: { account: needed.label, accountsFile: accountBook.file },
                });
              // Saved: start again, as a call made now would.
              tried = yield* attempt;
              if (outcome === 'saved') continue;
              // Not saved in time, or it ended unsaved (left idle). The look just now may still
              // find a session (saved as the time ran out); otherwise the reply gives the link of
              // the sign-in still open, or a new one's.
              if ('started' in tried) return tried.started;
              return yield* signInNeeded(
                tried.needed,
                mode,
                waitSeconds,
                outcome === undefined ? signIn.link : undefined,
              );
            }
          });

        const accountsFailure = (error: StorageFailed) => storageFailure(error);

        return Operations.of({
          doctor: runDoctor(
            projectRoot,
            undefined,
            Option.getOrUndefined(Option.map(updateCheck, (check) => check.doctorCheck)),
          ).pipe(Effect.provideService(Browser, browser), platform),

          init: (input) =>
            Effect.gen(function* () {
              const file = path.join(projectRoot, CONFIG_FILE);
              const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
              if (exists && !input.force) {
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'config_exists',
                  message: `${file} already exists. Pass --force to overwrite it.`,
                });
              }
              const config = yield* Schema.decodeUnknownEffect(ProjectConfig)({
                version: 1,
                ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
              }).pipe(Effect.mapError(invalidInput));
              yield* fs.writeFileString(file, `${JSON.stringify(config, null, 2)}\n`).pipe(
                Effect.mapError(
                  () =>
                    new Failure({
                      code: ExitCode.Config,
                      reason: 'config_not_written',
                      message: `Could not write ${file}.`,
                    }),
                ),
              );
              return { path: file };
            }),

          startRun: (input, options) =>
            Effect.gen(function* () {
              // waitSeconds counts from here: the checks before a sign-in is opened count too.
              const since = yield* Clock.currentTimeMillis;
              const config = yield* platform(loadConfig(projectRoot));
              if (!config && options.requireConfig) return yield* missingConfig(projectRoot);
              const fromSpec = Predicate.isObject(input.spec) ? input.spec : {};
              if (input.spec !== undefined && !Predicate.isObject(input.spec)) {
                return yield* invalidInput({ message: 'The job spec must be a JSON object.' });
              }
              const url =
                input.url ??
                (Predicate.hasProperty(fromSpec, 'url') ? fromSpec.url : undefined) ??
                config?.baseUrl;
              if (!url) {
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'missing_url',
                  message: 'No URL to test. Pass a URL, or set baseUrl in screw-bugs.json.',
                });
              }
              const spec = yield* Schema.decodeUnknownEffect(NewJobSpec)({
                version: 1,
                ...fromSpec,
                url,
                ...(input.device ? { device: input.device } : {}),
                ...(input.title !== undefined ? { title: input.title } : {}),
                ...triggerOf(fromSpec, input.trigger),
                ...(input.summary !== undefined ? { summary: input.summary } : {}),
              }).pipe(Effect.mapError(invalidInput));
              // Every run is recorded as video; nothing starts without the means to record it.
              const video = yield* browser.videoSupport;
              if (!video.ok) return yield* videoUnavailable(video);
              // Upload files are the caller's to make; nothing starts until every one will do.
              const uploads = yield* platform(checkUploads(projectRoot, spec));
              if (uploads.needed.length > 0) return yield* filesNeeded(projectRoot, uploads.needed);
              const jobId = yield* startSignedIn(
                engine
                  .startRun(spec, { uploads: uploads.sources })
                  .pipe(Effect.catchTag('StorageFailed', (e) => Effect.fail(storageFailure(e)))),
                options,
                since,
              );
              return { jobId, runDir: storage.runDir(jobId) };
            }),

          awaitRun: (jobId) => ledgerOf(jobId, engine.awaitRun),

          // The run has just tried to write its report; when that failed, trying again here
          // would only hold up Ctrl+C.
          stopRun: (jobId) =>
            ledgerOf(
              jobId,
              (id) => engine.stopRun(id).pipe(Effect.andThen(engine.status(id))),
              false,
            ),

          runStatus: (raw, options) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const waitSeconds = options?.waitSeconds ?? 0;
              const result = yield* ledgerOf(jobId, (id) =>
                waitSeconds > 0 ? waitForEnd(id, waitSeconds) : engine.status(id),
              );
              const job = yield* storage.readJob(jobId).pipe(orRunNotFound(jobId));
              const evidenceFile = storage.filePath(jobId, runFiles.evidence);
              const evidencePath = isOver(result.ledger)
                ? (yield* storage.probe(jobId, runFiles.evidence, 0)) === undefined
                  ? undefined
                  : evidenceFile
                : undefined;
              return {
                ...result,
                job,
                evidence: evidencePackOf(job, result.ledger),
                evidencePath,
              };
            }),

          submitFindings: (raw, input) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const findings = yield* Schema.decodeUnknownEffect(Findings)(input, {
                errors: 'all',
              }).pipe(
                Effect.mapError((error) => invalidFindings(jobId, schemaProblems(error.message))),
              );
              // Whether a review may pass a case is the project's choice, never the agent's.
              const config = yield* platform(loadConfig(projectRoot));
              const agentMayPass = config?.review?.agentMayPass === true;
              const saved = yield* engine.submitFindings(jobId, findings, { agentMayPass }).pipe(
                Effect.catchTags({
                  RunNotFound: () => Effect.fail(runNotFound(jobId)),
                  StorageFailed: (e) => Effect.fail(storageFailure(e)),
                  RunNotEnded: () =>
                    Effect.fail(
                      new Failure({
                        code: ExitCode.Usage,
                        reason: 'run_not_ended',
                        message: `Run ${jobId} has not ended yet; wait for it with run_status, then submit findings.`,
                      }),
                    ),
                  FindingsRejected: (e) => Effect.fail(invalidFindings(jobId, e.problems)),
                }),
              );
              // Saved findings stay saved; a report that may not be rewritten yet shows them later.
              const report = yield* rewriteReport(jobId).pipe(
                Effect.map((written) => written.path),
                Effect.catchTag('Failure', () => Effect.succeed(undefined)),
              );
              const ledger = yield* engine.status(jobId).pipe(orRunNotFound(jobId));
              return {
                jobId,
                ...saved,
                judged: judgedLedger(ledger, findings),
                reportPath: report,
                walkthroughPath: yield* walkthroughOf(jobId, report),
              };
            }),

          report: (raw) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const written = yield* rewriteReport(jobId);
              return {
                path: written.path,
                bundle: written.bundle,
                walkthroughPath: yield* walkthroughOf(jobId, written.path),
              };
            }),

          walkthrough: (raw) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(raw);
              const ledger = yield* engine.status(jobId).pipe(orRunNotFound(jobId));
              const { stale, due } = yield* goneFor(ledger);
              if (stale === undefined && !isOver(ledger))
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'run_not_ended',
                  message: `Run ${jobId} has not ended yet; it writes its walkthrough.html when it does.`,
                });
              const found = yield* storage.findReport(jobId);
              // A run whose process is gone gets one only if it ended by itself (its own report).
              if (stale !== undefined && found !== ownReport(jobId))
                return yield* due
                  ? new Failure({
                      code: ExitCode.Usage,
                      reason: 'run_interrupted',
                      message:
                        `Run ${jobId} was interrupted, so it has no walkthrough` +
                        (found === undefined ? '.' : `; its report is ${found}.`),
                    })
                  : new Failure({
                      code: ExitCode.Usage,
                      reason: 'run_not_responding',
                      message: `Run ${jobId} stopped responding ${Math.round(stale / 1000)} s ago, so it has no walkthrough yet.`,
                    });
              const path = yield* engine.writeWalkthrough(jobId).pipe(orRunNotFound(jobId));
              return { path, reportPath: found };
            }),

          accounts: accountBook.list.pipe(
            Effect.map((accounts) => ({ file: accountBook.file, accounts })),
            Effect.mapError(accountsFailure),
          ),

          signIn: (input) =>
            Effect.gen(function* () {
              const label = yield* decodeLabel(input.label);
              const about =
                input.about === undefined
                  ? undefined
                  : yield* Schema.decodeUnknownEffect(AccountAbout)(input.about).pipe(
                      Effect.mapError(
                        (error) =>
                          new Failure({
                            code: ExitCode.Usage,
                            reason: 'invalid_account',
                            message: `--about: ${error.message}`,
                          }),
                      ),
                    );
              const origin = originOf(input.url);
              if (origin === undefined || !/^https?:$/.test(URL.parse(input.url)?.protocol ?? ''))
                return yield* new Failure({
                  code: ExitCode.Usage,
                  reason: 'missing_url',
                  message: `"${input.url}" is not an http or https URL to sign in on.`,
                });
              if (Option.isNone(signIns))
                return yield* new Failure({
                  code: ExitCode.Internal,
                  reason: 'sign_in_unavailable',
                  message: 'This process cannot open a sign-in.',
                });
              const saved = (yield* accountBook.list.pipe(Effect.mapError(accountsFailure))).find(
                (a) => a.label === label,
              );
              const { link, done } = yield* signIns.value.begin({
                label,
                about: about ?? saved?.about,
                origin,
                url: input.url,
              });
              return { link, done };
            }),

          removeAccount: (raw) =>
            decodeLabel(raw).pipe(
              Effect.flatMap((label) =>
                accountBook.remove(label).pipe(Effect.mapError(accountsFailure)),
              ),
            ),

          listRuns: (limit) =>
            storage.listRuns(limit).pipe(
              Effect.mapError(storageFailure),
              Effect.flatMap((runs) =>
                Effect.forEach(runs, (run) =>
                  run.ledger === undefined || !isOver(run.ledger)
                    ? Effect.succeed({
                        ...run,
                        judged: run.ledger && judgedLedger(run.ledger, undefined),
                      })
                    : savedFindings(run.job.jobId).pipe(
                        Effect.map((findings) => ({
                          ...run,
                          judged: judgedLedger(run.ledger!, findings),
                        })),
                      ),
                ),
              ),
            ),

          answer: (input) =>
            Effect.gen(function* () {
              const jobId = yield* decodeJobId(input.jobId);
              yield* engine.answer({ jobId, questionId: input.questionId, text: input.text }).pipe(
                Effect.catchTags({
                  NotImplemented: (e) => Effect.fail(fromNotImplemented(e)),
                  RunNotFound: () => Effect.fail(runNotFound(jobId)),
                }),
              );
            }),
        });
      }),
    );
}

/**
 * A Schema error message as one line per problem, in the form `checkFindings` uses:
 * `fixes[0].severity: Expected "high" | "medium" | "low"`.
 */
export const schemaProblems = (message: string): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  let pending: Array<string> = [];
  for (const line of message.split('\n')) {
    const at = /^\s+at (.*)$/.exec(line);
    if (at === null) {
      if (line.trim()) pending.push(line.trim());
      continue;
    }
    const path = at[1]!.replace(/\["([^"]*)"\]/g, '.$1').replace(/^\./, '');
    problems.push(`${path || 'findings'}: ${pending.join(' ')}`);
    pending = [];
  }
  if (pending.length > 0) problems.push(pending.join(' '));
  return problems;
};

const decodeFindingsText = Schema.decodeUnknownEffect(Schema.fromJsonString(Findings));

const invalidInput = (error: { readonly message: string }) =>
  new Failure({ code: ExitCode.Usage, reason: 'invalid_job', message: error.message });

const storageFailure = (error: StorageFailed) =>
  new Failure({ code: ExitCode.Internal, reason: 'storage_failed', message: error.message });
