import { Cause, Clock, Context, DateTime, Effect, Fiber, Layer, Schema, Semaphore } from 'effect';
import {
  accountLabel,
  type Answer,
  annotatedFile,
  type Box,
  type CaseEntry,
  type CaseLedger,
  casesOf,
  Findings,
  findingsRevision,
  type JobId,
  type JobRecord,
  type JobSpec,
  type PlacedMark,
  type ReportBundle,
  reportBundleOf,
  type RunProgress,
  runFiles,
  type Session,
  type Shot,
  ShotPage,
  videoFile,
} from '../schema/index.js';
import {
  FindingsRejected,
  NotImplemented,
  RunNotEnded,
  type RunNotFound,
  SignInNeeded,
  StorageFailed,
} from './errors.js';
import { aboutOf, needsSignIn, originOf } from './accounts.js';
import { checkFindings, evidencePackOf } from './evidence.js';
import {
  AppVersion,
  HEARTBEAT_INTERVAL_MS,
  markUnreached,
  ProcessId,
  RUN_INTERRUPTED,
} from './liveness.js';
import { elementBoxes } from './labels.js';
import { placeMarks } from './marks.js';
import { pageUnplaced } from './viewport.js';
import {
  AccountBook,
  type AnnotateJob,
  Browser,
  type BrowserSessionPage,
  type LivePage,
  Notifier,
  ReportRenderer,
  Storage,
  type UploadSource,
} from './services.js';
import { runCase } from './steps.js';
import {
  stillWithin,
  VIDEO_HEAD_BYTES,
  videoProblemOf,
  webmDurationMs,
  withShown,
} from './video.js';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * The longest one write of `report.html` or `ledger.json` may take. A run's
 * writes are uninterruptible, so its final state is never half recorded; this bound keeps a hung
 * disk from holding up the first Ctrl+C forever. A write that times out never leaves a half-written
 * file: storage writes a temporary file, then renames it.
 */
export const WRITE_TIMEOUT_MS = 5_000;

/**
 * How many times a report is rendered at most when what it is made from keeps changing as it is
 * written (see `renderReport`).
 */
export const REPORT_ATTEMPTS = 3;

/** `write`, failing with StorageFailed if it takes longer than `WRITE_TIMEOUT_MS`. */
const bounded = <A>(what: string, write: Effect.Effect<A, StorageFailed>) =>
  write.pipe(
    Effect.timeoutOrElse({
      duration: WRITE_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          new StorageFailed({
            message: `Writing ${what} took longer than ${WRITE_TIMEOUT_MS / 1000} s.`,
          }),
        ),
    }),
  );

/** Executes runs. The CLI and the MCP server are thin callers of this. */
export class Engine extends Context.Service<
  Engine,
  {
    /**
     * Returns as soon as the job is recorded; the run continues in the background. `uploads` are
     * the files its upload steps send, checked by the caller beforehand; an upload step whose
     * file is not among them is blocked. A job with an account starts only from a session that
     * may still work (see `needsSignIn`); otherwise nothing is recorded or started.
     */
    readonly startRun: (
      spec: JobSpec,
      options?: { readonly uploads?: ReadonlyArray<UploadSource> | undefined },
    ) => Effect.Effect<JobId, SignInNeeded | StorageFailed>;
    /** Waits for a run this process started, then returns its final ledger. */
    readonly awaitRun: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    /**
     * Stops a run this process started, as Ctrl+C does, and waits until its final report and
     * ledger are written (or their writes time out). Does nothing for any other run.
     */
    readonly stopRun: (jobId: JobId) => Effect.Effect<void>;
    readonly status: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    readonly answer: (answer: Answer) => Effect.Effect<void, RunNotFound | NotImplemented>;
    /**
     * (Re)writes a run's report from its current ledger; returns its path and contents. Its own
     * `report.html`, or with `interrupted`, `report-interrupted.html` (see `Storage`). The caller
     * decides which one the run may get.
     */
    readonly writeReport: (
      jobId: JobId,
      options?: { readonly interrupted?: boolean },
    ) => Effect.Effect<
      { readonly path: string; readonly bundle: ReportBundle },
      RunNotFound | StorageFailed
    >;
    /**
     * (Re)writes only a run's `walkthrough.html` from its current ledger, as `writeReport` would
     * with its report, and returns its path; the report is left as it is. The caller decides
     * whether the run may get one (never an interrupted run).
     */
    readonly writeWalkthrough: (jobId: JobId) => Effect.Effect<string, RunNotFound | StorageFailed>;
    /**
     * The report bundle of a run as it is now, with the agent's write-up if it gave one, naming
     * its `walkthrough.html` when the run folder has one beside its own `report.html`.
     */
    readonly bundle: (jobId: JobId) => Effect.Effect<ReportBundle, RunNotFound | StorageFailed>;
    /**
     * Checks an agent's findings against an ended run (`checkFindings`), saves them as
     * `findings.json`, and draws their highlights onto copies of the screenshots. Writes no
     * report: whoever calls it decides which report the run may get.
     */
    readonly submitFindings: (
      jobId: JobId,
      findings: Findings,
    ) => Effect.Effect<
      {
        /** Absolute path of `findings.json`. */
        readonly path: string;
        readonly marks: Readonly<Record<string, ReadonlyArray<PlacedMark>>>;
        /** Absolute paths of the annotated copies written. */
        readonly annotated: ReadonlyArray<string>;
      },
      RunNotFound | StorageFailed | RunNotEnded | FindingsRejected
    >;
  }
>()('screw-bugs/Engine') {
  static readonly layer = Layer.effect(
    Engine,
    Effect.gen(function* () {
      const browser = yield* Browser;
      const storage = yield* Storage;
      const accounts = yield* AccountBook;
      const notifier = yield* Notifier;
      const renderer = yield* ReportRenderer;
      const pid = yield* ProcessId;
      const version = yield* AppVersion;
      // Runs live as long as the engine: one command, or the whole MCP server process.
      const scope = yield* Effect.scope;
      const running = new Map<JobId, Fiber.Fiber<void>>();

      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

      /** Every ledger write says which process wrote it and that it was alive just now. */
      const stamped = (ledger: CaseLedger) =>
        now.pipe(
          Effect.map((heartbeatAt): CaseLedger => ({
            ...ledger,
            heartbeatAt,
            ...(pid !== undefined ? { pid } : {}),
          })),
        );

      const decodeFindings = Schema.decodeUnknownEffect(Schema.fromJsonString(Findings));
      const decodePage = Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage));
      /** Only the URL of a saved page state: the rest is not decoded for it. */
      const decodePageUrl = Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ url: ShotPage.fields.url })),
      );

      /**
       * The saved findings of a run and their revision (`findingsRevision`); a damaged file reads
       * as none, so the report still renders.
       */
      const findingsOf = (jobId: JobId) =>
        Effect.gen(function* () {
          const text = yield* storage.readFile(jobId, runFiles.findings);
          if (text === undefined) return undefined;
          const findings = yield* decodeFindings(text).pipe(Effect.orElseSucceed(() => undefined));
          return findings === undefined
            ? undefined
            : { findings, revision: findingsRevision(text) };
        });

      const shotsOf = (ledger: CaseLedger) =>
        new Map(ledger.cases.flatMap((c) => (c.shots ?? []).map((shot) => [shot.id, shot])));

      /** The page state saved with a screenshot; a missing or damaged file reads as none. */
      const pageOf = (jobId: JobId, shot: Shot) =>
        Effect.gen(function* () {
          if (shot.page === undefined) return undefined;
          const text = yield* storage.readFile(jobId, shot.page);
          return text === undefined
            ? undefined
            : yield* decodePage(text).pipe(Effect.orElseSucceed(() => undefined));
        }).pipe(Effect.orElseSucceed(() => undefined));

      /** Places the highlights of `findings`, reading the page state of the screenshots they use. */
      const marksOf = (job: JobRecord, ledger: CaseLedger, findings: Findings) =>
        Effect.gen(function* () {
          const shots = shotsOf(ledger);
          const used = new Set([
            ...findings.cases.flatMap((c) => (c.highlights ?? []).map((h) => h.shot)),
            ...findings.fixes.flatMap((f) => (f.evidence ?? []).map((e) => e.shot)),
          ]);
          const withPages = new Map<
            string,
            { shot: Shot; page: ShotPage | undefined; unplaced: string | undefined }
          >();
          const device = job.spec.device ?? 'desktop';
          for (const id of used) {
            const shot = shots.get(id);
            if (shot === undefined) continue;
            const page = yield* pageOf(job.jobId, shot);
            withPages.set(id, {
              shot,
              page,
              unplaced: page === undefined ? undefined : pageUnplaced(page, device),
            });
          }
          return placeMarks(findings, withPages);
        });

      /**
       * The boxes of the page's elements on every screenshot that gets a box drawn (the element a
       * step acted on, or a placed highlight), by screenshot ID: labels keep off them.
       */
      const elementsOf = (
        job: JobRecord,
        ledger: CaseLedger,
        marks: Readonly<Record<string, ReadonlyArray<PlacedMark>>>,
      ) =>
        Effect.gen(function* () {
          const elements: Record<string, ReadonlyArray<Box>> = {};
          const device = job.spec.device ?? 'desktop';
          for (const shot of shotsOf(ledger).values()) {
            const boxed = (marks[shot.id] ?? []).some((m) => m.box !== undefined);
            if (shot.target === undefined && !boxed) continue;
            const page = yield* pageOf(job.jobId, shot);
            // Boxes that may not be where the image shows them are no use to keep labels off.
            if (page !== undefined && pageUnplaced(page, device) === undefined)
              elements[shot.id] = elementBoxes(page);
          }
          return elements;
        });

      /**
       * The page's URL when each screenshot was taken, by screenshot ID, from its saved page
       * state: the address the reports' players show. A missing or damaged file gives none.
       */
      const urlsOf = (jobId: JobId, ledger: CaseLedger) =>
        Effect.gen(function* () {
          const urls: Record<string, string> = {};
          for (const shot of shotsOf(ledger).values()) {
            if (shot.page === undefined) continue;
            const text = yield* storage.readFile(jobId, shot.page);
            if (text === undefined) continue;
            const page = yield* decodePageUrl(text).pipe(Effect.orElseSucceed(() => undefined));
            if (page !== undefined) urls[shot.id] = page.url;
          }
          return urls;
        }).pipe(Effect.orElseSucceed(() => ({})));

      /**
       * The report bundle: the run, plus the agent's write-up and its placed marks, if any. Only
       * annotated copies drawn for these very findings are in it. `inputs` names what the
       * write-up was made from, to tell whether it is still current.
       */
      const assemble = (job: JobRecord, ledger: CaseLedger) =>
        Effect.gen(function* () {
          const saved = yield* findingsOf(job.jobId);
          const urls = yield* urlsOf(job.jobId, ledger);
          if (saved === undefined) {
            const elements = yield* elementsOf(job, ledger, {});
            return { bundle: reportBundleOf(job, ledger, { elements, urls }, version), inputs: '' };
          }
          const { findings, revision } = saved;
          const marks = yield* marksOf(job, ledger, findings);
          const elements = yield* elementsOf(job, ledger, marks);
          const annotated: Record<string, string> = {};
          for (const [id, placed] of Object.entries(marks)) {
            if (!placed.some((m) => m.box !== undefined)) continue;
            const file = annotatedFile(id, revision);
            if ((yield* storage.probe(job.jobId, file, 0)) !== undefined) annotated[id] = file;
          }
          return {
            bundle: reportBundleOf(
              job,
              ledger,
              { findings, marks, annotated, elements, urls },
              version,
            ),
            inputs: JSON.stringify([revision, annotated]),
          };
        });

      /**
       * Writes the report. Another process may save new findings (and write its report) while this
       * one renders, and this write may land after that one: so once written, what the report is
       * made from is read again, and while it changed, the report is rendered again. The write
       * that lands last was checked after it landed, so it shows the findings saved by then; any
       * saved later are written by whoever saved them. No lock: nothing is left to clean up.
       */
      const renderReport = (job: JobRecord, ledger: CaseLedger, interrupted = false) =>
        Effect.gen(function* () {
          const write = (own: ReportBundle) => {
            // The walkthrough goes first, so the report links it only once it is there; a
            // walkthrough that could not be written leaves the report without the link.
            if (!interrupted)
              return writeWalkthroughOf(job, own).pipe(
                Effect.as<ReportBundle>({
                  ...own,
                  files: { ...own.files, walkthrough: runFiles.walkthrough },
                }),
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.succeed(own),
                ),
                Effect.flatMap((bundle) =>
                  bounded(
                    runFiles.html,
                    storage.writeReport(job.jobId, renderer.html(bundle)),
                  ).pipe(Effect.map((path) => ({ path, bundle }))),
                ),
              );
            const bundle = { ...own, files: { ...own.files, html: runFiles.interruptedHtml } };
            return bounded(
              runFiles.interruptedHtml,
              storage.writeInterruptedReport(job.jobId, renderer.html(bundle)),
            ).pipe(Effect.map((path) => ({ path, bundle })));
          };
          return yield* untilCurrent(job, ledger, write);
        });

      /** Writes `walkthrough.html` from a bundle; returns its path. */
      const writeWalkthroughOf = (job: JobRecord, bundle: ReportBundle) =>
        Effect.sync(() => renderer.walkthrough(bundle)).pipe(
          Effect.flatMap((page) =>
            bounded(runFiles.walkthrough, storage.writeFile(job.jobId, runFiles.walkthrough, page)),
          ),
          Effect.as(storage.filePath(job.jobId, runFiles.walkthrough)),
        );

      /**
       * Writes with `write` what is made from the run's bundle, then reads what that is made from
       * again, and writes again while it changed (at most `REPORT_ATTEMPTS` times), so the write
       * that lands last is current. No lock: nothing is left to clean up.
       */
      const untilCurrent = <A, E>(
        job: JobRecord,
        ledger: CaseLedger,
        write: (bundle: ReportBundle) => Effect.Effect<A, E>,
      ) =>
        Effect.gen(function* () {
          let current = yield* assemble(job, ledger);
          for (let attempt = 1; ; attempt++) {
            const written = yield* write(current.bundle);
            const now = yield* assemble(job, ledger);
            if (now.inputs === current.inputs || attempt === REPORT_ATTEMPTS) return written;
            current = now;
          }
        });

      /** Writes `evidence.json`, the evidence pack an agent writes its findings from. */
      const writeEvidence = (job: JobRecord, ledger: CaseLedger) =>
        bounded(
          runFiles.evidence,
          storage.writeFile(
            job.jobId,
            runFiles.evidence,
            `${JSON.stringify(evidencePackOf(job, ledger), null, 2)}\n`,
          ),
        );

      /**
       * Writes the report of a run that just ended, and returns the pages written with it,
       * relative to the run folder, for `live.html` to link. The report is derived from the ledger
       * and can be rewritten with `screw-bugs report`, so failing to write it never changes the
       * run's result: the notifier says so.
       */
      const reportOnEnd = (ledger: CaseLedger) =>
        storage.readJob(ledger.jobId).pipe(
          Effect.flatMap((job) =>
            writeEvidence(job, ledger).pipe(Effect.andThen(renderReport(job, ledger))),
          ),
          Effect.map(({ bundle }): Pick<LivePage, 'report' | 'walkthrough'> => ({
            report: runFiles.html,
            walkthrough: bundle.files.walkthrough,
          })),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : notifier
                  .notify({
                    jobId: ledger.jobId,
                    state: ledger.state,
                    message:
                      `The run ended, but report.html could not be written: ${messageOf(Cause.squash(cause)).replace(/\.$/, '')}. ` +
                      `Run \`screw-bugs report ${ledger.jobId}\` to try again.`,
                  })
                  .pipe(Effect.as<Pick<LivePage, 'report' | 'walkthrough'>>({})),
          ),
        );

      const device = (spec: JobSpec) => ({
        deviceLabel: browser.deviceLabel(spec.device ?? 'desktop'),
      });

      const notVerified = (spec: JobSpec): Array<CaseEntry> =>
        casesOf(spec).map((c) => ({
          id: c.id,
          title: c.title,
          status: 'not_verified',
          evidence: [],
        }));

      /** Every case starts not verified; each is replaced by its result as soon as it ends. */
      const execute = (
        jobId: JobId,
        spec: JobSpec,
        uploads: ReadonlyArray<UploadSource>,
        savedSession: string | undefined,
      ) =>
        Effect.gen(function* () {
          const cases = casesOf(spec);
          const sources = new Map(uploads.map((source) => [source.path, source]));
          let ledger: CaseLedger = {
            jobId,
            state: 'running',
            startedAt: yield* now,
            cases: notVerified(spec),
            ...device(spec),
            ...(version !== undefined ? { version } : {}),
          };
          /**
           * Where the job is (see `RunProgress`): set as each case and step starts, and saved with
           * the next ledger write (the heartbeat, or the case's end), never a write of its own.
           */
          let progress: RunProgress | undefined;
          /** The ledger with the progress as it is now; only a running ledger has one. */
          const withProgress = (next: CaseLedger): CaseLedger => {
            const { progress: _, ...rest } = next;
            return next.state === 'running' && progress !== undefined
              ? { ...rest, progress }
              : rest;
          };
          /**
           * Writes `live.html` from the ledger just written, with the pages its report came with
           * once the run ended. Only a page to watch: a failed write changes nothing else.
           */
          const writeLive = (next: CaseLedger, pages: Pick<LivePage, 'report' | 'walkthrough'>) =>
            bounded(
              runFiles.live,
              Effect.sync(() => renderer.live({ spec, ledger: next, ...pages })).pipe(
                Effect.flatMap((page) => storage.writeFile(jobId, runFiles.live, page)),
              ),
            ).pipe(Effect.catchCause(() => Effect.void));
          /**
           * One write at a time, each finished even when interrupted (but bounded, see
           * `WRITE_TIMEOUT_MS`), so a heartbeat never lands over a newer ledger such as the final one.
           * Once a ledger has ended, only another final write may follow it (`stop` after a final
           * write that failed): a write that was waiting its turn behind it (the heartbeat) writes
           * nothing, as it would rewrite live.html without the report's links.
           */
          const writes = yield* Semaphore.make(1);
          const write = (change: (current: CaseLedger) => CaseLedger, ends: boolean) =>
            writes.withPermits(1)(
              Effect.uninterruptible(
                Effect.gen(function* () {
                  if (!ends && ledger.state !== 'running') return;
                  const next = yield* stamped(withProgress(change(ledger)));
                  // The report goes first, so whoever sees the run end in the ledger can open it;
                  // then live.html, so whoever sees it running there can open that.
                  const pages = ends ? yield* reportOnEnd(next) : {};
                  yield* writeLive(next, pages);
                  ledger = next;
                  yield* bounded('ledger.json', storage.writeLedger(next));
                }),
              ),
            );
          const update = (change: (current: CaseLedger) => CaseLedger) => write(change, false);
          const save = (next: CaseLedger) => update(() => next);
          /** The final write: evidence.json and report.html, then the ended ledger. */
          const end = (next: CaseLedger) => write(() => next, true);

          /** The session that is open, if one is: its number, video and when its video started. */
          let open:
            | { readonly number: number; readonly video: string; startedAt: number }
            | undefined;

          /** A session that ended, with what was found about its video. */
          type Ended = {
            readonly number: number;
            readonly fields: Partial<Session>;
          };
          /**
           * The session that ended while its video is being measured, so a run interrupted then
           * still records it (without `still`).
           */
          let measuring: Ended | undefined;

          /**
           * Checks the video of the open session once its browser is closed: it exists, is not
           * empty, and is about as long as the session ran (`videoProblemOf`); with `measure`, also
           * where it stands still (`Browser.stillVideo`).
           */
          const sessionEnd = (measure: boolean) =>
            Effect.gen(function* () {
              if (open === undefined) return measuring;
              const { number, video, startedAt } = open;
              open = undefined;
              const durationMs = Math.round((yield* Clock.currentTimeMillis) - startedAt);
              const file = yield* storage.probe(jobId, video, VIDEO_HEAD_BYTES);
              const videoDurationMs = file === undefined ? undefined : webmDurationMs(file.head);
              const problem = videoProblemOf(
                file === undefined ? undefined : { size: file.size, durationMs: videoDurationMs },
                durationMs,
              );
              const saved = file !== undefined && file.size > 0;
              const ended: Ended = {
                number,
                fields: {
                  endedAt: yield* now,
                  durationMs,
                  ...(saved ? { video } : {}),
                  ...(videoDurationMs !== undefined ? { videoDurationMs } : {}),
                  ...(problem !== undefined ? { videoProblem: problem } : {}),
                } satisfies Partial<Session>,
              };
              if (!measure || !saved) return ended;
              // Where the video stands still, for the walkthrough's "Skip inactive".
              measuring = ended;
              const measured = yield* browser.stillVideo(storage.filePath(jobId, video));
              const still =
                measured === undefined || videoDurationMs === undefined
                  ? measured
                  : stillWithin(measured, videoDurationMs);
              measuring = undefined;
              return still === undefined ? ended : { number, fields: { ...ended.fields, still } };
            });

          /** The sessions of `current` with the one that just ended filled in. */
          const withSession = (
            current: CaseLedger,
            ended: Ended | undefined,
            videoProblem?: string,
          ): Pick<CaseLedger, 'sessions'> =>
            current.sessions === undefined
              ? {}
              : {
                  sessions: current.sessions.map((s) =>
                    s.number !== ended?.number
                      ? s
                      : {
                          ...s,
                          ...ended.fields,
                          // The browser's own reason, such as recording not being possible, says more.
                          ...(videoProblem !== undefined ? { videoProblem } : {}),
                        },
                  ),
                };

          /** Ends the job early: whatever has not run stays not verified, with `reason`. */
          const stop = (error: string, reason?: string) =>
            Effect.gen(function* () {
              // An interrupted run ends at once: its video is not measured.
              const ended = yield* sessionEnd(error !== RUN_INTERRUPTED);
              yield* end({
                ...ledger,
                state: 'errored',
                finishedAt: yield* now,
                error,
                cases: markUnreached(ledger.cases, reason),
                ...withSession(ledger, ended),
              });
              yield* notifier.notify({ jobId, state: 'errored', message: error });
            });

          const runAll = Effect.scoped(
            Effect.gen(function* () {
              yield* save(ledger);
              // Proof of life for other processes reading the ledger; stops with this scope.
              yield* Effect.sleep(HEARTBEAT_INTERVAL_MS).pipe(
                Effect.andThen(update((current) => current)),
                Effect.ignore,
                Effect.forever,
                Effect.forkScoped,
              );
              yield* notifier.notify({ jobId, state: 'running', message: 'Run started.' });
              const browserSession = yield* browser.open({
                headed: false,
                device: spec.device ?? 'desktop',
              });
              // One session: one test user in one browser, recorded as one video. Its cases run
              // one after another in job order and share cookies and storage.
              const video = videoFile(1);
              const session: BrowserSessionPage = yield* browserSession.newSession({
                device: spec.device ?? 'desktop',
                session: savedSession,
                video: {
                  dir: storage.filePath(jobId, runFiles.videoDir),
                  path: storage.filePath(jobId, video),
                },
              });
              open = { number: 1, video, startedAt: session.videoStartedAt };
              const startedAt = yield* now;
              const { type, channel, version } = browserSession.info;
              yield* update((current) => ({
                ...current,
                browser: { type, ...(channel !== undefined ? { channel } : {}), version },
                sessions: [
                  {
                    number: 1,
                    startedAt,
                    ...(spec.account !== undefined ? { account: accountLabel(spec.account) } : {}),
                  },
                ],
              }));
              const sinceVideo = Clock.currentTimeMillis.pipe(
                Effect.map((ms) => ms - session.videoStartedAt),
              );
              let crash: { readonly caseId: string; readonly message: string } | undefined;
              for (const [index, caseSpec] of cases.entries()) {
                // A case that continues goes on from the page the one before it left, whatever
                // that case came to; the first case of a job cannot (see `JobSpec`).
                const continuedFrom = caseSpec.continue === true ? cases[index - 1]?.id : undefined;
                progress = { case: index + 1 };
                yield* session.beginCase({ continues: continuedFrom !== undefined });
                const entry = yield* runCase(session.page, caseSpec, {
                  continuedFrom,
                  jobUrl: spec.url,
                  caseNumber: index + 1,
                  evidenceFile: (fileName) => ({
                    path: storage.evidencePath(jobId, fileName),
                    relative: `${runFiles.evidenceDir}/${fileName}`,
                  }),
                  now: sinceVideo,
                  savePage: (fileName, page) =>
                    storage.writeFile(
                      jobId,
                      `${runFiles.evidenceDir}/${fileName}`,
                      JSON.stringify(page),
                    ),
                  uploads: (path) => sources.get(path),
                  onStep: (step, kind) =>
                    Effect.sync(() => {
                      progress = { case: index + 1, step, kind };
                    }),
                });
                // When each page it loaded showed its content on the video, from the frames so far.
                const shown =
                  entry.steps === undefined || entry.startMs === undefined
                    ? entry
                    : {
                        ...entry,
                        steps: withShown(
                          entry.steps,
                          yield* session.framesSince(entry.startMs),
                          entry.endMs ?? Number.POSITIVE_INFINITY,
                        ),
                      };
                // Saved with this case's result: the next case, which starts now, if there is one.
                progress = index + 1 < cases.length ? { case: index + 2 } : undefined;
                yield* update((current) => ({
                  ...current,
                  cases: current.cases.with(index, { ...shown, session: 1 }),
                }));
                // A failed or blocked case does not stop the session; a browser that is gone does.
                const crashed = yield* session.crashed;
                if (crashed !== undefined) {
                  crash = { caseId: caseSpec.id, message: crashed };
                  break;
                }
              }
              const { videoProblem } = yield* session.close;
              const ended = yield* sessionEnd(true);
              if (crash !== undefined) {
                const error = `The browser stopped working during case "${crash.caseId}": ${crash.message}`;
                yield* end({
                  ...ledger,
                  state: 'errored',
                  finishedAt: yield* now,
                  error,
                  cases: markUnreached(
                    ledger.cases,
                    `The browser stopped working during case "${crash.caseId}", so this case did not run.`,
                  ),
                  ...withSession(ledger, ended, videoProblem),
                });
                return yield* notifier.notify({ jobId, state: 'errored', message: error });
              }
              yield* end({
                ...ledger,
                state: 'finished',
                finishedAt: yield* now,
                ...withSession(ledger, ended, videoProblem),
              });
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
            Effect.onInterrupt(() => stop(RUN_INTERRUPTED).pipe(Effect.ignore)),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : stop('The run hit an internal error. Please report it.').pipe(Effect.ignore),
            ),
          );
        });

      const status = (jobId: JobId) => storage.readLedger(jobId);

      /**
       * Draws the placed marks onto copies of their screenshots, named for the findings of
       * `revision`; returns the copies written.
       */
      const bake = (
        jobId: JobId,
        ledger: CaseLedger,
        marks: Readonly<Record<string, ReadonlyArray<PlacedMark>>>,
        revision: string,
      ) =>
        Effect.gen(function* () {
          const shots = shotsOf(ledger);
          const jobs: Array<AnnotateJob> = [];
          for (const [id, placed] of Object.entries(marks)) {
            const shot = shots.get(id);
            const boxed = placed.flatMap((m, i) =>
              m.box === undefined
                ? []
                : [{ box: m.part ?? m.box, color: m.mark, label: String(i + 1) }],
            );
            if (shot === undefined || boxed.length === 0) continue;
            const page = yield* pageOf(jobId, shot);
            jobs.push({
              image: storage.filePath(jobId, shot.path),
              out: storage.filePath(jobId, annotatedFile(id, revision)),
              width: shot.width,
              height: shot.height,
              marks: boxed,
              ...(page !== undefined ? { obstacles: elementBoxes(page) } : {}),
            });
          }
          if (jobs.length === 0) return [];
          // Copies are a convenience for pull requests; without a browser there are none.
          return yield* browser.annotate(jobs).pipe(Effect.orElseSucceed(() => []));
        });

      /**
       * The session (storage state as JSON text) a job's run starts from: none without an account, else its saved
       * session, if that may still work (see `needsSignIn`).
       */
      const sessionFor = (spec: JobSpec) =>
        Effect.gen(function* () {
          if (spec.account === undefined) return undefined;
          const label = accountLabel(spec.account);
          const saved = yield* accounts.find(label);
          const why = needsSignIn(spec.account, spec.url, saved, yield* Clock.currentTimeMillis);
          // The text as it was checked: the file may be replaced or removed before the run opens it.
          if (why === undefined && saved?.sessionText !== undefined) return saved.sessionText;
          return yield* new SignInNeeded({
            label,
            about: aboutOf(spec.account, saved),
            origin: originOf(spec.url) ?? spec.url,
            url: spec.url,
            why: why ?? { _tag: 'none' },
          });
        });

      return Engine.of({
        startRun: (spec, options) =>
          Effect.gen(function* () {
            const session = yield* sessionFor(spec);
            const jobId = yield* storage.createRun(spec);
            yield* storage.writeLedger(
              yield* stamped({ jobId, state: 'queued', cases: notVerified(spec), ...device(spec) }),
            );
            const fiber = yield* execute(jobId, spec, options?.uploads ?? [], session).pipe(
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

        stopRun: (jobId) =>
          Effect.suspend(() => {
            const fiber = running.get(jobId);
            return fiber ? Fiber.interrupt(fiber) : Effect.void;
          }),

        status,
        answer: () => Effect.fail(new NotImplemented({ feature: 'Answering questions' })),

        writeReport: (jobId, options) =>
          Effect.gen(function* () {
            const job = yield* storage.readJob(jobId);
            return yield* renderReport(job, yield* status(jobId), options?.interrupted);
          }),

        writeWalkthrough: (jobId) =>
          Effect.gen(function* () {
            const job = yield* storage.readJob(jobId);
            const ledger = yield* status(jobId);
            return yield* untilCurrent(job, ledger, (bundle) => writeWalkthroughOf(job, bundle));
          }),

        bundle: (jobId) =>
          Effect.gen(function* () {
            const job = yield* storage.readJob(jobId);
            const { bundle } = yield* assemble(job, yield* status(jobId));
            // Names the walkthrough as the written report does, when the run has one: a share
            // built from this bundle shows it only then. Only beside the run's own report: a
            // walkthrough left by a run that died before writing it belongs to no report.
            const walkthrough = yield* storage.probe(jobId, runFiles.walkthrough, 0);
            const report = yield* storage.probe(jobId, runFiles.html, 0);
            return walkthrough === undefined || report === undefined
              ? bundle
              : { ...bundle, files: { ...bundle.files, walkthrough: runFiles.walkthrough } };
          }),

        submitFindings: (jobId, findings) =>
          Effect.gen(function* () {
            const job = yield* storage.readJob(jobId);
            const ledger = yield* status(jobId);
            if (ledger.state !== 'finished' && ledger.state !== 'errored')
              return yield* new RunNotEnded({ jobId });
            const problems = checkFindings(findings, evidencePackOf(job, ledger));
            if (problems.length > 0) return yield* new FindingsRejected({ problems });
            const text = `${JSON.stringify(findings, null, 2)}\n`;
            yield* bounded(runFiles.findings, storage.writeFile(jobId, runFiles.findings, text));
            const marks = yield* marksOf(job, ledger, findings);
            const annotated = yield* bake(jobId, ledger, marks, findingsRevision(text));
            return { path: storage.filePath(jobId, runFiles.findings), marks, annotated };
          }),
      });
    }),
  );
}
