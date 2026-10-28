import { join } from 'node:path';
import { Effect, Layer } from 'effect';
import { NotImplemented, Storage } from '../core/index.js';
import { runsDir } from './paths.js';

/** Runs and evidence on disk: one directory per job under `.screw-bugs/runs/`. */
export const StorageLocal = (projectRoot: string) =>
  Layer.succeed(Storage, {
    createRun: () => Effect.fail(new NotImplemented({ feature: 'Saving runs' })),
    readLedger: () => Effect.fail(new NotImplemented({ feature: 'Reading run ledgers' })),
    writeLedger: () => Effect.fail(new NotImplemented({ feature: 'Writing run ledgers' })),
    runDir: (jobId) => join(runsDir(projectRoot), jobId),
  });
