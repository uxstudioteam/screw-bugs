import { Config, Context, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { chromium, type Browser as PlaywrightBrowser } from 'playwright-core';
import type { Device } from '../schema/index.js';
import {
  Browser,
  BrowserNotFound,
  type BrowserKind,
  PageActionFailed,
  type RecordingCheck,
  type VideoSupport,
} from '../core/index.js';
import { annotateAll } from './annotate.js';
import { stillVideo } from './still.js';
import { signInBrowser } from './sign-in.js';
import {
  deviceLabel,
  deviceScale,
  deviceViewport,
  launchArgs,
  newSession,
  videoSize,
} from './page.js';
import { RecordingFailed, sizeText, videoProblemReason, videoRecording } from './recorder.js';

interface Candidate {
  readonly kind: BrowserKind;
  /** Playwright channel; undefined means the browser Playwright downloaded itself. */
  readonly channel: 'chrome' | 'msedge' | undefined;
}

/** Order matters: prefer what the user already has installed. */
const candidates: ReadonlyArray<Candidate> = [
  { kind: 'chrome', channel: 'chrome' },
  { kind: 'msedge', channel: 'msedge' },
  { kind: 'playwright-chromium', channel: undefined },
];

const LAUNCH_TIMEOUT_MS = 30_000;

/** Boundary: Playwright's launch is a promise; failures are collected into BrowserNotFound. */
const launch = (candidate: Candidate, headed: boolean, device: Device) =>
  Effect.tryPromise(() =>
    chromium.launch({
      ...(candidate.channel ? { channel: candidate.channel } : {}),
      headless: !headed,
      args: [...launchArgs(device)],
      timeout: LAUNCH_TIMEOUT_MS,
      // The CLI handles SIGINT and SIGTERM (src/cli/signals.ts) and closes the browser with its
      // scope. Playwright's own handlers would close it at once (and exit with 130 on Ctrl+C),
      // racing the run's final report and ledger and the message that says where they are.
      handleSIGINT: false,
      handleSIGTERM: false,
    }),
  );

/**
 * An app that is already running with a debug port (`SCREW_BUGS_CDP_URL`, such as an Electron app
 * started with `--remote-debugging-port`), attached over CDP instead of a browser launched here.
 * Its sessions run in the app's own window (`newSession`'s `attached`); letting go of it only
 * disconnects, leaving the app running.
 */
const attach = (cdpUrl: string) =>
  Effect.acquireRelease(
    // Boundary: Playwright's connect is a promise.
    Effect.tryPromise({
      try: () => chromium.connectOverCDP(cdpUrl, { timeout: LAUNCH_TIMEOUT_MS }),
      catch: (cause) => new BrowserNotFound({ tried: ['cdp'], cause: [cause] }),
    }),
    // A browser connected over CDP only disconnects on close: the app keeps running.
    (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
  ).pipe(Effect.map((browser) => ({ candidate: cdpCandidate, browser })));

const cdpCandidate: Candidate = { kind: 'cdp', channel: undefined };

/** The first browser that launches, for sessions on `device`; closed with the scope. */
const launchAny = (headed: boolean, device: Device = 'desktop') =>
  Effect.gen(function* () {
    const errors: Array<unknown> = [];
    for (const candidate of candidates) {
      const result = yield* Effect.result(
        Effect.acquireRelease(launch(candidate, headed, device), (browser) =>
          // Everything it was for has ended by now; a browser that fails to close changes none of
          // it, and ends with the process.
          Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        ),
      );
      if (result._tag === 'Success') return { candidate, browser: result.success };
      errors.push(result.failure);
    }
    return yield* new BrowserNotFound({
      tried: candidates.map((c) => c.kind),
      cause: errors,
    });
  });

/**
 * How a session's video at `video` is recorded, with Playwright's ffmpeg; fails, saying what is
 * missing, when there is no ffmpeg to record with.
 */
const recording = (video: { readonly dir: string; readonly path: string }) =>
  findFfmpeg.pipe(
    Effect.flatMap((lookup) =>
      lookup.found && lookup.path !== undefined
        ? videoRecording({ ...video, ffmpeg: lookup.path })
        : Effect.fail(
            new PageActionFailed({
              message: `The session could not be recorded as video (run \`npx screw-bugs doctor\` to see what is missing): ${ffmpegProblem(lookup)}.`,
            }),
          ),
    ),
  );

const open = (
  options: { readonly headed: boolean; readonly device?: Device | undefined },
  platform: Context.Context<FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner>,
  cdpUrl: string | undefined,
) =>
  (cdpUrl === undefined ? launchAny(options.headed, options.device) : attach(cdpUrl)).pipe(
    Effect.map(({ candidate, browser }: { candidate: Candidate; browser: PlaywrightBrowser }) => ({
      info: {
        kind: candidate.kind,
        type: browser.browserType().name(),
        channel: candidate.channel,
        version: browser.version(),
      },
      newSession: (session: {
        readonly device: Device;
        readonly video: { readonly dir: string; readonly path: string } | undefined;
        readonly session?: string | undefined;
      }) =>
        Effect.gen(function* () {
          const video =
            session.video === undefined
              ? undefined
              : yield* recording(session.video).pipe(Effect.provideContext(platform));
          return yield* newSession(
            browser,
            session.device,
            video,
            true,
            session.session,
            deviceScale(options.device ?? 'desktop'),
            cdpUrl !== undefined,
          );
        }),
    })),
  );

/** How long the doctor's test recording keeps its session open, after its first frame. */
export const TEST_RECORDING_MS = 500;
/** How long each of the doctor's test recordings may take (launching the browser included). */
export const TEST_RECORDING_TIMEOUT_MS = 60_000;
/** The size of `device`'s session video, which its test recording should have. */
const deviceVideo = (device: Device) => videoSize(deviceViewport(device), deviceScale(device));

/**
 * One test recording: a session on `device` opened as a run opens one (`open` at its scale, then
 * its `newSession`, with the recorder a run uses), on a blank page, closed after
 * `TEST_RECORDING_MS`; its video saved in a temporary folder and read back with ffmpeg
 * (`stillVideo`).
 */
const testRecording = (
  device: Device,
  platform: Context.Context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >,
  readBack: (file: string) => Effect.Effect<unknown>,
  cdpUrl: string | undefined,
): Effect.Effect<RecordingCheck> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-doctor-' });
    const videoDir = path.join(dir, 'video');
    const file = path.join(videoDir, 'session-1.webm');
    const browser = yield* open({ headed: false, device }, platform, cdpUrl);
    const session = yield* browser.newSession({
      device,
      video: { dir: videoDir, path: file },
    });
    yield* Effect.sleep(TEST_RECORDING_MS);
    const { videoProblem } = yield* session.close;
    if (videoProblem !== undefined)
      return {
        ok: false,
        reason: videoProblemReason(videoProblem),
        problem: videoProblem,
      } as const;
    const bytes = yield* fs.stat(file).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.orElseSucceed(() => 0),
    );
    if (bytes === 0)
      return {
        ok: false,
        reason: 'output',
        problem: 'The test video was not saved, or is empty.',
      } as const;
    if ((yield* readBack(file)) === undefined)
      return {
        ok: false,
        reason: 'output',
        problem: 'The test video was saved, but ffmpeg could not read it back.',
      } as const;
    return { ok: true, detail: sizeText(deviceVideo(device)) } as const;
  }).pipe(
    Effect.scoped,
    Effect.provideContext(platform),
    Effect.timeoutOption(TEST_RECORDING_TIMEOUT_MS),
    Effect.map((result): RecordingCheck =>
      result._tag === 'Some'
        ? result.value
        : {
            ok: false,
            reason: 'browser',
            problem: `The test recording did not end within ${TEST_RECORDING_TIMEOUT_MS / 1000} s.`,
          },
    ),
    Effect.catch((error) =>
      Effect.succeed<RecordingCheck>(
        error._tag === 'PageActionFailed' && error.cause instanceof RecordingFailed
          ? { ok: false, reason: error.cause.reason, problem: error.cause.message }
          : { ok: false, reason: 'browser', problem: error.message },
      ),
    ),
  );

/**
 * `Browser.checkRecording`: a test recording on a desktop, then one on a phone (`testRecording`),
 * since a phone's is recorded at its own scale from a window that can be wider than it (macOS
 * keeps one at least 500 wide). The first that fails says what went wrong, a phone's saying so.
 */
const checkRecording = (
  platform: Context.Context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >,
  readBack: (file: string) => Effect.Effect<unknown>,
  cdpUrl: string | undefined,
): Effect.Effect<RecordingCheck> =>
  Effect.gen(function* () {
    const desktop = yield* testRecording('desktop', platform, readBack, cdpUrl);
    if (!desktop.ok) return desktop;
    const phone = yield* testRecording('mobile', platform, readBack, cdpUrl);
    if (!phone.ok)
      return {
        ...phone,
        problem: `On a phone, ${phone.problem.charAt(0).toLowerCase()}${phone.problem.slice(1)}`,
      };
    return {
      ok: true,
      detail:
        `Recorded a ${desktop.detail} desktop and a ${phone.detail} phone test video ` +
        'and played them back',
    } as const;
  });

/**
 * Launches the installed Chrome, else Edge, else Playwright's downloaded Chromium. Needs the
 * platform (`FileSystem`, `Path`) to find Playwright's ffmpeg, and `ChildProcessSpawner` to run it
 * over saved videos (`stillVideo`).
 */
export const BrowserPlaywright = Layer.effect(
  Browser,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // A running app to attach to instead of launching a browser (`attach`); unset or empty: launch.
    const cdpUrl: string | undefined = yield* Config.String('SCREW_BUGS_CDP_URL').pipe(
      Config.map((value) => value.trim()),
      Config.option,
      Effect.map(Option.filter((value) => value !== '')),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    const platform = yield* Effect.context<
      FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
    >();
    const videoSupport: Effect.Effect<VideoSupport> = Effect.gen(function* () {
      const lookup = yield* findFfmpeg;
      if (lookup.found) return { ok: true } as const;
      return { ok: false, problem: ffmpegProblem(lookup), command: yield* installFfmpegCommand };
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const still = (file: string) =>
      findFfmpeg.pipe(
        Effect.flatMap((lookup) =>
          lookup.found && lookup.path !== undefined
            ? stillVideo(lookup.path, file)
            : Effect.succeed(undefined),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
    return {
      detect: Effect.scoped(open({ headed: false }, platform, cdpUrl)).pipe(
        Effect.map((session) => session.info),
      ),
      videoSupport,
      checkRecording: checkRecording(Context.add(platform, Path.Path, path), still, cdpUrl),
      stillVideo: still,
      open: (options) => open(options, platform, cdpUrl),
      deviceLabel,
      annotate: (jobs) =>
        Effect.scoped(
          launchAny(false).pipe(Effect.flatMap(({ browser }) => annotateAll(browser, jobs))),
        ),
      signIn: (url) =>
        launchAny(false).pipe(Effect.flatMap(({ browser }) => signInBrowser(browser, url))),
    };
  }),
);

const PlaywrightPackage = Schema.Struct({ version: Schema.String });

/** The bundled Playwright's version, for install commands pinned to it. */
const playwrightVersion = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(
    new URL(import.meta.resolve('playwright-core/package.json')),
  );
  const text = yield* fs.readFileString(file);
  const { version } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PlaywrightPackage))(
    text,
  );
  return version;
  // Playwright's own package.json is part of the install; failing to read it is a defect.
}).pipe(Effect.orDie);

/**
 * Downloads the Chromium build that matches the bundled Playwright. Pinned to our version so the
 * browser revision is the one we look for.
 */
export const installBrowserCommand = playwrightVersion.pipe(
  Effect.map((version) => `npx -y playwright-core@${version} install chromium`),
);

/** Downloads the ffmpeg build that the bundled Playwright records videos with. */
export const installFfmpegCommand = playwrightVersion.pipe(
  Effect.map((version) => `npx -y playwright-core@${version} install ffmpeg`),
);

/**
 * The bundled Playwright's own CLI (`cli.js` beside its package.json), which `setup` runs with
 * this Node to download ffmpeg or Chromium: the exact Playwright screw-bugs uses, with no npx.
 */
export const playwrightCli = Effect.gen(function* () {
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(
    new URL(import.meta.resolve('playwright-core/package.json')),
  );
  return path.join(path.dirname(file), 'cli.js');
  // Playwright is part of the install; failing to find it is a defect.
}).pipe(Effect.orDie);

/** Where Playwright's ffmpeg is, and whether it is there. `path` is undefined when unknown. */
export interface FfmpegLookup {
  readonly found: boolean;
  readonly path: string | undefined;
}

/** What is wrong when Playwright's ffmpeg is not found, as a clause: no full stop. */
export const ffmpegProblem = (lookup: FfmpegLookup): string =>
  lookup.path === undefined
    ? "Playwright's ffmpeg could not be looked up"
    : `Playwright's ffmpeg is missing (looked for ${lookup.path})`;

/** The part of Playwright's internal registry that finds its ffmpeg. */
interface PlaywrightBundle {
  readonly registry: {
    readonly registry: {
      readonly findExecutable: (name: string) => { readonly executablePath: () => unknown };
    };
  };
}

/**
 * Finds the ffmpeg Playwright records videos with, where Playwright itself looks (its registry
 * follows PLAYWRIGHT_BROWSERS_PATH and the platform's cache folder). Never downloads anything.
 */
export const findFfmpeg: Effect.Effect<FfmpegLookup, never, FileSystem.FileSystem> = Effect.gen(
  function* () {
    // Boundary: Playwright's registry is only reachable through its untyped bundle, loaded as a
    // promise. Any change in its shape fails here and reads as "not found".
    const bundle: PlaywrightBundle = yield* Effect.tryPromise(async () => {
      // A CommonJS module: its exports are the default export.
      const loaded = await import(import.meta.resolve('playwright-core/lib/coreBundle'));
      return loaded.default;
    });
    const path = yield* Effect.try(() =>
      bundle.registry.registry.findExecutable('ffmpeg').executablePath(),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.String)));
    const fs = yield* FileSystem.FileSystem;
    const found = yield* fs.exists(path);
    return { found, path };
  },
).pipe(Effect.orElseSucceed((): FfmpegLookup => ({ found: false, path: undefined })));
