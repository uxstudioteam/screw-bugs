import { Effect, Option, Path } from 'effect';
import {
  type Channel,
  channelOf,
  type InstallMethod,
  type PackageManager,
  shellWord,
} from './install-method.js';
import { PackageInfo } from './package-info.js';
import { noProofs, serveEnabled } from './report-server.js';
import { UpdateCheck } from './update-check.js';

/**
 * How to bring a run's report and walkthrough links back when they stopped answering (the
 * detached report server stopped, say, after `IDLE_TIMEOUT`), for the line beside every report URL
 * and the MCP server's instructions, so an agent runs this instead of a file server of its own.
 *
 * It is `screw-bugs status <job-id>`, which starts the project's detached report server again on
 * its stable port, so the links already given work again, and returns at once. On Windows there is
 * no detached server (see `noProofs`), so it is `report <job-id> --serve`, which serves in the
 * foreground until stopped (and writes the report again first).
 */

/** How to run this copy of screw-bugs from the project folder, for how it was installed. */
export const invocationFor = (
  install: InstallMethod,
  name: string,
  channel: Channel,
  path: Path.Path,
): string => {
  switch (install.kind) {
    case 'git': {
      // The checkout's own launcher (package.json's `bin`).
      const bin = path.join(install.root, 'bin', 'screw-bugs.js');
      // A Windows path: double quotes, which cmd, PowerShell and Git Bash all take.
      return `node ${path.sep === '\\' ? `"${bin}"` : shellWord(bin)}`;
    }
    case 'global':
      return name;
    case 'project':
      return `${RUN_DEPENDENCY[install.manager]} ${name}`;
    case 'npx':
    case 'unknown':
      // As the MCP config runs it (see `updateCommandFor`).
      return `npx -y ${name}@${channel}`;
  }
};

/** How each package manager runs a project dependency's command. */
const RUN_DEPENDENCY: Readonly<Record<PackageManager, string>> = {
  npm: 'npx',
  pnpm: 'pnpm exec',
  yarn: 'yarn',
  bun: 'bunx',
};

/** The command that serves a job's pages again (see above); `job` is one shell word already. */
const commandFor = (invocation: string, job: string, windows: boolean): string =>
  windows ? `${invocation} report ${job} --serve` : `${invocation} status ${job}`;

/** The command that serves a job's pages again (see above). */
export const serveAgainCommand = (invocation: string, jobId: string, windows: boolean): string =>
  commandFor(invocation, shellWord(jobId), windows);

/** The line beside the links: `If a link doesn't open, run \`<command>\` to serve it again.` */
export const serveAgainLine = (command: string): string =>
  `If a link doesn't open, run \`${command}\` to serve it again.`;

/**
 * How this process gives the command: from `PackageInfo` and `UpdateCheck`'s install method (the
 * npm form when either is missing) and the platform.
 */
export const ServeAgain = Effect.gen(function* () {
  const path = yield* Path.Path;
  const info = yield* Effect.serviceOption(PackageInfo);
  const check = yield* Effect.serviceOption(UpdateCheck);
  const name = Option.match(info, { onNone: () => 'screw-bugs', onSome: (i) => i.name });
  const channel = Option.match(info, {
    onNone: () => 'latest' as const,
    onSome: (i) => channelOf(i.version),
  });
  const install = Option.match(check, {
    onNone: (): InstallMethod => ({ kind: 'unknown' }),
    onSome: (c) => c.install,
  });
  const invocation = invocationFor(install, name, channel, path);
  const windows = yield* noProofs();
  return {
    /** The command for `jobId`. */
    command: (jobId: string) => serveAgainCommand(invocation, jobId, windows),
    /** The line for `jobId`. */
    line: (jobId: string) => serveAgainLine(serveAgainCommand(invocation, jobId, windows)),
    /**
     * The MCP server's instructions' sentence, or undefined when reports are not served
     * (`SCREW_BUGS_SERVE=0`).
     */
    instruction: Effect.map(serveEnabled, (enabled) =>
      enabled
        ? 'Report, walkthrough and live page links are served by screw-bugs over http; if one ' +
          `does not open, run \`${commandFor(invocation, '<job-id>', windows)}\` in the ` +
          'project folder to serve it again, rather than starting a file server of your own.'
        : undefined,
    ),
  };
});
