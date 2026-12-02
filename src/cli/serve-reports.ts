import { Effect, type FileSystem, Layer, type Path } from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import type { JobId } from '../schema/index.js';
import { ShareSource } from './share.js';
import { TailnetLive } from './tailnet.js';

/**
 * What the detached report server (`serveDetached`) shares runs with: the engine of the project
 * whose folder is `projectRoot`, and the one lookup of Tailscale for its address.
 *
 * The engine (with the browser adapter, storage, account book and renderer it is built from) is
 * loaded only when a share first asks for a run's bundle, never at start: the server mostly sleeps,
 * and loading it up front took about 70 MB of memory for a button most runs never see pressed.
 * Its module, `app.js`, is imported then (Node keeps it for later shares); a failed import fails
 * only that share.
 */
export const detachedShareLayer = (projectRoot: string) =>
  Layer.effect(
    ShareSource,
    Effect.gen(function* () {
      const platform = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
      >();
      const app = Effect.tryPromise(() => import('./app.js'));
      return {
        bundle: (jobId: JobId) =>
          app.pipe(
            Effect.flatMap(({ projectBundle }) => projectBundle(projectRoot, jobId)),
            Effect.provide(platform),
          ),
      };
    }),
  ).pipe(Layer.merge(TailnetLive));
