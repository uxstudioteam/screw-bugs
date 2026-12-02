import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Console, Effect, Layer } from 'effect';
import { stampBuild } from './build-info.js';
import { PackageInfo } from './package-info.js';

/**
 * Run by `pnpm build` after the compiler (`node dist/cli/stamp-build.js`): writes
 * `dist/build-info.json`, which lets doctor tell a stale `dist/` or a server running old code.
 */
NodeRuntime.runMain(
  PackageInfo.use(({ root }) => stampBuild(root)).pipe(
    Effect.flatMap((file) => Console.log(`Stamped ${file}`)),
    Effect.provide(PackageInfo.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);
