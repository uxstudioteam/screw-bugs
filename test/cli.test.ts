import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Console, Effect, Layer } from 'effect';
import { runCli } from '../src/cli/app.js';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Operations } from '../src/cli/operations.js';
import { type Browser, Engine } from '../src/core/index.js';
import { AccountBookLocal, StorageLocal } from '../src/store-local/index.js';
import { BrowserFound, browserWith, NotifierSilent } from './fakes.js';

const testApp = (root: string, browser: Layer.Layer<Browser>) =>
  Layer.mergeAll(
    Operations.layer(root).pipe(
      Layer.provide(Engine.layer),
      Layer.provide(
        Layer.mergeAll(browser, StorageLocal(root), AccountBookLocal(root), NotifierSilent),
      ),
    ),
    NodeServices.layer,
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
      for (const command of ['accounts', 'report', 'share']) {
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
