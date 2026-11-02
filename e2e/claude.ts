import { Config, Console, Effect, Fiber, Option, Schema, Stdio, Stream } from 'effect';
import { ChildProcess } from 'effect/process';

/** The MCP server's name in the config we hand to `claude`; its tools are `mcp__screw-bugs__*`. */
export const SERVER = 'screw-bugs';
export const TOOL_PREFIX = `mcp__${SERVER}__`;
const TOOLS = ['doctor', 'start_run', 'run_status', 'submit_findings', 'answer_question'];

/** The permission rule for `writeFiles`: writing files under the working directory only. */
export const WRITE_IN_PROJECT = 'Edit(./**)';

/** A session gives up after this long, so a stuck run cannot hang the whole e2e. */
const SESSION_TIMEOUT = '15 minutes';

/** One stream-json line. Only the fields the harness reads are named; the rest are kept as is. */
export const StreamEvent = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    subtype: Schema.optionalKey(Schema.String),
    session_id: Schema.optionalKey(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type StreamEvent = typeof StreamEvent.Type;

const ToolResultPart = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
});

/** The message blocks the harness shows; blocks of other kinds are not shown anywhere. */
export const ContentBlock = Schema.Union([
  Schema.Struct({ type: Schema.Literal('text'), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal('thinking'), thinking: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('tool_use'),
    id: Schema.String,
    name: Schema.String,
    input: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal('tool_result'),
    tool_use_id: Schema.String,
    content: Schema.Union([Schema.String, Schema.Array(ToolResultPart)]),
    is_error: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type ContentBlock = typeof ContentBlock.Type;

const MessageWithBlocks = Schema.Struct({
  message: Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
});
const isContentBlock = Schema.is(ContentBlock);

/** The blocks of an event's message; none when its content is plain text or it has no message. */
export const blocksOf = (event: StreamEvent): ReadonlyArray<ContentBlock> =>
  Option.match(Schema.decodeUnknownOption(MessageWithBlocks)(event), {
    onNone: () => [],
    onSome: ({ message }) => message.content.filter(isContentBlock),
  });

/** The `system` `init` event's MCP servers and tools. */
const InitInfo = Schema.Struct({
  model: Schema.optionalKey(Schema.Unknown),
  mcp_servers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, status: Schema.String })),
  ),
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const initInfo = (event: StreamEvent) =>
  Option.getOrElse(Schema.decodeUnknownOption(InitInfo)(event), () => ({}) as typeof InitInfo.Type);

/** A tool call paired with its reply. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  reply?: string;
  isError?: boolean;
}

/** The `result` event stream-json ends with. */
export const SessionResult = Schema.Struct({
  result: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
  duration_ms: Schema.optionalKey(Schema.Number),
  num_turns: Schema.optionalKey(Schema.Number),
  total_cost_usd: Schema.optionalKey(Schema.Number),
  usage: Schema.optionalKey(
    Schema.Struct({
      input_tokens: Schema.optionalKey(Schema.Number),
      output_tokens: Schema.optionalKey(Schema.Number),
      cache_read_input_tokens: Schema.optionalKey(Schema.Number),
      cache_creation_input_tokens: Schema.optionalKey(Schema.Number),
    }),
  ),
});
export type SessionResult = typeof SessionResult.Type;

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
  /**
   * Lets Claude create files, with the Write tool only, inside `cwd` (the scenario's project) and
   * nowhere else: for a scenario that needs upload files screw-bugs asks for. Every other
   * scenario has no built-in tools at all.
   */
  readonly writeFiles?: boolean;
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
  // With `writeFiles`, only Write, allowed for paths under the project (`Edit` rules govern every
  // tool that writes files); anything else it tries is denied, since -p has no one to ask.
  '--tools',
  options.writeFiles ? 'Write' : '',
  '--allowedTools',
  [
    ...TOOLS.map((tool) => TOOL_PREFIX + tool),
    ...(options.writeFiles ? [WRITE_IN_PROJECT] : []),
  ].join(','),
  // Keep the developer's personal settings, hooks and plugins out of the session.
  '--setting-sources',
  'project',
];

export const toolResultText = (content: ContentBlock & { type: 'tool_result' }): string =>
  typeof content.content === 'string'
    ? content.content
    : content.content.map((part) => part.text ?? `[${part.type}]`).join('\n');

/** Colors for a terminal, unless `NO_COLOR` is set; plain text otherwise. */
const painter = Effect.gen(function* () {
  const tty = yield* Stdio.Stdio.use((stdio) => stdio.stdoutIsTerminal);
  const noColor = yield* Config.String('NO_COLOR').pipe(Config.withDefault(''));
  const color = tty && !noColor;
  const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  return { dim: paint(2), cyan: paint(36), red: paint(31) };
});
type Painter = Effect.Success<typeof painter>;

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
const show = (
  event: StreamEvent,
  calls: ReadonlyMap<string, ToolCall>,
  { dim, cyan, red }: Painter,
) =>
  Effect.gen(function* () {
    if (event.type === 'system' && event.subtype === 'init') {
      const info = initInfo(event);
      const status = (info.mcp_servers ?? []).map((s) => `${s.name}: ${s.status}`).join(', ');
      return yield* Console.log(
        dim(`  session ${event.session_id} (${String(info.model)}; ${status})`),
      );
    }
    for (const block of blocksOf(event)) {
      if (block.type === 'text' && block.text.trim()) {
        yield* Console.log(`  ${block.text.trim().replaceAll('\n', '\n  ')}`);
      } else if (block.type === 'tool_use') {
        yield* Console.log(cyan(`  → ${toolLabel(block.name)} ${preview(block.input)}`));
      } else if (block.type === 'tool_result') {
        const name = toolLabel(calls.get(block.tool_use_id)?.name ?? '?');
        const text = shorten(toolResultText(block).replaceAll('\n', ' | '), 240);
        yield* Console.log((block.is_error ? red : dim)(`  ← ${name}: ${text}`));
      }
    }
  });

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(StreamEvent));

/** Runs one `claude -p` session to completion, streaming a live view to the terminal. */
export const runClaude = (options: ClaudeOptions) =>
  Effect.scoped(
    Effect.gen(function* () {
      const paint = yield* painter;
      const child = yield* ChildProcess.make('claude', claudeArgs(options), {
        cwd: options.cwd,
        // Installing the packed package from an empty npm cache can take a while on first start.
        env: { MCP_TIMEOUT: '180000' },
        extendEnv: true,
        // In our process group, as a plain spawn would be, so Ctrl+C reaches it too.
        detached: false,
        stdin: 'ignore',
      });
      const events: Array<StreamEvent> = [];
      const calls = new Map<string, ToolCall>();

      const stderr = yield* child.stderr.pipe(
        Stream.decodeText,
        Stream.mkString,
        Effect.forkScoped,
      );
      const stdout = yield* child.stdout.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach((line) =>
          Effect.gen(function* () {
            if (!line.trim()) return;
            const decoded = decodeEvent(line);
            if (Option.isNone(decoded)) {
              return yield* Console.log(paint.dim(`  (not JSON) ${shorten(line, 200)}`));
            }
            const event = decoded.value;
            events.push(event);
            for (const block of blocksOf(event)) {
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
            yield* show(event, calls, paint);
          }),
        ),
        Effect.forkScoped,
      );

      // A process stopped by a signal has no exit code, as with Node's own `close` event.
      const exited = child.exitCode.pipe(
        Effect.map((code): number | null => code),
        Effect.orElseSucceed(() => null),
      );
      const finished = yield* exited.pipe(Effect.timeoutOption(SESSION_TIMEOUT));
      const timedOut = Option.isNone(finished);
      if (timedOut) yield* child.kill({ killSignal: 'SIGTERM' }).pipe(Effect.ignore);
      const exitCode = Option.isSome(finished) ? finished.value : yield* exited;
      // Everything the session printed, up to its last line.
      yield* Fiber.join(stdout);
      const result = events.findLast((e) => e.type === 'result');
      return {
        events,
        toolCalls: [...calls.values()],
        sessionId: events.find((e) => e.session_id)?.session_id,
        result:
          result === undefined
            ? undefined
            : Option.getOrUndefined(Schema.decodeUnknownOption(SessionResult)(result)),
        exitCode,
        stderr: yield* Fiber.join(stderr),
        timedOut,
      } satisfies Session;
    }),
  );
