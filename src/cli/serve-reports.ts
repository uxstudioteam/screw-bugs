import { Deferred, Effect, type FileSystem, Layer, type Path } from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import type { JobId } from '../schema/index.js';
import { PackageInfo } from './package-info.js';
import { ShareSource, ShareUnavailable } from './share.js';
import { TailnetLive } from './tailnet.js';

/**
 * What the detached report server (`serveDetached`) shares runs with: the engine of the project
 * whose folder is `projectRoot`, and the one lookup of Tailscale for its address.
 *
 * Building the engine, and loading `app.js` with what only it needs (the browser adapter, the CLI's
 * commands, the MCP server), wait until a share first asks for a run's bundle, never at start: the
 * server mostly sleeps, and loading them up front took about 70 MB of memory for a button most runs
 * never see pressed. Node keeps the module for later shares. The bundle names the version
 * screw-bugs had when the server started (read now), the version of the code already loaded.
 *
 * Loading it can fail where loading at start would not: when screw-bugs was updated or rebuilt on
 * disk while the server ran, the new `app.js` may not fit the modules already loaded, and Node
 * keeps that failure for the life of the process. Then the share fails with `ShareUnavailable`
 * (its page says so, never that the run is missing) and `stop` is completed, for the server to
 * end, so the next command or MCP server starts a fresh one from the code now on disk. `load` is
 * for tests.
 */
export const detachedShareLayer = (
  projectRoot: string,
  stop: Deferred.Deferred<void>,
  load: () => Promise<Pick<typeof import('./app.js'), 'projectBundle'>> = () => import('./app.js'),
) =>
  Layer.effect(
    ShareSource,
    Effect.gen(function* () {
      const platform = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
      >();
      const info = yield* PackageInfo;
      const app = Effect.tryPromise(load).pipe(
        Effect.catch((cause) =>
          Deferred.succeed(stop, undefined).pipe(
            Effect.andThen(Effect.fail(new ShareUnavailable({ cause }))),
          ),
        ),
      );
      return {
        bundle: (jobId: JobId) =>
          app.pipe(
            Effect.flatMap(({ projectBundle }) => projectBundle(projectRoot, jobId, info)),
            Effect.provide(platform),
          ),
      };
    }),
  ).pipe(Layer.provide(PackageInfo.layer), Layer.merge(TailnetLive));
