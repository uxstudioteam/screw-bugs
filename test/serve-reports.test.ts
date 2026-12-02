import * as NodeServices from '@effect/platform-node/NodeServices';
import { expect, layer } from '@effect/vitest';
import { Effect, FileSystem, Path } from 'effect';
import { detachedShareLayer } from '../src/cli/serve-reports.js';
import { ShareSource } from '../src/cli/share.js';
import { runFiles } from '../src/schema/index.js';
import { tempRoot } from './fakes.js';
import { job, ledger } from './share-fixture.js';

// The detached report server's Share button: the engine it reads a run with is loaded only when a
// share asks for the run, and reads it as `screw-bugs report` does.

/** A project with the fixture's job and ledger in `.screw-bugs/runs/<job>`. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* tempRoot;
  const dir = path.join(root, '.screw-bugs', 'runs', job.jobId);
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(path.join(dir, runFiles.job), JSON.stringify(job));
  yield* fs.writeFileString(path.join(dir, runFiles.ledger), JSON.stringify(ledger));
  return root;
});

layer(NodeServices.layer)('the detached report server’s share source', (it) => {
  it.effect('reads a run’s bundle with the project’s engine, loaded on first need', () =>
    Effect.gen(function* () {
      const root = yield* project;
      const bundle = yield* ShareSource.use((source) => source.bundle(job.jobId)).pipe(
        Effect.provide(detachedShareLayer(root)),
      );
      expect(bundle.jobId).toBe(job.jobId);
      expect(bundle.spec).toEqual(job.spec);
      expect(bundle.ledger.cases).toEqual(ledger.cases);
      expect(bundle.generator?.name).toBe('screw-bugs');
    }),
  );

  it.effect('fails the share, not the server, for a run that is not there', () =>
    Effect.gen(function* () {
      const root = yield* project;
      const result = yield* ShareSource.use((source) =>
        source.bundle('20261030-100000-bbbbbbbb' as never),
      ).pipe(Effect.provide(detachedShareLayer(root)), Effect.result);
      expect(result._tag).toBe('Failure');
    }),
  );
});
