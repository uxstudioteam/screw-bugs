import { Context, Effect, FileSystem, Layer, Path, Schema } from 'effect';

const PackageJson = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  engines: Schema.Struct({ node: Schema.String }),
});

/**
 * Our own package.json: the name and version we report, and the Node versions we support, and
 * `root`, the folder it is in (where screw-bugs is installed or checked out).
 */
export class PackageInfo extends Context.Service<
  PackageInfo,
  typeof PackageJson.Type & { readonly root: string }
>()('screw-bugs/PackageInfo') {
  /**
   * Read at runtime so `engines.node` stays the single source of the minimum Node version. A
   * missing or broken package.json is a broken install, so it is a defect.
   */
  static readonly layer = Layer.effect(
    PackageInfo,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // `src/cli/` in development and `dist/cli/` when installed: package.json is two levels up.
      const file = yield* path.fromFileUrl(new URL('../../package.json', import.meta.url));
      const text = yield* fs.readFileString(file);
      const json = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageJson))(text);
      return { ...json, root: path.dirname(file) };
    }).pipe(Effect.orDie),
  );
}
