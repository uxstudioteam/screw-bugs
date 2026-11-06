import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, FileSystem, Path, Schema } from 'effect';
import { Base64 } from 'effect/encoding';
import {
  fontFaces,
  GEIST_MONO_VARIABLE,
  GEIST_VARIABLE,
  GEIST_VERSION,
} from '../src/report/fonts.js';
import { REPORT_CSP } from '../src/report/html.js';
import { WALKTHROUGH_CSP } from '../src/report/walkthrough.js';

const GeistPackage = Schema.Struct({ version: Schema.String });

/** The repository's folder. */
const repo = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.dirname(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))));
});

/** The installed `geist` package's folder. */
const geist = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* repo, 'node_modules', 'geist');
});

layer(NodeServices.layer)('embedded fonts', (it) => {
  it.effect('are the installed geist package’s files, so they cannot silently go stale', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* geist;
      const { version } = yield* fs
        .readFileString(path.join(root, 'package.json'))
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(GeistPackage))));
      // Out of date: run `pnpm fonts`.
      expect(GEIST_VERSION).toBe(version);
      const file = (name: string) =>
        fs.readFile(path.join(root, 'dist', 'fonts', name)).pipe(Effect.map(Base64.encode));
      expect(GEIST_VARIABLE).toBe(yield* file('geist-sans/Geist-Variable.woff2'));
      expect(GEIST_MONO_VARIABLE).toBe(yield* file('geist-mono/GeistMono-Variable.woff2'));
    }),
  );

  it.effect('carry the OFL’s whole text in the module that ships them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const licence = (yield* fs.readFileString(path.join(yield* geist, 'LICENSE.txt'))).trim();
      const module = yield* fs.readFileString(path.join(yield* repo, 'src', 'report', 'fonts.ts'));
      const commented = licence
        .split('\n')
        .map((line) => ` * ${line}`.trimEnd())
        .join('\n');
      expect(module).toContain(commented);
      expect(module).toContain('do not edit');
    }),
  );
});

describe('embedded fonts', () => {
  it('are Geist and Geist Mono, inline, with the licence notice; the policies allow only those', () => {
    expect(fontFaces).toContain('font-family: "Geist";');
    expect(fontFaces).toContain('font-family: "Geist Mono";');
    expect(fontFaces).toContain('SIL Open Font License 1.1');
    expect(fontFaces.match(/src: url\(data:font\/woff2;base64,/g)).toHaveLength(2);
    for (const csp of [REPORT_CSP, WALKTHROUGH_CSP]) expect(csp).toContain('font-src data:;');
  });
});
