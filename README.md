# screw-bugs

Local browser QA. Coding agents use it through its MCP server; people and CI use the CLI. MIT licensed.

> **Status: early scaffold.** Only `doctor` works. Every other command exits with code 5 and says it
> is not implemented yet.

## Requirements

Node.js 22.13 or newer, and Google Chrome or Microsoft Edge (or Playwright's Chromium). Check with:

```sh
npx screw-bugs@latest doctor
```

`doctor` installs nothing. It tells you what is missing, the command that fixes it and why.

## Use from a coding agent (MCP)

```sh
claude mcp add screw-bugs -- npx -y screw-bugs@latest mcp
```

Tools: `doctor`, `start_run` (returns a job ID right away), `run_status`, `answer_question`.

## CLI

| Command                         | What it does                                   |
| ------------------------------- | ---------------------------------------------- |
| `doctor`                        | Check Node, browser and disk space             |
| `run --url <url>`               | Start a QA run                                 |
| `status <job-id>`               | State and case results of a run                |
| `answer <job-id> <question-id>` | Answer a question a waiting run asked          |
| `mcp`                           | Serve the MCP server over stdio                |
| `init`                          | Write `screw-bugs.json` for this project       |
| `accounts`                      | Manage test accounts for logins                |
| `report <job-id>`               | Open or export a run's report                  |
| `share <job-id>`                | Share a report through screw-bugs Cloud        |
| `runs`                          | List recent runs                               |
| `analytics`                     | Show whether analytics are on (off by default) |

Every command accepts `--json`. Runs and evidence go to `.screw-bugs/` in your project, which
ignores itself in git.

### CI

With `CI=true` or no terminal, screw-bugs never waits for input. A missing `screw-bugs.json` is an
error, not a prompt. Exit codes:

| Code | Meaning                              |
| ---- | ------------------------------------ |
| 0    | OK                                   |
| 1    | Run finished with failed cases       |
| 2    | Bad arguments                        |
| 3    | `screw-bugs.json` missing or invalid |
| 4    | `doctor` found something missing     |
| 5    | Not implemented yet                  |
| 70   | Internal error (please report it)    |

### Analytics

Off by default. Opt in with `SCREW_BUGS_ANALYTICS=1`; `DO_NOT_TRACK=1` always turns them off.
Nothing is collected yet.

## Development

```sh
pnpm install
pnpm check   # format check, lint (including module boundaries), typecheck, tests
pnpm build
```

CI never runs automatically; start it by hand from the Actions tab (CI → "Run workflow") or with
`gh workflow run CI -R uxstudioteam/screw-bugs --ref <branch>`.

`src/` holds one folder per module, each published as a sub-path (`screw-bugs/core`,
`screw-bugs/schema`, ...). `schema` and `core` must not import Node, Playwright or other modules'
internals; `pnpm lint` enforces this.
