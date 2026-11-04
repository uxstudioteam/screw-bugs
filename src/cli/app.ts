import { NodeHttpClient } from '@effect/platform-node';
import { Effect, Layer, Option } from 'effect';
import { CliError, Command } from 'effect/cli';
import { BrowserPlaywright } from '../browser-playwright/index.js';
import { AppVersion, Engine, Notifier, ProcessId } from '../core/index.js';
import { ReportRendererHtml } from '../report/index.js';
import { AccountBookLocal, StorageLocal } from '../store-local/index.js';
import { root } from './commands.js';
import { ExitCode } from './exit-codes.js';
import { Operations } from './operations.js';
import { PackageInfo } from './package-info.js';
import { RunningBuild } from './build-info.js';
import { ReportServer } from './report-server.js';
import { UpdateCheck } from './update-check.js';

/** Progress goes nowhere yet; the terminal and MCP notifiers come with real runs. */
const NotifierSilent = Layer.succeed(Notifier, { notify: () => Effect.void });

/** Boundary: the ID of this operating-system process, read here and nowhere else. */
const ProcessIdLive = Layer.sync(ProcessId, () => process.pid);

/** The version recorded in each ledger: ours, from package.json. */
const AppVersionLive = Layer.effect(
  AppVersion,
  PackageInfo.use(({ version }) => Effect.succeed(version)),
);

/**
 * The daily check for a newer screw-bugs. Boundary: the operating system's name, which decides
 * where the user's cache folder is; there is no Effect service for it.
 */
const UpdateCheckLive = UpdateCheck.layer(process.platform).pipe(
  Layer.provide(NodeHttpClient.layerNodeHttp),
  Layer.provideMerge(RunningBuild.layer),
);

/**
 * The production wiring: the engine on top of the local adapters, and the report server, for one
 * project folder. It
 * needs the platform (`FileSystem`, `Path`) from outside: `NodeServices` in production and tests.
 */
export const appLayer = (projectRoot: string) =>
  Operations.layer(projectRoot).pipe(
    Layer.provide(Engine.layer),
    Layer.provide(
      Layer.mergeAll(
        BrowserPlaywright,
        StorageLocal(projectRoot),
        AccountBookLocal(projectRoot),
        NotifierSilent,
        ReportRendererHtml,
        ProcessIdLive,
        AppVersionLive,
      ),
    ),
    // Built first, so `RunningBuild` records the build this process started with.
    Layer.provideMerge(UpdateCheckLive),
    Layer.provideMerge(PackageInfo.layer),
    // Starts nothing until the MCP server first gives a report URL.
    Layer.merge(ReportServer.layer(projectRoot)),
  );

/**
 * Before a command: the line about a newer version (when one is known and due), and a check of
 * the registry in the background, which ends with the command; `mcp` runs its own (see
 * `serveMcp`).
 */
const updateCheckFor = (args: ReadonlyArray<string>) =>
  Effect.serviceOption(UpdateCheck).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (check) =>
          args[0] === 'mcp'
            ? Effect.void
            : check
                .cliNotice(args)
                .pipe(Effect.andThen(Effect.forkChild(check.checkIfDue('start'))), Effect.asVoid),
      }),
    ),
  );

/** Runs the CLI and resolves to the process exit code. */
export const runCli = (args: ReadonlyArray<string>) =>
  updateCheckFor(args).pipe(
    Effect.andThen(PackageInfo.use(({ version }) => Command.runWith(root, { version })(args))),
    Effect.as<ExitCode>(ExitCode.Ok),
    Effect.catchTag('ExitWith', (exit) => Effect.succeed(exit.code)),
    // Effect CLI has already printed the problem and the relevant help.
    Effect.catchIf(CliError.isCliError, () => Effect.succeed(ExitCode.Usage)),
  );
