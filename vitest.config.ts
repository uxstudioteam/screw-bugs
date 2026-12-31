import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const coreSource = (module: string) =>
  fileURLToPath(new URL(`./packages/core/src/${module}/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run @screw-bugs/core from its source, as typecheck does (the `@screw-bugs/source`
    // condition in tsconfig.json), so they never need its dist/ built first.
    alias: [
      { find: /^@screw-bugs\/core$/, replacement: coreSource('core') },
      { find: /^@screw-bugs\/core\/(schema|core|report)$/, replacement: coreSource('$1') },
    ],
  },
  test: {
    include: ['test/**/*.test.ts'],
    // Never the user's own install, link service or its registry (`userHome`).
    env: { SCREW_BUGS_HOME: '/nonexistent/screw-bugs' },
  },
});
