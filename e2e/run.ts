/*
 * Local end-to-end test: the real `claude` CLI uses screw-bugs, installed fresh from a packed
 * tarball, to test a fixture website with planted bugs. Uses your Claude subscription, so it is
 * never run in CI. Needs Node 24 (it runs as TypeScript through Node's type stripping).
 *
 *   pnpm e2e [--scenario <name>] [--model <model>] [--keep]
 */
// Boundary: parseArgs keeps the flags and the usage text exactly as they were; it only parses.
import { parseArgs } from 'node:util';
import { NodeRuntime, NodeServices } from '@effect/platform-node';
import {
  Console,
  DateTime,
  Effect,
  Exit,
  FileSystem,
  Path,
  Runtime,
  Schema,
  Stdio,
  Stream,
} from 'effect';
import { ChildProcess } from 'effect/process';
import { runClaude, SERVER } from './claude.ts';
import { renderResults, type CopiedRun, type ScenarioResult } from './results.ts';
import {
  commonChecks,
  JobOnDisk,
  LedgerOnDisk,
  FINDINGS_FILE,
  REPORT_FILE,
  VIDEO_FILE,
  scenarios,
  type ProjectFile,
  type RunOnDisk,
  uploadPathsOf,
} from './scenarios.ts';
import { startSite } from './site.ts';

const usage = `Usage: pnpm e2e [--scenario <name>] [--model <model>] [--keep]

  --scenario <name>  Run one scenario: ${scenarios.map((s) => s.name).join(', ')} (default: all)
  --model <model>    Model for claude (default: sonnet)
  --keep             Keep the whole temp folder (tarball, npm caches), not just the projects`;

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stdio = yield* Stdio.Stdio;
  const repoRoot = path.resolve(yield* path.fromFileUrl(new URL('.', import.meta.url)), '..');

  const args = yield* stdio.args;
  const { values: flags } = yield* Effect.try({
    try: () =>
      parseArgs({
        args: [...args],
        options: {
          scenario: { type: 'string' },
          model: { type: 'string', default: 'sonnet' },
          keep: { type: 'boolean', default: false },
          help: { type: 'boolean', short: 'h', default: false },
        },
      }),
    // An unknown or malformed flag, in parseArgs' own words.
    catch: (error) => error,
  });

  if (flags.help) {
    yield* Console.log(usage);
    return 0;
  }

  const selected = flags.scenario ? scenarios.filter((s) => s.name === flags.scenario) : scenarios;
  if (selected.length === 0) {
    yield* Console.error(`Unknown scenario "${flags.scenario}".\n\n${usage}`);
    return 2;
  }

  const tty = yield* stdio.stdoutIsTerminal;
  const bold = (text: string) => (tty ? `\x1b[1m${text}\x1b[0m` : text);

  const sh = (command: string, args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* Console.log(bold(`$ ${command} ${args.join(' ')}`));
        // Quiet unless it fails: `pnpm pack` lists every file it packs.
        const child = yield* ChildProcess.make(command, args, {
          cwd: repoRoot,
          detached: false,
          stdin: 'ignore',
        });
        const [stdout, stderr, code] = yield* Effect.all(
          [
            child.stdout.pipe(Stream.decodeText, Stream.mkString),
            child.stderr.pipe(Stream.decodeText, Stream.mkString),
            child.exitCode,
          ],
          { concurrency: 'unbounded' },
        );
        if (code !== 0) {
          yield* Stream.make(`${stdout}${stderr}`).pipe(Stream.run(stdio.stderr()));
          return yield* Effect.fail(new Error(`${command} ${args.join(' ')} failed`));
        }
      }),
    );

  const readJson = <S extends Schema.Codec<unknown, unknown, never, never>>(
    file: string,
    schema: S,
  ) =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(file))) return undefined;
      const text = yield* fs.readFileString(file);
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
    });

  /** Every run folder the session left in the project, oldest first (job IDs sort by time). */
  const findRuns = (projectDir: string) =>
    Effect.gen(function* () {
      const runsDir = path.join(projectDir, '.screw-bugs', 'runs');
      if (!(yield* fs.exists(runsDir))) return [];
      const jobIds = (yield* fs.readDirectoryEntries(runsDir))
        .filter((entry) => entry.type === 'Directory')
        .map((entry) => entry.name)
        .sort();
      return yield* Effect.forEach(
        jobIds,
        (jobId) =>
          Effect.gen(function* () {
            const dir = path.join(runsDir, jobId);
            const report = path.join(dir, REPORT_FILE);
            const video = path.join(dir, VIDEO_FILE);
            return {
              jobId,
              dir,
              job: yield* readJson(path.join(dir, 'job.json'), JobOnDisk),
              ledger: yield* readJson(path.join(dir, 'ledger.json'), LedgerOnDisk),
              hasReport: yield* fs.exists(report),
              report: (yield* fs.exists(report)) ? yield* fs.readFileString(report) : undefined,
              videoBytes: (yield* fs.exists(video)) ? Number((yield* fs.stat(video)).size) : 0,
              hasFindings: yield* fs.exists(path.join(dir, FINDINGS_FILE)),
            } satisfies RunOnDisk;
          }),
        { concurrency: 'unbounded' },
      );
    });

  const startedAt = DateTime.formatIso(yield* DateTime.now);
  const stamp = startedAt.replace(/\..*$/, '').replaceAll(':', '-');
  const resultsDir = path.join(repoRoot, 'e2e-results', stamp);
  const tempDir = yield* fs.makeTempDirectory({ prefix: 'screw-bugs-e2e-' });
  const projectsDir = path.join(tempDir, 'projects');

  // 1. Build and pack, exactly what `npm publish` would ship.
  yield* sh('pnpm', ['build']);
  yield* sh('pnpm', ['pack', '--pack-destination', path.join(tempDir, 'pkg')]);
  const tarballName = (yield* fs.readDirectory(path.join(tempDir, 'pkg'))).find((f) =>
    f.endsWith('.tgz'),
  );
  if (!tarballName) return yield* Effect.fail(new Error('pnpm pack wrote no tarball'));
  const tarball = path.join(tempDir, 'pkg', tarballName);

  // The fixture site is stopped as soon as the scenarios are done, or one of them fails.
  const { siteUrl, results } = yield* Effect.scoped(
    Effect.gen(function* () {
      const site = yield* startSite;
      yield* Console.log(bold(`\nFixture site at ${site.url}`));

      const results: Array<ScenarioResult> = [];
      for (const scenario of selected) {
        yield* Console.log(bold(`\n━━ ${scenario.name} ━━`));
        const projectDir = path.join(projectsDir, scenario.name);
        yield* fs.makeDirectory(projectDir, { recursive: true });

        // 2. Start the server the way users do (`npx -y screw-bugs@latest mcp`), from the tarball
        //    and an empty npm cache of its own, so nothing installed earlier is reused. (`npx -y
        //    <path>` would run the tarball as a command; the file: spec installs it.)
        const mcpConfigPath = path.join(tempDir, `mcp-${scenario.name}.json`);
        const mcpConfig = {
          mcpServers: {
            [SERVER]: {
              type: 'stdio',
              command: 'npx',
              args: ['-y', `file:${tarball}`, 'mcp'],
              env: {
                npm_config_cache: path.join(tempDir, 'npm-cache', scenario.name),
                npm_config_update_notifier: 'false',
              },
            },
          },
        };
        yield* fs.writeFileString(mcpConfigPath, JSON.stringify(mcpConfig, null, 2));

        // 3. Let Claude do the work.
        const prompt = scenario.prompt(site.url);
        yield* Console.log(`  Prompt: ${prompt}\n`);
        const session = yield* runClaude({
          prompt,
          cwd: projectDir,
          mcpConfigPath,
          model: flags.model,
          writeFiles: scenario.writeFiles === true,
        });

        // 4. Check the outcome and copy the run folders next to the results page.
        const runs = yield* findRuns(projectDir);
        const copied: Array<CopiedRun> = [];
        for (const run of runs) {
          const href = `${scenario.name}/runs/${run.jobId}`;
          yield* fs.copy(run.dir, path.join(resultsDir, href), { overwrite: true });
          copied.push({ ...run, href });
        }
        // The files the runs' upload steps named, as Claude left them in the project.
        const uploads: Array<ProjectFile> = [];
        for (const relative of uploadPathsOf(runs)) {
          const file = path.resolve(projectDir, relative);
          const inside = !path.relative(projectDir, file).startsWith('..');
          uploads.push({
            path: relative,
            bytes: inside && (yield* fs.exists(file)) ? yield* fs.readFile(file) : undefined,
          });
        }
        const checks = [
          ...commonChecks(session, runs),
          ...scenario.expect(runs, { session, uploads }),
        ];
        results.push({ name: scenario.name, prompt, projectDir, session, runs: copied, checks });

        yield* Console.log('');
        for (const check of checks) {
          yield* Console.log(`  ${check.ok ? '✓' : '✗'} ${check.name} (${check.detail})`);
        }
        if (session.sessionId) {
          yield* Console.log(`  Reopen: cd ${projectDir} && claude --resume ${session.sessionId}`);
        }
      }
      return { siteUrl: site.url, results };
    }),
  );

  // 5. The results page. Project folders stay, so `claude --resume` from the page keeps working.
  yield* fs.makeDirectory(resultsDir, { recursive: true });
  const indexPath = path.join(resultsDir, 'index.html');
  yield* fs.writeFileString(
    indexPath,
    renderResults({
      startedAt,
      model: flags.model,
      siteUrl,
      tarball: tarballName,
      resultsDir,
      scenarios: results,
    }),
  );
  if (!flags.keep) {
    yield* fs.remove(path.join(tempDir, 'pkg'), { recursive: true, force: true });
    yield* fs.remove(path.join(tempDir, 'npm-cache'), { recursive: true, force: true });
  }

  const failed = results.filter((r) => r.checks.some((check) => !check.ok));
  yield* Console.log(
    bold(`\n${results.length - failed.length}/${results.length} scenarios passed.`),
  );
  yield* Console.log(`Projects (for claude --resume): ${projectsDir}`);
  yield* Console.log(`Results: ${indexPath}`);
  return failed.length > 0 ? 1 : 0;
});

NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)), {
  teardown: (exit, onExit) =>
    Exit.isSuccess(exit)
      ? // Boundary: end with this code once output is written, as `process.exitCode` did before.
        void (process.exitCode = exit.value as number)
      : Runtime.defaultTeardown(exit, onExit),
});
