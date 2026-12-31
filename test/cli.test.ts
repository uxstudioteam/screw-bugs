import { EventEmitter } from 'node:events';
import { NodeHttpClient, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import {
  ConfigProvider,
  Console,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Runtime,
  Schedule,
  Schema,
  Stdio,
  Stream,
} from 'effect';
import { HttpClient } from 'effect/http';
import { TestClock } from 'effect/testing';
import { runCli } from '../src/cli/app.js';
import { activate } from '../src/cli/commands.js';
import { ExitCode } from '../src/cli/exit-codes.js';
import { ReportLinks, ReportServerLauncher } from '../src/cli/report-links.js';
import { folderOf, stablePortOf, startReportServer } from '../src/cli/report-server.js';
import { Operations } from '../src/cli/operations.js';
import { PlaywrightDownloads, Setup } from '../src/cli/setup.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { RunningBuild } from '../src/cli/build-info.js';
import { UpdateCheck } from '../src/cli/update-check.js';
import { type InstallResult, UserInstall } from '../src/cli/user-install.js';
import { ProjectShares } from '../src/cli/share-ticket.js';
import {
  fakeCloud,
  job as shareJob,
  ledger as shareLedger,
  PNG,
  TICKET,
  tick,
  VIDEO,
} from './share-fixture.js';
import { type ProcessHost, runMain } from '../src/cli/signals.js';
import {
  AppVersion,
  type Browser,
  Engine,
  HEARTBEAT_STALE_MS,
  PROCESS_GONE,
  REPORT_STALE_MS,
  ReportRenderer,
  Storage,
} from '../src/core/index.js';
import { ReportRendererHtml, renderPrSummary } from '../src/report/index.js';
import { AccountBookLocal } from '../src/store-local/index.js';
import {
  BrowserFound,
  BrowserWithoutVideo,
  browserHangingAfterFirstPage,
  browserWith,
  NotifierSilent,
  storageAt,
  tempRoot,
} from './fakes.js';
import { CaseLedger, type JobId, JobRecord } from '../src/schema/index.js';

const testApp = (
  root: string,
  browser: Layer.Layer<Browser>,
  options: {
    readonly storage?: Layer.Layer<Storage>;
    readonly renderer?: Layer.Layer<ReportRenderer>;
    readonly updateCheck?: UpdateCheck['Service'];
    readonly links?: Layer.Layer<ReportLinks, never, FileSystem.FileSystem | Path.Path>;
    /** What `setup` downloads with; by default nothing is downloaded and every download fails. */
    readonly downloads?: PlaywrightDownloads['Service'];
    /** `install`, `update` and `uninstall`; by default there is nothing they do. */
    readonly user?: Partial<UserInstall['Service']>;
  } = {},
) =>
  Layer.merge(
    Setup.layer(root),
    Layer.succeed(UserInstall, {
      undecided: Effect.succeed(false),
      install: () => Effect.die('not expected'),
      activate: () => Effect.die('not expected'),
      uninstall: Effect.die('not expected'),
      ...options.user,
    }),
  ).pipe(
    Layer.provide(
      Layer.succeed(
        PlaywrightDownloads,
        options.downloads ?? { download: () => Effect.succeed(false) },
      ),
    ),
    Layer.provideMerge(
      Operations.layer(root).pipe(
        options.links ? Layer.merge(options.links) : (self) => self,
        // `share`'s runs: those of this project, read by its engine.
        Layer.merge(
          Layer.effect(
            ProjectShares,
            Engine.use((engine) =>
              Effect.succeed({ projectRoot: root, bundle: (_project, id) => engine.bundle(id) }),
            ),
          ),
        ),
        options.updateCheck
          ? Layer.provideMerge(Layer.succeed(UpdateCheck, options.updateCheck))
          : (self) => self,
        Layer.provide(Engine.layer),
        Layer.provide(
          Layer.mergeAll(
            browser,
            options.storage ?? storageAt(root),
            AccountBookLocal(root),
            NotifierSilent,
            options.renderer ?? ReportRendererHtml,
            // The version runs record, which a share needs to name its renderer on Cloud.
            Layer.succeed(AppVersion, '0.1.0'),
          ),
        ),
        Layer.provideMerge(PackageInfo.layer),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const exitCodeIn = (
  root: string,
  args: ReadonlyArray<string>,
  options: {
    readonly env?: Record<string, string>;
    readonly browser?: Layer.Layer<Browser>;
    /** What the command reads from standard input. */
    readonly stdin?: string;
    readonly links?: Layer.Layer<ReportLinks, never, FileSystem.FileSystem | Path.Path>;
    /**
     * Whether a `run` gets a trigger from flags when it gives none (every new job needs one);
     * false to leave it to the spec file, or to test a job without one.
     */
    readonly trigger?: boolean;
  } = {},
) =>
  runCli(
    args[0] === 'run' &&
      options.trigger !== false &&
      !args.some((a) => a === '--trigger' || a === '--prompt')
      ? [...args, '--trigger', 'local-agent', '--prompt', 'Check the app.']
      : args,
  ).pipe(
    options.stdin === undefined
      ? (effect) => effect
      : Effect.provide(
          Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(options.stdin)) }),
        ),
    Effect.provide(
      testApp(root, options.browser ?? BrowserFound, options.links ? { links: options.links } : {}),
    ),
    // Exactly these environment variables, whatever the environment of the test process.
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env: options.env ?? {} }),
    ),
  );

const exitCodeOf = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  tempRoot.pipe(Effect.flatMap((root) => exitCodeIn(root, args, { env })));

const readText = (file: string) => FileSystem.FileSystem.use((fs) => fs.readFileString(file));
const exists = (file: string) => FileSystem.FileSystem.use((fs) => fs.exists(file));
const writeText = (file: string, text: string) =>
  FileSystem.FileSystem.use((fs) => fs.writeFileString(file, text));
const readJson = (file: string) =>
  readText(file).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))),
  );

/** Waits (in real time) until `done` holds, for at most 2 s. */
const waitUntil = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 200 && !done(); i++) {
      yield* TestClock.withLive(Effect.sleep(Duration.millis(10)));
    }
    expect(done()).toBe(true);
  });

/** Captures what a command prints with `Console.log`; the last line is what it printed last. */
const capturing = () => {
  const printed: Array<string> = [];
  /** What went to stderr. */
  const errors: Array<string> = [];
  const capture = {
    ...console,
    log: (...args: Array<unknown>) => printed.push(args.join(' ')),
    error: (...args: Array<unknown>) => errors.push(args.join(' ')),
  };
  return {
    printed,
    errors,
    run: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(Console.Console, capture)),
  };
};

layer(NodeServices.layer)('cli', (it) => {
  it.effect('install, update and uninstall say what they did, and end with its code', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const asked: Array<unknown> = [];
      const outcome = { code: ExitCode.Ok as ExitCode, upToDate: '' };
      const user: Partial<UserInstall['Service']> = {
        // Never asked here: there is no terminal in tests.
        undecided: Effect.succeed(true),
        install: (input) =>
          Effect.sync(() => {
            asked.push(input);
            return outcome.upToDate ? { upToDate: outcome.upToDate } : { code: outcome.code };
          }),
        uninstall: Effect.succeed({
          installed: true,
          version: '1.0.0',
          removed: ['/home/a/.local/bin/screw-bugs'],
          projects: ['/work/app'],
        }),
      };
      const { printed, run } = capturing();
      const cli = (...args: ReadonlyArray<string>) =>
        run(runCli(args)).pipe(
          Effect.provide(testApp(root, BrowserFound, { user })),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromEnv({ env: { CI: 'true' } }),
          ),
        );
      expect(yield* cli('install')).toBe(ExitCode.Ok);
      expect(yield* cli('install', '--keep-links', '--json')).toBe(ExitCode.Ok);
      expect(yield* cli('install', '--no-keep-links', '--no-downloads')).toBe(ExitCode.Ok);
      expect(asked).toEqual([
        { downloads: true, json: false },
        { links: true, downloads: true, json: true },
        { links: false, downloads: false, json: false },
      ]);
      // The new version printed what it did.
      expect(printed).toEqual([]);

      outcome.code = ExitCode.InstallFailed;
      expect(yield* cli('update')).toBe(ExitCode.InstallFailed);
      expect(asked.at(-1)).toEqual({ update: true, downloads: true, json: false });
      outcome.upToDate = '1.0.0';
      expect(yield* cli('update')).toBe(ExitCode.Ok);
      expect(printed.pop()).toBe('screw-bugs 1.0.0 is the newest version.');

      expect(yield* cli('uninstall')).toBe(ExitCode.Ok);
      const said = printed.pop();
      expect(said).toContain('/home/a/.local/bin/screw-bugs');
      expect(said).toContain('/work/app');
      yield* cli('uninstall', '--json');
      expect(JSON.parse(printed.pop() ?? '')).toMatchObject({ ok: true, projects: ['/work/app'] });
    }),
  );

  it.effect('an installed version says how links are kept and what is left to do', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const result: InstallResult = {
        version: '1.1.0',
        previous: '1.0.0',
        folder: '/home/a/share/versions/1.1.0',
        launcher: { path: '/home/a/.local/bin/screw-bugs', change: 'linked', onPath: false },
        links: { state: 'undecided' },
        downloads: [{ what: 'ffmpeg', ok: false }],
        doctor: { ok: true, checks: [] },
      };
      const said = (over: Partial<InstallResult>) =>
        Effect.gen(function* () {
          const { printed, run } = capturing();
          const code = yield* run(
            activate({ home: '/home/a/share', downloads: true, json: false }),
          ).pipe(
            Effect.as(ExitCode.Ok as ExitCode),
            Effect.catchTag('ExitWith', (exit) => Effect.succeed(exit.code)),
            Effect.provide(
              testApp(root, BrowserFound, {
                user: { activate: () => Effect.succeed({ ...result, ...over }) },
              }),
            ),
          );
          return { code, text: printed.join('\n') };
        });
      const first = yield* said({});
      expect(first.code).toBe(ExitCode.Ok);
      expect(first.text).toContain('screw-bugs 1.1.0 is installed (it was 1.0.0)');
      expect(first.text).toContain('export PATH=/home/a/.local/bin:"$PATH"');
      expect(first.text).toContain('ask the user, then run `screw-bugs install --keep-links`');
      expect(first.text).toContain('anyone allowed on your tailnet');
      expect(first.text).toContain("Could not download Playwright's ffmpeg");
      const on = yield* said({
        links: { state: 'on', lingerCommand: 'loginctl enable-linger' },
        launcher: { ...result.launcher, shadowedBy: '/usr/bin/screw-bugs' },
        doctor: { ok: false, checks: [] },
      });
      expect(on.code).toBe(ExitCode.NotReady);
      expect(on.text).toContain('kept open by a background service');
      expect(on.text).toContain('`loginctl enable-linger`');
      expect(on.text).toContain('runs another copy, /usr/bin/screw-bugs');
    }),
  );

  it.effect('doctor shows a newer version as a warning; commands check in the background', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const calls: Array<string> = [];
      const update: UpdateCheck['Service'] = {
        enabled: true,
        active: true,
        install: { kind: 'unknown' },
        read: Effect.succeed({}),
        checkIfDue: (rule) => Effect.sync(() => calls.push(`check ${rule}`)).pipe(Effect.as({})),
        serverLoop: Effect.never,
        // A due check whose registry has not answered: the wait runs out after 3 s.
        startCliCheck: Effect.sync(() => calls.push('check started')).pipe(
          Effect.as(
            Effect.sleep(Duration.seconds(3)).pipe(
              Effect.andThen(Effect.sync(() => calls.push('waited'))),
            ),
          ),
        ),
        notice: Effect.succeed(undefined),
        doctorCheck: Effect.succeed({
          id: 'update',
          ok: false,
          severity: 'warning',
          detail: 'screw-bugs 0.4.0 is available (you have 0.3.2).',
          fix: {
            action: 'Update with the command (ask the user first), then restart the MCP server.',
            command: 'npm i -g screw-bugs@latest',
            why: 'Ask the user first.',
          },
        }),
        cliNotice: (args) => Effect.sync(() => calls.push(`notice ${args.join(' ')}`)),
      };
      const { printed, run } = capturing();
      const cli = (args: ReadonlyArray<string>) =>
        run(
          runCli(args).pipe(
            Effect.provide(testApp(root, BrowserFound, { updateCheck: update })),
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromEnv({ env: {} }),
            ),
          ),
        );
      const doctor = yield* Effect.forkChild(cli(['doctor', '--json']));
      // The whole output is written before the wait, which then holds the exit back.
      yield* waitUntil(() => calls.includes('check started') && printed.length > 0);
      const report = JSON.parse(printed.join('\n'));
      expect(report.checks.at(-1)).toMatchObject({ id: 'update', severity: 'warning' });
      expect(calls).toEqual(['notice doctor --json', 'check started']);
      yield* TestClock.withLive(Effect.sleep(Duration.millis(30)));
      expect(doctor.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(Duration.seconds(3));
      // Only a warning: doctor still passes, with the same code after the wait.
      expect(yield* Fiber.join(doctor)).toBe(ExitCode.Ok);
      expect(calls.at(-1)).toBe('waited');

      // A command that fails keeps its exit code too.
      calls.length = 0;
      const stub = yield* Effect.forkChild(
        cli(['answer', '20261029-104857-3f9a01c2', 'q1', 'yes', '--json']),
      );
      yield* waitUntil(() => calls.includes('check started'));
      yield* TestClock.withLive(Effect.sleep(Duration.millis(30)));
      yield* TestClock.adjust(Duration.seconds(3));
      expect(yield* Fiber.join(stub)).toBe(ExitCode.NotImplemented);
      expect(calls.at(-1)).toBe('waited');
    }),
  );

  it.effect('the line before a command and the wait after it hold it back 3 s at most', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      // A filesystem that stalls: the line takes 2 s, and the check never ends.
      const update: UpdateCheck['Service'] = {
        enabled: true,
        active: true,
        install: { kind: 'unknown' },
        read: Effect.succeed({}),
        checkIfDue: () => Effect.never,
        serverLoop: Effect.never,
        startCliCheck: Effect.succeed(Effect.never),
        notice: Effect.succeed(undefined),
        doctorCheck: Effect.succeed({ id: 'update', ok: true, detail: 'screw-bugs 0.3.2' }),
        cliNotice: () => Effect.sleep(Duration.seconds(2)),
      };
      const { run } = capturing();
      const stub = yield* Effect.forkChild(
        run(
          runCli(['answer', '20261029-104857-3f9a01c2', 'q1', 'yes', '--json']).pipe(
            Effect.provide(testApp(root, BrowserFound, { updateCheck: update })),
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromEnv({ env: {} }),
            ),
          ),
        ),
      );
      yield* TestClock.withLive(Effect.sleep(Duration.millis(30)));
      yield* TestClock.adjust(Duration.seconds(2));
      yield* TestClock.withLive(Effect.sleep(Duration.millis(30)));
      expect(stub.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(Duration.seconds(1));
      expect(yield* Fiber.join(stub)).toBe(ExitCode.NotImplemented);
    }),
  );

  it.effect('doctor exits 0 when ready', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['doctor', '--json'])).toBe(ExitCode.Ok);
    }),
  );

  it.effect('--version shows the version, then the commit of the build; --json as JSON', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { version } = yield* PackageInfo.use((info) => Effect.succeed(info)).pipe(
        Effect.provide(PackageInfo.layer),
      );
      const commit = '0123456789012345678901234567890123456789';
      const builtAt = '2026-11-08T14:02:00.000Z';
      const versionOf = (args: ReadonlyArray<string>, stamped: boolean) => {
        const { printed, run } = capturing();
        return run(
          runCli(args).pipe(
            Effect.provide(testApp(root, BrowserFound)),
            stamped
              ? Effect.provideService(RunningBuild, {
                  version,
                  build: { id: 'b', builtAt, commit },
                })
              : (effect) => effect,
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromEnv({ env: {} }),
            ),
          ),
        ).pipe(Effect.map((code) => ({ code, out: printed.join('\n') })));
      };
      expect(yield* versionOf(['--version'], true)).toEqual({
        code: ExitCode.Ok,
        out: `screw-bugs v${version} (beta, commit 0123456)`,
      });
      expect((yield* versionOf(['--version'], false)).out).toBe(`screw-bugs v${version} (beta)`);
      const json = yield* versionOf(['--version', '--json'], true);
      expect(json.code).toBe(ExitCode.Ok);
      expect(JSON.parse(json.out)).toEqual({ name: 'screw-bugs', version, commit, builtAt });
      expect(JSON.parse((yield* versionOf(['--json', '-v'], false)).out)).toEqual({
        name: 'screw-bugs',
        version,
      });
    }),
  );

  it.effect('schema prints the JSON Schema of the files a caller writes', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      for (const [file, field] of [
        ['job', 'cases'],
        ['findings', 'headline'],
      ] as const) {
        const { printed, run } = capturing();
        expect(yield* run(exitCodeIn(root, ['schema', file]))).toBe(ExitCode.Ok);
        // One line, so an agent reads it in one go.
        expect(printed).toHaveLength(1);
        const schema = JSON.parse(printed[0] ?? '');
        expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
        expect(schema.properties).toHaveProperty(field);
      }
      // run fills in version, and the URL may come from --url or screw-bugs.json, so a spec
      // file needs neither.
      const { printed, run } = capturing();
      yield* run(exitCodeIn(root, ['schema', 'job']));
      const job = JSON.parse(printed[0] ?? '');
      expect(job.required ?? []).not.toContain('version');
      expect(job.required ?? []).not.toContain('url');
      expect(Object.keys(job.properties)).toEqual(
        expect.arrayContaining(['version', 'url', 'cases', 'account']),
      );
      // The rules the decoder checks reach the schema too: Effect leaves isPattern and custom
      // filters out unless they say how, and gives plain numbers as strings such as "NaN".
      const text = printed[0] ?? '';
      expect(text).not.toContain('Infinity');
      const caseSchema = job.properties.cases.items;
      expect(caseSchema.properties.id.pattern).toBe('^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$');
      const click = caseSchema.properties.steps.items.anyOf.find(
        (step: { properties: { action: { enum: Array<string> } } }) =>
          step.properties.action.enum[0] === 'click',
      );
      expect(JSON.stringify(click.properties.target)).toContain(
        '"oneOf":[{"required":["role"]},{"required":["text"]},{"required":["label"]},{"required":["alt"]},{"required":["css"]}]',
      );
      expect(click.properties.timeoutMs).toMatchObject({
        type: 'integer',
        minimum: 100,
        maximum: 180_000,
      });
      expect(job.description).toContain('case IDs are unique');
      expect(job.description).toContain('UTF-16');
      expect(yield* exitCodeIn(root, ['schema', 'nope'])).toBe(ExitCode.Usage);
    }),
  );

  it.effect('stubs exit with the not-implemented code', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['answer', '20261029-104857-3f9a01c2', 'q1', 'yes', '--json'])).toBe(
        ExitCode.NotImplemented,
      );
    }),
  );

  it.effect('share uploads an ended run with a ticket and prints its link', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const dir = path.join(root, '.screw-bugs', 'runs', shareJob.jobId);
      yield* fs.makeDirectory(path.join(dir, 'evidence', '01'), { recursive: true });
      yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
      yield* writeText(path.join(dir, 'job.json'), JSON.stringify(shareJob));
      yield* writeText(path.join(dir, 'ledger.json'), JSON.stringify(shareLedger));
      yield* fs.writeFile(path.join(dir, 'evidence', '01', '01-step4-failed.png'), PNG);
      yield* fs.writeFile(path.join(dir, 'video', 'session-1.webm'), VIDEO);
      const share = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
        Effect.gen(function* () {
          const { printed, errors, run } = capturing();
          const code = yield* run(exitCodeIn(root, ['share', ...args], { env }));
          return { code, printed: printed.join('\n'), errors: errors.join('\n') };
        });

      const cloud = yield* fakeCloud();
      const shared = yield* share([dir, '--ticket', TICKET, '--api', cloud.origin, '--json']);
      expect(shared.code).toBe(ExitCode.Ok);
      expect(JSON.parse(shared.printed)).toEqual({
        ok: true,
        jobId: shareJob.jobId,
        url: 'https://reports.screwbugs.dev/abc/',
        resultUrl: `${cloud.origin}/shares/abc`,
        slug: 'abc',
        expiresAt: '2026-11-18T00:00:00.000Z',
      });
      expect(cloud.received.at(-1)?.path).toBe('/api/shares/abc/complete');
      // The bundle went up scrubbed, with its version for Cloud's renderer.
      const body = cloud.received[0]!.body as { generator: unknown; bundle: unknown };
      expect(body.generator).toEqual({ name: 'screw-bugs', version: expect.any(String) });
      expect(JSON.stringify(body.bundle)).not.toContain('hunter2');

      // By job ID, from the project; SCREW_BUGS_CLOUD_URL is the default Cloud.
      const again = yield* fakeCloud();
      const text = yield* share([shareJob.jobId, '--ticket', TICKET], {
        SCREW_BUGS_CLOUD_URL: again.origin,
      });
      expect(text.code).toBe(ExitCode.Ok);
      expect(text.printed).toBe(
        `Shared run ${shareJob.jobId} on Screw Bugs Cloud: anyone with the link can open it until 2026-11-18 00:00 UTC.\nhttps://reports.screwbugs.dev/abc/`,
      );

      // A ticket starting with `-` (base64url), given as a separate word as Cloud's command does.
      const dashed = yield* fakeCloud();
      const dash = `-v${TICKET.slice(2)}`;
      const withDash = yield* share([dir, '--ticket', dash, '--api', dashed.origin, '--json']);
      expect(withDash.code).toBe(ExitCode.Ok);
      expect(dashed.received[0]?.auth).toBe(`Bearer ${dash}`);

      // A ticket Cloud does not take: one sentence, exit ShareFailed.
      const expired = yield* fakeCloud('unknown-ticket');
      const refused = yield* share([dir, '--ticket', TICKET, '--api', expired.origin, '--json']);
      expect(refused.code).toBe(ExitCode.ShareFailed);
      expect(JSON.parse(refused.printed)).toMatchObject({
        ok: false,
        error: { reason: 'ticket_rejected', exitCode: ExitCode.ShareFailed, status: 401 },
      });
      const limit = yield* fakeCloud('refuse');
      const atLimit = yield* share([dir, '--ticket', TICKET, '--api', limit.origin]);
      expect(atLimit.code).toBe(ExitCode.ShareFailed);
      expect(atLimit.errors).toBe('screw-bugs: You can share 10 reports a day.');

      // Bad flags and runs send nothing.
      const unused = yield* fakeCloud();
      for (const [args, reason] of [
        [[dir, '--ticket', 'short', '--api', unused.origin], 'usage'],
        [[dir, '--ticket', TICKET, '--api', 'http://example.com'], 'usage'],
        [[dir, '--ticket', TICKET, '--api', 'not a url'], 'usage'],
        [[path.join(root, 'nope'), '--ticket', TICKET, '--api', unused.origin], 'run_not_found'],
        [[root, '--ticket', TICKET, '--api', unused.origin], 'not_a_run_folder'],
      ] as const) {
        const result = yield* share([...args, '--json']);
        expect(result.code).toBe(ExitCode.Usage);
        expect(JSON.parse(result.printed).error.reason).toBe(reason);
      }
      // Without a ticket it needs a person, so never in CI.
      const inCi = yield* share([dir, '--api', unused.origin, '--json'], { CI: 'true' });
      expect(inCi.code).toBe(ExitCode.Usage);
      expect(JSON.parse(inCi.printed).error.reason).toBe('share_in_ci');
      expect(unused.received).toEqual([]);
      expect(unused.pairing.challenge).toBe('');

      // Without a ticket: the pairing code and Cloud's confirm link (on stderr with --json, so
      // stdout stays JSON), then the share once the person confirmed there.
      const paired = yield* fakeCloud();
      const waiting = yield* share([dir, '--api', paired.origin, '--json']).pipe(Effect.forkChild);
      while (paired.pairing.claims.length === 0) yield* tick;
      expect(paired.received).toEqual([]);
      paired.pairing.approved = true;
      while (paired.received.length === 0) yield* tick;
      const confirmed = yield* Fiber.join(waiting);
      expect(confirmed.code).toBe(ExitCode.Ok);
      expect(JSON.parse(confirmed.printed)).toMatchObject({
        ok: true,
        url: 'https://reports.screwbugs.dev/abc/',
      });
      expect(confirmed.errors).toBe(
        [
          `To share run ${shareJob.jobId} on Screw Bugs Cloud, open this link, check that it shows the code K7QM-4MDX and confirm there. Waiting for that (Ctrl+C stops).`,
          `${paired.origin}/share/new?request=${'R'.repeat(43)}`,
          'Confirmed on Screw Bugs Cloud; uploading the run.',
        ].join('\n'),
      );
      expect(paired.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);
    }),
  );

  it.effect(
    'accounts lists none, refuses to sign in in CI, and says when there is none to remove',
    () =>
      Effect.gen(function* () {
        expect(yield* exitCodeOf(['accounts', '--json'])).toBe(ExitCode.Ok);
        expect(
          yield* exitCodeOf(
            ['accounts', 'sign-in', 'trial-user', '--url', 'http://localhost:3000'],
            {
              CI: 'true',
            },
          ),
        ).toBe(ExitCode.Usage);
        expect(yield* exitCodeOf(['accounts', 'remove', 'trial-user'])).toBe(ExitCode.Usage);
        expect(yield* exitCodeOf(['accounts', 'remove', 'Not A Label'])).toBe(ExitCode.Usage);
      }),
  );

  it.effect('run in CI without screw-bugs.json is a config error', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['run', '--url', 'https://a.dev'], { CI: 'true' })).toBe(
        ExitCode.Config,
      );
    }),
  );

  it.effect('init writes a minimal screw-bugs.json and will not overwrite it', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      expect(yield* exitCodeIn(root, ['init', '--url', 'https://a.dev', '--json'])).toBe(
        ExitCode.Ok,
      );
      expect(yield* readJson(path.join(root, 'screw-bugs.json'))).toEqual({
        version: 1,
        baseUrl: 'https://a.dev',
      });
      expect(yield* exitCodeIn(root, ['init', '--json'])).toBe(ExitCode.Usage);
      expect(yield* exitCodeIn(root, ['init', '--force', '--json'])).toBe(ExitCode.Ok);
    }),
  );

  it.effect('setup registers the server with each agent, writes screw-bugs.json, and repeats', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const all = [
        '--agent',
        'claude',
        '--agent',
        'codex',
        '--agent',
        'cursor',
        '--agent',
        'vscode',
        '--agent',
        'opencode',
        '--agent',
        'antigravity',
      ];
      const { printed, run } = capturing();
      expect(
        yield* run(exitCodeIn(root, ['setup', ...all, '--url', 'https://a.dev', '--json'])),
      ).toBe(ExitCode.Ok);
      const args = ['-y', 'screw-bugs@latest', 'mcp'];
      expect(yield* readJson(path.join(root, '.mcp.json'))).toEqual({
        mcpServers: { 'screw-bugs': { command: 'npx', args } },
      });
      expect(yield* readJson(path.join(root, '.cursor', 'mcp.json'))).toEqual({
        mcpServers: { 'screw-bugs': { command: 'npx', args } },
      });
      expect(yield* readJson(path.join(root, '.vscode', 'mcp.json'))).toEqual({
        servers: { 'screw-bugs': { type: 'stdio', command: 'npx', args } },
      });
      expect(yield* readJson(path.join(root, 'opencode.json'))).toEqual({
        mcp: { 'screw-bugs': { type: 'local', command: ['npx', ...args] } },
      });
      // Antigravity's names the project to start in: its docs do not say which folder it uses.
      expect(yield* readJson(path.join(root, '.agents', 'mcp_config.json'))).toEqual({
        mcpServers: { 'screw-bugs': { command: 'npx', args, cwd: root } },
      });
      expect(yield* readText(path.join(root, '.codex', 'config.toml'))).toBe(
        '[mcp_servers.screw-bugs]\ncommand = "npx"\nargs = ["-y", "screw-bugs@latest", "mcp"]\n',
      );
      expect(yield* readJson(path.join(root, 'screw-bugs.json'))).toEqual({
        version: 1,
        baseUrl: 'https://a.dev',
      });
      const first = JSON.parse(printed.join('\n'));
      expect(first).toMatchObject({
        ok: true,
        launch: 'npx -y screw-bugs@latest mcp',
        detected: false,
        config: { change: 'written' },
        downloads: [],
      });
      expect(first.agents.map((a: { change: string }) => a.change)).toEqual([
        'added',
        'added',
        'added',
        'added',
        'added',
        'added',
      ]);

      printed.length = 0;
      expect(yield* run(exitCodeIn(root, ['setup', ...all, '--json']))).toBe(ExitCode.Ok);
      const second = JSON.parse(printed.join('\n'));
      expect(second.agents.map((a: { change: string }) => a.change)).toEqual([
        'unchanged',
        'unchanged',
        'unchanged',
        'unchanged',
        'unchanged',
        'unchanged',
      ]);
      expect(second.config.change).toBe('kept');
      // Written through a temporary file and a rename: none is left, and permissions are kept.
      const fs = yield* FileSystem.FileSystem;
      const mcp = path.join(root, '.mcp.json');
      yield* fs.chmod(mcp, 0o600);
      yield* writeText(mcp, '{"mcpServers": {"other": {"command": "x"}}}');
      expect(yield* exitCodeIn(root, ['setup', '--agent', 'claude', '--json'])).toBe(ExitCode.Ok);
      // Windows has no POSIX permissions to keep.
      if (path.sep === '/') {
        expect(((yield* fs.stat(mcp)).mode & 0o777).toString(8)).toBe('600');
      }
      expect((yield* fs.readDirectory(root)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
      expect(yield* readJson(mcp)).toEqual({
        mcpServers: { other: { command: 'x' }, 'screw-bugs': { command: 'npx', args } },
      });
    }),
  );

  it.effect('setup says how Antigravity loads its entry and that the entry names this folder', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { printed, run } = capturing();
      expect(yield* run(exitCodeIn(root, ['setup', '--agent', 'antigravity']))).toBe(ExitCode.Ok);
      const out = printed.join('\n');
      expect(out).toContain('✓ Antigravity');
      expect(out).toContain('Restart Antigravity in this project');
      expect(out).toContain('when you refresh its MCP servers (/mcp in agy)');
      expect(out).toContain('run setup again on another machine');
    }),
  );

  it.effect('setup leaves a config it cannot edit alone, says what to add and exits 8', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const file = path.join(root, '.vscode', 'mcp.json');
      yield* fs.makeDirectory(path.dirname(file));
      const text = '{\n  // mine\n  "servers": {}\n}\n';
      yield* writeText(file, text);
      const { printed, run } = capturing();
      expect(yield* run(exitCodeIn(root, ['setup', '--agent', 'vscode']))).toBe(
        ExitCode.SetupIncomplete,
      );
      expect(yield* readText(file)).toBe(text);
      const out = printed.join('\n');
      expect(out).toContain('✗ VS Code');
      expect(out).toContain(`Add this to ${path.join('.vscode', 'mcp.json')} yourself:`);
      expect(out).toContain('"screw-bugs": {"type":"stdio","command":"npx"');
    }),
  );

  it.effect('run waits for the result: 0 when every case passed, 1 otherwise', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const env = { CI: 'true' };
      yield* exitCodeIn(root, ['init', '--url', 'https://a.dev/', '--json']);
      // With baseUrl in screw-bugs.json, a bare `run` checks that the page loads.
      expect(yield* exitCodeIn(root, ['run', '--json'], { env })).toBe(ExitCode.Ok);

      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            {
              id: 'hello',
              title: 'Says hello',
              steps: [{ action: 'expectText', text: 'Hello' }],
            },
          ],
        }),
      );
      expect(yield* exitCodeIn(root, ['run', '--spec', spec, '--json'], { env })).toBe(
        ExitCode.TestsFailed,
      );
      expect(
        yield* exitCodeIn(root, ['run', '--spec', spec, '--json'], {
          env,
          browser: browserWith({ texts: ['Hello'] }),
        }),
      ).toBe(ExitCode.Ok);
      expect(yield* exitCodeIn(root, ['runs', '--json'])).toBe(ExitCode.Ok);
    }),
  );

  it.effect('run without a terminal needs screw-bugs.json even when CI is not set', () =>
    Effect.gen(function* () {
      // Tests have no TTY on stdin, so they are non-interactive without CI too.
      expect(yield* exitCodeOf(['run', '--url', 'https://a.dev', '--json'])).toBe(ExitCode.Config);
      expect(yield* exitCodeOf(['run', '--url', 'https://a.dev', '--json'], { CI: '0' })).toBe(
        ExitCode.Config,
      );
    }),
  );

  it.effect('records summary and trigger; the flags beat the spec file; status shows them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const env = { CI: 'true' };
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          trigger: { source: 'slack', prompt: 'From the file.' },
          summary: 'Summary from the file.',
        }),
      );
      const runsDir = path.join(root, '.screw-bugs', 'runs');
      const newRun = (seen: ReadonlyArray<string>) =>
        fs.readDirectory(runsDir).pipe(Effect.map((ids) => ids.find((id) => !seen.includes(id))!));
      const specOnDisk = (jobId: string) =>
        readText(path.join(runsDir, jobId, 'job.json')).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(JobRecord))),
          Effect.map((job) => job.spec),
        );
      const { printed, run } = capturing();
      const statusOf = (args: ReadonlyArray<string>) =>
        run(exitCodeIn(root, ['status', ...args])).pipe(Effect.map(() => printed.at(-1)!));

      expect(
        yield* exitCodeIn(root, ['run', '--spec', spec, '--json'], { env, trigger: false }),
      ).toBe(ExitCode.Ok);
      const fromFile = yield* newRun([]);
      expect(yield* specOnDisk(fromFile)).toMatchObject({
        trigger: { source: 'slack', prompt: 'From the file.' },
        summary: 'Summary from the file.',
      });

      // A flag replaces only its part of the file's trigger.
      const flags = [
        '--prompt',
        'From the flag.',
        '--trigger-url',
        'https://acme.slack.com/archives/C1/p1',
        '--summary',
        'Summary from the flag.',
      ];
      expect(yield* exitCodeIn(root, ['run', '--spec', spec, ...flags, '--json'], { env })).toBe(
        ExitCode.Ok,
      );
      const fromFlag = yield* newRun([fromFile]);
      expect(yield* specOnDisk(fromFlag)).toMatchObject({
        trigger: {
          source: 'slack',
          prompt: 'From the flag.',
          url: 'https://acme.slack.com/archives/C1/p1',
        },
        summary: 'Summary from the flag.',
      });

      const status = JSON.parse(yield* statusOf([fromFlag, '--json']));
      expect(status.trigger).toEqual({
        source: 'slack',
        prompt: 'From the flag.',
        url: 'https://acme.slack.com/archives/C1/p1',
      });
      expect(status.summary).toEqual({ text: 'Summary from the flag.', derived: false });
      expect(status.ledger.state).toBe('finished');
      const human = (yield* statusOf([fromFlag])).split('\n');
      expect(human.slice(0, 2)).toEqual([
        'Summary: Summary from the flag.',
        'Asked (Slack comment): From the flag.',
      ]);

      // Every new job says what started it: without a trigger nothing runs.
      const before = yield* fs.readDirectory(runsDir);
      expect(
        yield* exitCodeIn(root, ['run', '--url', 'https://a.dev/', '--json'], {
          env,
          trigger: false,
        }),
      ).toBe(ExitCode.Usage);
      expect(
        yield* exitCodeIn(
          root,
          ['run', '--url', 'https://a.dev/', '--trigger', 'github', '--json'],
          { env },
        ),
      ).toBe(ExitCode.Usage);
      expect(yield* fs.readDirectory(runsDir)).toEqual(before);

      // IDs have one-second resolution; move the clock on so this run gets a new one.
      yield* TestClock.adjust('1 second');
      expect(
        yield* exitCodeIn(
          root,
          [
            'run',
            '--url',
            'https://a.dev/',
            '--trigger',
            'local-agent',
            '--prompt',
            'Hi',
            '--json',
          ],
          { env },
        ),
      ).toBe(ExitCode.Ok);
      const bare = yield* newRun([fromFile, fromFlag]);
      const derived = JSON.parse(yield* statusOf([bare, '--json']));
      expect(derived.instructions).toBeUndefined();
      expect(derived.summary).toEqual({ text: 'Checks: page loads', derived: true });
      const bareHuman = (yield* statusOf([bare])).split('\n');
      expect(bareHuman[0]).toBe('Summary: Checks: page loads');
      expect(bareHuman[1]).toBe('Asked (Local agent): Hi');
    }),
  );

  it.effect('report writes report.html and prints its path, or a PR summary', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          summary: 'The home page says hello.',
          cases: [
            { id: 'loads', title: 'Home loads', steps: [{ action: 'goto', url: '/' }] },
            { id: 'hello', title: 'Says hello', steps: [{ action: 'expectText', text: 'Hi' }] },
          ],
        }),
      );
      const { printed, run } = capturing();
      const printedBy = (args: ReadonlyArray<string>) =>
        run(exitCodeIn(root, args, { env: { CI: 'true' } })).pipe(
          Effect.map((code) => ({ code, out: printed.at(-1)! })),
        );

      const ran = yield* printedBy(['run', '--spec', spec, '--json']);
      expect(ran.code).toBe(ExitCode.TestsFailed);
      const { jobId, reportPath } = JSON.parse(ran.out);
      const expected = path.join(root, '.screw-bugs', 'runs', jobId, 'report.html');
      expect(reportPath).toBe(expected);

      yield* fs.remove(expected);
      expect(yield* printedBy(['report', jobId])).toEqual({ code: ExitCode.Ok, out: expected });
      expect(yield* readText(expected)).toContain('The home page says hello.');
      const walkthroughFile = path.join(root, '.screw-bugs', 'runs', jobId, 'walkthrough.html');
      expect(JSON.parse((yield* printedBy(['report', jobId, '--json'])).out)).toEqual({
        ok: true,
        path: expected,
        walkthroughPath: walkthroughFile,
        cases: [
          { id: 'loads', status: 'passed', checkStatus: 'passed' },
          { id: 'hello', status: 'failed', checkStatus: 'failed' },
        ],
      });

      const markdown = yield* printedBy(['report', jobId, '--format', 'markdown']);
      expect(markdown.code).toBe(ExitCode.Ok);
      expect(markdown.out).toMatch(/^### ❌ screw-bugs: 1 of 2 cases passed\n/);
      expect(markdown.out).toContain(
        '| Says hello | ❌ Failed | Looking for "Hi" after opening https://a.dev/',
      );
      expect(markdown.out).toContain(`\`.screw-bugs/runs/${jobId}/report.html\``);

      expect(yield* exitCodeIn(root, ['report', '20990101-000000-0000', '--json'])).toBe(
        ExitCode.Usage,
      );
      expect(yield* exitCodeIn(root, ['report', jobId, '--format', 'pdf', '--json'])).toBe(
        ExitCode.Usage,
      );

      // --serve prints the URL first and serves until interrupted (Ctrl+C).
      const before = printed.length;
      const serving = yield* Effect.forkChild(
        run(exitCodeIn(root, ['report', jobId, '--serve', '--json'], { env: { CI: 'true' } })),
      );
      // Real I/O under the test clock: yield to the event loop until the URL is printed.
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => printed.length > before }));
      const served = JSON.parse(printed.at(-1)!);
      expect(Object.keys(served)[0]).toBe('url');
      expect(served.url).toMatch(
        new RegExp(`^http://127\\.0\\.0\\.1:\\d+/${jobId}/report\\.html$`),
      );
      const page = yield* HttpClient.get(served.url).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(NodeHttpClient.layerNodeHttp),
      );
      expect(page).toContain('The home page says hello.');
      expect(served.reused).toBe(false);
      expect(served.cases).toEqual([
        { id: 'loads', status: 'passed', checkStatus: 'passed' },
        { id: 'hello', status: 'failed', checkStatus: 'failed' },
      ]);
      // A second --serve for the project finds the first on the project's port, gives its URL and
      // ends, holding nothing. Only when the first got that port: something else on this machine
      // may hold it, and then each serves on a free port of its own (tested in report-server).
      const stable = stablePortOf((yield* folderOf(path.dirname(path.dirname(reportPath)))).rootId);
      if (new URL(served.url).port === String(stable)) {
        expect(
          yield* run(
            exitCodeIn(root, ['report', jobId, '--serve', '--json'], { env: { CI: 'true' } }),
          ),
        ).toBe(ExitCode.Ok);
        expect(JSON.parse(printed.at(-1)!)).toMatchObject({ url: served.url, reused: true });
      }
      // A port that is taken (by the server above) fails with a usage error, and serves nothing.
      const taken = new URL(served.url).port;
      expect(
        yield* run(exitCodeIn(root, ['report', jobId, '--serve', '--port', taken, '--json'])),
      ).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!).error.reason).toBe('serve_failed');
      yield* Fiber.interrupt(serving);
      expect(
        yield* exitCodeIn(root, ['report', jobId, '--serve', '--format', 'markdown', '--json']),
      ).toBe(ExitCode.Usage);
    }),
  );

  it.effect('walkthrough writes only walkthrough.html, prints its path, or serves it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            { id: 'hello', title: 'Says hello', steps: [{ action: 'expectText', text: 'Hi' }] },
          ],
        }),
      );
      const { printed, run } = capturing();
      const printedBy = (args: ReadonlyArray<string>) =>
        run(exitCodeIn(root, args, { env: { CI: 'true' } })).pipe(
          Effect.map((code) => ({ code, out: printed.at(-1)! })),
        );
      const ran = yield* printedBy(['run', '--spec', spec, '--json']);
      const { jobId, walkthroughPath } = JSON.parse(ran.out);
      const dir = path.join(root, '.screw-bugs', 'runs', jobId);
      const file = path.join(dir, 'walkthrough.html');
      // The run wrote it when it ended, and the report links it.
      expect(walkthroughPath).toBe(file);
      expect(yield* readText(path.join(dir, 'report.html'))).toContain('href="walkthrough.html"');
      const failed = yield* readText(file);
      expect(failed).toContain('Says hello');
      expect(failed).toContain('Looking for &quot;Hi&quot;');

      // It never writes the report: one that is gone stays gone.
      const report = path.join(dir, 'report.html');
      yield* fs.remove(file);
      yield* writeText(report, 'the report as it was');
      expect(yield* printedBy(['walkthrough', jobId])).toEqual({ code: ExitCode.Ok, out: file });
      expect(yield* readText(file)).toContain('Says hello');
      expect(yield* readText(report)).toBe('the report as it was');
      yield* fs.remove(report);
      expect(yield* printedBy(['walkthrough', jobId])).toEqual({ code: ExitCode.Ok, out: file });
      expect(yield* fs.exists(report)).toBe(false);
      yield* writeText(report, 'the report as it was');
      const untouched = Effect.gen(function* () {
        expect(yield* readText(report)).toBe('the report as it was');
        expect(yield* fs.exists(path.join(dir, 'report-interrupted.html'))).toBe(false);
      });
      expect(JSON.parse((yield* printedBy(['walkthrough', jobId, '--json'])).out)).toEqual({
        ok: true,
        path: file,
        reportPath: path.join(dir, 'report.html'),
      });
      yield* untouched;
      expect(yield* exitCodeIn(root, ['walkthrough', '20990101-000000-0000', '--json'])).toBe(
        ExitCode.Usage,
      );

      // --serve prints the walkthrough's URL on the project's report server, as report does.
      const before = printed.length;
      const serving = yield* Effect.forkChild(
        run(exitCodeIn(root, ['walkthrough', jobId, '--serve', '--json'], { env: { CI: 'true' } })),
      );
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => printed.length > before }));
      const served = JSON.parse(printed.at(-1)!);
      expect(served.url).toMatch(
        new RegExp(`^http://127\\.0\\.0\\.1:\\d+/${jobId}/walkthrough\\.html$`),
      );
      const page = yield* HttpClient.get(served.url).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(NodeHttpClient.layerNodeHttp),
      );
      expect(page).toContain('Says hello');
      yield* Fiber.interrupt(serving);
      yield* untouched;
      expect(
        yield* run(exitCodeIn(root, ['walkthrough', jobId, '--serve', '--port', '70000'])),
      ).toBe(ExitCode.Usage);
    }),
  );

  it.effect('findings checks a write-up, saves it and re-renders the report, or exits 6', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            { id: 'hello', title: 'Says hello', steps: [{ action: 'expectText', text: 'Hi' }] },
          ],
        }),
      );
      const { printed, run } = capturing();
      const printedBy = (args: ReadonlyArray<string>, stdin?: string) =>
        run(
          exitCodeIn(root, args, {
            env: { CI: 'true' },
            ...(stdin === undefined ? {} : { stdin }),
          }),
        ).pipe(Effect.map((code) => ({ code, out: printed.at(-1)! })));
      const { jobId } = JSON.parse((yield* printedBy(['run', '--spec', spec, '--json'])).out);
      const dir = path.join(root, '.screw-bugs', 'runs', jobId);
      const file = path.join(root, 'findings.json');

      // Not the run's case: nothing is saved, and the message says what to change.
      yield* writeText(
        file,
        JSON.stringify({ headline: 'Hello is missing.', fixes: [], cases: [{ id: 'helo' }] }),
      );
      const wrong = yield* printedBy(['findings', jobId, file, '--json']);
      expect(wrong.code).toBe(ExitCode.InvalidFindings);
      expect(JSON.parse(wrong.out).error.message).toBe(
        `The findings were not saved; fix this and submit them again for job ${jobId}:\n` +
          '- cases[0].id: "helo" is not a case of this run; use one of: hello.',
      );
      expect(yield* exists(path.join(dir, 'findings.json'))).toBe(false);
      // Not even findings, or not JSON at all.
      yield* writeText(
        file,
        JSON.stringify({ headline: 'x', fixes: [], cases: [], status: 'passed', nextTests: 'no' }),
      );
      expect((yield* printedBy(['findings', jobId, file, '--json'])).code).toBe(
        ExitCode.InvalidFindings,
      );
      yield* writeText(file, '{ nope');
      expect((yield* printedBy(['findings', jobId, file, '--json'])).code).toBe(
        ExitCode.InvalidFindings,
      );

      // A fix has to say what shows it; the message names the ways and the case's screenshots.
      const fix = { title: 'Greet', severity: 'low', caseIds: ['hello'], why: 'It is cold.' };
      yield* writeText(file, JSON.stringify({ headline: 'x', fixes: [fix], cases: [] }));
      const unseen = yield* printedBy(['findings', jobId, file, '--json']);
      expect(unseen.code).toBe(ExitCode.InvalidFindings);
      expect(JSON.parse(unseen.out).error.message).toMatch(
        /fixes\[0\]: nothing says what shows it\. Give one of: evidence \(marks on screenshots that show it; hello has [^)]+\), video .* or notShown/,
      );
      expect(yield* exists(path.join(dir, 'findings.json'))).toBe(false);

      // Fits: saved, and the report shows it.
      const good = {
        headline: 'Hello is missing.',
        fixes: [],
        cases: [{ id: 'hello', didnt: ['No greeting.'] }],
      };
      yield* writeText(file, JSON.stringify(good));
      const saved = yield* printedBy(['findings', jobId, file, '--json']);
      expect(saved.code).toBe(ExitCode.Ok);
      expect(JSON.parse(saved.out)).toMatchObject({
        ok: true,
        path: path.join(dir, 'findings.json'),
        reportPath: path.join(dir, 'report.html'),
      });
      expect(yield* readText(path.join(dir, 'report.html'))).toContain('No greeting.');

      // From standard input too.
      const piped = yield* printedBy(
        ['findings', jobId, '-'],
        JSON.stringify({ ...good, headline: 'Hello is still missing.' }),
      );
      expect(piped.code).toBe(ExitCode.Ok);
      expect(yield* readText(path.join(dir, 'report.html'))).toContain('Hello is still missing.');
      const markdown = yield* printedBy(['report', jobId, '--format', 'markdown']);
      expect(markdown.out).toMatch(/^### ❌ screw-bugs: Hello is still missing\.\n/);
    }),
  );

  it.effect(
    'findings that mark a case failed make it failed in status, findings, report and runs',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        yield* exitCodeIn(root, ['init', '--json']);
        const spec = path.join(root, 'job.json');
        yield* writeText(
          spec,
          JSON.stringify({
            version: 1,
            url: 'https://a.dev/',
            cases: [{ id: 'hello', title: 'Says hello', steps: [{ action: 'goto', url: '/' }] }],
          }),
        );
        const { printed, run } = capturing();
        const printedBy = (args: ReadonlyArray<string>) =>
          run(exitCodeIn(root, args, { env: { CI: 'true' } })).pipe(
            Effect.map((code) => ({ code, out: printed.at(-1)! })),
          );
        const started = yield* printedBy(['run', '--spec', spec, '--json']);
        expect(started.code).toBe(ExitCode.Ok);
        const { jobId } = JSON.parse(started.out);
        const dir = path.join(root, '.screw-bugs', 'runs', jobId);
        const ledgerBefore = yield* readText(path.join(dir, 'ledger.json'));
        const evidenceBefore = yield* readText(path.join(dir, 'evidence.json'));
        expect(JSON.parse(ledgerBefore).cases[0].status).toBe('passed');

        const file = path.join(root, 'findings.json');
        const verdict = 'Greets another user, as the users table shows.';
        yield* writeText(
          file,
          JSON.stringify({
            headline: 'The greeting names the wrong user.',
            fixes: [],
            cases: [{ id: 'hello', failed: verdict }],
          }),
        );
        const saved = yield* printedBy(['findings', jobId, file, '--json']);
        expect(saved.code).toBe(ExitCode.Ok);
        const result = { status: 'failed', checkStatus: 'passed', agentFailed: verdict };
        expect(JSON.parse(saved.out).cases).toEqual([{ id: 'hello', ...result }]);
        const said = yield* printedBy(['findings', jobId, file]);
        expect(said.out.split('\n')[0]).toContain(
          "with them it is 0 passed, 1 failed (1 by the agent's review), 0 blocked, 0 not verified",
        );

        const status = yield* printedBy(['status', jobId, '--json']);
        const parsed = JSON.parse(status.out);
        expect(parsed.cases).toEqual([{ id: 'hello', ...result }]);
        // The raw data keeps the code's status.
        expect(parsed.ledger.cases[0].status).toBe('passed');
        expect(parsed.evidence.cases[0].status).toBe('passed');
        expect(yield* readText(path.join(dir, 'ledger.json'))).toBe(ledgerBefore);
        expect(yield* readText(path.join(dir, 'evidence.json'))).toBe(evidenceBefore);
        const lines = (yield* printedBy(['status', jobId])).out.split('\n');
        expect(lines).toContain(`- hello (failed): agent's review: ${verdict} (checks passed)`);
        expect(lines.find((l) => l.startsWith('Job '))).toContain(
          "0 passed, 1 failed (1 by the agent's review)",
        );

        const report = JSON.parse((yield* printedBy(['report', jobId, '--json'])).out);
        expect(report.cases).toEqual([{ id: 'hello', ...result }]);
        const markdown = JSON.parse(
          (yield* printedBy(['report', jobId, '--format', 'markdown', '--json'])).out,
        );
        expect(markdown.cases).toEqual([{ id: 'hello', ...result }]);
        const html = yield* readText(path.join(dir, 'report.html'));
        expect(html).toContain("Agent's verdict");
        const runs = JSON.parse((yield* printedBy(['runs', '--json'])).out);
        expect(runs.runs[0].cases).toEqual([{ id: 'hello', ...result }]);
        expect((yield* printedBy(['runs'])).out).toContain('0/1 passed');
      }),
  );

  it.effect('findings may pass a case the checks failed only when screw-bugs.json allows it', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            { id: 'hello', title: 'Says hello', steps: [{ action: 'expectText', text: 'Hi' }] },
          ],
        }),
      );
      const { printed, run } = capturing();
      const printedBy = (args: ReadonlyArray<string>) =>
        run(exitCodeIn(root, args, { env: { CI: 'true' } })).pipe(
          Effect.map((code) => ({ code, out: printed.at(-1)! })),
        );
      const { jobId } = JSON.parse((yield* printedBy(['run', '--spec', spec, '--json'])).out);
      const dir = path.join(root, '.screw-bugs', 'runs', jobId);
      const ledgerBefore = yield* readText(path.join(dir, 'ledger.json'));
      const file = path.join(root, 'findings.json');
      const verdict = 'The step looked for "Hi", but the page says "Hello" as the case expects.';
      yield* writeText(
        file,
        JSON.stringify({
          headline: 'The greeting works; the test looked for the wrong word.',
          fixes: [],
          cases: [{ id: 'hello', passed: verdict }],
        }),
      );

      // Off by default: nothing is saved, and the message says how to turn it on.
      const refused = yield* printedBy(['findings', jobId, file, '--json']);
      expect(refused.code).toBe(ExitCode.InvalidFindings);
      expect(JSON.parse(refused.out).error.message).toContain(
        '"review": {"agentMayPass": true} in screw-bugs.json',
      );
      expect(yield* exists(path.join(dir, 'findings.json'))).toBe(false);

      const configFile = path.join(root, 'screw-bugs.json');
      const config = JSON.parse(yield* readText(configFile));
      yield* writeText(configFile, JSON.stringify({ ...config, review: { agentMayPass: true } }));
      const saved = yield* printedBy(['findings', jobId, file, '--json']);
      expect(saved.code).toBe(ExitCode.Ok);
      const result = { status: 'passed', checkStatus: 'failed', agentPassed: verdict };
      expect(JSON.parse(saved.out).cases).toEqual([{ id: 'hello', ...result }]);
      const said = yield* printedBy(['findings', jobId, file]);
      expect(said.out.split('\n')[0]).toContain(
        "with them it is 1 passed (1 by the agent's review), 0 failed, 0 blocked, 0 not verified",
      );

      const status = JSON.parse((yield* printedBy(['status', jobId, '--json'])).out);
      expect(status.cases).toEqual([{ id: 'hello', ...result }]);
      // The raw data keeps the code's status.
      expect(status.ledger.cases[0].status).toBe('failed');
      expect(status.evidence.cases[0].status).toBe('failed');
      expect(yield* readText(path.join(dir, 'ledger.json'))).toBe(ledgerBefore);
      const lines = (yield* printedBy(['status', jobId])).out.split('\n');
      expect(lines.find((l) => l.startsWith('- hello'))).toMatch(
        /^- hello \(passed\): agent's review: The step looked for "Hi".*\(checks: failed\); Looking for "Hi"/,
      );
      expect(yield* readText(path.join(dir, 'report.html'))).toContain(
        "Passed by the agent's review",
      );
    }),
  );

  it.effect('run, status, report, walkthrough and findings give URLs on the report server', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            { id: 'hello', title: 'Says hello', steps: [{ action: 'expectText', text: 'Hi' }] },
          ],
        }),
      );
      const runs = path.join(root, '.screw-bugs', 'runs');
      yield* FileSystem.FileSystem.use((fs) => fs.makeDirectory(runs, { recursive: true }));
      // This folder's server is already up (an MCP server's, say): it is reused, nothing starts.
      const { base } = yield* startReportServer(runs, { port: 0 });
      const links = ReportLinks.layer(root, { preferredPort: Number(new URL(base).port) }).pipe(
        Layer.provide(
          Layer.succeed(ReportServerLauncher, {
            units: false,
            launch: () => Effect.die('must not start'),
          }),
        ),
      );
      const { printed, errors, run } = capturing();
      const printedBy = (args: ReadonlyArray<string>) =>
        run(exitCodeIn(root, args, { links })).pipe(
          Effect.map((code) => ({ code, out: printed.at(-1)! })),
        );
      const ran = yield* printedBy(['run', '--spec', spec]);
      expect(ran.code).toBe(ExitCode.TestsFailed);
      const lines = ran.out.split('\n');
      const jobId = /^Job (\S+) /.exec(lines[0]!)![1]!;
      // After the links, on stderr: how to serve them again, for how this copy is installed.
      const again = `npx -y screw-bugs@latest status ${jobId}`;
      const againLine = `If a link doesn't open, run \`${again}\`: it serves the run again and prints its links.`;
      expect(errors).toEqual([againLine]);
      const dir = path.join(runs, jobId);
      const reportUrl = `${base}/${jobId}/report.html`;
      const walkthroughUrl = `${base}/${jobId}/walkthrough.html`;
      expect(lines[0]).toMatch(/; watch it step by step in walkthrough\.html \(the URL below\)\.$/);
      expect(lines.slice(-3)).toEqual([dir, reportUrl, walkthroughUrl]);
      expect(ran.out).not.toContain(path.join(dir, 'report.html'));

      const status = (yield* printedBy(['status', jobId])).out.split('\n');
      expect(status.find((line) => line.startsWith(`Job ${jobId}`))).toMatch(
        /\(the URL below\)\.$/,
      );
      expect(status.slice(-2)).toEqual([reportUrl, walkthroughUrl]);
      expect(errors.at(-1)).toBe(againLine);
      expect(yield* printedBy(['report', jobId])).toEqual({ code: ExitCode.Ok, out: reportUrl });
      expect(errors).toHaveLength(3);
      expect(JSON.parse((yield* printedBy(['report', jobId, '--json'])).out)).toEqual({
        ok: true,
        path: path.join(dir, 'report.html'),
        walkthroughPath: path.join(dir, 'walkthrough.html'),
        reportUrl,
        walkthroughUrl,
        serveAgain: again,
        cases: [{ id: 'hello', status: 'failed', checkStatus: 'failed' }],
      });
      // Nothing on stderr with --json.
      expect(errors).toHaveLength(3);
      expect(yield* printedBy(['walkthrough', jobId])).toEqual({
        code: ExitCode.Ok,
        out: walkthroughUrl,
      });
      const file = path.join(root, 'findings.json');
      yield* writeText(
        file,
        JSON.stringify({ headline: 'Hello is missing.', fixes: [], cases: [] }),
      );
      expect((yield* printedBy(['findings', jobId, file])).out.split('\n')).toEqual([
        `Findings saved for job ${jobId}; the report now shows them, and walkthrough.html plays ` +
          'the run step by step (the links below).',
        path.join(dir, 'findings.json'),
        reportUrl,
        walkthroughUrl,
      ]);
      expect(errors).toEqual(Array.from({ length: 5 }, () => againLine));
      // The page answers there.
      const page = yield* HttpClient.get(walkthroughUrl).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(NodeHttpClient.layerNodeHttp),
      );
      expect(page).toContain('Says hello');
    }).pipe(Effect.scoped),
  );

  it.effect('status of a running run says its case and step, and links its live.html', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const jobId = yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun({ version: 1, url: 'https://a.dev/' });
        yield* storage.writeLedger({
          jobId,
          state: 'running',
          heartbeatAt: DateTime.formatIso(yield* DateTime.now),
          cases: [
            { id: 'home', title: 'Home', status: 'passed', evidence: [] },
            { id: 'reply-maya', title: 'Reply', status: 'not_verified', evidence: [] },
          ],
          progress: { case: 2, step: 4, kind: 'click' },
        });
        yield* storage.writeFile(jobId, 'live.html', '<p>Live</p>');
        return jobId;
      }).pipe(Effect.provide(storageAt(root)));
      const runs = path.join(root, '.screw-bugs', 'runs');
      const { base } = yield* startReportServer(runs, { port: 0 });
      const links = ReportLinks.layer(root, { preferredPort: Number(new URL(base).port) }).pipe(
        Layer.provide(
          Layer.succeed(ReportServerLauncher, {
            units: false,
            launch: () => Effect.die('must not start'),
          }),
        ),
      );
      const { printed, run } = capturing();
      const printedBy = (args: ReadonlyArray<string>) =>
        run(exitCodeIn(root, args, { links })).pipe(Effect.map(() => printed.at(-1)!));
      const liveUrl = `${base}/${jobId}/live.html`;
      const lines = (yield* printedBy(['status', jobId])).split('\n');
      expect(lines.find((line) => line.startsWith(`Job ${jobId}`))).toBe(
        `Job ${jobId} is running case 2 of 2 (reply-maya), step 4 (click): 1 passed, 0 failed, ` +
          '0 blocked, 1 not verified; follow it as it runs in live.html (the URL below).',
      );
      // As run_status: the run folder, its ledger.json, then live.html.
      expect(lines.slice(-3)).toEqual([
        path.join(runs, jobId),
        path.join(runs, jobId, 'ledger.json'),
        liveUrl,
      ]);
      const json = JSON.parse(yield* printedBy(['status', jobId, '--json']));
      expect(json).toMatchObject({
        livePath: path.join(runs, jobId, 'live.html'),
        liveUrl,
        serveAgain: `npx -y screw-bugs@latest status ${jobId}`,
      });
      expect(json.reportUrl).toBeUndefined();
      // The report server serves it as it serves the other report files.
      const page = yield* HttpClient.get(liveUrl).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(NodeHttpClient.layerNodeHttp),
      );
      expect(page).toBe('<p>Live</p>');

      // Once its process is gone, the run reads as errored: no live page, no progress.
      yield* TestClock.adjust(HEARTBEAT_STALE_MS + 1);
      const gone = JSON.parse(yield* printedBy(['status', jobId, '--json']));
      expect(gone.livePath).toBeUndefined();
      expect(gone.liveUrl).toBeUndefined();
      const goneText = yield* printedBy(['status', jobId]);
      expect(goneText).not.toContain('live.html');
      expect(goneText).not.toContain('ledger.json');
    }).pipe(Effect.scoped),
  );

  /** A run left running by a process that stopped beating at the current test time. */
  const runLeftBehind = (root: string) =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const jobId = yield* storage.createRun({ version: 1, url: 'https://a.dev/' });
      yield* storage.writeLedger({
        jobId,
        state: 'running',
        heartbeatAt: DateTime.formatIso(yield* DateTime.now),
        pid: 4242,
        cases: [{ id: 'page-loads', title: 'Page loads', status: 'not_verified', evidence: [] }],
      });
      return jobId;
    }).pipe(Effect.provide(storageAt(root)));

  it.effect(
    'status writes an interrupted report for a dead run only once it has been stale for long',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const jobId = yield* runLeftBehind(root);
        const dir = path.join(root, '.screw-bugs', 'runs', jobId);
        const reportFile = path.join(dir, 'report-interrupted.html');
        const status = Effect.gen(function* () {
          const { printed, run } = capturing();
          const code = yield* run(
            exitCodeIn(root, ['status', jobId, '--json'], { env: { CI: 'true' } }),
          );
          expect(code).toBe(ExitCode.Ok);
          return JSON.parse(printed.at(-1)!);
        });

        // Stale: reported errored, but its process may only be paused, so no report yet.
        yield* TestClock.adjust(HEARTBEAT_STALE_MS + 1);
        const early = yield* status;
        expect(early.ledger).toMatchObject({ state: 'errored', error: PROCESS_GONE });
        expect(early.reportPath).toBeUndefined();
        expect(yield* exists(reportFile)).toBe(false);

        // Long gone: the interrupted report is written, showing the run as status reports it.
        yield* TestClock.adjust(REPORT_STALE_MS);
        const { ledger, reportPath } = yield* status;
        expect(ledger).toMatchObject({ state: 'errored', error: PROCESS_GONE });
        expect(reportPath).toBe(reportFile);
        const html = yield* readText(reportPath);
        expect(html).toContain('state-errored');
        expect(html).toContain(PROCESS_GONE);
        expect(html).toContain('The run stopped before this case.');
        // report.html is the run's alone, and so is its walkthrough: an interrupted run has none.
        expect(yield* exists(path.join(dir, 'report.html'))).toBe(false);
        expect(yield* exists(path.join(dir, 'walkthrough.html'))).toBe(false);
        const { printed, run } = capturing();
        expect(
          yield* run(exitCodeIn(root, ['walkthrough', jobId, '--json'], { env: { CI: 'true' } })),
        ).toBe(ExitCode.Usage);
        expect(JSON.parse(printed.at(-1)!).error.reason).toBe('run_interrupted');
        expect(yield* exists(path.join(dir, 'walkthrough.html'))).toBe(false);
      }),
  );

  it.effect('status never writes or deletes report.html, and prefers it once it exists', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const jobId = yield* runLeftBehind(root);
      yield* TestClock.adjust(REPORT_STALE_MS + 1);
      const calls: Array<string> = [];
      /** The storage reads see; it records every report write and checks nothing else writes. */
      const watched = Layer.effect(
        Storage,
        Effect.gen(function* () {
          const real = yield* Storage;
          return Storage.of({
            ...real,
            writeReport: (id, html) =>
              Effect.sync(() => calls.push('writeReport')).pipe(
                Effect.andThen(real.writeReport(id, html)),
              ),
            writeInterruptedReport: (id, html) =>
              Effect.sync(() => calls.push('writeInterruptedReport')).pipe(
                Effect.andThen(real.writeInterruptedReport(id, html)),
              ),
          });
        }),
      ).pipe(Layer.provide(storageAt(root)));
      const final = '<p>The run finished.</p>';
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const path = yield* Path.Path;
        const dir = (yield* ops.runStatus(jobId)).runDir;
        const own = path.join(dir, 'report.html');
        const interrupted = path.join(dir, 'report-interrupted.html');
        expect((yield* ops.runStatus(jobId)).reportPath).toBe(interrupted);
        expect(calls).toEqual(['writeInterruptedReport']);

        // The process comes back and finishes, writing its own report (not through `watched`).
        yield* Effect.gen(function* () {
          const real = yield* Storage;
          const ledger = yield* real.readLedger(jobId);
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* real.writeReport(jobId, final);
          yield* real.writeLedger({
            ...ledger,
            state: 'finished',
            heartbeatAt: now,
            finishedAt: now,
          });
        }).pipe(Effect.provide(storageAt(root)));

        const later = yield* ops.runStatus(jobId);
        expect(later.ledger.state).toBe('finished');
        expect(later.reportPath).toBe(own);
        expect(yield* readText(own)).toBe(final);
        expect(yield* exists(interrupted)).toBe(false);
        expect(calls).toEqual(['writeInterruptedReport']);
      }).pipe(Effect.provide(testApp(root, BrowserFound, { storage: watched })));
    }),
  );

  it.effect("status leaves a finished run's missing report.html to `report`", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      // A run whose own process could not write its report.
      const jobId = yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun({ version: 1, url: 'https://a.dev/' });
        yield* storage.writeLedger({ jobId, state: 'finished', cases: [] });
        return jobId;
      }).pipe(Effect.provide(storageAt(root)));
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        const path = yield* Path.Path;
        expect((yield* ops.runStatus(jobId)).reportPath).toBeUndefined();
        const { path: written } = yield* ops.report(jobId);
        expect(written).toBe(path.join(root, '.screw-bugs', 'runs', jobId, 'report.html'));
        expect((yield* ops.runStatus(jobId)).reportPath).toBe(written);
      }).pipe(Effect.provide(testApp(root, BrowserFound)));
    }),
  );

  it.effect('walkthrough refuses a run that may still be going, and writes no report', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const jobId = yield* runLeftBehind(root);
      const dir = path.join(root, '.screw-bugs', 'runs', jobId);
      const { printed, run } = capturing();
      const walkthrough = run(
        exitCodeIn(root, ['walkthrough', jobId, '--json'], { env: { CI: 'true' } }),
      );
      const nothingWritten = Effect.gen(function* () {
        for (const file of ['walkthrough.html', 'report.html', 'report-interrupted.html'])
          expect(yield* exists(path.join(dir, file))).toBe(false);
      });

      // Its process is alive: the run writes its own walkthrough when it ends.
      expect(yield* walkthrough).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!).error.reason).toBe('run_not_ended');
      yield* nothingWritten;

      // Stale, but it may only be paused.
      yield* TestClock.adjust(45_000);
      expect(yield* walkthrough).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!).error).toEqual({
        reason: 'run_not_responding',
        exitCode: ExitCode.Usage,
        message: `Run ${jobId} stopped responding 45 s ago, so it has no walkthrough yet.`,
      });
      yield* nothingWritten;

      // Its own report landed while its ledger still looks stale: it ended by itself.
      const own = path.join(dir, 'report.html');
      yield* writeText(own, '<p>The run finished.</p>');
      expect(yield* walkthrough).toBe(ExitCode.Ok);
      expect(JSON.parse(printed.at(-1)!)).toEqual({
        ok: true,
        path: path.join(dir, 'walkthrough.html'),
        reportPath: own,
      });
      expect(yield* readText(own)).toBe('<p>The run finished.</p>');
      expect(yield* exists(path.join(dir, 'report-interrupted.html'))).toBe(false);
    }),
  );

  it.effect('report writes the interrupted report only once the run has been gone for long', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const jobId = yield* runLeftBehind(root);
      const dir = path.join(root, '.screw-bugs', 'runs', jobId);
      const { printed, run } = capturing();
      const report = run(exitCodeIn(root, ['report', jobId, '--json'], { env: { CI: 'true' } }));

      // Its process is alive: the run writes its own report when it ends.
      expect(yield* report).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!)).toMatchObject({
        ok: false,
        error: { reason: 'run_not_ended' },
      });

      // Stale, but it may only be paused: no report yet.
      yield* TestClock.adjust(45_000);
      expect(yield* report).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!)).toEqual({
        ok: false,
        error: {
          reason: 'run_not_responding',
          exitCode: ExitCode.Usage,
          message: `Run ${jobId} stopped responding 45 s ago; an interrupted report is written after 10 minutes.`,
        },
      });
      expect(yield* exists(path.join(dir, 'report-interrupted.html'))).toBe(false);

      yield* TestClock.adjust(REPORT_STALE_MS);
      expect(yield* report).toBe(ExitCode.Ok);
      expect(JSON.parse(printed.at(-1)!).path).toBe(path.join(dir, 'report-interrupted.html'));
      expect(yield* exists(path.join(dir, 'report.html'))).toBe(false);
    }),
  );

  /** What the run's own process writes when it finishes: its report, then its final ledger. */
  const runFinishes = (root: string, jobId: JobId) =>
    Effect.gen(function* () {
      const real = yield* Storage;
      const ledger = yield* real.readLedger(jobId);
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* real.writeReport(jobId, '<p>The run finished.</p>');
      yield* real.writeLedger({ ...ledger, state: 'finished', heartbeatAt: now, finishedAt: now });
    }).pipe(Effect.orDie, Effect.provide(storageAt(root)));

  /**
   * Storage whose `writeInterruptedReport` lets the run finish (see `runFinishes`) right before or
   * right after the interrupted report is written: the two orders a reader can race the run in.
   */
  const racingStorage = (
    root: string,
    jobId: JobId,
    when: 'before' | 'after',
    log: Array<string>,
  ) =>
    Layer.effect(
      Storage,
      Effect.gen(function* () {
        const real = yield* Storage;
        const finish = Effect.sync(() => log.push('run finished')).pipe(
          Effect.andThen(runFinishes(root, jobId)),
        );
        return Storage.of({
          ...real,
          writeInterruptedReport: (id, html) =>
            Effect.gen(function* () {
              if (when === 'before') yield* finish;
              log.push('writeInterruptedReport');
              const file = yield* real.writeInterruptedReport(id, html);
              if (when === 'after') yield* finish;
              return file;
            }),
        });
      }),
    ).pipe(Layer.provide(storageAt(root)));

  for (const when of ['before', 'after'] as const)
    it.effect(`status and report give report.html when the run finishes ${when} their write`, () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        for (const read of ['status', 'report'] as const) {
          const root = yield* tempRoot;
          const jobId = yield* runLeftBehind(root);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          yield* TestClock.adjust(REPORT_STALE_MS + 1);
          const log: Array<string> = [];
          const { path: reported, markdown } = yield* Effect.gen(function* () {
            const ops = yield* Operations;
            if (read === 'status') {
              const result = yield* ops.runStatus(jobId);
              return { path: result.reportPath, markdown: undefined };
            }
            const { path, bundle } = yield* ops.report(jobId);
            return { path, markdown: renderPrSummary(bundle) };
          }).pipe(
            Effect.provide(
              testApp(root, BrowserFound, { storage: racingStorage(root, jobId, when, log) }),
            ),
          );
          // The reader saw no report, then wrote its interrupted one around the run's final write.
          expect(log).toEqual(
            when === 'before'
              ? ['run finished', 'writeInterruptedReport']
              : ['writeInterruptedReport', 'run finished'],
          );
          expect(reported).toBe(path.join(dir, 'report.html'));
          expect(yield* readText(reported!)).toBe('<p>The run finished.</p>');
          if (markdown !== undefined) {
            expect(markdown).toContain(`\`.screw-bugs/runs/${jobId}/report.html\``);
            expect(markdown).not.toContain('report-interrupted.html');
          }
        }
      }),
    );

  it.effect('report gives the run its own report.html once it exists, and writes nothing', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const jobId = yield* runLeftBehind(root);
      const dir = path.join(root, '.screw-bugs', 'runs', jobId);
      yield* TestClock.adjust(REPORT_STALE_MS + 1);
      const { printed, run } = capturing();
      const report = run(exitCodeIn(root, ['report', jobId, '--json'], { env: { CI: 'true' } }));
      expect(yield* report).toBe(ExitCode.Ok);
      const interrupted = path.join(dir, 'report-interrupted.html');
      expect(JSON.parse(printed.at(-1)!).path).toBe(interrupted);

      // The run's own report lands, but its ledger still looks stale; the interrupted one stays.
      const own = path.join(dir, 'report.html');
      yield* writeText(own, '<p>The run finished.</p>');
      yield* writeText(interrupted, '<p>Written while the run looked gone.</p>');
      yield* TestClock.adjust(60_000);
      expect(yield* report).toBe(ExitCode.Ok);
      expect(JSON.parse(printed.at(-1)!).path).toBe(own);
      expect(yield* readText(own)).toBe('<p>The run finished.</p>');
      expect(yield* readText(interrupted)).toBe('<p>Written while the run looked gone.</p>');
    }),
  );

  it.effect('status does not retry a report it failed to write', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      let renders = 0;
      const failing = Layer.succeed(ReportRenderer, {
        walkthrough: () => '<p>Walkthrough</p>',
        live: () => '<p>Live</p>',
        html: () => {
          renders += 1;
          throw new Error('disk full');
        },
      });
      const jobId = yield* runLeftBehind(root);
      yield* TestClock.adjust(REPORT_STALE_MS + 1);
      yield* Effect.gen(function* () {
        const ops = yield* Operations;
        for (let read = 0; read < 3; read++)
          expect((yield* ops.runStatus(jobId)).reportPath).toBeUndefined();
        expect(renders).toBe(1);
      }).pipe(Effect.provide(testApp(root, BrowserFound, { renderer: failing })));
    }),
  );

  it.effect('run rejects an invalid spec as a usage error', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(spec, JSON.stringify({ url: 'https://a.dev', cases: [{ id: 'x' }] }));
      expect(yield* exitCodeIn(root, ['run', '--spec', spec, '--json'])).toBe(ExitCode.Usage);
      expect(
        yield* exitCodeIn(root, ['run', '--spec', path.join(root, 'nope.json'), '--json']),
      ).toBe(ExitCode.Usage);
    }),
  );

  it.effect('run rejects a job URL that is not http or https, before any run is created', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(spec, JSON.stringify({ url: 'data:text/html,<p>hi</p>' }));
      for (const args of [
        ['run', '--url', 'file:///etc/hostname', '--json'],
        ['run', '--spec', spec, '--json'],
      ]) {
        const { printed, run } = capturing();
        expect(yield* run(exitCodeIn(root, args))).toBe(ExitCode.Usage);
        expect(JSON.parse(printed.at(-1)!).error).toMatchObject({ reason: 'invalid_job' });
        expect(printed.at(-1)).toContain('The URL must start with http:// or https://');
      }
      expect(yield* exists(path.join(root, '.screw-bugs', 'runs'))).toBe(false);
    }),
  );

  it.effect('run rejects case IDs that differ only in case, before any run is created', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      const steps = [{ action: 'press', key: 'Tab' }];
      yield* writeText(
        spec,
        JSON.stringify({
          url: 'https://a.dev',
          cases: [
            { id: 'Login', title: 'A', steps },
            { id: 'login', title: 'B', steps },
          ],
        }),
      );
      const { printed, run } = capturing();
      expect(yield* run(exitCodeIn(root, ['run', '--spec', spec, '--json']))).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!).error).toMatchObject({ reason: 'invalid_job' });
      expect(printed.at(-1)).toContain('Case IDs \\"Login\\" and \\"login\\" differ only in case');
      expect(yield* exists(path.join(root, '.screw-bugs', 'runs'))).toBe(false);
    }),
  );

  it.effect('run starts nothing and exits 4 when video cannot be recorded', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const json = capturing();
      expect(
        yield* json.run(
          exitCodeIn(root, ['run', '--url', 'https://a.dev/', '--json'], {
            browser: BrowserWithoutVideo,
          }),
        ),
      ).toBe(ExitCode.NotReady);
      const { error } = JSON.parse(json.printed.at(-1)!);
      expect(error).toMatchObject({
        reason: 'video_unavailable',
        exitCode: ExitCode.NotReady,
        command: 'npx -y playwright-core@1.0.0 install ffmpeg',
      });
      expect(error.message).toBe(
        "Nothing was started: Playwright's ffmpeg is missing (looked for /cache/ffmpeg-1/ffmpeg), " +
          'and screw-bugs records every run as a video with it. Run ' +
          '`npx -y playwright-core@1.0.0 install ffmpeg` to download it, then start the run again.',
      );
      expect(yield* exists(path.join(root, '.screw-bugs', 'runs'))).toBe(false);
    }),
  );

  it.effect('run lists missing or fake upload files and exits 7, starting nothing', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(path.join(root, 'photo.png'), 'not an image');
      yield* writeText(
        spec,
        JSON.stringify({
          url: 'https://a.dev/',
          cases: [
            {
              id: 'up',
              title: 'Upload',
              steps: [
                {
                  action: 'upload',
                  target: { text: 'Upload' },
                  files: [
                    {
                      path: 'fixtures/resume.pdf',
                      about: 'A 2-page PDF résumé of a fictional designer',
                    },
                    'photo.png',
                  ],
                },
              ],
            },
          ],
        }),
      );
      const json = capturing();
      expect(yield* json.run(exitCodeIn(root, ['run', '--spec', spec, '--json']))).toBe(
        ExitCode.FilesNeeded,
      );
      expect(ExitCode.FilesNeeded).toBe(7);
      const { error } = JSON.parse(json.printed.at(-1)!);
      expect(error).toMatchObject({
        reason: 'files_needed',
        exitCode: 7,
        projectRoot: root,
        files: [
          {
            path: 'fixtures/resume.pdf',
            type: 'PDF',
            about: 'A 2-page PDF résumé of a fictional designer',
            problem: 'missing',
            reason: 'missing',
          },
          { path: 'photo.png', type: 'PNG image', problem: 'wrong_type' },
        ],
      });
      expect(error.message.split('\n')[0]).toBe(
        'Nothing was started: 2 upload files are missing or unusable.',
      );

      const said: Array<string> = [];
      const errors = { ...console, error: (...args: Array<unknown>) => said.push(args.join(' ')) };
      expect(
        yield* exitCodeIn(root, ['run', '--spec', spec]).pipe(
          Effect.provideService(Console.Console, errors),
        ),
      ).toBe(ExitCode.FilesNeeded);
      expect(said.at(-1)!.split('\n')).toEqual([
        'screw-bugs: Nothing was started: 2 upload files are missing or unusable.',
        '- fixtures/resume.pdf (PDF): missing. About: A 2-page PDF résumé of a fictional designer',
        '- photo.png (PNG image): not really a PNG image; its content does not match its extension',
        'Create them at those paths in the project with synthetic test content (no real personal data), then start the run again.',
        root,
      ]);
      expect(yield* exists(path.join(root, '.screw-bugs', 'runs'))).toBe(false);
    }),
  );

  it.effect('run sends checked upload files to the page by their real path', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      yield* fs.makeDirectory(path.join(root, 'fixtures'));
      yield* writeText(path.join(root, 'fixtures', 'notes.txt'), 'Synthetic notes.\n');
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          url: 'https://a.dev/',
          cases: [
            {
              id: 'up',
              title: 'Upload',
              steps: [
                { action: 'upload', target: { text: 'Upload' }, files: ['fixtures/notes.txt'] },
              ],
            },
          ],
        }),
      );
      const { printed, run } = capturing();
      expect(
        yield* run(
          exitCodeIn(root, ['run', '--spec', spec, '--json'], {
            env: { CI: 'true' },
            browser: browserWith({ uploads: { 'text "Upload"': { multiple: false } } }),
          }),
        ),
      ).toBe(ExitCode.Ok);
      const { ledger } = JSON.parse(printed.at(-1)!);
      expect(ledger.cases[0].steps[1].files).toEqual([{ name: 'notes.txt', size: 17 }]);
    }),
  );

  it.effect('run says where a spec file is not valid JSON', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = path.join(root, 'job.json');
      yield* writeText(spec, '{"url": }');
      const { printed, run } = capturing();
      expect(yield* run(exitCodeIn(root, ['run', '--spec', spec, '--json']))).toBe(ExitCode.Usage);
      expect(JSON.parse(printed.at(-1)!).error).toEqual({
        reason: 'invalid_job',
        message: `${spec} is not valid JSON: Unexpected token '}', "{"url": }" is not valid JSON`,
        exitCode: ExitCode.Usage,
      });
    }),
  );

  it.effect('status of an unknown run is a usage error', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['status', '20990101-000000-0000', '--json'])).toBe(ExitCode.Usage);
      expect(yield* exitCodeOf(['status', '../x', '--json'])).toBe(ExitCode.Usage);
    }),
  );

  it.effect('unknown commands are usage errors', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['bogus'])).toBe(ExitCode.Usage);
    }),
  );
});

/**
 * A process the test controls: signals are raised by hand, and quitting is recorded instead of
 * ending the test process. `run` is `NodeRuntime.runMain`, rebuilt with `Runtime.makeRunMain` on
 * the fake signals exactly the way `@effect/platform-node` builds it on `process`.
 */
const fakeProcess = Effect.gen(function* () {
  const emitter = new EventEmitter();
  const forced: Array<number> = [];
  /** The code the process ends with: set by the teardown, or by `process.exit`. */
  const exitCode = yield* Deferred.make<number>();
  const host: ProcessHost = {
    on: (signal, listener) => emitter.on(signal, listener),
    off: (signal, listener) => emitter.off(signal, listener),
    forceExit: (code) => void forced.push(code),
    setExitCode: (code) => Deferred.doneUnsafe(exitCode, Effect.succeed(code)),
    tell: () => {},
  };
  const run = Runtime.makeRunMain(({ fiber, teardown }) => {
    let receivedSignal = false;
    const onSignal = () => {
      receivedSignal = true;
      fiber.interruptUnsafe(fiber.id);
    };
    fiber.addObserver((exit) => {
      emitter.off('SIGINT', onSignal);
      emitter.off('SIGTERM', onSignal);
      teardown(exit, (code) => {
        if (receivedSignal || code !== 0) Deferred.doneUnsafe(exitCode, Effect.succeed(code));
      });
    });
    emitter.on('SIGINT', onSignal);
    emitter.on('SIGTERM', onSignal);
  });
  return {
    host,
    run,
    forced,
    exitCode: Deferred.await(exitCode),
    raise: (signal: 'SIGINT' | 'SIGTERM') => Effect.sync(() => emitter.emit(signal)),
  };
});

describe('cli signals', () => {
  /** Starts `run` on a job whose second case never starts, and presses Ctrl+C once it is stuck. */
  const interruptRun = (extraArgs: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      // Without a terminal, run needs screw-bugs.json.
      yield* writeText(path.join(root, 'screw-bugs.json'), JSON.stringify({ version: 1 }));
      const spec = path.join(root, 'job.json');
      yield* writeText(
        spec,
        JSON.stringify({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            { id: 'first', title: 'First', steps: [{ action: 'expectText', text: 'Hello' }] },
            { id: 'second', title: 'Second', steps: [{ action: 'expectText', text: 'Hello' }] },
          ],
        }),
      );
      const process = yield* fakeProcess;
      /** What the process says on stderr, in order: its own messages and the command's. */
      const said: Array<string> = [];
      const printed: Array<string> = [];
      runMain(
        runCli([
          'run',
          '--spec',
          spec,
          '--trigger',
          'local-agent',
          '--prompt',
          'Check it.',
          ...extraArgs,
        ]).pipe(
          Effect.provide(testApp(root, browserHangingAfterFirstPage({ texts: ['Hello'] }))),
          Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: {} })),
          Effect.provideService(Console.Console, {
            ...console,
            log: (...args: Array<unknown>) => void printed.push(args.join(' ')),
            error: (...args: Array<unknown>) => void said.push(args.join(' ')),
          }),
        ),
        { ...process.host, tell: (message) => void said.push(message) },
        process.run,
      );

      // Once the first case has its result, the run is stuck opening the second one.
      const runs = path.join(root, '.screw-bugs', 'runs');
      const ledgerFile = Effect.gen(function* () {
        // The run makes the runs folder a moment before its own folder in it, so it can be
        // empty when looked at: not there yet, like the folders and the ledger themselves.
        const [jobId] = yield* fs.readDirectory(runs);
        if (jobId === undefined) return yield* Effect.fail('no run folder yet');
        return yield* readText(path.join(runs, jobId, 'ledger.json')).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(CaseLedger))),
        );
      }).pipe(Effect.option);
      yield* ledgerFile.pipe(
        Effect.repeat({
          until: (ledger) => ledger._tag === 'Some' && ledger.value.cases[0]?.status === 'passed',
          schedule: Schedule.spaced('5 millis'),
        }),
        // The run must still be going when the signal comes.
        Effect.raceFirst(
          process.exitCode.pipe(
            Effect.flatMap((code) => Effect.die(`run ended early with exit code ${code}`)),
          ),
        ),
      );

      yield* process.raise('SIGINT');
      expect(yield* process.exitCode).toBe(ExitCode.Interrupted);
      expect(process.forced).toEqual([]);
      const [jobId] = yield* fs.readDirectory(runs);
      return { said, printed, reportFile: path.join(runs, jobId!, 'report.html') };
    });

  it.live('Ctrl+C during run stops the job, writes its final ledger and exits 130', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { said, reportFile } = yield* interruptRun([]);
      // "Stopping" first; then, once the final report is written, the command says where it is.
      expect(said).toEqual([
        'screw-bugs: Stopping. Press Ctrl+C again to quit at once.',
        expect.stringMatching(/^screw-bugs: Interrupted\. Job \S+ is marked errored/),
      ]);
      expect(said[1]!.split('\n')).toEqual([expect.any(String), reportFile]);
      const runs = path.dirname(path.dirname(reportFile));
      const ledgerFile = Effect.gen(function* () {
        const [jobId] = yield* fs.readDirectory(runs);
        return yield* readText(path.join(runs, jobId!, 'ledger.json')).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(CaseLedger))),
        );
      }).pipe(Effect.option);
      const ledger = (yield* ledgerFile).pipe((o) => (o._tag === 'Some' ? o.value : undefined));
      expect(ledger).toMatchObject({
        state: 'errored',
        error: 'The run was stopped before it finished.',
      });
      expect(ledger?.cases.map((c) => c.status)).toEqual(['passed', 'not_verified']);
      // The report is written before the final ledger, so it is there as soon as the ledger ends.
      const html = yield* readText(reportFile);
      expect(html).toContain('state-errored');
      expect(html).toContain('The run was stopped before it finished.');
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live('Ctrl+C during run --json prints the report path in its JSON', () =>
    Effect.gen(function* () {
      const { said, printed, reportFile } = yield* interruptRun(['--json']);
      expect(said).toEqual(['screw-bugs: Stopping. Press Ctrl+C again to quit at once.']);
      expect(JSON.parse(printed.at(-1)!)).toMatchObject({
        ok: false,
        reportPath: reportFile,
        error: { reason: 'interrupted', exitCode: ExitCode.Interrupted },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live('a second signal quits at once, without waiting for cleanup', () =>
    Effect.gen(function* () {
      const process = yield* fakeProcess;
      const cleanup = yield* Deferred.make<void>();
      runMain(
        Effect.never.pipe(Effect.onInterrupt(() => Deferred.await(cleanup))),
        process.host,
        process.run,
      );
      yield* process.raise('SIGTERM');
      expect(process.forced).toEqual([]);
      yield* process.raise('SIGINT');
      expect(process.forced).toEqual([ExitCode.Interrupted]);
      yield* Deferred.succeed(cleanup, undefined);
      expect(yield* process.exitCode).toBe(ExitCode.Interrupted);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live('a program that ends on its own sets its exit code without quitting', () =>
    Effect.gen(function* () {
      for (const code of [ExitCode.Ok, ExitCode.TestsFailed, ExitCode.Config]) {
        const process = yield* fakeProcess;
        runMain(Effect.succeed(code), process.host, process.run);
        expect(yield* process.exitCode).toBe(code);
        expect(process.forced).toEqual([]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live('an internal error is reported and exits 70', () =>
    Effect.gen(function* () {
      const process = yield* fakeProcess;
      const told: Array<string> = [];
      runMain(
        Effect.die(new Error('boom')),
        { ...process.host, tell: (m) => told.push(m) },
        process.run,
      );
      expect(yield* process.exitCode).toBe(ExitCode.Internal);
      expect(told[0]).toMatch(/^screw-bugs hit an internal error\. Please report it\.\n/);
      expect(told[0]).toContain('boom');
    }),
  );
});
