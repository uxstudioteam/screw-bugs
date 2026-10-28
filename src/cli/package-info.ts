import { createRequire } from 'node:module';

interface PackageJson {
  readonly name: string;
  readonly version: string;
  readonly engines: { readonly node: string };
}

/** Read at runtime so `engines.node` stays the single source of the minimum Node version. */
export const packageInfo: PackageJson = createRequire(import.meta.url)('../../package.json');
