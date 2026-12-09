import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect';
import { Operations } from '../src/cli/operations.js';
import { PackageInfo } from '../src/cli/package-info.js';
import {
  AGENTS,
  type AgentId,
  detectAgents,
  entryToAdd,
  type Download,
  launchFor,
  mergeCodexConfig,
  mergeJsonConfig,
  mergeOpencodeConfig,
  PlaywrightDownloads,
  Setup,
} from '../src/cli/setup.js';
import type { DoctorReport } from '../src/schema/index.js';
import { tempRoot } from './fakes.js';

const agent = (id: AgentId) => AGENTS.find((a) => a.id === id) ?? AGENTS[0]!;

const launch = { command: 'npx', args: ['-y', 'screw-bugs@next', 'mcp'] };

describe('launchFor', () => {
  it('follows the channel of the running version', () => {
    expect(launchFor('screw-bugs', '0.1.0', 'cursor', false)).toEqual({
      command: 'npx',
      args: ['-y', 'screw-bugs@latest', 'mcp'],
    });
    expect(launchFor('screw-bugs', '0.1.1-next.7.g9faa064', 'codex', false).args[1]).toBe(
      'screw-bugs@next',
    );
  });

  it('wraps npx in cmd /c for Claude Code on Windows only', () => {
    expect(launchFor('screw-bugs', '0.1.0', 'claude', true)).toEqual({
      command: 'cmd',
      args: ['/c', 'npx', '-y', 'screw-bugs@latest', 'mcp'],
    });
    expect(launchFor('screw-bugs', '0.1.0', 'vscode', true).command).toBe('npx');
  });
});

describe('mergeJsonConfig', () => {
  it('adds the server to a missing or empty file', () => {
    for (const text of [undefined, '', '  \n']) {
      const merged = mergeJsonConfig(text, 'mcpServers', 'screw-bugs', launch);
      expect(merged.change).toBe('added');
      expect(merged.change !== 'unreadable' && JSON.parse(merged.text)).toEqual({
        mcpServers: { 'screw-bugs': { command: 'npx', args: ['-y', 'screw-bugs@next', 'mcp'] } },
      });
    }
  });

  it("keeps other servers, other keys and the entry's own keys; VS Code's gets a type", () => {
    const text = JSON.stringify({
      inputs: [],
      servers: {
        other: { command: 'x' },
        'screw-bugs': { command: 'npx', args: ['-y', 'screw-bugs@latest', 'mcp'], env: { A: '1' } },
      },
    });
    const merged = mergeJsonConfig(text, 'servers', 'screw-bugs', launch);
    expect(merged.change).toBe('updated');
    expect(merged.change !== 'unreadable' && JSON.parse(merged.text)).toEqual({
      inputs: [],
      servers: {
        other: { command: 'x' },
        'screw-bugs': {
          command: 'npx',
          args: ['-y', 'screw-bugs@next', 'mcp'],
          env: { A: '1' },
          type: 'stdio',
        },
      },
    });
    const again = merged.change !== 'unreadable' ? merged.text : '';
    expect(mergeJsonConfig(again, 'servers', 'screw-bugs', launch)).toEqual({
      change: 'unchanged',
      text: again,
    });
  });

  it('turns an existing remote entry into a local one', () => {
    const text = JSON.stringify({
      mcpServers: {
        'screw-bugs': {
          type: 'http',
          url: 'https://example.com/mcp',
          headers: {},
          env: { A: '1' },
        },
      },
    });
    const merged = mergeJsonConfig(text, 'mcpServers', 'screw-bugs', launch);
    expect(merged.change !== 'unreadable' && JSON.parse(merged.text)).toEqual({
      mcpServers: {
        'screw-bugs': {
          env: { A: '1' },
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'screw-bugs@next', 'mcp'],
        },
      },
    });
  });

  it("sets the folder to start in when the launch names one, replacing the entry's own", () => {
    const pinned = { ...launch, cwd: '/work/app' };
    const added = mergeJsonConfig(undefined, 'mcpServers', 'screw-bugs', pinned);
    expect(added.change !== 'unreadable' && JSON.parse(added.text)).toEqual({
      mcpServers: {
        'screw-bugs': { command: 'npx', args: ['-y', 'screw-bugs@next', 'mcp'], cwd: '/work/app' },
      },
    });
    const moved = JSON.stringify({
      mcpServers: { 'screw-bugs': { command: 'npx', args: launch.args, cwd: '/old', env: {} } },
    });
    const updated = mergeJsonConfig(moved, 'mcpServers', 'screw-bugs', pinned);
    expect(updated.change).toBe('updated');
    expect(updated.change !== 'unreadable' && JSON.parse(updated.text)).toEqual({
      mcpServers: {
        'screw-bugs': { command: 'npx', args: launch.args, cwd: '/work/app', env: {} },
      },
    });
    expect(
      updated.change !== 'unreadable' &&
        mergeJsonConfig(updated.text, 'mcpServers', 'screw-bugs', pinned).change,
    ).toBe('unchanged');
  });

  it('leaves alone what is not a plain JSON object of the expected shape', () => {
    for (const text of [
      '// comment\n{}',
      '[]',
      '{"mcpServers": []}',
      '{"mcpServers": {"screw-bugs": "x"}}',
    ]) {
      expect(mergeJsonConfig(text, 'mcpServers', 'screw-bugs', launch).change).toBe('unreadable');
    }
  });
});

describe('mergeCodexConfig', () => {
  it('appends a table, keeping the rest as written', () => {
    expect(mergeCodexConfig(undefined, 'screw-bugs', launch)).toEqual({
      change: 'added',
      text: '[mcp_servers.screw-bugs]\ncommand = "npx"\nargs = ["-y", "screw-bugs@next", "mcp"]\n',
    });
    expect(mergeCodexConfig('model = "o3" # mine\n', 'screw-bugs', launch)).toEqual({
      change: 'added',
      text: 'model = "o3" # mine\n\n[mcp_servers.screw-bugs]\ncommand = "npx"\nargs = ["-y", "screw-bugs@next", "mcp"]\n',
    });
  });

  it("updates the table's command and args only, and knows when nothing changes", () => {
    const text = [
      '[mcp_servers."screw-bugs"]',
      'args = [ "-y", "screw-bugs@latest", "mcp" ]',
      'startup_timeout_sec = 30',
      '',
      '[mcp_servers.screw-bugs.env]',
      'A = "1"',
      '',
    ].join('\n');
    const merged = mergeCodexConfig(text, 'screw-bugs', launch);
    expect(merged).toEqual({
      change: 'updated',
      text: [
        '[mcp_servers."screw-bugs"]',
        'command = "npx"',
        'args = ["-y", "screw-bugs@next", "mcp"]',
        'startup_timeout_sec = 30',
        '',
        '[mcp_servers.screw-bugs.env]',
        'A = "1"',
        '',
      ].join('\n'),
    });
    const again = merged.change !== 'unreadable' ? merged.text : '';
    expect(mergeCodexConfig(again, 'screw-bugs', launch)).toEqual({
      change: 'unchanged',
      text: again,
    });
  });

  it('keeps Windows line endings', () => {
    const merged = mergeCodexConfig('model = "o3"\r\n', 'screw-bugs', launch);
    expect(merged.change !== 'unreadable' && merged.text).toBe(
      'model = "o3"\r\n\r\n[mcp_servers.screw-bugs]\r\ncommand = "npx"\r\nargs = ["-y", "screw-bugs@next", "mcp"]\r\n',
    );
  });

  it('leaves alone what it cannot edit as lines', () => {
    for (const text of [
      'mcp_servers.screw-bugs.command = "npx"\n',
      '[mcp_servers]\nscrew-bugs = { command = "npx" }\n',
      '[mcp_servers.screw-bugs]\nargs = [\n  "x",\n]\n',
      '[mcp_servers.screw-bugs]\n[mcp_servers.screw-bugs]\n',
    ]) {
      expect(mergeCodexConfig(text, 'screw-bugs', launch).change).toBe('unreadable');
    }
  });

  it('never takes text inside strings or arrays for a table or key', () => {
    const header = '[mcp_servers.screw-bugs]';
    for (const text of [
      `notes = """\n${header}\ncommand = "x"\n"""\n`,
      `notes = '''\n${header}\n'''\n`,
      `notes = """a \\""" still\n${header}\n"""\n`,
      `list = [\n  ["a"],\n  "${header}",\n]\n`,
    ]) {
      const merged = mergeCodexConfig(text, 'screw-bugs', launch);
      expect(merged.change).toBe('added');
      expect(merged.change !== 'unreadable' && merged.text.startsWith(text)).toBe(true);
    }
  });

  it('ends the table at the next header, not at an array line starting with [', () => {
    const text = '[mcp_servers.screw-bugs]\nenv_vars = [\n  ["A"],\n]\nargs = ["x"]\n';
    const merged = mergeCodexConfig(text, 'screw-bugs', launch);
    expect(merged.change !== 'unreadable' && merged.text).toBe(
      '[mcp_servers.screw-bugs]\ncommand = "npx"\nenv_vars = [\n  ["A"],\n]\nargs = ["-y", "screw-bugs@next", "mcp"]\n',
    );
  });

  it('knows the table under any quoting, and refuses what a table would clash with', () => {
    for (const spelling of [
      '["mcp_servers"."screw-bugs"]',
      "['mcp_servers'.'screw-bugs']",
      '[ mcp_servers . "screw-bugs" ] # mine',
    ]) {
      expect(mergeCodexConfig(`${spelling}\nargs = ["x"]\n`, 'screw-bugs', launch).change).toBe(
        'updated',
      );
    }
    for (const text of [
      '[[mcp_servers]]\nname = "a"\n',
      '[[mcp_servers.screw-bugs]]\n',
      'mcp_servers = { other = { command = "x" } }\n',
      '"mcp_servers".screw-bugs.command = "npx"\n',
      '[mcp_servers.screw-bugs]\ncommand = """\nnpx\n"""\n',
    ]) {
      expect(mergeCodexConfig(text, 'screw-bugs', launch).change).toBe('unreadable');
    }
  });

  it('updates quoted command and args keys in place, never adding a second one', () => {
    const merged = mergeCodexConfig(
      '[mcp_servers.screw-bugs]\n"command" = "old"\n\'args\' = ["old"]\n',
      'screw-bugs',
      launch,
    );
    expect(merged.change !== 'unreadable' && merged.text).toBe(
      '[mcp_servers.screw-bugs]\ncommand = "npx"\nargs = ["-y", "screw-bugs@next", "mcp"]\n',
    );
  });

  it('leaves alone a table for a remote server', () => {
    const text = '[mcp_servers.screw-bugs]\nurl = "https://example.com/mcp"\n';
    expect(mergeCodexConfig(text, 'screw-bugs', launch).change).toBe('unreadable');
  });

  it('leaves alone a file with an escape in a key', () => {
    const text = '["mcp_servers"."screw\\u002dbugs"]\ncommand = "npx"\n';
    expect(mergeCodexConfig(text, 'screw-bugs', launch).change).toBe('unreadable');
  });

  it('compares values without ignoring the spaces inside their strings', () => {
    const args = 'args = ["-y", "screw-bugs@next", "mcp"]';
    const same = `[mcp_servers.screw-bugs]\ncommand="npx"  # mine\nargs = [ "-y","screw-bugs@next" , "mcp" ]\n`;
    expect(mergeCodexConfig(same, 'screw-bugs', launch).change).toBe('unchanged');
    for (const text of [
      `[mcp_servers.screw-bugs]\ncommand = "n p x"\n${args}\n`,
      '[mcp_servers.screw-bugs]\ncommand = "npx"\nargs = ["-y", "screw-bugs@next", "m c p"]\n',
    ]) {
      expect(mergeCodexConfig(text, 'screw-bugs', launch).change).toBe('updated');
    }
  });

  it('ignores other servers that mention screw-bugs in their values', () => {
    const text = '[mcp_servers.other]\nargs = ["screw-bugs"]\n';
    expect(mergeCodexConfig(text, 'screw-bugs', launch).change).toBe('added');
  });
});

describe('mergeOpencodeConfig', () => {
  const command = ['npx', '-y', 'screw-bugs@next', 'mcp'];

  it('gives a new file the layout every OpenCode reads', () => {
    const merged = mergeOpencodeConfig(undefined, 'screw-bugs', launch);
    expect(merged.change).toBe('added');
    expect(merged.change !== 'unreadable' && JSON.parse(merged.text)).toEqual({
      mcp: { 'screw-bugs': { type: 'local', command } },
    });
  });

  it("keeps the file's layout, its other keys and the entry's own", () => {
    const text = JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        servers: {
          other: { type: 'local', command: ['x'] },
          'screw-bugs': {
            type: 'remote',
            url: 'https://example.com/mcp',
            oauth: {},
            enabled: true,
          },
        },
      },
    });
    const merged = mergeOpencodeConfig(text, 'screw-bugs', launch);
    expect(merged.change).toBe('updated');
    expect(merged.change !== 'unreadable' && JSON.parse(merged.text)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        servers: {
          other: { type: 'local', command: ['x'] },
          'screw-bugs': { enabled: true, type: 'local', command },
        },
      },
    });
    const again = merged.change !== 'unreadable' ? merged.text : '';
    expect(mergeOpencodeConfig(again, 'screw-bugs', launch)).toEqual({
      change: 'unchanged',
      text: again,
    });
    const flat = JSON.stringify({ mcp: { other: { type: 'local', command: ['x'] } } });
    const added = mergeOpencodeConfig(flat, 'screw-bugs', launch);
    expect(added.change !== 'unreadable' && JSON.parse(added.text)).toEqual({
      mcp: {
        other: { type: 'local', command: ['x'] },
        'screw-bugs': { type: 'local', command },
      },
    });
  });

  it('takes a server named servers for a server, not for the map of servers', () => {
    const text = JSON.stringify({ mcp: { servers: { type: 'local', command: ['x'] } } });
    const merged = mergeOpencodeConfig(text, 'screw-bugs', launch);
    expect(merged.change !== 'unreadable' && JSON.parse(merged.text)).toEqual({
      mcp: {
        servers: { type: 'local', command: ['x'] },
        'screw-bugs': { type: 'local', command },
      },
    });
  });

  it('leaves alone what is not plain JSON of the expected shape', () => {
    for (const text of ['// mine\n{}', '{"mcp": []}', '{"mcp": {"servers": 1}}']) {
      expect(mergeOpencodeConfig(text, 'screw-bugs', launch).change).toBe('unreadable');
    }
  });
});

describe('entryToAdd', () => {
  it('is the TOML table for Codex and the JSON entry for the others', () => {
    const codex = agent('codex');
    expect(entryToAdd(codex, launch)).toBe(
      '[mcp_servers.screw-bugs]\ncommand = "npx"\nargs = ["-y", "screw-bugs@next", "mcp"]',
    );
    const vscode = agent('vscode');
    expect(entryToAdd(vscode, launch)).toBe(
      '"screw-bugs": {"type":"stdio","command":"npx","args":["-y","screw-bugs@next","mcp"]}',
    );
    expect(entryToAdd(agent('antigravity'), { ...launch, cwd: '/work/app' })).toBe(
      '"screw-bugs": {"command":"npx","args":["-y","screw-bugs@next","mcp"],"cwd":"/work/app"}',
    );
  });
});

const failing = (id: string): DoctorReport => ({
  ok: false,
  checks: [
    { id: 'browser', ok: id !== 'browser', detail: '' },
    { id: 'video', ok: id !== 'video', detail: '' },
  ],
});
const ready: DoctorReport = { ok: true, checks: [{ id: 'video', ok: true, detail: '' }] };

/** `Setup` on fake doctor reports (one per call, the last repeated) and fake downloads. */
const setupWith = (
  root: string,
  reports: ReadonlyArray<DoctorReport>,
  downloaded: Array<Download>,
) => {
  let calls = 0;
  const operations = {
    doctor: Effect.sync(() => reports[Math.min(calls++, reports.length - 1)] ?? ready),
    init: () => Effect.succeed({ path: `${root}/screw-bugs.json` }),
  } as unknown as Operations['Service'];
  return Setup.layer(root).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Operations, operations),
        Layer.succeed(PlaywrightDownloads, {
          download: (what) => Effect.sync(() => (downloaded.push(what), true)),
        }),
        PackageInfo.layer,
      ),
    ),
  );
};

layer(NodeServices.layer)('setup', (it) => {
  it.effect('downloads what doctor finds missing, then checks again', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const downloaded: Array<Download> = [];
      const result = yield* Setup.use((setup) =>
        setup.run({ agents: ['claude'], downloads: true, quiet: true }),
      ).pipe(Effect.provide(setupWith(root, [failing('video'), ready], downloaded)));
      expect(downloaded).toEqual(['ffmpeg']);
      expect(result.downloads).toEqual([{ what: 'ffmpeg', ok: true }]);
      expect(result.doctor).toEqual(ready);
    }),
  );

  it.effect('downloads Chromium only without a browser, and nothing with downloads off', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const downloaded: Array<Download> = [];
      yield* Setup.use((setup) =>
        setup.run({ agents: ['claude'], downloads: true, quiet: true }),
      ).pipe(Effect.provide(setupWith(root, [failing('browser'), ready], downloaded)));
      expect(downloaded).toEqual(['chromium']);
      const result = yield* Setup.use((setup) =>
        setup.run({ agents: ['claude'], downloads: false, quiet: true }),
      ).pipe(Effect.provide(setupWith(root, [failing('video')], downloaded)));
      expect(downloaded).toEqual(['chromium']);
      expect(result.doctor.ok).toBe(false);
    }),
  );

  it.effect('finds agents by their folder in the project or their command on the PATH', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const bin = yield* tempRoot;
      yield* fs.makeDirectory(path.join(root, '.cursor'));
      yield* fs.makeDirectory(path.join(root, '.claude'));
      yield* fs.writeFileString(path.join(bin, 'codex'), '');
      const withPath = (value: string) =>
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env: { PATH: value } }),
        );
      expect(yield* detectAgents(root).pipe(withPath(`/nowhere:${bin}`))).toEqual([
        'claude',
        'codex',
        'cursor',
      ]);
      // Nothing found: Claude Code.
      expect(yield* detectAgents(bin).pipe(withPath(''))).toEqual(['claude']);
      // Antigravity: its MCP config, not just an `.agents/` folder (other tools keep skills
      // there), or its CLI on the PATH.
      const other = yield* tempRoot;
      yield* fs.makeDirectory(path.join(other, '.agents', 'skills'), { recursive: true });
      expect(yield* detectAgents(other).pipe(withPath(''))).toEqual(['claude']);
      yield* fs.writeFileString(path.join(other, '.agents', 'mcp_config.json'), '{}');
      expect(yield* detectAgents(other).pipe(withPath(''))).toEqual(['antigravity']);
      yield* fs.writeFileString(path.join(bin, 'agy'), '');
      expect(yield* detectAgents(root).pipe(withPath(bin))).toEqual([
        'claude',
        'codex',
        'cursor',
        'antigravity',
      ]);
    }),
  );
});
