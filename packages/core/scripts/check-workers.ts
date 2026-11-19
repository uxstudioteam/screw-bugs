/*
 * Checks that @screw-bugs/core runs on Cloudflare Workers (`pnpm --filter @screw-bugs/core
 * check:workers`; `pnpm check` runs it too).
 *
 * 1. Bundles every entry of the package (`.`, `./schema`, `./core`, `./report`) for a neutral
 *    target with Workers' resolve conditions, as wrangler does. Any Node builtin (`node:fs`, `fs`,
 *    ...) or an import that does not resolve to a dependency of the package fails it.
 * 2. Runs that bundle in a fresh V8 context that has only the globals Workers have (no `process`,
 *    `Buffer`, `require` or `global`), and renders a report, a walkthrough and a PR summary with
 *    it, so no Node global is touched while the modules load or render either.
 *
 * A build tool, not part of the package, so it uses Node and rolldown directly (plain Node at a
 * boundary: the script runs the check, it is not screw-bugs code).
 */
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { rolldown } from 'rolldown';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
  name: string;
  exports: Record<string, string | Record<string, string>>;
};
const ENTRY = '\0screw-bugs-core-entry';
const builtins = new Set(builtinModules);
const isBuiltin = (id: string) => id.startsWith('node:') || builtins.has(id.split('/')[0] ?? id);

const problems: string[] = [];

const bundle = await rolldown({
  cwd: root,
  input: ENTRY,
  platform: 'neutral',
  // What wrangler resolves with for a Worker, then the usual ESM ones.
  resolve: { conditionNames: ['workerd', 'worker', 'browser', 'import', 'default'] },
  plugins: [
    {
      name: 'screw-bugs-workers-check',
      resolveId(id, importer) {
        if (id === ENTRY) return id;
        // The package's own entries, through its `exports` map: their source, so the check needs
        // no build (compiling changes no import).
        if (id === manifest.name || id.startsWith(`${manifest.name}/`)) {
          const entry = manifest.exports[`.${id.slice(manifest.name.length)}`];
          const file = typeof entry === 'object' ? entry['@screw-bugs/source'] : undefined;
          if (file === undefined) {
            problems.push(`${id} is not an entry of the package's exports`);
            return { id, external: true };
          }
          return `${root}${file.slice(2)}`;
        }
        // The package's own code may import only effect (its one dependency); effect's own
        // imports are effect's business.
        const bare = !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');
        if (
          bare &&
          importer?.startsWith(`${root}src/`) &&
          id !== 'effect' &&
          !id.startsWith('effect/')
        ) {
          problems.push(`${importer} imports "${id}", but @screw-bugs/core depends only on effect`);
          return { id, external: true };
        }
        if (isBuiltin(id)) {
          problems.push(`${importer ?? '?'} imports the Node builtin "${id}"`);
          return { id, external: true };
        }
        return null;
      },
      load(id) {
        if (id !== ENTRY) return null;
        // The package's own exports, by package name, so its `exports` map is what is checked.
        return [
          "export * as main from '@screw-bugs/core';",
          "export * as schema from '@screw-bugs/core/schema';",
          "export * as core from '@screw-bugs/core/core';",
          "export * as report from '@screw-bugs/core/report';",
        ].join('\n');
      },
    },
  ],
  onLog(level, log) {
    if (log.code === 'UNRESOLVED_IMPORT' || level === 'warn') problems.push(log.message);
  },
});
const { output } = await bundle.generate({ format: 'iife', name: 'screwBugsCore' });
await bundle.close();

if (problems.length > 0) {
  console.error(`@screw-bugs/core is not Workers-safe:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
const code = output[0].code;

/*
 * Only what a Worker has as globals (beside the language's own, which every context has).
 * https://developers.cloudflare.com/workers/runtime-apis/web-standards/
 */
const workerGlobals = {
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  structuredClone,
  atob,
  btoa,
  crypto,
  fetch,
  Request,
  Response,
  Headers,
  AbortController,
  AbortSignal,
  Event,
  EventTarget,
  performance,
  console,
  navigator: { userAgent: 'Cloudflare-Workers' },
};
const fail = (why: string): never => {
  console.error(`@screw-bugs/core workers check failed: ${why}`);
  process.exit(1);
};
const context = vm.createContext({ ...workerGlobals });
const run = (source: string, filename: string) => {
  try {
    return vm.runInContext(source, context, { filename });
  } catch (error) {
    return fail(`${filename} threw with only Workers' globals: ${String(error)}`);
  }
};
run(`${code}\nglobalThis.screwBugsCore = screwBugsCore;`, 'loading the bundle');

// A small finished run, rendered inside that context.
const render = run(
  `(() => {
    const { schema, report } = screwBugsCore;
    const job = {
      jobId: '20261119-120000-abcd',
      createdAt: '2026-11-19T12:00:00.000Z',
      spec: {
        version: 1,
        url: 'https://example.com/',
        cases: [
          {
            id: 'home',
            title: 'The home page loads',
            steps: [{ action: 'goto', url: '/' }, { action: 'expectText', text: 'Example' }],
          },
        ],
      },
    };
    const ledger = {
      jobId: job.jobId,
      state: 'finished',
      startedAt: '2026-11-19T12:00:01.000Z',
      finishedAt: '2026-11-19T12:00:05.000Z',
      cases: [{ id: 'home', status: 'passed', evidence: [] }],
    };
    const bundle = schema.reportBundleOf(job, ledger, {}, '0.0.0-workers-check');
    // As Cloud renders them: its pages are already shared, so no Share button.
    const options = { share: false };
    return {
      html: report.renderHtmlReport(bundle, options),
      walkthrough: report.renderWalkthrough(bundle, options),
      summary: report.renderPrSummary(bundle),
      keys: Object.fromEntries(Object.entries(screwBugsCore).map(([k, v]) => [k, Object.keys(v).length])),
    };
  })()`,
  'rendering a report',
);

if (!render.html.includes('home page loads')) fail('the report does not show the case');
if (!/^<!doctype html>/i.test(render.walkthrough.trimStart()))
  fail('the walkthrough is not a page');
if (/class="share-btn"/.test(render.html + render.walkthrough))
  fail('a page rendered with share: false still has the Share button');
if (!render.summary.includes('1 passed')) fail('the PR summary does not count the case');
for (const [entry, count] of Object.entries(render.keys as Record<string, number>)) {
  if (count === 0) fail(`the entry "${entry}" exports nothing`);
}

const kb = (Buffer.byteLength(code) / 1024).toFixed(0);
console.log(
  `@screw-bugs/core bundles for Workers (${kb} KiB, no Node builtins) and renders a report ` +
    `with only Workers' globals. Exports: ${Object.entries(render.keys)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')}.`,
);
