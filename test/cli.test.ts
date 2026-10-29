import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Clock, Console, Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import { runCli } from '../src/cli/app.js';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Operations } from '../src/cli/operations.js';
import { PackageInfo } from '../src/cli/package-info.js';
import { runUntilSignal, type SignalHost } from '../src/cli/signals.js';
import {
  type Browser,
  Engine,
  HEARTBEAT_STALE_MS,
  PROCESS_GONE,
  Storage,
} from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookLocal } from '../src/store-local/index.js';
import {
  BrowserFound,
  browserHangingAfterFirstPage,
  browserWith,
  NotifierSilent,
  storageAt,
} from './fakes.js';

const testApp = (root: string, browser: Layer.Layer<Browser>) =>
  Operations.layer(root).pipe(
    Layer.provide(Engine.layer),
    Layer.provide(
      Layer.mergeAll(
        browser,
        storageAt(root),
        AccountBookLocal(root),
        NotifierSilent,
        ReportRendererHtml,
      ),
    ),
    Layer.provideMerge(PackageInfo.layer),
    Layer.provideMerge(NodeServices.layer),
  );

const tempRoot = Effect.promise(() => mkdtemp(join(tmpdir(), 'screw-bugs-')));

const exitCodeIn = (
  root: string,
  args: ReadonlyArray<string>,
  options: { readonly env?: Record<string, string>; readonly browser?: Layer.Layer<Browser> } = {},
) =>
  Effect.gen(function* () {
    const saved = { ...process.env };
    Object.assign(process.env, options.env ?? {});
    try {
      return yield* runCli(args).pipe(
        Effect.provide(testApp(root, options.browser ?? BrowserFound)),
      );
    } finally {
      process.env = saved;
    }
  });

const exitCodeOf = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  tempRoot.pipe(Effect.flatMap((root) => exitCodeIn(root, args, { env })));

describe('cli', () => {
  it.effect('doctor exits 0 when ready', () =>
    Effect.gen(function* () {
      expect(yield* exitCodeOf(['doctor', '--json'])).toBe(ExitCode.Ok);
    }),
  );

  it.effect('stubs exit with the not-implemented code', () =>
    Effect.gen(function* () {
      for (const command of ['accounts', 'share']) {
        expect(yield* exitCodeOf([command, '--json'])).toBe(ExitCode.NotImplemented);
      }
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
      const root = yield* tempRoot;
      expect(yield* exitCodeIn(root, ['init', '--url', 'https://a.dev', '--json'])).toBe(
        ExitCode.Ok,
      );
      const config = JSON.parse(
        yield* Effect.promise(() => readFile(join(root, 'screw-bugs.json'), 'utf8')),
      );
      expect(config).toEqual({ version: 1, baseUrl: 'https://a.dev' });
      expect(yield* exitCodeIn(root, ['init', '--json'])).toBe(ExitCode.Usage);
      expect(yield* exitCodeIn(root, ['init', '--force', '--json'])).toBe(ExitCode.Ok);
    }),
  );

  it.effect('run waits for the result: 0 when every case passed, 1 otherwise', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const env = { CI: 'true' };
      yield* exitCodeIn(root, ['init', '--url', 'https://a.dev/', '--json']);
      // With baseUrl in screw-bugs.json, a bare `run` checks that the page loads.
      expect(yield* exitCodeIn(root, ['run', '--json'], { env })).toBe(ExitCode.Ok);

      const spec = join(root, 'job.json');
      yield* Effect.promise(() =>
        writeFile(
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
        ),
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

  it.effect(
    'records summary and instructions; the flags beat the spec file; status shows them',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const env = { CI: 'true' };
        yield* exitCodeIn(root, ['init', '--json']);
        const spec = join(root, 'job.json');
        yield* Effect.promise(() =>
          writeFile(
            spec,
            JSON.stringify({
              version: 1,
              url: 'https://a.dev/',
              instructions: 'From the file.',
              summary: 'Summary from the file.',
            }),
          ),
        );
        const runsDir = join(root, '.screw-bugs', 'runs');
        const newRun = (seen: ReadonlyArray<string>) =>
          Effect.promise(() => readdir(runsDir)).pipe(
            Effect.map((ids) => ids.find((id) => !seen.includes(id))!),
          );
        const specOnDisk = (jobId: string) =>
          Effect.promise(() => readFile(join(runsDir, jobId, 'job.json'), 'utf8')).pipe(
            Effect.map((text) => JSON.parse(text).spec),
          );
        const printed: Array<string> = [];
        const capture = {
          ...console,
          log: (...args: Array<unknown>) => printed.push(args.join(' ')),
        };
        const statusOf = (args: ReadonlyArray<string>) =>
          exitCodeIn(root, ['status', ...args]).pipe(
            Effect.provideService(Console.Console, capture),
            Effect.map(() => printed.at(-1)!),
          );

        expect(yield* exitCodeIn(root, ['run', '--spec', spec, '--json'], { env })).toBe(
          ExitCode.Ok,
        );
        const fromFile = yield* newRun([]);
        expect(yield* specOnDisk(fromFile)).toMatchObject({
          instructions: 'From the file.',
          summary: 'Summary from the file.',
        });

        const flags = ['--instructions', 'From the flag.', '--summary', 'Summary from the flag.'];
        expect(yield* exitCodeIn(root, ['run', '--spec', spec, ...flags, '--json'], { env })).toBe(
          ExitCode.Ok,
        );
        const fromFlag = yield* newRun([fromFile]);
        expect(yield* specOnDisk(fromFlag)).toMatchObject({
          instructions: 'From the flag.',
          summary: 'Summary from the flag.',
        });

        const status = JSON.parse(yield* statusOf([fromFlag, '--json']));
        expect(status.instructions).toBe('From the flag.');
        expect(status.summary).toEqual({ text: 'Summary from the flag.', derived: false });
        expect(status.ledger.state).toBe('finished');
        const human = (yield* statusOf([fromFlag])).split('\n');
        expect(human.slice(0, 2)).toEqual([
          'Summary: Summary from the flag.',
          'Asked: From the flag.',
        ]);

        expect(yield* exitCodeIn(root, ['run', '--url', 'https://a.dev/', '--json'], { env })).toBe(
          ExitCode.Ok,
        );
        const bare = yield* newRun([fromFile, fromFlag]);
        const derived = JSON.parse(yield* statusOf([bare, '--json']));
        expect(derived.instructions).toBeUndefined();
        expect(derived.summary).toEqual({ text: 'Checks: page loads', derived: true });
        const bareHuman = (yield* statusOf([bare])).split('\n');
        expect(bareHuman[0]).toBe('Summary: Checks: page loads');
        expect(bareHuman[1]).not.toMatch(/^Asked:/);
      }),
  );

  it.effect('report writes report.html and prints its path, or a PR summary', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = join(root, 'job.json');
      yield* Effect.promise(() =>
        writeFile(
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
        ),
      );
      const printed: Array<string> = [];
      const capture = {
        ...console,
        log: (...args: Array<unknown>) => printed.push(args.join(' ')),
      };
      const printedBy = (args: ReadonlyArray<string>) =>
        exitCodeIn(root, args, { env: { CI: 'true' } }).pipe(
          Effect.provideService(Console.Console, capture),
          Effect.map((code) => ({ code, out: printed.at(-1)! })),
        );

      const ran = yield* printedBy(['run', '--spec', spec, '--json']);
      expect(ran.code).toBe(ExitCode.TestsFailed);
      const { jobId, reportPath } = JSON.parse(ran.out);
      const expected = join(root, '.screw-bugs', 'runs', jobId, 'report.html');
      expect(reportPath).toBe(expected);

      yield* Effect.promise(() => rm(expected));
      expect(yield* printedBy(['report', jobId])).toEqual({ code: ExitCode.Ok, out: expected });
      const html = yield* Effect.promise(() => readFile(expected, 'utf8'));
      expect(html).toContain('The home page says hello.');
      expect(JSON.parse((yield* printedBy(['report', jobId, '--json'])).out)).toEqual({
        ok: true,
        path: expected,
      });

      const markdown = yield* printedBy(['report', jobId, '--format', 'markdown']);
      expect(markdown.code).toBe(ExitCode.Ok);
      expect(markdown.out).toMatch(/^### ❌ screw-bugs: 1 of 2 cases passed\n/);
      expect(markdown.out).toContain('| Says hello | ❌ Failed | Step 1 (expectText "Hi")');
      expect(markdown.out).toContain(`\`.screw-bugs/runs/${jobId}/report.html\``);

      expect(yield* exitCodeIn(root, ['report', '20990101-000000-0000', '--json'])).toBe(
        ExitCode.Usage,
      );
      expect(yield* exitCodeIn(root, ['report', jobId, '--format', 'pdf', '--json'])).toBe(
        ExitCode.Usage,
      );
    }),
  );

  it.effect('status writes the report of a run whose process died, as status reports it', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      // A ledger left running by a process that is gone: its heartbeat stopped long ago.
      const jobId = yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun({ version: 1, url: 'https://a.dev/' });
        yield* storage.writeLedger({
          jobId,
          state: 'running',
          heartbeatAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          pid: 4242,
          cases: [{ id: 'page-loads', title: 'Page loads', status: 'not_verified', evidence: [] }],
        });
        return jobId;
      }).pipe(Effect.provide(storageAt(root)));
      yield* TestClock.adjust(HEARTBEAT_STALE_MS + 1);

      const printed: Array<string> = [];
      const capture = {
        ...console,
        log: (...args: Array<unknown>) => printed.push(args.join(' ')),
      };
      const code = yield* exitCodeIn(root, ['status', jobId, '--json'], {
        env: { CI: 'true' },
      }).pipe(Effect.provideService(Console.Console, capture));
      expect(code).toBe(ExitCode.Ok);
      const { ledger, reportPath } = JSON.parse(printed.at(-1)!);
      expect(ledger).toMatchObject({ state: 'errored', error: PROCESS_GONE });
      expect(reportPath).toBe(join(root, '.screw-bugs', 'runs', jobId, 'report.html'));
      const html = yield* Effect.promise(() => readFile(reportPath, 'utf8'));
      expect(html).toContain('state-errored');
      expect(html).toContain(PROCESS_GONE);
      expect(html).toContain('The run stopped before this case.');
    }),
  );

  it.effect('run rejects an invalid spec as a usage error', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* exitCodeIn(root, ['init', '--json']);
      const spec = join(root, 'job.json');
      yield* Effect.promise(() =>
        writeFile(spec, JSON.stringify({ url: 'https://a.dev', cases: [{ id: 'x' }] })),
      );
      expect(yield* exitCodeIn(root, ['run', '--spec', spec, '--json'])).toBe(ExitCode.Usage);
      expect(yield* exitCodeIn(root, ['run', '--spec', join(root, 'nope.json'), '--json'])).toBe(
        ExitCode.Usage,
      );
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

/** Signals the test raises by hand; force exits are recorded instead of ending the process. */
const fakeSignals = () => {
  const emitter = new EventEmitter();
  const forced: Array<number> = [];
  const host: SignalHost = {
    on: (signal, listener) => emitter.on(signal, listener),
    off: (signal, listener) => emitter.off(signal, listener),
    forceExit: (code) => void forced.push(code),
    tell: () => {},
  };
  return { host, forced, raise: (signal: 'SIGINT' | 'SIGTERM') => emitter.emit(signal) };
};

describe('cli signals', () => {
  it('Ctrl+C during run stops the job, writes its final ledger and exits 130', async () => {
    const root = await mkdtemp(join(tmpdir(), 'screw-bugs-'));
    // Without a terminal, run needs screw-bugs.json.
    await writeFile(join(root, 'screw-bugs.json'), JSON.stringify({ version: 1 }));
    const spec = join(root, 'job.json');
    await writeFile(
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
    const signals = fakeSignals();
    let ended = false;
    const code = runUntilSignal(
      runCli(['run', '--spec', spec, '--json']).pipe(
        Effect.provide(testApp(root, browserHangingAfterFirstPage({ texts: ['Hello'] }))),
      ),
      signals.host,
    ).finally(() => (ended = true));

    // Once the first case has its result, the run is stuck opening the second one.
    const runs = join(root, '.screw-bugs', 'runs');
    const ledgerFile = async () => {
      const [jobId] = await readdir(runs).catch(() => []);
      if (!jobId) return undefined;
      return JSON.parse(await readFile(join(runs, jobId, 'ledger.json'), 'utf8').catch(() => '{}'));
    };
    while ((await ledgerFile())?.cases?.[0]?.status !== 'passed') {
      if (ended) throw new Error(`run ended early with exit code ${await code}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    signals.raise('SIGINT');
    expect(await code).toBe(ExitCode.Interrupted);
    expect(signals.forced).toEqual([]);
    const ledger = await ledgerFile();
    expect(ledger).toMatchObject({
      state: 'errored',
      error: 'Stopped before finishing (interrupted).',
    });
    expect(ledger.cases.map((c: { status: string }) => c.status)).toEqual([
      'passed',
      'not_verified',
    ]);
    // The report is written before the final ledger, so it is there as soon as the ledger ends.
    const [jobId] = await readdir(runs);
    const html = await readFile(join(runs, jobId!, 'report.html'), 'utf8');
    expect(html).toContain('state-errored');
    expect(html).toContain('Stopped before finishing (interrupted).');
  });

  it('a second signal quits at once, without waiting for cleanup', async () => {
    const signals = fakeSignals();
    let finishCleanup = () => {};
    const cleanup = new Promise<void>((resolve) => (finishCleanup = resolve));
    const code = runUntilSignal(
      Effect.never.pipe(Effect.onInterrupt(() => Effect.promise(() => cleanup))),
      signals.host,
    );
    signals.raise('SIGTERM');
    expect(signals.forced).toEqual([]);
    signals.raise('SIGINT');
    expect(signals.forced).toEqual([ExitCode.Interrupted]);
    finishCleanup();
    expect(await code).toBe(ExitCode.Interrupted);
  });
});
