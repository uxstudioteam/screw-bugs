import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { DateTime, Effect, FileSystem, Path, Random, Schema } from 'effect';
import { TestClock } from 'effect/testing';
import { HEARTBEAT_STALE_MS, Storage } from '../src/core/index.js';
import { CaseLedger, JobRecord, type JobId } from '../src/schema/index.js';
import { ensureDataDir, newJobId } from '../src/store-local/index.js';
import { storageAt, tempRoot } from './fakes.js';

const spec = { version: 1, url: 'https://a.dev' } as const;

const readText = (file: string) => FileSystem.FileSystem.use((fs) => fs.readFileString(file));

const heartbeatNow = DateTime.now.pipe(Effect.map(DateTime.formatIso));

describe('store-local', () => {
  it.effect('creates a data directory that ignores itself', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const dir = yield* ensureDataDir(root);
      expect(dir).toBe(path.join(root, '.screw-bugs'));
      expect(yield* readText(path.join(dir, '.gitignore'))).toBe('*\n');
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('makes job IDs from the clock that sort by time and are safe folder names', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 9, 29, 9, 5, 7));
      const early = yield* newJobId;
      yield* TestClock.setTime(Date.UTC(2026, 9, 29, 10, 0, 0));
      const late = yield* newJobId;
      expect(early).toMatch(/^20261029-090507-[0-9a-f]{8}$/);
      expect(late).toMatch(/^20261029-100000-[0-9a-f]{8}$/);
      expect([late, early].sort()).toEqual([early, late]);
    }),
  );

  it.effect('keeps a run in its own folder: job.json, ledger.json and evidence/', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* TestClock.setTime(Date.UTC(2026, 9, 29, 9, 5, 7, 250));
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun(spec);
        expect(jobId).toMatch(/^20261029-090507-[0-9a-f]{8}$/);
        const dir = storage.runDir(jobId);
        expect(dir).toBe(path.join(root, '.screw-bugs', 'runs', jobId));
        expect(yield* readText(path.join(root, '.screw-bugs', '.gitignore'))).toBe('*\n');
        const job = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JobRecord))(
          yield* readText(path.join(dir, 'job.json')),
        );
        expect(job).toMatchObject({ jobId, spec, createdAt: '2026-10-29T09:05:07.250Z' });
        expect((yield* fs.stat(path.join(dir, 'evidence'))).type).toBe('Directory');
        expect(storage.evidencePath(jobId, 'a.png')).toBe(path.join(dir, 'evidence', 'a.png'));

        const ledger = {
          jobId,
          state: 'finished',
          cases: [{ id: 'a', title: 'A', status: 'passed', evidence: ['evidence/a.png'] }],
        } as const;
        yield* storage.writeLedger(ledger);
        expect(yield* storage.readLedger(jobId)).toEqual(ledger);
        // No temporary files are left behind by the atomic write.
        expect([...(yield* fs.readDirectory(dir))].sort()).toEqual([
          'evidence',
          'job.json',
          'ledger.json',
        ]);
      }).pipe(Effect.provide(storageAt(root)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('draws a new ID when the one it drew is taken, and never overwrites a run', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* TestClock.setTime(Date.UTC(2026, 9, 29, 9, 5, 7));
      // Two stores, as two processes (the CLI and the MCP server) would have.
      const create = (
        url: string,
        random: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
      ) =>
        Effect.gen(function* () {
          return yield* (yield* Storage).createRun({ version: 1, url });
        }).pipe(random, Effect.provide(storageAt(root)));
      const readUrl = (jobId: JobId) =>
        Effect.gen(function* () {
          return (yield* (yield* Storage).readJob(jobId)).spec.url;
        }).pipe(Effect.provide(storageAt(root)));

      // The same seed draws the same suffix in the same second: the second job's first ID is
      // the first job's, so it must draw again.
      const seeded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Random.withSeed(effect, 'collide');
      const first = yield* create('https://first.dev', seeded);
      const second = yield* create('https://second.dev', seeded);
      expect(yield* seeded(newJobId)).toBe(first);
      expect(second).not.toBe(first);
      expect(second).toMatch(/^20261029-090507-[0-9a-f]{8}$/);
      expect(yield* readUrl(first)).toBe('https://first.dev');
      expect(yield* readUrl(second)).toBe('https://second.dev');

      // A generator stuck on one value gives up with an error rather than writing over the run.
      const stuck = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideService(effect, Random.Random, {
          nextIntUnsafe: () => 0,
          nextDoubleUnsafe: () => 0.5,
        });
      const taken = yield* create('https://taken.dev', stuck);
      const failed = yield* Effect.flip(create('https://again.dev', stuck));
      expect(failed).toMatchObject({ _tag: 'StorageFailed' });
      expect(yield* readUrl(taken)).toBe('https://taken.dev');
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('reads ledgers written by another storage instance, as another process would', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const jobId = yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun(spec);
        const heartbeatAt = yield* heartbeatNow;
        yield* storage.writeLedger({ jobId, state: 'running', heartbeatAt, cases: [] });
        return jobId;
      }).pipe(Effect.provide(storageAt(root)));
      const ledger = yield* Effect.gen(function* () {
        return yield* (yield* Storage).readLedger(jobId);
      }).pipe(Effect.provide(storageAt(root)));
      expect(ledger.state).toBe('running');
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('reports a job whose heartbeat went stale as errored, and leaves the file alone', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun(spec);
        yield* storage.writeLedger({
          jobId,
          state: 'running',
          heartbeatAt: yield* heartbeatNow,
          pid: 4242,
          cases: [
            { id: 'a', title: 'A', status: 'passed', evidence: [] },
            { id: 'b', title: 'B', status: 'not_verified', evidence: [] },
          ],
        });

        yield* TestClock.adjust(HEARTBEAT_STALE_MS);
        expect((yield* storage.readLedger(jobId)).state).toBe('running');

        yield* TestClock.adjust(1);
        const ledger = yield* storage.readLedger(jobId);
        expect(ledger).toMatchObject({
          state: 'errored',
          error: 'The process running this job stopped unexpectedly.',
        });
        expect(ledger.cases.map((c) => [c.status, c.reason])).toEqual([
          ['passed', undefined],
          ['not_verified', 'The run stopped before this case.'],
        ]);
        expect((yield* storage.listRuns(10))[0]?.ledger).toEqual(ledger);

        const onDisk = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CaseLedger))(
          yield* readText(path.join(storage.runDir(jobId), 'ledger.json')),
        );
        expect(onDisk.state).toBe('running');
      }).pipe(Effect.provide(storageAt(root)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('reports a queued or running ledger without a heartbeat as errored', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun(spec);
        yield* storage.writeLedger({ jobId, state: 'queued', cases: [] });
        expect((yield* storage.readLedger(jobId)).state).toBe('errored');
      }).pipe(Effect.provide(storageAt(root)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('keeps instructions and summary in job.json and reads them back', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const instructions = 'make sure signing in still works';
      const summary = 'Signing in with a test account reaches the dashboard.';
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun({ ...spec, instructions, summary });
        const onDisk = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JobRecord))(
          yield* readText(path.join(storage.runDir(jobId), 'job.json')),
        );
        expect(onDisk.spec).toMatchObject({ instructions, summary });
        expect((yield* storage.readJob(jobId)).spec).toMatchObject({ instructions, summary });
        expect((yield* Effect.flip(storage.readJob('20990101-000000-0000' as JobId)))._tag).toBe(
          'RunNotFound',
        );
      }).pipe(Effect.provide(storageAt(root)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('reports a missing run as RunNotFound', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const error = yield* Effect.gen(function* () {
        return yield* Effect.flip((yield* Storage).readLedger('20990101-000000-0000' as JobId));
      }).pipe(Effect.provide(storageAt(root)));
      expect(error._tag).toBe('RunNotFound');
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect('lists runs newest first and skips folders that are not runs', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        expect(yield* storage.listRuns(10)).toEqual([]);
        const first = yield* storage.createRun(spec);
        // IDs have one-second resolution; move the clock on so the order is decided by time.
        yield* TestClock.adjust('1100 millis');
        const second = yield* storage.createRun({ ...spec, url: 'https://b.dev' });
        yield* storage.writeLedger({ jobId: second, state: 'finished', cases: [] });
        yield* fs.makeDirectory(path.join(root, '.screw-bugs', 'runs', 'stray'), {
          recursive: true,
        });
        const runs = yield* storage.listRuns(10);
        expect(runs.map((r) => r.job.jobId)).toEqual([second, first]);
        expect(runs[0]?.ledger?.state).toBe('finished');
        expect(runs[1]?.ledger).toBeUndefined();
        expect((yield* storage.listRuns(1)).length).toBe(1);
      }).pipe(Effect.provide(storageAt(root)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  it.effect("finds the run's own report first, and its own write replaces an interrupted one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        const jobId = yield* storage.createRun(spec);
        const dir = storage.runDir(jobId);
        const own = path.join(dir, 'report.html');
        const interrupted = path.join(dir, 'report-interrupted.html');
        expect(yield* storage.findReport(jobId)).toBeUndefined();

        // A status read writes (and may rewrite) only the interrupted report.
        expect(yield* storage.writeInterruptedReport(jobId, '<p>gone</p>')).toBe(interrupted);
        expect(yield* storage.writeInterruptedReport(jobId, '<p>gone again</p>')).toBe(interrupted);
        expect(yield* storage.findReport(jobId)).toBe(interrupted);
        expect(yield* fs.exists(own)).toBe(false);

        // The run's own report wins, and the interrupted one goes.
        expect(yield* storage.writeReport(jobId, '<p>final</p>')).toBe(own);
        expect(yield* storage.findReport(jobId)).toBe(own);
        expect(yield* fs.exists(interrupted)).toBe(false);

        // An interrupted report written after it never hides or touches it.
        yield* storage.writeInterruptedReport(jobId, '<p>late</p>');
        expect(yield* storage.findReport(jobId)).toBe(own);
        expect(yield* readText(own)).toBe('<p>final</p>');
      }).pipe(Effect.provide(storageAt(root)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
