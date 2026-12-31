import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient';
import { Console, Duration, Effect, type FileSystem, Layer, Option, Path, Schema } from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import { CliError, Command } from 'effect/cli';
import { BrowserPlaywright } from '../browser-playwright/index.js';
import { AppVersion, Engine, Notifier } from '../core/index.js';
import type { JobId } from '../schema/index.js';
import { AccountBookLocal, StorageLocal } from '../store-local/index.js';
import { activate, root } from './commands.js';
import { ExitCode } from './exit-codes.js';
import { userHome } from './link-registry.js';
import { linkServiceLayer } from './link-service.js';
import { LoginService } from './login-service.js';
import { ProcessIdLive } from './process-id.js';
import { Operations } from './operations.js';
import { PackageInfo } from './package-info.js';
import { RunningBuild, short } from './build-info.js';
import { ReportLinks, ReportServerLauncher, SERVE_REPORTS_COMMAND } from './report-links.js';
import { ReportRendererLocal } from './report-feedback.js';
import { ReportServer } from './report-server.js';
import { PlaywrightDownloads, Setup } from './setup.js';
import { ShareSource } from './share.js';
import { joinTicket, ProjectShares } from './share-ticket.js';
import { SignIns } from './sign-in.js';
import { TailnetLive } from './tailnet.js';
import { CLI_WAIT, UpdateCheck } from './update-check.js';
import { ActivationJson, UserInstall } from './user-install.js';

/** Progress goes nowhere yet; the terminal and MCP notifiers come with real runs. */
const NotifierSilent = Layer.succeed(Notifier, { notify: () => Effect.void });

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
 * V8's young generation for the detached report server, in MB per semi-space. Left to V8, it grows
 * to 64 MB each while the program loads and keeps them for good, empty: about 57 MB of resident
 * memory for a process that then mostly sleeps. At 1 it stays at 2 MB in all, at no measurable cost
 * in CPU for serving files.
 */
const SERVE_REPORTS_SEMI_SPACE_MB = 1;

/**
 * Starts the detached report server (see `ReportLinks` and `ReportServer`) as this same program: this Node
 * executable running `main.js` beside this file, with a small young generation
 * (`SERVE_REPORTS_SEMI_SPACE_MB`), as a systemd user unit where it can be (see
 * `ReportServerLauncher.layer`). Boundary: `process.execPath`, the running Node executable, has
 * no Effect service.
 */
const ReportServerLauncherLive = Layer.unwrap(
  Path.Path.use((path) => path.fromFileUrl(new URL('./main.js', import.meta.url))).pipe(
    Effect.map((main) =>
      ReportServerLauncher.layer(
        process.execPath,
        [`--max-semi-space-size=${SERVE_REPORTS_SEMI_SPACE_MB}`, main, SERVE_REPORTS_COMMAND],
        { systemdRun: 'systemd-run' },
      ),
    ),
  ),
);

/** The operating system's service manager for the user. Boundary: `process.platform`. */
const LoginServiceLive = LoginService.layer(process.platform);

/** The user's link service, as this process sees it. */
const LinkServiceLive = Layer.unwrap(
  Effect.map(userHome(process.platform), (home) => linkServiceLayer(home)),
).pipe(Layer.provide(LoginServiceLive));

/** `install`, `update` and `uninstall`. Boundary: `process.execPath`, as above. */
const UserInstallLive = Layer.unwrap(
  Effect.map(userHome(process.platform), (home) =>
    UserInstall.layer(home, { node: process.execPath }),
  ),
).pipe(Layer.provide(LoginServiceLive));

/**
 * The production wiring: the engine on top of the local adapters, the report server and `setup`,
 * for one project folder. It needs the platform (`FileSystem`, `Path`) from outside: `NodeServices` in production and tests.
 */
export const appLayer = (projectRoot: string) => {
  const engine = engineLayer(projectRoot);
  // What the report servers share runs with: the same engine as everything else.
  const share = ShareSource.layer.pipe(Layer.provide(engine));
  const operations = Operations.layer(projectRoot).pipe(
    // Sign-ins open on first need, with the engine's browser and account book.
    Layer.provide(SignIns.layer.pipe(Layer.provide(NodeHttpClient.layerNodeHttp))),
    Layer.provide(engine),
    // Starts nothing until the MCP server first gives a report URL; then the detached report
    // server, which outlives the MCP process, so the links it gave keep working.
    Layer.merge(
      ReportServer.layer(projectRoot).pipe(
        Layer.provide(share),
        Layer.provide(ReportServerLauncherLive),
      ),
    ),
    // For `report --serve` and `walkthrough --serve`.
    Layer.merge(share),
    // For `share`: a run of this project, or of another one, read by that project's engine.
    Layer.merge(projectSharesLayer(projectRoot)),
    // Built first, so `RunningBuild` records the build this process started with.
    Layer.provideMerge(UpdateCheckLive),
    Layer.provideMerge(PackageInfo.layer),
    // Starts nothing until a CLI command first gives a report URL.
    Layer.merge(ReportLinks.layer(projectRoot).pipe(Layer.provide(ReportServerLauncherLive))),
  );
  return Layer.merge(Setup.layer(projectRoot), UserInstallLive).pipe(
    Layer.provide(PlaywrightDownloads.layer),
    Layer.provideMerge(operations),
    // What gives links asks it first, and doctor how it does.
    Layer.provideMerge(LinkServiceLive),
    // Under everything, and given to the program too: every link and server of the process uses
    // the one lookup of Tailscale (`SCREW_BUGS_REPORT_HOST=tailnet`).
    Layer.provideMerge(TailnetLive),
  );
};

/**
 * The engine on top of the local adapters (which it gives too), for one project folder; it needs
 * `PackageInfo` (for the version) and the platform from outside.
 */
const engineLayer = (projectRoot: string) =>
  Engine.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        BrowserPlaywright,
        StorageLocal(projectRoot),
        AccountBookLocal(projectRoot),
        NotifierSilent,
        ReportRendererLocal,
        ProcessIdLive,
        AppVersionLive,
      ),
    ),
  );

/**
 * What runs of the project whose folder is `projectRoot` are shared with: its engine, which names
 * the version in `info` (read now when not given).
 */
const shareSourceLayer = (projectRoot: string, info?: PackageInfo['Service']) =>
  ShareSource.layer.pipe(
    Layer.provide(engineLayer(projectRoot)),
    Layer.provide(info ? Layer.succeed(PackageInfo, info) : PackageInfo.layer),
  );

/**
 * The report bundle of the run `jobId` of the project whose folder is `projectRoot`, read by that
 * project's engine, built for the read. For `share`, and for the detached report server's Share
 * button (`detachedShareLayer`), which loads this module only then and gives the package as it was
 * when the server started (`info`), so a bundle names the version of the code that serves it.
 *
 * `local`, as the engine must be this project's own: without it Effect gives the engine this
 * process already built (`appLayer`'s), since `Engine.layer` is one value whatever it is built on,
 * and that one looks for the run in the project the CLI runs in.
 */
export const projectBundle = (projectRoot: string, jobId: JobId, info?: PackageInfo['Service']) =>
  ShareSource.use((source) => source.bundle(jobId)).pipe(
    Effect.provide(shareSourceLayer(projectRoot, info), { local: true }),
  );

/**
 * `share`'s runs, for the CLI in `cliProject`: each read by the engine of its own project, built
 * for the read with this process's platform.
 */
const projectSharesLayer = (cliProject: string) =>
  Layer.effect(
    ProjectShares,
    Effect.gen(function* () {
      const platform = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
      >();
      return {
        projectRoot: cliProject,
        bundle: (projectRoot, jobId) =>
          projectBundle(projectRoot, jobId).pipe(Effect.provide(platform)),
      };
    }),
  );

/**
 * Before a command: the line about a newer version (when one is known and due), and, when a check
 * is due, a check of the registry in the background. Returns the wait for that check, which the
 * command does after its output (see `UpdateCheck.startCliCheck`). Both together hold the command
 * back at most `CLI_WAIT`. `mcp` runs its own (see `serveMcp`).
 */
const startUpdateCheck = (args: ReadonlyArray<string>): Effect.Effect<Effect.Effect<void>> =>
  Effect.serviceOption(UpdateCheck).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Effect.void),
        onSome: (check) =>
          args[0] === 'mcp'
            ? Effect.succeed(Effect.void)
            : Effect.gen(function* () {
                // One cap for all the check adds to a command, the line before it and the wait
                // after it: `CLI_WAIT` from here, whatever the filesystem or registry does.
                const now = Effect.clockWith((clock) => clock.currentTimeMillis);
                const deadline = (yield* now) + Duration.toMillis(CLI_WAIT);
                yield* check.cliNotice(args);
                const wait = yield* check.startCliCheck;
                return Effect.gen(function* () {
                  const left = Duration.millis(Math.max(0, deadline - (yield* now)));
                  yield* wait.pipe(Effect.timeoutOption(left));
                });
              }),
      }),
    ),
  );

/** Runs `ACTIVATE_COMMAND` with its arguments; resolves to the process exit code. */
export const runActivate = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(Schema.Tuple([ActivationJson]))(args).pipe(
      Effect.option,
    );
    if (Option.isNone(input)) return ExitCode.Usage;
    return yield* activate(input.value[0]).pipe(
      Effect.as<ExitCode>(ExitCode.Ok),
      Effect.catchTag('ExitWith', (exit) => Effect.succeed(exit.code)),
    );
  });

const VERSION_FLAGS: ReadonlySet<string> = new Set(['--version', '-v']);

/**
 * What `--version` shows after the name: the version, then the commit of the build when it is
 * known, after "beta" (`0.1.1-next.57.gfa82ee8 (beta, commit fa82ee8)`; `0.3.2 (beta)` without),
 * so the first word after the name stays the plain version. With `--json` (and nothing else), the same as one JSON object instead.
 */
const versionOutput = Effect.gen(function* () {
  const { name, version } = yield* PackageInfo;
  const running = yield* Effect.serviceOption(RunningBuild);
  const build = Option.getOrUndefined(running)?.build;
  const loaded = Option.match(running, { onNone: () => version, onSome: (r) => r.version });
  return {
    label: build?.commit ? `${loaded} (beta, commit ${short(build.commit)})` : `${loaded} (beta)`,
    json: {
      name,
      version: loaded,
      ...(build?.commit ? { commit: build.commit } : {}),
      ...(build ? { builtAt: build.builtAt } : {}),
    },
  };
});

/**
 * Runs the CLI and resolves to the process exit code. A due update check started with it gets
 * the rest of its time after the command has written everything; it never changes the code.
 */
export const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const waitForCheck = yield* startUpdateCheck(args);
    const version = yield* versionOutput;
    // Effect CLI's own `--version` prints text only; `--version --json` gets the JSON here.
    const versionJson =
      args.includes('--json') &&
      args.some((arg) => VERSION_FLAGS.has(arg)) &&
      args.every((arg) => arg === '--json' || VERSION_FLAGS.has(arg));
    const code = yield* (
      versionJson
        ? Console.log(JSON.stringify(version.json, null, 2))
        : Command.runWith(root, { version: version.label })(joinTicket(args))
    ).pipe(
      Effect.as<ExitCode>(ExitCode.Ok),
      Effect.catchTag('ExitWith', (exit) => Effect.succeed(exit.code)),
      // Effect CLI has already printed the problem and the relevant help.
      Effect.catchIf(CliError.isCliError, () => Effect.succeed(ExitCode.Usage)),
    );
    yield* waitForCheck;
    return code;
  });
