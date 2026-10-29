# Rules for coding agents

## Product

- The local version is caller-driven: the user's own coding agent decides what to test, writes the
  cases and judges the results. screw-bugs runs them and never calls an AI model.
- Add no model SDKs, API keys or prompts. (screw-bugs Cloud, later, is a separate product.)

## Effect everywhere it's possible

All code must:

- Use Effect services over Node APIs: `FileSystem`/`Path` instead of `node:fs`/`node:path`,
  `Clock`/`DateTime` instead of `new Date()`/`Date.now()`, `Config` instead of `process.env`,
  `NodeRuntime.runMain` instead of hand-rolled process and signal handling.
- Parse every outside input (files, flags, MCP arguments, JSON) with `Schema`.
- Test with `@effect/vitest`.
- Use plain Node only at unavoidable boundaries, marked with a short comment saying why: the bin
  launcher (`bin/screw-bugs.js`, which must parse on old Node), the MCP SDK's promise callbacks,
  Playwright's promise API (always through `Effect.tryPromise`), `statfs` for free disk space
  (`FileSystem` has none), and the few process details `NodeRuntime.runMain` does not cover
  (`src/cli/signals.ts`, the process ID layer).

## Module boundaries

- `src/schema`, `src/core` and `src/report` stay pure: no Node built-ins, Playwright, Node platform
  layers or MCP SDK.
- Modules import each other only through `../<module>/index.js`, and only the ones they may depend
  on. `pnpm lint` enforces both (`.oxlintrc.json`).

## MCP contract

- Exactly 4 tools: `doctor`, `start_run`, `run_status`, `answer_question`. One-line descriptions.
- Replies are 1–2 sentences plus file paths. Never DOM, snapshots or logs.
- One documented exception: `run_status` for an ended run with cases that did not pass. Its first
  line stays the counts sentence; then one line per such case, `- <id> (<status>): <reason>`
  (reason on one line, cut to 150 characters), at most 5, then `- and N more; see ledger.json.`;
  then the paths. Never instructions, summary, DOM or logs.

## Run files

- Only the run itself writes its `report.html` (and `screw-bugs report` once the run has ended).
  Read paths (`status`, `run_status`) never write or remove it; for a run whose process is long
  gone they write `report-interrupted.html`. The path reported is `report.html` when it exists,
  otherwise `report-interrupted.html`.

## CLI

- Never prompt in CI (`CI=true`) or without a TTY.
- Every command accepts `--json`.
- Exit codes are stable; they live in `src/cli/exit-codes.ts`. Add new ones, never renumber.

## CI and repo

- CI never runs automatically; it is started by hand only, because it is expensive.
- Don't push or open PRs unless asked.
- Ask before adding a dependency.

## Commands

- `pnpm check`: format check, lint (with the module-boundary rules), typecheck and tests.
- `pnpm build`: compile to `dist/`.
- `pnpm e2e`: local only. It drives the real `claude` CLI on the developer's Claude subscription,
  so run it only when asked. Never in CI.
