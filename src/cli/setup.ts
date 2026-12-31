import {
  Config,
  Console,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Random,
  Schema,
} from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { playwrightCli } from '../browser-playwright/index.js';
import type { DoctorReport } from '../schema/index.js';
import { CONFIG_FILE } from './config.js';
import { channelOf } from './install-method.js';
import { Operations } from './operations.js';
import { PackageInfo } from './package-info.js';

/** The coding agents `setup` registers the MCP server with, each in the project's own config. */
export type AgentId = 'claude' | 'codex' | 'cursor' | 'vscode' | 'opencode' | 'antigravity';

/** How an agent's project config holds MCP servers. */
type ConfigFormat =
  /** JSON with the servers under `mcpServers` (Claude Code's `.mcp.json`, Cursor, Antigravity). */
  | 'mcpServers'
  /** JSON with the servers under `servers`, each with a `type` (VS Code). */
  | 'servers'
  /** TOML with a `[mcp_servers.<name>]` table per server (Codex). */
  | 'toml'
  /** OpenCode's JSON: the servers under `mcp` (or `mcp.servers`), each with a command array. */
  | 'opencode';

export interface Agent {
  readonly id: AgentId;
  readonly name: string;
  /** The project config's path, relative to the project, as parts. */
  readonly file: ReadonlyArray<string>;
  /** Another name for the same config, used instead when only it is there (`opencode.jsonc`). */
  readonly alternate?: ReadonlyArray<string>;
  /** The agent's command; on the PATH, it counts as installed. */
  readonly binary: string;
  /** Files or folders in a project that show the agent is used there. */
  readonly markers: ReadonlyArray<string>;
  readonly format: ConfigFormat;
  /**
   * Whether the entry names the project as the server's working directory (`cwd`), as the agent
   * does not say which folder it starts a server in, and `screw-bugs mcp` takes its project from
   * its working directory.
   */
  readonly pinsProject?: boolean;
}

export const AGENTS: ReadonlyArray<Agent> = [
  {
    id: 'claude',
    name: 'Claude Code',
    file: ['.mcp.json'],
    binary: 'claude',
    markers: ['.claude', '.mcp.json', 'CLAUDE.md'],
    format: 'mcpServers',
  },
  {
    id: 'codex',
    name: 'Codex',
    file: ['.codex', 'config.toml'],
    binary: 'codex',
    markers: ['.codex'],
    format: 'toml',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    file: ['.cursor', 'mcp.json'],
    binary: 'cursor',
    markers: ['.cursor'],
    format: 'mcpServers',
  },
  {
    id: 'vscode',
    name: 'VS Code',
    file: ['.vscode', 'mcp.json'],
    binary: 'code',
    markers: ['.vscode'],
    format: 'servers',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    file: ['opencode.json'],
    alternate: ['opencode.jsonc'],
    binary: 'opencode',
    markers: ['.opencode', 'opencode.json', 'opencode.jsonc'],
    format: 'opencode',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    file: ['.agents', 'mcp_config.json'],
    // Its CLI; the IDE and the app document no command of their own.
    binary: 'agy',
    // Only its MCP config: other tools keep skills in `.agents/` too.
    markers: ['.agents/mcp_config.json'],
    format: 'mcpServers',
    pinsProject: true,
  },
];

export const AGENT_IDS: ReadonlyArray<AgentId> = AGENTS.map((agent) => agent.id);

/** The name the MCP server is registered under. */
export const SERVER_NAME = 'screw-bugs';

/** How an agent starts the MCP server. */
export interface Launch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The folder to start it in, for an agent that pins the project (see `Agent.pinsProject`). */
  readonly cwd?: string;
}

/**
 * `npx -y <name>@<channel> mcp`, on the channel of the copy that runs `setup`: a `next` build
 * registers `next`, so the project keeps the channel it was set up with. On Windows, Claude Code
 * starts `npx` (a `.cmd`) only through `cmd /c`.
 */
export const launchFor = (
  name: string,
  version: string,
  agent: AgentId,
  windows: boolean,
): Launch => {
  const npx = npxLaunch(name, version);
  return windows && agent === 'claude'
    ? { command: 'cmd', args: ['/c', npx.command, ...npx.args] }
    : npx;
};

/** `npx -y <name>@<channel> mcp`: what every agent runs, Claude Code on Windows aside. */
export const npxLaunch = (name: string, version: string): Launch => ({
  command: 'npx',
  args: ['-y', `${name}@${channelOf(version)}`, 'mcp'],
});

export const commandLine = (launch: Launch): string => [launch.command, ...launch.args].join(' ');

/**
 * What `setup` did to one config file. `unreadable`: left alone, as it could not be edited safely
 * (see `mergeJsonConfig`, `mergeCodexConfig`); `failed`: it could not be read or written.
 */
export type Change = 'added' | 'updated' | 'unchanged' | 'unreadable' | 'failed';

export type Merge =
  | { readonly change: 'added' | 'updated' | 'unchanged'; readonly text: string }
  | { readonly change: 'unreadable' };

const UNREADABLE: Merge = { change: 'unreadable' };

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const decodeJsonObject = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject));
const isJsonObject = Schema.is(JsonObject);

/** The server's entry in a JSON config: VS Code's needs its `type`. */
const jsonEntry = (format: 'mcpServers' | 'servers', launch: Launch) => ({
  ...(format === 'servers' ? { type: 'stdio' } : {}),
  command: launch.command,
  args: [...launch.args],
  ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }),
});

/**
 * `text` (a JSON config, or none) with the server's entry set under `section`. Every other key is
 * kept, also the entry's own (such as `env`). Not plain JSON (VS Code allows comments), or a shape
 * it does not expect: `unreadable`, and the file is left as it is.
 */
export const mergeJsonConfig = (
  text: string | undefined,
  format: 'mcpServers' | 'servers',
  name: string,
  launch: Launch,
): Merge => {
  const parsed: Option.Option<{ readonly [key: string]: unknown }> =
    text === undefined || text.trim() === '' ? Option.some({}) : decodeJsonObject(text);
  if (Option.isNone(parsed)) return UNREADABLE;
  const config = parsed.value;
  const servers = config[format] ?? {};
  if (!isJsonObject(servers)) return UNREADABLE;
  const existing = servers[name];
  if (existing !== undefined && !isJsonObject(existing)) return UNREADABLE;
  // A remote server's fields would keep the agent on HTTP: the entry becomes a local (stdio) one.
  const local = Object.fromEntries(
    Object.entries(existing ?? {}).filter(
      ([key, value]) => !REMOTE_KEYS.has(key) || (key === 'type' && value === 'stdio'),
    ),
  );
  const entry = {
    ...local,
    ...(existing && 'type' in existing && !('type' in local) ? { type: 'stdio' } : {}),
    ...jsonEntry(format, launch),
  };
  const change =
    existing === undefined
      ? 'added'
      : JSON.stringify(entry) === JSON.stringify(existing)
        ? 'unchanged'
        : 'updated';
  const next = { ...config, [format]: { ...servers, [name]: entry } };
  return { change, text: `${JSON.stringify(next, null, 2)}\n` };
};

/** The keys of a remote (HTTP or SSE) server entry, which a local one must not keep. */
const REMOTE_KEYS: ReadonlySet<string> = new Set(['type', 'url', 'serverUrl', 'headers']);

/** OpenCode's entry for a local server: one command array. */
const opencodeEntry = (launch: Launch) => ({
  type: 'local',
  command: [launch.command, ...launch.args],
});

/** The keys of an OpenCode remote server entry. */
const OPENCODE_REMOTE_KEYS: ReadonlySet<string> = new Set(['type', 'url', 'headers', 'oauth']);

/**
 * `text` (OpenCode's `opencode.json`, or none) with the server's entry set. OpenCode 2 keeps
 * servers under `mcp.servers` and still reads the older `mcp.<name>`: the file's own layout is
 * kept, and a new file gets the older one, which every version reads. Every other key is kept, and
 * a remote entry becomes a local one. Not plain JSON (`opencode.jsonc` allows comments), or a
 * shape it does not expect: `unreadable`.
 */
export const mergeOpencodeConfig = (
  text: string | undefined,
  name: string,
  launch: Launch,
): Merge => {
  const parsed: Option.Option<{ readonly [key: string]: unknown }> =
    text === undefined || text.trim() === '' ? Option.some({}) : decodeJsonObject(text);
  if (Option.isNone(parsed)) return UNREADABLE;
  const config = parsed.value;
  const mcp = config['mcp'] ?? {};
  if (!isJsonObject(mcp)) return UNREADABLE;
  // `mcp.servers` is OpenCode 2's map of servers, unless it is itself a server (flat layout, a
  // server named `servers`), which its `type` tells, as OpenCode tells it.
  const serversKey = mcp['servers'];
  if (serversKey !== undefined && !isJsonObject(serversKey)) return UNREADABLE;
  const isServer = (value: { readonly [key: string]: unknown }) =>
    value['type'] === 'local' || value['type'] === 'remote';
  const nested = serversKey !== undefined && !isServer(serversKey) ? serversKey : undefined;
  const servers = nested ?? mcp;
  const existing = servers[name];
  if (existing !== undefined && !isJsonObject(existing)) return UNREADABLE;
  const local = Object.fromEntries(
    Object.entries(existing ?? {}).filter(
      ([key, value]) => !OPENCODE_REMOTE_KEYS.has(key) || (key === 'type' && value === 'local'),
    ),
  );
  const entry = { ...local, ...opencodeEntry(launch) };
  const change =
    existing === undefined
      ? 'added'
      : JSON.stringify(entry) === JSON.stringify(existing)
        ? 'unchanged'
        : 'updated';
  const nextServers = { ...servers, [name]: entry };
  const next = { ...config, mcp: nested ? { ...mcp, servers: nextServers } : nextServers };
  return { change, text: `${JSON.stringify(next, null, 2)}\n` };
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A TOML value for a string (a basic string: JSON's escapes are TOML's). */
const tomlString = (text: string) => JSON.stringify(text);

const tomlLines = (launch: Launch) => [
  `command = ${tomlString(launch.command)}`,
  `args = [${launch.args.map(tomlString).join(', ')}]`,
];

/**
 * A one-line `key = value` without the whitespace and comment outside its strings, so two
 * spellings of the same value compare equal and different strings never do.
 */
export const withoutSpaces = (line: string): string => {
  let out = '';
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? '';
    if (quote === undefined) {
      if (c === '#') break;
      if (/\s/.test(c)) continue;
      if (c === '"' || c === "'") quote = c;
    } else if (quote === '"' && c === '\\') {
      out += c + (line[i + 1] ?? '');
      i++;
      continue;
    } else if (c === quote) quote = undefined;
    out += c;
  }
  return out;
};

/**
 * For each line, whether it starts outside any string and any array or inline table: only such
 * lines can be a table header or start a key. A small TOML lexer (strings, multi-line strings with
 * their escapes, comments, brackets), enough to never mistake text in a value for structure.
 */
export const structuralLines = (lines: ReadonlyArray<string>): ReadonlyArray<boolean> => {
  type State = 'none' | 'basic' | 'literal' | 'multiBasic' | 'multiLiteral';
  let state: State = 'none';
  let depth = 0;
  const run = (line: string, at: number, quote: string) => {
    let n = 0;
    while (line[at + n] === quote) n++;
    return n;
  };
  return lines.map((line) => {
    const structural = state === 'none' && depth === 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (state === 'none') {
        if (c === '#') break;
        if (c === '"' || c === "'") {
          const multi = run(line, i, c) >= 3;
          state = c === '"' ? (multi ? 'multiBasic' : 'basic') : multi ? 'multiLiteral' : 'literal';
          if (multi) i += 2;
        } else if (c === '[' || c === '{') depth++;
        else if (c === ']' || c === '}') depth = Math.max(0, depth - 1);
      } else if ((state === 'basic' || state === 'multiBasic') && c === '\\') {
        i++;
      } else if (state === 'basic' && c === '"') state = 'none';
      else if (state === 'literal' && c === "'") state = 'none';
      else if ((state === 'multiBasic' && c === '"') || (state === 'multiLiteral' && c === "'")) {
        // A multi-line string ends at three quotes; up to two more belong to its text.
        const n = run(line, i, c);
        if (n >= 3) state = 'none';
        i += n - 1;
      }
    }
    // A one-line string ends with its line (anything else is not valid TOML).
    if (state === 'basic' || state === 'literal') state = 'none';
    return structural;
  });
};

/** A TOML key part as a pattern: bare, or in either kind of quotes. */
const keyPart = (part: string) => {
  const escaped = escapeRegExp(part);
  return `(?:${escaped}|"${escaped}"|'${escaped}')`;
};

/**
 * `text` (Codex's TOML config, or none) with a `[mcp_servers.<name>]` table whose `command` and
 * `args` start the server; other keys of the table, and everything else, are kept as written.
 * Edited as lines (see `structuralLines`), not parsed: anything it cannot edit that way safely is
 * `unreadable`: the server or `mcp_servers` given as a dotted key, an inline table or an array of
 * tables, the table twice, or its `command` or `args` over several lines.
 */
export const mergeCodexConfig = (text: string | undefined, name: string, launch: Launch): Merge => {
  const newline = text?.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === undefined || text === '' ? [] : text.split(/\r?\n/);
  const structural = structuralLines(lines);
  const servers = keyPart('mcp_servers');
  const server = keyPart(name);
  const header = new RegExp(`^\\s*\\[\\s*${servers}\\s*\\.\\s*${server}\\s*\\]\\s*(?:#.*)?$`);
  // Set some other way, which a `[mcp_servers.<name>]` table would clash with.
  const clashes = [
    new RegExp(`^\\s*\\[\\[\\s*${servers}\\s*(?:\\]|\\.)`),
    new RegExp(`^\\s*${servers}\\s*[.=]`),
    new RegExp(`^\\s*${server}\\s*[.=]`),
  ];
  const at = lines.flatMap((line, i) => (structural[i] && header.test(line) ? [i] : []));
  if (at.length > 1) return UNREADABLE;
  const start = at[0];
  const end =
    start === undefined
      ? -1
      : lines.findIndex(
          (line, i) => i > start && structural[i] && line.trimStart().startsWith('['),
        );
  const stop = end < 0 ? lines.length : end;
  const inTable = (i: number) => start !== undefined && i > start && i < stop && structural[i];
  // A key or header with an escape (`"screw\u002dbugs"`) may name the same table in a spelling
  // the patterns miss: such files are left alone.
  const escapedKey = lines.some((line, i) => {
    if (!structural[i]) return false;
    const trimmed = line.trimStart();
    const keyText = trimmed.startsWith('[') ? trimmed : (trimmed.split('=')[0] ?? '');
    return keyText.includes('\\');
  });
  if (escapedKey) return UNREADABLE;
  const clash = lines.some(
    (line, i) => structural[i] && !inTable(i) && clashes.some((pattern) => pattern.test(line)),
  );
  if (clash) return UNREADABLE;
  const [command = '', args = ''] = tomlLines(launch);
  if (start === undefined) {
    const kept = lines.length > 0 && lines.at(-1) === '' ? lines.slice(0, -1) : lines;
    const added = [
      ...kept,
      ...(kept.length > 0 ? [''] : []),
      `[mcp_servers.${name}]`,
      command,
      args,
      '',
    ];
    return { change: 'added', text: added.join(newline) };
  }
  const keyAt = (key: string) => {
    const pattern = new RegExp(`^\\s*${keyPart(key)}\\s*=`);
    return lines.findIndex((line, i) => inTable(i) && pattern.test(line));
  };
  const commandAt = keyAt('command');
  const argsAt = keyAt('args');
  // A value that goes on past its line: its rest would be left behind.
  const continues = (i: number) => i >= 0 && i + 1 < lines.length && !structural[i + 1];
  if (continues(commandAt) || continues(argsAt)) return UNREADABLE;
  // A remote server (`url = …`): Codex would keep using it, whatever command is added.
  if (keyAt('url') >= 0) return UNREADABLE;
  const same =
    commandAt >= 0 &&
    argsAt >= 0 &&
    withoutSpaces(lines[commandAt] ?? '') === withoutSpaces(command) &&
    withoutSpaces(lines[argsAt] ?? '') === withoutSpaces(args);
  if (same) return { change: 'unchanged', text: lines.join(newline) };
  const next = lines.flatMap((line, i) => {
    if (i === commandAt) return [command];
    if (i === argsAt) return [args];
    if (i === start) {
      return [line, ...(commandAt < 0 ? [command] : []), ...(argsAt < 0 ? [args] : [])];
    }
    return [line];
  });
  return { change: 'updated', text: next.join(newline) };
};

/** The entry to add by hand, for a config `setup` left alone. */
export const entryToAdd = (agent: Agent, launch: Launch): string => {
  switch (agent.format) {
    case 'toml':
      return [`[mcp_servers.${SERVER_NAME}]`, ...tomlLines(launch)].join('\n');
    case 'opencode':
      return `"${SERVER_NAME}": ${JSON.stringify(opencodeEntry(launch))}`;
    default:
      return `"${SERVER_NAME}": ${JSON.stringify(jsonEntry(agent.format, launch))}`;
  }
};

/** What Playwright downloads: its ffmpeg (for video), or its Chromium (when no browser is found). */
export type Download = 'ffmpeg' | 'chromium';

/** What each download is called in the output. */
export const DOWNLOAD_NAMES: Record<Download, string> = {
  ffmpeg: "Playwright's ffmpeg (for video)",
  chromium: "Playwright's Chromium",
};

/** Downloads with the bundled Playwright. Replaceable, so tests download nothing. */
export class PlaywrightDownloads extends Context.Service<
  PlaywrightDownloads,
  {
    /**
     * Downloads `what`; whether it worked. With `quiet`, Playwright's progress goes nowhere
     * instead of to standard output (which `--json` keeps for its JSON); errors still go to
     * standard error.
     */
    readonly download: (what: Download, quiet: boolean) => Effect.Effect<boolean>;
  }
>()('screw-bugs/PlaywrightDownloads') {
  /**
   * Runs Playwright's own CLI with this Node. Boundary: `process.execPath`, the running Node
   * executable, has no Effect service.
   */
  static readonly layer = Layer.effect(
    PlaywrightDownloads,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const cli = yield* playwrightCli;
      return {
        download: (what, quiet) =>
          spawner
            .exitCode(
              ChildProcess.make(process.execPath, [cli, 'install', what], {
                stdin: 'ignore',
                stdout: quiet ? 'ignore' : 'inherit',
                stderr: 'inherit',
              }),
            )
            .pipe(
              Effect.map((code) => code === 0),
              Effect.orElseSucceed(() => false),
            ),
      };
    }),
  );
}

/**
 * Downloads what doctor finds missing (ffmpeg; Chromium only without a browser), unless
 * `download` is false; what it downloaded and doctor's report after it.
 */
export const downloadMissing = (download: boolean, quiet: boolean) =>
  Effect.gen(function* () {
    const operations = yield* Operations;
    const downloads = yield* PlaywrightDownloads;
    const doctor = yield* operations.doctor;
    const done: Array<{ what: Download; ok: boolean }> = [];
    if (!download) return { doctor, downloads: done };
    const failing = (id: string) => doctor.checks.some((check) => check.id === id && !check.ok);
    const wanted: ReadonlyArray<Download> = [
      ...(failing('video') ? (['ffmpeg'] as const) : []),
      ...(failing('browser') ? (['chromium'] as const) : []),
    ];
    for (const what of wanted) {
      // On standard error, so `--json` keeps standard output for its JSON, and a download that
      // stalls (no network, as in a coding agent's sandbox) is never silent.
      yield* Console.error(
        `Downloading ${DOWNLOAD_NAMES[what]} (needs network; --no-downloads skips this)…`,
      );
      done.push({ what, ok: yield* downloads.download(what, quiet) });
    }
    return { doctor: wanted.length > 0 ? yield* operations.doctor : doctor, downloads: done };
  });

export interface SetupInput {
  /** The agents to set up; none: the ones found (see `detectAgents`). */
  readonly agents: ReadonlyArray<AgentId>;
  /** The default URL for a new `screw-bugs.json`. */
  readonly baseUrl?: string | undefined;
  /** Whether to download what doctor finds missing (ffmpeg, or Chromium without a browser). */
  readonly downloads: boolean;
  /** Keep Playwright's download progress off standard output. */
  readonly quiet: boolean;
}

export interface AgentSetup {
  readonly id: AgentId;
  readonly name: string;
  /** The config file, relative to the project. */
  readonly file: string;
  readonly change: Change;
  /** For a config left alone: the entry to add by hand. */
  readonly entry?: string;
}

export interface SetupResult {
  /** The command the agents start the server with (Claude Code's on Windows aside). */
  readonly launch: string;
  /** Whether the agents were the ones found, rather than named with `--agent`. */
  readonly detected: boolean;
  readonly agents: ReadonlyArray<AgentSetup>;
  readonly config: {
    readonly path: string;
    readonly change: 'written' | 'kept' | 'failed';
    readonly message?: string;
  };
  readonly downloads: ReadonlyArray<{ readonly what: Download; readonly ok: boolean }>;
  /** Doctor's report after the downloads. */
  readonly doctor: DoctorReport;
}

/** Whether `binary` is a file in one of the PATH's folders (with a PATHEXT ending on Windows). */
const onPath = (binary: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const windows = path.sep === '\\';
    const read = (name: string, fallback: string) =>
      Config.String(name).pipe(Config.withDefault(fallback), Effect.orDie);
    const folders = (yield* read('PATH', '')).split(windows ? ';' : ':').filter(Boolean);
    const endings = windows
      ? ['', ...(yield* read('PATHEXT', '.COM;.EXE;.BAT;.CMD')).split(';').filter(Boolean)]
      : [''];
    for (const folder of folders) {
      for (const ending of endings) {
        const found = yield* fs
          .exists(path.join(folder, binary + ending))
          .pipe(Effect.orElseSucceed(() => false));
        if (found) return true;
      }
    }
    return false;
  });

/**
 * The agents used in this project or on this machine: one of its markers is in the project
 * (`.claude/`, `CLAUDE.md`, `.cursor/`, `.vscode/`, …), or its command is on the PATH. None
 * found: Claude Code.
 */
export const detectAgents = (projectRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const found: Array<AgentId> = [];
    for (const agent of AGENTS) {
      let there = false;
      for (const marker of agent.markers) {
        there ||= yield* fs
          .exists(path.join(projectRoot, marker))
          .pipe(Effect.orElseSucceed(() => false));
      }
      if (there || (yield* onPath(agent.binary))) found.push(agent.id);
    }
    return found.length > 0 ? found : (['claude'] as const);
  });

/**
 * Writes `text` to `file` through a temporary file beside it and a rename, so a write cut short
 * (a full disk, Ctrl+C) never leaves the user's config empty or half written. An existing file's
 * permissions are kept.
 */
const writeWhole = (file: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const mode = yield* fs.stat(file).pipe(
      Effect.map((info) => info.mode & 0o7777),
      Effect.option,
    );
    const suffix = (yield* Random.nextIntBetween(0, 2 ** 32 - 1)).toString(16);
    const temporary = `${file}.${suffix}.tmp`;
    yield* Effect.gen(function* () {
      yield* fs.writeFileString(temporary, text);
      if (Option.isSome(mode)) yield* fs.chmod(temporary, mode.value);
      yield* fs.rename(temporary, file);
    }).pipe(Effect.tapError(() => fs.remove(temporary).pipe(Effect.ignore)));
  });

/** Registers the server in one agent's project config. */
const setUpAgent = (projectRoot: string, agent: Agent, launch: Launch) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const there = (parts: ReadonlyArray<string>) =>
      fs.exists(path.join(projectRoot, ...parts)).pipe(Effect.orElseSucceed(() => false));
    // The usual file, unless only its alternate is there.
    const parts =
      agent.alternate !== undefined &&
      !(yield* there(agent.file)) &&
      (yield* there(agent.alternate))
        ? agent.alternate
        : agent.file;
    const file = path.join(projectRoot, ...parts);
    const relative = path.join(...parts);
    const exists = yield* there(parts);
    const text = exists ? yield* fs.readFileString(file).pipe(Effect.option) : Option.some('');
    const leftAlone = (change: 'unreadable' | 'failed'): AgentSetup => ({
      id: agent.id,
      name: agent.name,
      file: relative,
      change,
      entry: entryToAdd(agent, launch),
    });
    if (Option.isNone(text)) return leftAlone('failed');
    const merge =
      agent.format === 'toml'
        ? mergeCodexConfig(text.value, SERVER_NAME, launch)
        : agent.format === 'opencode'
          ? mergeOpencodeConfig(text.value, SERVER_NAME, launch)
          : mergeJsonConfig(text.value, agent.format, SERVER_NAME, launch);
    if (merge.change === 'unreadable') return leftAlone('unreadable');
    if (merge.change !== 'unchanged') {
      const written = yield* writeWhole(file, merge.text).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!written) return leftAlone('failed');
    }
    return { id: agent.id, name: agent.name, file: relative, change: merge.change } as AgentSetup;
  });

/**
 * One command to make a project ready: the MCP server in each agent's project config,
 * `screw-bugs.json` when there is none, and Playwright's ffmpeg (and Chromium, without a browser)
 * when doctor finds them missing. Never asks anything.
 */
export class Setup extends Context.Service<
  Setup,
  { readonly run: (input: SetupInput) => Effect.Effect<SetupResult> }
>()('screw-bugs/Setup') {
  static readonly layer = (projectRoot: string) =>
    Layer.effect(
      Setup,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const operations = yield* Operations;
        const downloads = yield* PlaywrightDownloads;
        const { name, version } = yield* PackageInfo;
        const platform = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
          effect.pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
        const windows = path.sep === '\\';
        return {
          run: (input) =>
            Effect.gen(function* () {
              const detected = input.agents.length === 0;
              const ids = detected ? yield* platform(detectAgents(projectRoot)) : input.agents;
              const agents: Array<AgentSetup> = [];
              for (const agent of AGENTS.filter((a) => ids.includes(a.id))) {
                const launch = launchFor(name, version, agent.id, windows);
                const pinned = agent.pinsProject ? { ...launch, cwd: projectRoot } : launch;
                agents.push(yield* platform(setUpAgent(projectRoot, agent, pinned)));
              }

              const configPath = path.join(projectRoot, CONFIG_FILE);
              const hasConfig = yield* fs
                .exists(configPath)
                .pipe(Effect.orElseSucceed(() => false));
              const config: SetupResult['config'] = hasConfig
                ? { path: configPath, change: 'kept' }
                : yield* operations.init({ baseUrl: input.baseUrl, force: false }).pipe(
                    Effect.map(({ path: written }) => ({
                      path: written,
                      change: 'written' as const,
                    })),
                    Effect.catch((failure) =>
                      Effect.succeed({
                        path: configPath,
                        change: 'failed' as const,
                        message: failure.message,
                      }),
                    ),
                  );

              const { doctor, downloads: done } = yield* downloadMissing(
                input.downloads,
                input.quiet,
              ).pipe(
                Effect.provideService(Operations, operations),
                Effect.provideService(PlaywrightDownloads, downloads),
              );

              return {
                launch: commandLine(npxLaunch(name, version)),
                detected,
                agents,
                config,
                downloads: done,
                doctor,
              };
            }),
        };
      }),
    );
}
