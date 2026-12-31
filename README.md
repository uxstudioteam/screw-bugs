<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.gif">
    <img src="docs/images/logo-light.gif" alt="" width="75" height="75">
  </picture>
</p>

<h1 align="center">screw-bugs</h1>

<p align="center">
  <strong>Browser QA for your coding agent.</strong><br>
  Your agent writes the tests. screw-bugs runs them in a real browser and records every step.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/screw-bugs"><img alt="npm" src="https://img.shields.io/npm/v/screw-bugs"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="Beta" src="https://img.shields.io/badge/status-beta-orange">
  <img alt="Node 22.19+" src="https://img.shields.io/badge/node-%3E%3D22.19-brightgreen">
</p>

> [!WARNING]
> **screw-bugs is in beta.** Expect rough edges and changes between versions.
> Please [tell us what breaks](#report-a-bug-or-ask-for-something).

[![A screw-bugs report on a chat app: the summary, the prompt it was started with, and the first of two issues it found, with its screenshot.](docs/images/report.png)](https://reports.screwbugs.dev/tWR6URsAZ7qlCT7mgqGHNpiutmo4sSCgCHlzv_CfwYA/report)

<p align="center"><a href="https://reports.screwbugs.dev/tWR6URsAZ7qlCT7mgqGHNpiutmo4sSCgCHlzv_CfwYA/report">See this report live</a> · <a href="https://reports.screwbugs.dev/tWR6URsAZ7qlCT7mgqGHNpiutmo4sSCgCHlzv_CfwYA/walkthrough">and its walkthrough</a></p>

## What it does

You ask your coding agent (Claude Code, Codex, Cursor, VS Code Copilot, OpenCode or Antigravity) something like
_"check that sign-up still works"_. The agent uses screw-bugs to test it:

```mermaid
flowchart LR
  A["You ask your agent<br>to test something"] --> B["The agent writes<br>test cases"]
  B --> C["screw-bugs runs them<br>in a real browser"]
  C --> D["Video, screenshots<br>and a status per case"]
  D --> E["The agent reviews<br>the evidence"]
  E --> F["You read the report"]
```

- **Your agent decides what to test.** screw-bugs has no AI of its own and never calls a model.
- **Code runs the checks.** Every case gets a status from real checks. Your agent then reviews the
  evidence and can mark a case failed that the checks missed ([how](docs/reference.md#findings)).
- **You see what happened.** Each run is recorded as a video, with screenshots of its actions and checks.
- **It runs on your machine**, against your local app. Runs stay there unless you choose to share one.

## Quick start

You need [Node.js 22.19+](https://nodejs.org/) and Google Chrome, Microsoft Edge or Chromium.

**1. Set it up** in your project folder:

```sh
npx -y screw-bugs@latest setup
```

This adds the screw-bugs MCP server to your coding agent's project config, writes
`screw-bugs.json`, downloads what is missing (the video encoder, and a browser if you have none)
and checks that everything works.

**2. Restart your agent** in the project, and approve the `screw-bugs` server if it asks.

**3. Ask it to test something:**

```text
Use screw-bugs to check that a new user can sign up on http://localhost:3000
```

When the run ends, the agent gives you links to the report and the walkthrough.

Something not working? Run `npx -y screw-bugs@latest doctor`. It tells you what is missing and the
command that fixes it. You can also
[ask your agent to do the setup](docs/reference.md#or-ask-your-coding-agent-to-do-it).

### Install it for good (optional, macOS and Linux)

```sh
npx -y screw-bugs@latest install
```

This gives you the `screw-bugs` command in every project and asks whether to keep the links to your
reports open with a small background service, so they still open after your agent or computer
restarts. `screw-bugs update` gets the newest version and `screw-bugs uninstall` removes it again
([details](docs/reference.md#install-for-your-user)).

## What you get

Every run is saved in `.screw-bugs/runs/<job-id>/` in your project:

| File                  | What it is                                                      |
| --------------------- | --------------------------------------------------------------- |
| `report.html`         | The issues found, every case's result, and what was not checked |
| `walkthrough.html`    | The run's video with each step as a clickable script            |
| `live.html`           | Follow a run while it is going                                  |
| `video/`, `evidence/` | The session videos, and screenshots of actions and checks       |
| `evidence.json`       | Everything your agent needs to review the run                   |

The pages open in your browser through a small local server, so their links work in the browsers
built into coding tools too.

[![The walkthrough: the run's video on the left, with a box around what it clicks and the label "Click Honestly, the plain statement", and the steps on the right.](docs/images/walkthrough.png)](https://reports.screwbugs.dev/tWR6URsAZ7qlCT7mgqGHNpiutmo4sSCgCHlzv_CfwYA/walkthrough)

## Also from the command line

The same runs work without an agent, for people and CI:

```sh
npx screw-bugs run --spec job.json   # run a job file; exits 1 unless every case passed
npx screw-bugs runs                  # list recent runs
npx screw-bugs report <job-id>       # write the report again
```

These commands take `--json`, and none asks questions in CI. See the [CLI reference](docs/reference.md#cli).

## Learn more

- [Reference](docs/reference.md): everything in detail
  - [Using it from a coding agent](docs/reference.md#use-from-a-coding-agent-mcp)
  - [Writing jobs, cases and steps](docs/reference.md#jobs-cases-and-steps)
  - [Testing as a signed-in user](docs/reference.md#test-accounts)
  - [Reports](docs/reference.md#report), [walkthroughs](docs/reference.md#walkthrough) and
    [sharing a run](docs/reference.md#sharing)
  - [CI and exit codes](docs/reference.md#ci)
- [Changelog](CHANGELOG.md): what changed in each version
- [`@screw-bugs/core`](packages/core/README.md): the job format and report renderer as a package

## Report a bug or ask for something

We'd love to hear what works and what doesn't.

- **[Open an issue on GitHub](https://github.com/uxstudioteam/screw-bugs/issues/new)**. Please
  include what you ran, what you expected, what happened, and the output of
  `npx screw-bugs doctor`. Leave out anything private from your app.
- **Use the Feedback button** in any report or walkthrough to tell us about the pages themselves:
  it opens our GitHub issues. [More](docs/reference.md#feedback).
- [Browse open issues](https://github.com/uxstudioteam/screw-bugs/issues) to see if someone has
  already reported it.

## Contributing

```sh
pnpm install
pnpm check   # format, lint, typecheck and tests
pnpm build
```

See [Development](docs/reference.md#development) for the details, and [AGENTS.md](AGENTS.md) for
the rules coding agents follow in this repo.

## License

[MIT](LICENSE)
