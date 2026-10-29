/*
 * Local end-to-end test: the real `claude` CLI uses screw-bugs, installed fresh from a packed
 * tarball, to test a fixture website with planted bugs. Uses your Claude subscription, so it is
 * never run in CI. Needs Node 24 (it runs as TypeScript through Node's type stripping).
 *
 *   pnpm e2e [--scenario <name>] [--model <model>] [--keep]
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { CaseLedger, JobRecord } from '../src/schema/index.js';
import { runClaude, SERVER } from './claude.ts';
import { renderResults, type CopiedRun, type ScenarioResult } from './results.ts';
import { commonChecks, REPORT_FILE, scenarios, type RunOnDisk } from './scenarios.ts';
import { startSite } from './site.ts';

const usage = `Usage: pnpm e2e [--scenario <name>] [--model <model>] [--keep]

  --scenario <name>  Run one scenario: ${scenarios.map((s) => s.name).join(', ')} (default: all)
  --model <model>    Model for claude (default: sonnet)
  --keep             Keep the whole temp folder (tarball, npm caches), not just the projects`;

const repoRoot = resolve(import.meta.dirname, '..');

const { values: flags } = parseArgs({
  options: {
    scenario: { type: 'string' },
    model: { type: 'string', default: 'sonnet' },
    keep: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (flags.help) {
  console.log(usage);
  process.exit(0);
}

const selected = flags.scenario ? scenarios.filter((s) => s.name === flags.scenario) : scenarios;
if (selected.length === 0) {
  console.error(`Unknown scenario "${flags.scenario}".\n\n${usage}`);
  process.exit(2);
}

const bold = (text: string) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);

const sh = (command: string, args: ReadonlyArray<string>) => {
  console.log(bold(`$ ${command} ${args.join(' ')}`));
  // Quiet unless it fails: `pnpm pack` lists every file it packs.
  const result = spawnSync(command, args, { cwd: repoRoot, encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(`${result.stdout}${result.stderr}`);
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
};

const readJson = async <A>(path: string): Promise<A | undefined> =>
  existsSync(path) ? (JSON.parse(await readFile(path, 'utf8')) as A) : undefined;

/** Every run folder the session left in the project, oldest first (job IDs sort by time). */
const findRuns = async (projectDir: string): Promise<ReadonlyArray<RunOnDisk>> => {
  const runsDir = join(projectDir, '.screw-bugs', 'runs');
  if (!existsSync(runsDir)) return [];
  const jobIds = (await readdir(runsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  return Promise.all(
    jobIds.map(async (jobId) => {
      const dir = join(runsDir, jobId);
      return {
        jobId,
        dir,
        job: await readJson<JobRecord>(join(dir, 'job.json')),
        ledger: await readJson<CaseLedger>(join(dir, 'ledger.json')),
        hasReport: existsSync(join(dir, REPORT_FILE)),
      };
    }),
  );
};

const startedAt = new Date();
const stamp = startedAt.toISOString().replace(/\..*$/, '').replaceAll(':', '-');
const resultsDir = join(repoRoot, 'e2e-results', stamp);
const tempDir = await mkdtemp(join(tmpdir(), 'screw-bugs-e2e-'));
const projectsDir = join(tempDir, 'projects');

// 1. Build and pack, exactly what `npm publish` would ship.
sh('pnpm', ['build']);
sh('pnpm', ['pack', '--pack-destination', join(tempDir, 'pkg')]);
const tarballName = (await readdir(join(tempDir, 'pkg'))).find((f) => f.endsWith('.tgz'));
if (!tarballName) throw new Error('pnpm pack wrote no tarball');
const tarball = join(tempDir, 'pkg', tarballName);

const site = await startSite();
console.log(bold(`\nFixture site at ${site.url}`));

const results: Array<ScenarioResult> = [];
try {
  for (const scenario of selected) {
    console.log(bold(`\n━━ ${scenario.name} ━━`));
    const projectDir = join(projectsDir, scenario.name);
    await mkdir(projectDir, { recursive: true });

    // 2. Start the server the way users do (`npx -y screw-bugs@latest mcp`), from the tarball and
    //    an empty npm cache of its own, so nothing installed earlier is reused. (`npx -y <path>`
    //    would run the tarball as a command; the file: spec installs it.)
    const mcpConfigPath = join(tempDir, `mcp-${scenario.name}.json`);
    const mcpConfig = {
      mcpServers: {
        [SERVER]: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', `file:${tarball}`, 'mcp'],
          env: {
            npm_config_cache: join(tempDir, 'npm-cache', scenario.name),
            npm_config_update_notifier: 'false',
          },
        },
      },
    };
    await writeFile(mcpConfigPath, JSON.stringify(mcpConfig, null, 2));

    // 3. Let Claude do the work.
    const prompt = scenario.prompt(site.url);
    console.log(`  Prompt: ${prompt}\n`);
    const session = await runClaude({ prompt, cwd: projectDir, mcpConfigPath, model: flags.model });

    // 4. Check the outcome and copy the run folders next to the results page.
    const runs = await findRuns(projectDir);
    const copied: Array<CopiedRun> = [];
    for (const run of runs) {
      const href = `${scenario.name}/runs/${run.jobId}`;
      await cp(run.dir, join(resultsDir, href), { recursive: true });
      copied.push({ ...run, href });
    }
    const checks = [...commonChecks(session, runs), ...scenario.expect(runs)];
    results.push({ name: scenario.name, prompt, projectDir, session, runs: copied, checks });

    console.log('');
    for (const check of checks) {
      console.log(`  ${check.ok ? '✓' : '✗'} ${check.name} (${check.detail})`);
    }
    if (session.sessionId) {
      console.log(`  Reopen: cd ${projectDir} && claude --resume ${session.sessionId}`);
    }
  }
} finally {
  await site.close();
}

// 5. The results page. Project folders stay, so `claude --resume` from the page keeps working.
await mkdir(resultsDir, { recursive: true });
const indexPath = join(resultsDir, 'index.html');
await writeFile(
  indexPath,
  renderResults({
    startedAt,
    model: flags.model,
    siteUrl: site.url,
    tarball: tarballName,
    resultsDir,
    scenarios: results,
  }),
);
if (!flags.keep) {
  await rm(join(tempDir, 'pkg'), { recursive: true, force: true });
  await rm(join(tempDir, 'npm-cache'), { recursive: true, force: true });
}

const failed = results.filter((r) => r.checks.some((check) => !check.ok));
console.log(bold(`\n${results.length - failed.length}/${results.length} scenarios passed.`));
console.log(`Projects (for claude --resume): ${projectsDir}`);
console.log(`Results: ${indexPath}`);
process.exitCode = failed.length > 0 ? 1 : 0;
