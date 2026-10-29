import { Effect, Layer } from 'effect';
import { CliError, Command } from 'effect/cli';
import { BrowserPlaywright } from '../browser-playwright/index.js';
import { Engine, Notifier, ProcessId } from '../core/index.js';
import { ReportRendererHtml } from '../report/index.js';
import { AccountBookLocal, StorageLocal } from '../store-local/index.js';
import { root } from './commands.js';
import { ExitCode } from './exit-codes.js';
import { Operations } from './operations.js';
import { packageInfo } from './package-info.js';

/** Progress goes nowhere yet; the terminal and MCP notifiers come with real runs. */
const NotifierSilent = Layer.succeed(Notifier, { notify: () => Effect.void });

/** The production wiring: the engine on top of the local adapters, for one project folder. */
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
        Layer.succeed(ProcessId, process.pid),
      ),
    ),
  );

/** Runs the CLI and resolves to the process exit code. */
export const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(root, { version: packageInfo.version })(args).pipe(
    Effect.as<ExitCode>(ExitCode.Ok),
    Effect.catchTag('ExitWith', (exit) => Effect.succeed(exit.code)),
    // Effect CLI has already printed the problem and the relevant help.
    Effect.catchIf(CliError.isCliError, () => Effect.succeed(ExitCode.Usage)),
  );
