import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { expect, layer } from '@effect/vitest';
import { Deferred, Effect, FileSystem, Layer, Path } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { listen } from '../src/cli/report-server.js';
import { detachedShareLayer } from '../src/cli/serve-reports.js';
import { SHARE_PATHS, ShareSource, ShareUnavailable } from '../src/cli/share.js';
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

/** An `app.js` that cannot be loaded, as after screw-bugs was updated under a running server. */
const broken = () => Promise.reject(new SyntaxError('does not provide an export named x'));

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))(
  'the detached report server’s share source',
  (it) => {
    it.effect('reads a run’s bundle with the project’s engine, loaded on first need', () =>
      Effect.gen(function* () {
        const root = yield* project;
        const stop = yield* Deferred.make<void>();
        const bundle = yield* ShareSource.use((source) => source.bundle(job.jobId)).pipe(
          Effect.provide(detachedShareLayer(root, stop)),
        );
        expect(bundle.jobId).toBe(job.jobId);
        expect(bundle.spec).toEqual(job.spec);
        expect(bundle.ledger.cases).toEqual(ledger.cases);
        expect(bundle.generator?.name).toBe('screw-bugs');
        expect(yield* Deferred.isDone(stop)).toBe(false);
      }),
    );

    it.effect('fails the share, not the server, for a run that is not there', () =>
      Effect.gen(function* () {
        const root = yield* project;
        const stop = yield* Deferred.make<void>();
        const result = yield* ShareSource.use((source) =>
          source.bundle('20261030-100000-bbbbbbbb' as never),
        ).pipe(Effect.provide(detachedShareLayer(root, stop)), Effect.result);
        expect(result._tag).toBe('Failure');
        expect(yield* Deferred.isDone(stop)).toBe(false);
      }),
    );

    it.effect(
      'says Share is not available, not that the run is missing, and stops, when it cannot load',
      () =>
        Effect.gen(function* () {
          const root = yield* project;
          const path = yield* Path.Path;
          const stop = yield* Deferred.make<void>();
          const failure = yield* ShareSource.use((source) => source.bundle(job.jobId)).pipe(
            Effect.provide(detachedShareLayer(root, stop, broken)),
            Effect.flip,
          );
          expect(failure).toBeInstanceOf(ShareUnavailable);
          expect(yield* Deferred.isDone(stop)).toBe(true);

          // The page of a server with that share source.
          const again = yield* Deferred.make<void>();
          const base = yield* listen(path.join(root, '.screw-bugs', 'runs'), 0).pipe(
            Effect.provide(detachedShareLayer(root, again, broken)),
          );
          const response = yield* HttpClient.HttpClient.use((client) =>
            client.execute(
              HttpClientRequest.get(`${base}${SHARE_PATHS.start}?run=${job.jobId}`, {
                headers: { 'sec-fetch-site': 'same-origin' },
              }),
            ),
          );
          expect(response.status).toBe(503);
          const page = yield* response.text;
          expect(page).toContain('Share is not available here');
          expect(page).not.toContain('No such run');
          expect(yield* Deferred.isDone(again)).toBe(true);
        }).pipe(Effect.scoped),
    );
  },
);

/**
 * The modules of `src` that `file` loads when it starts, and the packages they load, following
 * static imports and re-exports only (never `import type`, nor `import()`, which loads on need).
 */
const loadedAtStart = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = new Set<string>();
    const packages = new Set<string>();
    const pending = [path.resolve(file)];
    while (pending.length > 0) {
      const next = pending.pop()!;
      if (files.has(next)) continue;
      files.add(next);
      const text = yield* fs.readFileString(next);
      const statements = text.matchAll(
        /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gms,
      );
      for (const [, specifier] of statements) {
        if (specifier === undefined) continue;
        if (specifier.startsWith('.'))
          pending.push(path.join(path.dirname(next), specifier.replace(/\.js$/, '.ts')));
        else packages.add(specifier);
      }
    }
    const relative = [...files].map((f) => path.relative(path.resolve(), f));
    return { files: relative, packages: [...packages] };
  });

layer(NodeServices.layer)('the detached report server’s start', (it) => {
  it.effect('loads neither the CLI, the browser adapter nor the MCP server', () =>
    Effect.gen(function* () {
      const { files, packages } = yield* loadedAtStart('src/cli/main.ts');
      // The walk follows what it should: the server's own modules.
      expect(files).toContain('src/cli/report-server.ts');
      expect(files).toContain('src/cli/serve-reports.ts');
      expect(files.filter((f) => f === 'src/cli/app.ts' || f === 'src/cli/commands.ts')).toEqual(
        [],
      );
      expect(files.filter((f) => f.startsWith('src/browser-playwright/'))).toEqual([]);
      expect(
        packages.filter(
          (p) =>
            p === '@effect/platform-node' ||
            p.startsWith('playwright') ||
            p.startsWith('@modelcontextprotocol/'),
        ),
      ).toEqual([]);
    }),
  );
});
