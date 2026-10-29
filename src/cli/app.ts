import { Effect, Layer } from 'effect';
import { CliError, Command } from 'effect/cli';
import { BrowserPlaywright } from '../browser-playwright/index.js';
import { Engine, Notifier, ProcessId } from '../core/index.js';
import { ReportRendererHtml } from '../report/index.js';
import { AccountBookLocal, StorageLocal } from '../store-local/index.js';
import { root } from './commands.js';
import { ExitCode } from './exit-codes.js';
import { Operations } from './operations.js';
import { PackageInfo } from './package-info.js';

/** Progress goes nowhere yet; the terminal and MCP notifiers come with real runs. */
const NotifierSilent = Layer.succeed(Notifier, { notify: () => Effect.void });

/** Boundary: the ID of this operating-system process, read here and nowhere else. */
const ProcessIdLive = Layer.sync(ProcessId, () => process.pid);

/**
 * The production wiring: the engine on top of the local adapters, for one project folder. It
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
      ),
    ),
    Layer.provideMerge(PackageInfo.layer),
  );

/** Runs the CLI and resolves to the process exit code. */
export const runCli = (args: ReadonlyArray<string>) =>
  PackageInfo.use(({ version }) => Command.runWith(root, { version })(args)).pipe(
    Effect.as<ExitCode>(ExitCode.Ok),
    Effect.catchTag('ExitWith', (exit) => Effect.succeed(exit.code)),
    // Effect CLI has already printed the problem and the relevant help.
    Effect.catchIf(CliError.isCliError, () => Effect.succeed(ExitCode.Usage)),
  );
