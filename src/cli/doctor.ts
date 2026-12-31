// Boundary: Effect's FileSystem has no statfs, so free disk space is read with node:fs.
import { statfs } from 'node:fs/promises';
import { Config, Effect, type FileSystem, Option, type Path } from 'effect';
import {
  type FfmpegLookup,
  ffmpegProblem,
  findFfmpeg,
  installBrowserCommand,
  installFfmpegCommand,
} from '../browser-playwright/index.js';
import { Browser, type BrowserInfo, type BrowserKind, type RecordingCheck } from '../core/index.js';
import type { DoctorCheck, DoctorReport } from '../schema/index.js';
import { type BuildInfo, describeBuild, RunningBuild } from './build-info.js';
import { isAtLeast, minimumNode } from './node-version.js';
import { PackageInfo } from './package-info.js';
import { isCi } from './environment.js';
import { httpsEnabled } from './https.js';
import { hostSettingOf, LinkService } from './report-server.js';
import { TAILNET, Tailnet, TailnetCertificates, type TailnetStatus } from './tailnet.js';

/** Room for a few runs' screenshots, traces and videos. */
export const MIN_FREE_BYTES = 1024 ** 3;

const browserNames: Record<BrowserKind, string> = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  'playwright-chromium': "Playwright's Chromium",
};

/**
 * Always passes: which screw-bugs this process runs, with the commit and time of its build when
 * `dist/build-info.json` was stamped (`pnpm build`), so a report or bug says exactly what ran.
 */
export const checkRunning = (name: string, version: string, build?: BuildInfo): DoctorCheck => {
  const about = describeBuild(build);
  return {
    id: 'version',
    ok: true,
    detail: `${name} ${version}${about === undefined ? '' : ` (${about})`}`,
  };
};

export const checkNode = (current: string, range: string): DoctorCheck => {
  const minimum = minimumNode(range);
  return isAtLeast(current, minimum)
    ? { id: 'node', ok: true, detail: `Node ${current}` }
    : {
        id: 'node',
        ok: false,
        detail: `Node ${current} is too old; screw-bugs needs ${minimum} or newer.`,
        fix: {
          action: `Install Node ${minimum} or newer (the LTS release is fine) from https://nodejs.org.`,
          command: 'nvm install --lts',
          why: 'screw-bugs uses features of recent Node, such as the built-in SQLite module.',
        },
      };
};

/** `installCommand` is what downloads a browser when none is found. */
export const checkBrowser = (found: BrowserInfo | undefined, installCommand: string): DoctorCheck =>
  found
    ? { id: 'browser', ok: true, detail: `${browserNames[found.kind]} ${found.version}` }
    : {
        id: 'browser',
        ok: false,
        detail: "No browser found: tried Google Chrome, Microsoft Edge and Playwright's Chromium.",
        fix: {
          action: "Install Google Chrome, or download Playwright's Chromium with the command.",
          command: installCommand,
          why: 'screw-bugs tests your app in a real browser.',
        },
      };

/** A failure: every run is recorded as video, so without ffmpeg no run starts. */
export const checkVideo = (lookup: FfmpegLookup, installCommand: string): DoctorCheck =>
  lookup.found
    ? { id: 'video', ok: true, detail: 'Video recording available' }
    : {
        id: 'video',
        ok: false,
        detail: `${ffmpegProblem(lookup)}, so screw-bugs cannot record runs and will not start one.`,
        fix: {
          action: "Download Playwright's ffmpeg with the command.",
          command: installCommand,
          why: 'screw-bugs records every browser session as a video with it; runs need that video.',
        },
      };

/** Where to report a recording that fails on a machine that has everything it needs. */
const ISSUES_URL = 'https://github.com/uxstudioteam/screw-bugs/issues';

/**
 * The test recording (`Browser.checkRecording`): a failure, said by what went wrong, since a run
 * that cannot be recorded does not start. `ffmpegCommand` downloads Playwright's ffmpeg again.
 */
export const checkRecorded = (result: RecordingCheck, ffmpegCommand: string): DoctorCheck => {
  if (result.ok) return { id: 'recording', ok: true, detail: result.detail };
  const failed = (detail: string, fix: DoctorCheck['fix']): DoctorCheck => ({
    id: 'recording',
    ok: false,
    detail: `${detail}: ${result.problem.charAt(0).toLowerCase()}${result.problem.slice(1).replace(/\.$/, '')}.`,
    ...(fix ? { fix } : {}),
  });
  const why = 'Every run is recorded as a video; a session that cannot be recorded does not run.';
  switch (result.reason) {
    case 'frames_rejected':
      return failed('A test recording got no frame of the right size', {
        action: `Report this, with your OS and browser version, at ${ISSUES_URL}.`,
        why: `${why} The browser's window showed less (or more) than the page it was given.`,
      });
    case 'no_frames':
      return failed('A test recording got no frame from the browser', {
        action: `Update the browser; if it still fails, report this at ${ISSUES_URL}.`,
        why,
      });
    case 'encoder':
      return failed("Playwright's ffmpeg could not encode a test recording", {
        action: "Download Playwright's ffmpeg again with the command.",
        command: ffmpegCommand,
        why,
      });
    case 'output':
      return failed('A test recording could not be saved or read back', {
        action: 'Check that the temporary folder is writable and the disk has room.',
        why,
      });
    case 'browser':
      return failed('A test recording could not open a browser session', {
        action: `Check that the browser starts on this machine; if it does, report this at ${ISSUES_URL}.`,
        why,
      });
  }
};

export const checkDisk = (path: string, freeBytes: number | undefined): DoctorCheck => {
  if (freeBytes === undefined) {
    return {
      id: 'disk',
      ok: false,
      detail: `Could not read free disk space for ${path}.`,
      fix: {
        action: `Check that ${path} exists and is readable.`,
        why: 'Runs save screenshots and recordings in the project folder.',
      },
    };
  }
  return freeBytes >= MIN_FREE_BYTES
    ? { id: 'disk', ok: true, detail: `${formatGb(freeBytes)} free` }
    : {
        id: 'disk',
        ok: false,
        detail: `Only ${formatGb(freeBytes)} free where ${path} is stored.`,
        fix: {
          action: `Free at least ${formatGb(MIN_FREE_BYTES)} on that disk.`,
          why: 'Runs save screenshots and recordings in the project folder.',
        },
      };
};

/** The host settings as set, trimmed; empty when unset. */
export interface HostSettings {
  readonly report: string;
  readonly signIn: string;
}

const REPORT_VARIABLE = 'SCREW_BUGS_REPORT_HOST';
const SIGN_IN_VARIABLE = 'SCREW_BUGS_SIGN_IN_HOST';

/**
 * Tailscale and the host settings, a warning at most; none when Tailscale is not running and no
 * setting is `tailnet`, or when the report host is set otherwise. With nothing set and Tailscale running,
 * reports and sign-ins are on the tailnet by default: it passes, saying so and how to turn it off.
 */
export const checkTailnet = (
  status: TailnetStatus,
  settings: HostSettings,
  ci = false,
): DoctorCheck | undefined => {
  const isTailnet = (value: string) => value.toLowerCase() === TAILNET;
  const tailnetVariable = isTailnet(settings.report)
    ? REPORT_VARIABLE
    : isTailnet(settings.signIn)
      ? SIGN_IN_VARIABLE
      : undefined;
  if (tailnetVariable !== undefined)
    return status.running
      ? {
          id: 'tailnet',
          ok: true,
          detail: `${tailnetVariable} is ${TAILNET}: served at ${status.host} on the tailnet`,
        }
      : {
          id: 'tailnet',
          ok: false,
          severity: 'warning',
          detail:
            `${tailnetVariable} is ${TAILNET}, but ${status.why} (when screw-bugs started), ` +
            'so its pages are served on 127.0.0.1 only.',
          fix: {
            action: 'Start Tailscale with the command, then restart the MCP server.',
            command: 'tailscale up',
            why: 'Reports and sign-ins open from your other devices only while Tailscale runs.',
          },
        };
  // Unset, the report host is the tailnet; the sign-in host follows it unless set otherwise.
  if (ci || !status.running || settings.report !== '') return undefined;
  const what = settings.signIn === '' ? 'reports and sign-ins are' : 'reports are';
  return {
    id: 'tailnet',
    ok: true,
    detail:
      `Tailscale is running, so ${what} served at ${status.host} on the tailnet, for every ` +
      `device on it; to keep them on this machine only, set ${REPORT_VARIABLE}=127.0.0.1.`,
  };
};

const readSetting = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(''),
    Effect.orDie,
    Effect.map((v) => v.trim()),
  );

/** `checkTailnet` for this process: its tailnet lookup and environment. */
export const tailnetCheck: Effect.Effect<DoctorCheck | undefined> = Effect.gen(function* () {
  const tailnet = yield* Tailnet;
  const status = yield* tailnet.status;
  const report = yield* readSetting(REPORT_VARIABLE);
  const signIn = yield* readSetting(SIGN_IN_VARIABLE);
  return checkTailnet(status, { report, signIn }, yield* isCi);
});

/**
 * How links to `host`, this machine's name on a tailnet with HTTPS certificates, are served:
 * https, or a warning when Tailscale refuses this user the certificate (`denied`).
 */
export const checkHttps = (
  host: string,
  state: { readonly enabled: boolean; readonly denied: boolean },
): DoctorCheck => {
  if (!state.enabled)
    return {
      id: 'https',
      ok: true,
      detail:
        `SCREW_BUGS_HTTPS turns https off, so links are http and use the tailnet IP, not ${host} ` +
        '(unless a host setting names it), which a browser may open only over https.',
    };
  if (state.denied)
    return {
      id: 'https',
      ok: false,
      severity: 'warning',
      detail:
        `Tailscale does not let this user have the certificate for ${host}, so links are not ` +
        'https and use the tailnet IP.',
      fix: {
        action: 'Let this user manage Tailscale with the command, then restart the MCP server.',
        command: 'sudo tailscale set --operator=$USER',
        why:
          'Links with the name need https in a browser that opened an https site on this machine, ' +
          'and in one set to use only https.',
      },
    };
  return {
    id: 'https',
    ok: true,
    detail:
      `Links to ${host} use https, with this machine's Tailscale certificate. Its first ` +
      'certificate puts that name in the public certificate log; SCREW_BUGS_HTTPS=0 keeps links on http.',
  };
};

/** `checkHttps` when reports or sign-ins are served at this machine's certified tailnet name. */
export const httpsCheck: Effect.Effect<DoctorCheck | undefined> = Effect.gen(function* () {
  const status = yield* (yield* Tailnet).status;
  if (!status.running || status.https === undefined) return undefined;
  const settings = yield* Effect.all([
    hostSettingOf(REPORT_VARIABLE, 'report_host'),
    hostSettingOf(SIGN_IN_VARIABLE, 'sign_in_host', REPORT_VARIABLE),
  ]).pipe(Effect.orElseSucceed(() => []));
  if (!settings.some(({ host }) => host === status.host)) return undefined;
  const enabled = yield* httpsEnabled;
  const denied = enabled && (yield* (yield* TailnetCertificates).denied);
  return checkHttps(status.host, { enabled, denied });
});

/** How the link service does, when the user has it (see `link-service.ts`); a warning at most. */
export const checkLinks = (
  state: Effect.Success<LinkService['Service']['state']>,
): DoctorCheck | undefined => {
  if (state === undefined) return undefined;
  if (!state.running)
    return {
      id: 'links',
      ok: false,
      severity: 'warning',
      detail: 'The background service that keeps report links open does not run.',
      fix: {
        action: 'Set the service up again',
        command: 'screw-bugs install --keep-links',
        why: 'Until it runs, report links stop working after a while, and older ones do not open.',
      },
    };
  return {
    id: 'links',
    ok: true,
    detail:
      `Report links are kept open by a background service${state.version ? ` (${state.version})` : ''}` +
      (state.lingerCommand
        ? `; it stops while you are logged out, which \`${state.lingerCommand}\` changes`
        : ''),
  };
};

/** `checkLinks` for this process. */
const linksCheck: Effect.Effect<DoctorCheck | undefined> = Effect.serviceOption(LinkService).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.succeed(undefined),
      onSome: (service) => Effect.map(service.state, checkLinks),
    }),
  ),
);

const formatGb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** The statfs boundary: the only Node file system call left (see the import). */
const freeBytes = (path: string) =>
  Effect.tryPromise(() => statfs(path)).pipe(
    Effect.map((stats) => stats.bavail * stats.bsize),
    Effect.orElseSucceed(() => undefined),
  );

/** A check passes when it is ok; a warning never makes the report fail. */
const passes = (check: DoctorCheck) => check.ok || check.severity === 'warning';

/**
 * Checks the machine without changing it: nothing is installed or downloaded. `lookupFfmpeg` is
 * replaceable so tests need not depend on this machine's Playwright cache. `tailnet` (see
 * `checkTailnet`) and `https` (see `checkHttps`) come when there is something to say about Tailscale. `update` is the check for
 * a newer or stale screw-bugs (see `UpdateCheck`), last when given; a warning at most.
 */
export const runDoctor = (
  projectRoot: string,
  lookupFfmpeg: Effect.Effect<FfmpegLookup, never, FileSystem.FileSystem> = findFfmpeg,
  update?: Effect.Effect<DoctorCheck>,
): Effect.Effect<DoctorReport, never, Browser | PackageInfo | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const browser = yield* Browser;
    const { name, version, engines } = yield* PackageInfo;
    // What this process loaded when it started (an MCP server may run an older build than is on
    // disk now); without the service, the version alone.
    const running = yield* Effect.serviceOption(RunningBuild);
    const [found, ffmpeg, free, updateCheck, tailnet, https, links] = yield* Effect.all(
      [
        browser.detect.pipe(Effect.orElseSucceed(() => undefined)),
        lookupFfmpeg,
        freeBytes(projectRoot),
        update ?? Effect.succeed(undefined),
        tailnetCheck,
        httpsCheck,
        linksCheck,
      ],
      { concurrency: 'unbounded' },
    );
    const installCommand = found ? '' : yield* installBrowserCommand;
    const ffmpegCommand = yield* installFfmpegCommand;
    // Only with a browser and ffmpeg: without them, their own checks say what is missing.
    const recorded =
      found !== undefined && ffmpeg.found ? yield* browser.checkRecording : undefined;
    const checks = [
      checkRunning(
        name,
        Option.match(running, { onNone: () => version, onSome: (found) => found.version }),
        Option.getOrUndefined(running)?.build,
      ),
      // Boundary: the version of the Node running us; there is no Effect service for it.
      checkNode(process.versions.node, engines.node),
      checkBrowser(found, installCommand),
      checkVideo(ffmpeg, ffmpeg.found ? '' : ffmpegCommand),
      ...(recorded ? [checkRecorded(recorded, ffmpegCommand)] : []),
      checkDisk(projectRoot, free),
      ...(tailnet ? [tailnet] : []),
      ...(https ? [https] : []),
      ...(links ? [links] : []),
      ...(updateCheck ? [updateCheck] : []),
    ];
    return { ok: checks.every(passes), checks };
  });
