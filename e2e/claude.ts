import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** The MCP server's name in the config we hand to `claude`; its tools are `mcp__screw-bugs__*`. */
export const SERVER = 'screw-bugs';
export const TOOL_PREFIX = `mcp__${SERVER}__`;
const TOOLS = ['doctor', 'start_run', 'run_status', 'answer_question'];

/** A session gives up after this long, so a stuck run cannot hang the whole e2e. */
const SESSION_TIMEOUT_MS = 15 * 60_000;

/** One stream-json line. Only the fields the harness reads are typed. */
export interface StreamEvent {
  readonly type: string;
  readonly subtype?: string;
  readonly session_id?: string;
  readonly message?: { readonly content?: ReadonlyArray<ContentBlock> | string };
  readonly [key: string]: unknown;
}

export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'thinking'; readonly thinking: string }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: 'tool_result';
      readonly tool_use_id: string;
      readonly content: string | ReadonlyArray<{ readonly type: string; readonly text?: string }>;
      readonly is_error?: boolean;
    };

/** A tool call paired with its reply. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  reply?: string;
  isError?: boolean;
}

/** The `result` event stream-json ends with. */
export interface SessionResult {
  readonly result?: string;
  readonly is_error?: boolean;
  readonly duration_ms?: number;
  readonly num_turns?: number;
  readonly total_cost_usd?: number;
  readonly usage?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
    readonly cache_read_input_tokens?: number;
    readonly cache_creation_input_tokens?: number;
  };
}

export interface Session {
  readonly events: ReadonlyArray<StreamEvent>;
  readonly toolCalls: ReadonlyArray<ToolCall>;
  readonly sessionId: string | undefined;
  readonly result: SessionResult | undefined;
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface ClaudeOptions {
  readonly prompt: string;
  readonly cwd: string;
  readonly mcpConfigPath: string;
  readonly model: string;
}

/** The exact command line, also shown in the results page. */
export const claudeArgs = (options: ClaudeOptions): ReadonlyArray<string> => [
  '-p',
  options.prompt,
  '--output-format',
  'stream-json',
  '--verbose',
  '--model',
  options.model,
  '--mcp-config',
  options.mcpConfigPath,
  '--strict-mcp-config',
  // No built-in tools at all (no Bash, Read, Edit, Write, WebFetch, ...): only the MCP server's.
  '--tools',
  '',
  '--allowedTools',
  TOOLS.map((tool) => TOOL_PREFIX + tool).join(','),
  // Keep the developer's personal settings, hooks and plugins out of the session.
  '--setting-sources',
  'project',
];

export const toolResultText = (content: ContentBlock & { type: 'tool_result' }): string =>
  typeof content.content === 'string'
    ? content.content
    : content.content.map((part) => part.text ?? `[${part.type}]`).join('\n');

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = paint(2);
const cyan = paint(36);
const red = paint(31);

const shorten = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** `{"url":"...","cases":[3 items]}`: enough to follow along, short enough for one line. */
const preview = (value: unknown): string =>
  shorten(
    JSON.stringify(value, (key, inner) =>
      key !== '' && Array.isArray(inner) ? `[${inner.length} items]` : inner,
    ) ?? '',
    160,
  );

const toolLabel = (name: string) =>
  name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name;

/** Prints one event as a readable line or two. */
const show = (event: StreamEvent, calls: ReadonlyMap<string, ToolCall>) => {
  if (event.type === 'system' && event.subtype === 'init') {
    const servers = (event.mcp_servers ?? []) as ReadonlyArray<{ name: string; status: string }>;
    const status = servers.map((s) => `${s.name}: ${s.status}`).join(', ');
    console.log(dim(`  session ${event.session_id} (${String(event.model)}; ${status})`));
    return;
  }
  const content = event.message?.content;
  if (typeof content !== 'object') return;
  for (const block of content) {
    if (block.type === 'text' && block.text.trim()) {
      console.log(`  ${block.text.trim().replaceAll('\n', '\n  ')}`);
    } else if (block.type === 'tool_use') {
      console.log(cyan(`  → ${toolLabel(block.name)} ${preview(block.input)}`));
    } else if (block.type === 'tool_result') {
      const name = toolLabel(calls.get(block.tool_use_id)?.name ?? '?');
      const text = shorten(toolResultText(block).replaceAll('\n', ' | '), 240);
      console.log((block.is_error ? red : dim)(`  ← ${name}: ${text}`));
    }
  }
};

/** Runs one `claude -p` session to completion, streaming a live view to the terminal. */
export const runClaude = (options: ClaudeOptions): Promise<Session> =>
  new Promise((resolve, reject) => {
    const child = spawn('claude', claudeArgs(options), {
      cwd: options.cwd,
      // Installing the packed package from an empty npm cache can take a while on first start.
      env: { ...process.env, MCP_TIMEOUT: '180000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const events: Array<StreamEvent> = [];
    const calls = new Map<string, ToolCall>();
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, SESSION_TIMEOUT_MS);

    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let event: StreamEvent;
      try {
        event = JSON.parse(line) as StreamEvent;
      } catch {
        console.log(dim(`  (not JSON) ${shorten(line, 200)}`));
        return;
      }
      events.push(event);
      const content = event.message?.content;
      if (typeof content === 'object') {
        for (const block of content) {
          if (block.type === 'tool_use') {
            calls.set(block.id, { id: block.id, name: block.name, input: block.input });
          } else if (block.type === 'tool_result') {
            const call = calls.get(block.tool_use_id);
            if (call) {
              call.reply = toolResultText(block);
              call.isError = block.is_error === true;
            }
          }
        }
      }
      show(event, calls);
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      const result = events.findLast((e) => e.type === 'result') as SessionResult | undefined;
      resolve({
        events,
        toolCalls: [...calls.values()],
        sessionId: events.find((e) => e.session_id)?.session_id,
        result,
        exitCode,
        stderr,
        timedOut,
      });
    });
  });
