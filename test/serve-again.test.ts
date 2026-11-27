import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, Path } from 'effect';
import { invocationFor, serveAgainCommand, serveAgainLine } from '../src/cli/serve-again.js';

layer(NodeServices.layer)('serve again', (it) => {
  it.effect('runs this copy the way it was installed', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const of = (install: Parameters<typeof invocationFor>[0], channel = 'latest' as const) =>
        invocationFor(install, 'screw-bugs', channel, path);
      expect(of({ kind: 'npx' })).toBe('npx -y screw-bugs@latest');
      expect(invocationFor({ kind: 'npx' }, 'screw-bugs', 'next', path)).toBe(
        'npx -y screw-bugs@next',
      );
      expect(of({ kind: 'unknown' })).toBe('npx -y screw-bugs@latest');
      expect(of({ kind: 'global', manager: 'npm' })).toBe('screw-bugs');
      expect(of({ kind: 'global', manager: 'pnpm' })).toBe('screw-bugs');
      expect(of({ kind: 'project', manager: 'npm', project: '/app' })).toBe('npx screw-bugs');
      expect(of({ kind: 'project', manager: 'pnpm', project: '/app' })).toBe(
        'pnpm exec screw-bugs',
      );
      expect(of({ kind: 'project', manager: 'yarn', project: '/app' })).toBe('yarn screw-bugs');
      expect(of({ kind: 'project', manager: 'bun', project: '/app' })).toBe('bunx screw-bugs');
      expect(of({ kind: 'git', root: '/src/screw-bugs' })).toBe(
        'node /src/screw-bugs/bin/screw-bugs.js',
      );
      // Quoted when the shell would read it otherwise.
      expect(of({ kind: 'git', root: "/src/it's here" })).toBe(
        "node '/src/it'\\''s here/bin/screw-bugs.js'",
      );
    }),
  );
});

describe('serve again command', () => {
  it('is status, which starts the detached server again; report --serve on Windows', () => {
    expect(serveAgainCommand('npx -y screw-bugs@latest', 'job-1', false)).toBe(
      'npx -y screw-bugs@latest status job-1',
    );
    expect(serveAgainCommand('screw-bugs', 'job-1', true)).toBe('screw-bugs report job-1 --serve');
    expect(serveAgainLine('screw-bugs status job-1')).toBe(
      "If a link doesn't open, run `screw-bugs status job-1`: it serves the run again and prints its links.",
    );
  });
});
