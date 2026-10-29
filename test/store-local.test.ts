import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { DateTime, Effect, FileSystem, Path, Schema } from 'effect';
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
      expect(early).toMatch(/^20261029-090507-[0-9a-f]{4}$/);
      expect(late).toMatch(/^20261029-100000-[0-9a-f]{4}$/);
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
        expect(jobId).toMatch(/^20261029-090507-[0-9a-f]{4}$/);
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
});
