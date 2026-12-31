# screw-bugs reference

The full guide to screw-bugs: setup, the MCP tools, the job format and every step, the CLI,
reports and sharing. New here? Start with the [README](../README.md).

> **Status: beta.** screw-bugs is in beta. `setup`, `doctor`, `init`, `run`, `status`, `report`, `accounts`, `share` and
> `runs` work. `answer` exits with code 5 and says it is not implemented yet.

## Install

In your project folder, run:

```sh
npx -y screw-bugs@latest setup
```

That one command:

- adds the screw-bugs MCP server (`npx -y screw-bugs@latest mcp`) to the project config of each
  coding agent it finds, in this project (`.claude/`, `CLAUDE.md`, `.cursor/`, `.opencode/`,
  `.agents/mcp_config.json`, …) or on the PATH: Claude Code (`.mcp.json`), Codex
  (`.codex/config.toml`), Cursor (`.cursor/mcp.json`), VS Code (`.vscode/mcp.json`), OpenCode
  (`opencode.json`) and Antigravity (`.agents/mcp_config.json`). With none found, Claude Code.
  Choose them yourself with `--agent claude`, `--agent codex`, `--agent cursor`, `--agent vscode`,
  `--agent opencode` or `--agent antigravity` (repeatable). Antigravity's entry also names the
  project folder as its `cwd` (by its full path), because Antigravity does not say which folder it
  starts a server in: run `setup` again on each machine, or after moving the project, rather
  than sharing that file. Other servers and settings in those files are kept. A file it cannot
  edit safely (JSON with comments, say) is left as it is, and it prints the entry to add yourself
  (exit code 8);
- writes `screw-bugs.json` when there is none (`--url <url>` sets its default URL; exit code 3
  when it cannot);
- downloads Playwright's ffmpeg when it is missing, and Playwright's Chromium when there is no
  Chrome, Edge or Chromium (`--no-downloads` skips both);
- ends with `doctor`'s report (exit code 4 when something is still missing).

It never asks anything, and running it again changes only what is out of date. Then restart your
agent in the project. Claude Code asks once to approve the servers in `.mcp.json`; Codex reads
`.codex/config.toml` only in a project it trusts; Antigravity loads `.agents/mcp_config.json` when
you refresh its MCP servers. Run `npx -y screw-bugs@next setup` to set the
project up with the `next` channel instead (see below).

### Install for your user

`setup` is all a project needs. On macOS and Linux you can also install screw-bugs once for your
user, for the `screw-bugs` command everywhere and links to reports that do not stop working:

```sh
npx -y screw-bugs@latest install
```

- It downloads this version with npm into a folder of its own
  (`~/.local/share/screw-bugs`, or under `$XDG_DATA_HOME`; on macOS
  `~/Library/Application Support/screw-bugs`), makes the command `~/.local/bin/screw-bugs`, and
  says what to add to your shell's startup file when that folder is not on your PATH. A file there
  that it did not make is left alone.
- It downloads Playwright's ffmpeg or Chromium when they are missing, as `setup` does
  (`--no-downloads` skips that), and ends with `doctor`'s report (exit code 4 when something is
  still missing).
- **It asks whether to keep report links open** with a background service of your user (a systemd
  user service, or a launchd agent on macOS): see [Links that stay open](#links-that-stay-open).
  `--keep-links` or `--no-keep-links` answers without asking, and changes the answer later. It asks
  only in a terminal, never in CI or with `--json`; without an answer it starts no service, and
  says so. An agent should ask you before it turns the service on.

`screw-bugs update` installs the newest version, on the same channel (`latest`, or `next` when you
installed with `npx -y screw-bugs@next install`), and restarts the service on it once uploads
in progress are done. The switch is the last step: when a download fails, or the service does not
start on the new version, the one before stays in use (exit code 11). Agents' MCP servers that are
running go on with the version they started with until they restart.

`screw-bugs uninstall` stops the service and removes all of the above. Your runs, test accounts and
project configs stay; it lists the projects whose links stop opening. Playwright's downloads are
kept too, as other tools use the same folder.

On Windows, use `npm i -g screw-bugs@latest` instead.

### Or ask your coding agent to do it

Paste this into your coding agent, in your project. It runs `setup` for itself, handles what
`setup` could not do, and tells you how to start the server.

```text
Set up screw-bugs (local browser QA for coding agents, over MCP) in this project.

1. In the project's root folder, run: npx -y screw-bugs@latest setup --agent <id>
   where <id> is the coding agent you are:
   - Claude Code: claude    (config file: .mcp.json, entry under "mcpServers")
   - Codex: codex           (config file: .codex/config.toml)
   - Cursor: cursor         (config file: .cursor/mcp.json, entry under "mcpServers")
   - VS Code / Copilot: vscode  (config file: .vscode/mcp.json, entry under "servers")
   - OpenCode: opencode     (config file: opencode.json or opencode.jsonc, entry under "mcp",
                             or under "mcp.servers" if the file already uses that)
   - Antigravity: antigravity  (config file: .agents/mcp_config.json, entry under "mcpServers",
                             with "cwd" set to this project's folder)
   If you are none of these, stop and tell me.
   Run it outside any sandbox (ask me to approve that): it needs network access for npx and its
   downloads, writes your config file (which sandboxes often make read-only) and starts a
   browser to check this machine. In a sandbox it can hang or report a missing browser.
   If you can tell this app's local dev server URL (from package.json scripts or the README),
   add --url <that URL>.
2. Read all of its output, whatever the exit code, and act on every line of these kinds:
   - "Add this to <file> yourself:": setup left your config file alone. Add the entry printed
     under it to that file yourself, keeping everything else in it (comments included) as it is.
   - A line marked ✗ or ! with "Fix:" (and often "Run:") under it: something this machine needs
     is missing or out of date. Show these to me, and ask me before running any command.
   - "✗ screw-bugs.json …": the project file could not be written. Tell me why.
   - Any other line marked ✗ (such as a download that failed): tell me what it says.
   It is all done only when no line is marked ✗.
   Install nothing else, and do not edit any other files.
3. Tell me what changed, and how to start the server in you:
   - Claude Code: run /mcp (or restart in this project) and approve "screw-bugs" from .mcp.json.
   - Codex: restart in this project, and trust this folder if asked (Codex loads
     .codex/config.toml only in a trusted project).
   - Cursor: open Cursor Settings > MCP and check "screw-bugs" is listed and turned on (reload
     the window if it is not there yet).
   - VS Code: open .vscode/mcp.json and click "Start" above "screw-bugs" (or run "MCP: List
     Servers"), then use it from Copilot Chat in Agent mode.
   - OpenCode: restart in this project.
   - Antigravity: in the IDE, open the agent panel's "…" > MCP Servers > Manage MCP Servers and
     refresh; in the CLI (agy), run /mcp. Check "screw-bugs" is listed and turned on.
```

## Requirements

Node.js 22.19 or newer, and Google Chrome or Microsoft Edge (or Playwright's Chromium). Check with:

```sh
npx screw-bugs@latest doctor
```

`doctor` installs nothing. It tells you what is missing, the command that fixes it and why.

Every run is recorded as video, which needs Playwright's ffmpeg. If `doctor` cannot find it, it
fails (exit code 4) and prints the command that downloads it,
`npx -y playwright-core@<version> install ffmpeg`, pinned to the Playwright that screw-bugs uses.
Without it no run starts: `start_run` and `screw-bugs run` reply with the same command (exit code 4).

## Use from a coding agent (MCP)

`setup` (see [Install](#install)) registers the server for you. To add it by hand instead, for
Claude Code across all your projects:

```sh
claude mcp add screw-bugs -- npx -y screw-bugs@latest mcp
```

To try a newer build of `main` instead, use the `next` channel: builds of `main` are published
from time to time as prereleases under the npm tag `next` (for example `0.1.1-next.57.gfa82ee8`,
which names its commit), with `npx -y screw-bugs@next mcp`. `doctor` shows the version and commit that is
running. A `next` build checks for, and suggests, newer `next` builds only.

Tools: `doctor`, `start_run` (returns a job ID right away; the run continues inside the MCP
server), `run_status`, `submit_findings`, `answer_question`. `start_run` takes the same job as a
`--spec` file, without `version`, and there `summary` is required. Upload paths are relative to the
project the MCP server runs in; the agent creates those files there with synthetic content (see
[Uploads](#uploads)), and when one is missing or unusable, `start_run` starts nothing and replies
with the files needed.

The loop has two passes. The agent plans: it submits cases, each with a plain `success` sentence
of what success looks like. screw-bugs runs them in a real browser, records a video, captures
screenshots and decides every status in code. Then the agent reads the evidence and writes it up
with `submit_findings`; screw-bugs checks the write-up against the run and re-renders the report.
Without a write-up the report still renders from the run alone.

`run_status` takes a `jobId` and an optional `waitSeconds` (0–60, default 0): if the run is still
queued or running, it waits up to that long for the run to end before replying. It rereads the
ledger, so it also works for runs started by another process. While the run is still going, the
reply says which case and step it is on, then gives the run folder, `ledger.json` and its live page
(see [Following a run](#following-a-run)):

```text
Job 20261029-104857-3f9a01c2 is running case 2 of 3 (reply-maya), step 4 (click): 0 passed, 1 failed, 0 blocked, 1 not verified; follow it as it runs in live.html (the URL below).
/path/to/project/.screw-bugs/runs/20261029-104857-3f9a01c2
/path/to/project/.screw-bugs/runs/20261029-104857-3f9a01c2/ledger.json
http://127.0.0.1:41234/20261029-104857-3f9a01c2/live.html
```

Once the run has ended, its reply is
the counts, then a compact evidence pack: two lines per case (cases that did not pass first), the
status and reason, then the deciding step and when it ran, the screenshot IDs, the timecodes (ms
into the session video) a write-up may use, where the page was, HTTP errors, the visible text
near where the case stopped, the start of the first visible frame's text (`frame "…"`, such as
an `<iframe>` preview) and how many images and links the page showed (`4 images, 6 links in
evidence.json`). Then the paths:

```text
Job 20261029-104857-3f9a01c2 is finished: 1 passed, 1 failed, 0 blocked, 0 not verified; watch it step by step in walkthrough.html (the URL below).
- blog-link (failed): Clicking the "Blog" link: The page it opened returned HTTP 404.
  step 2 at 5400 ms; shots 02-01 02-02; timecodes 5000 5100 5400 6300; url http://localhost:3000/blog; http 404 http://localhost:3000/blog; text "Not found"
- home (passed)
  shots 01-01; timecodes 0 120 4900
/path/to/project/.screw-bugs/runs/20261029-104857-3f9a01c2
/path/to/project/.screw-bugs/runs/20261029-104857-3f9a01c2/ledger.json
/path/to/project/.screw-bugs/runs/20261029-104857-3f9a01c2/evidence.json
http://127.0.0.1:41234/20261029-104857-3f9a01c2/report.html
http://127.0.0.1:41234/20261029-104857-3f9a01c2/walkthrough.html
```

Each reason is cut to 150 characters and every field is capped. Every case is listed: those that
did not pass first, then passed cases with a flagged step, then the rest. A step is flagged when its
element was measured as not showing on the screen, though the step held: for example
`  step 9 (waitFor menuitem "Recipes" to be visible): 0% on screen: clipped by div[role="menu"]; shot 02-05`.
A flag is a measurement for the agent to check against that screenshot; it never changes a
status. A video that is missing or incomplete gets a line saying why.
`evidence.json` has the whole pack. Once the run has ended and its report exists (see
[Report](#report)), the reply gives the report's URL on the MCP server's local report server (see
[Viewing reports](#viewing-reports)), then the [walkthrough](#walkthrough)'s URL when the run has
one; each page's file path stands in for its URL only when there is no URL. Pages opened over
the URL play their video, also in browsers built into coding tools. When the run has a
walkthrough, the first sentence says to watch the run there, and the bare session video
(`video/session-1.webm`) is left out of the list: the walkthrough plays it with every step. A run
without a walkthrough lists its video before the report. `submit_findings` gives the report and
walkthrough the same way, and its sentence names the walkthrough too.

### Findings

`submit_findings` (CLI: `screw-bugs findings <job-id> <file|->`) takes the agent's write-up, in
fixed slots with short texts:

```json
{
  "headline": "Signing in works, but a wrong password gets no error.",
  "fixes": [
    {
      "title": "Show an error for a wrong password",
      "severity": "high",
      "caseIds": ["wrong-password"],
      "why": "Users are left on the form with no idea what happened.",
      "evidence": [
        { "shot": "02-02", "target": { "label": "Password" }, "mark": "red", "note": "No error" },
        {
          "shot": "01-03",
          "target": { "role": "alert" },
          "mark": "green",
          "note": "Sign-up shows one"
        }
      ]
    }
  ],
  "cases": [
    {
      "id": "wrong-password",
      "did": ["Signed in with a wrong password."],
      "worked": ["The form stayed filled in."],
      "didnt": ["No error message appeared."],
      "failed": "A wrong password gets no error, so users cannot tell what happened.",
      "highlights": [
        {
          "shot": "02-02",
          "target": { "label": "Password" },
          "mark": "red",
          "note": "No error here"
        }
      ],
      "keyMoments": [{ "ms": 5400, "label": "Sign in pressed" }],
      "observed": ["The button stays enabled while signing in."]
    }
  ],
  "notTested": [
    { "what": "Password reset", "why": "The test inbox was not available." },
    { "what": "Signing out", "why": "Sign-in failed first.", "caseId": "wrong-password" }
  ],
  "nextTests": ["A locked account"]
}
```

Case IDs, screenshot IDs and timecodes must be ones `run_status` gave for that case (a fix's
`evidence` may use a screenshot of any case of the run); findings that
do not fit are rejected with one line per problem saying what to change (exit code 6), and nothing
is saved. A case named that does not exist is one of those problems.

Code sets each case's status; findings can mark a case failed and, only where the project allows
it (below), passed. Give a
case `failed` (one line saying what is wrong) whenever your own evidence (the app's database, its
logs, the screenshots, the video) shows it did not do what its `success` says, even if every check
passed, such as a chat reply that claims the right persona's name but comes from another one.
Minor things that did not work go in `didnt`, which never fails a case. A case marked failed then
counts as failed everywhere results are shown: the report's card (failed, labelled as the agent's
verdict, with its reason and the code's result beside it, such as "Checks passed") and its counts,
the walkthrough, the PR summary, the `submit_findings` reply, `run_status` (`2 failed (1 by the
agent's review)`, with the case listed among the failures) and the CLI's `status`, `findings`,
`report` and `runs` (`--json`: `cases`, each with its `status` as shown, the code's `checkStatus`
and `agentFailed`). `ledger.json` and `evidence.json` keep the code's statuses.

Sometimes a case fails because the test itself was wrong (a wrong target, check or expectation),
while the evidence shows the site did what the case's `success` says, such as a not-found page
whose step did not expect its HTTP 404. A review may then turn that case into a pass with
`passed` (one line saying why), but only when the project opts in; it is off by default, and the
agent never decides it:

```json
{ "version": 1, "baseUrl": "http://localhost:3000", "review": { "agentMayPass": true } }
```

With it on, `passed` is taken only for a case the checks failed or blocked, never together with
`failed`; without it, findings that give `passed` are rejected with a line saying how to turn it
on. A case passed this way counts as passed everywhere results are shown, labelled "Passed by the
agent's review" with the code's result and reason beside it (`run_status`: `3 passed (1 by the
agent's review)`; `--json`: `agentPassed` beside `checkStatus`).

A highlight names an element like a step `target`; code
finds it in the page state saved with that screenshot and draws the box: red for a problem, green
for what is as expected. One it cannot place unambiguously is reported in words, never guessed;
so is one on a page with more elements than were saved with the screenshot, unless none of those
could match it too.
A highlight takes the targets a step takes: `role` (with `name`), `text`, `label`, `alt` and
`css`, with `frame`. Since the browser is gone by then, CSS is matched against what was saved with
the screenshot: each element's tag, ID, classes and attributes (at most 12, values cut to 120
characters; never `style`, event handlers or `value`), and the elements it is in. So tags, `*`,
`#id`, `.class`, attribute selectors with every operator and the `i` flag
(`iframe[data-test="preview"]`, `a[href*="linkedin.com/in/" i]`), `:not()`, lists (`a, button`)
and the descendant and child combinators (`.clients img`, `footer > a`) work, for elements and for
frames, including the frame selectors that hints suggest (`iframe[title='Inner box']`). Values are
compared as Chromium does: ignoring ASCII case for the attributes HTML lists as case-insensitive
(such as `type`, `lang`, `rel` and `target`) on HTML elements, and with the `i` flag (ASCII letters
only); otherwise exactly, or with the `s` flag (which Chromium itself does not take, so a step
cannot use it). Whatever was not saved whole is never guessed at: a selector whose result depends
on a value cut at 120 characters (such as `[data-x$="…"]`), on an attribute that was not saved
(such as `style`, or past the first 12), on a class past the first 8 (as in `:not(.ghost)`) or on
an enclosing element that was not saved is refused in words, as one that matches nothing is not. What needs
more than that, such as `:nth-child()`, `:hover`, the `+` and `~` combinators or Playwright's `>>`,
is refused in words naming the highlight, such as
`02-03 css "li:nth-child(2)": the CSS selector uses ":nth-child(2)", which cannot be checked
against the page state saved with the screenshot; …`. Name such an element by role, text, label
or alt instead. An element inside an `<iframe>` is named with `frame`, as in a step
(`{ "frame": { "css": "iframe.preview" }, "text": "Hi, I'm Nadia" }`): the frame is found among
the frames visible on that screenshot, the element among that frame's elements, and its box is cut
to the part of the frame that shows. A highlight without `frame` names an element of the page
itself; when it is only inside a frame, the reply says to name the frame. A highlight is drawn
only on what the screenshot shows: an element that was in the page or frame but not visible when
it was taken (transparent, such as a section that had not faded in yet, or cut away by its box or
by its frame) gets no box and says why; and when another match is on the screenshot, matches
outside it (a copy far below a viewport screenshot, or outside the part of its frame that shows)
or not visible are left out, and the legend says how many. A highlight's optional `region` marks
only a part of its element, as fractions of the element's box (`{ "x": 0.4, "y": 0.6, "width":
0.3, "height": 0.2 }`), such as a line of text inside a picture: code clips it to the box it found
and draws the part, with the whole element dashed around it; the agent still never gives
coordinates on the screenshot.

A fix's `evidence` is marks like highlights, on screenshots of any case, in the order to compare
them: give a mismatch both sides (the preview, then the page it should match). The report shows
each fix as an issue, with its evidence side by side, each screenshot zoomed in on those marks and
captioned with the mark's note and its case, with the time it was taken as a link into the video;
every other mark on that screenshot is drawn too. A failed case no fix names gets an issue of its
own.

Every fix must say what shows it, by one of these; findings with a fix that says none are rejected,
and the message lists the screenshots of the fix's cases:

- `evidence`, as above. Look at each screenshot first, and give only ones that show the problem.
- `video` (`{ "caseId": "checkout", "ms": 5400 }`, one of that case's timecodes), for what only the
  video shows, such as an element that jumps. The issue links to that moment, and has no screenshots
  but those of `evidence`, which it may go beside. A moment of a session whose video was not saved,
  or ends before it, is rejected.
- `notShown` (one line on how you saw it), when nothing in this run shows it, such as something
  measured by hand or seen on another page. The issue then says "Not shown in this run" with that
  line, has no screenshots, and links to one of its cases (the first that did not pass, else the first) only as
  the related test. Never
  with `evidence` or `video`.

Findings saved before this was asked still show: a fix that says none of these shows its cases'
Actual and Expected screenshots, when they have them, and links to its test in the video.
A mark that is both a case's highlight and a fix's evidence (the
same element, colour and region) is drawn once.

`notTested` lists what the run did not cover and why (and, with `caseId`, the case that did not
finish and left it out); the report shows it in the fold "What I didn't check" with the cases that
could not finish, and a run whose cases all passed then reads "7 of 7 cases passed · 3 areas not tested"
rather than "All 7 cases passed". `observed` lines are
shown as "observed, not checked by a step". The findings go to `findings.json`; screenshots with
highlights get a copy with the boxes drawn in, under `annotated/` (named for that write-up, so a
copy drawn for an earlier one is never shown), and the report is written again, so it shows the
write-up, labelled as the agent's.

Limits (each text is one line, not blank; findings past them are rejected with what to change):

| Field                               | Limit                                                            |
| ----------------------------------- | ---------------------------------------------------------------- |
| `headline`                          | 160 characters                                                   |
| `fixes`                             | at most 10; `title` 120 characters, `why` 240, `caseIds` 1 to 10 |
| `cases`                             | at most 100                                                      |
| `did`, `worked`, `didnt` (per case) | at most 8 lines each, 160 characters a line                      |
| `failed` (per case)                 | 160 characters                                                   |
| `highlights` (per case)             | at most 6; `note` 120 characters                                 |
| `evidence` (per fix)                | at most 4; `note` 60 characters                                  |
| `notShown` (per fix)                | 160 characters                                                   |
| `keyMoments` (per case)             | at most 8; `label` 80 characters                                 |
| `observed` (per case)               | at most 5 lines, 200 characters a line                           |
| `notTested`                         | at most 8; `what` 100 characters, `why` 160                      |
| `nextTests`                         | at most 8 lines, 200 characters a line                           |

## Jobs, cases and steps

```json
{
  "version": 1,
  "url": "http://localhost:3000",
  "title": "Sign-in after the refactor",
  "trigger": {
    "source": "local-agent",
    "prompt": "check that login still works after my refactor"
  },
  "summary": "Signing in with a test account still reaches the dashboard and greets the user.",
  "cases": [
    {
      "id": "login-works",
      "title": "Signing in reaches the dashboard",
      "steps": [
        { "action": "goto", "url": "/login" },
        { "action": "fill", "target": { "label": "Email" }, "value": "test@example.com" },
        { "action": "click", "target": { "role": "button", "name": "Sign in" } },
        { "action": "expectUrl", "includes": "/dashboard" },
        { "action": "expectText", "text": "Welcome" },
        { "action": "screenshot", "name": "dashboard" }
      ]
    }
  ]
}
```

Every job says what started it, and three optional free-text fields describe it. screw-bugs saves
them in `job.json` and shows them in `status` and the report, but never reads or interprets them:
only `cases` decide what runs.

- `trigger` (required): where the request came from and the request itself. `source` is `github`
  (a comment on an issue or pull request), `slack` (a Slack message) or `local-agent` (the user
  asked their coding agent directly); `prompt` is the request in the requester's own words,
  verbatim when possible; `url` (optional) links the GitHub comment or Slack message, and the
  report links to it. The report shows it in a row under the verdict, such as "Slack comment" and
  the request on one line, which expands to the whole request. Runs recorded before triggers show
  their `instructions` instead.

- `title`: a short name for the run, one line of at most 80 characters, such as
  `Notes app walkthrough` or `Checkout on mobile`. It is the report's heading. Without one, the
  heading is the app's own page title as the run recorded it (from the first case that recorded
  one), else the target's host.
- `summary`: what these cases test and why, written by whoever wrote the cases, for a reader who
  never sees the steps. Not a list of steps. Without one, screw-bugs derives a summary from the case
  titles, such as `Checks: page loads; signup with a valid email`.

With `run`, `--title <text>` and `--summary <text>` override the same fields in a `--spec` file, and
`--trigger github|slack|local-agent`, `--prompt <text>` and `--trigger-url <url>` override the
trigger's `source`, `prompt` and `url`. A job with no trigger in either starts nothing (exit 2).

`device` is optional: `desktop` (the default, a 1280×800 window) or `mobile`, which emulates an
iPhone 17 (Playwright's profile: viewport, user agent, pixel ratio and touch). screw-bugs only
launches Chrome, Edge or Playwright's Chromium, never WebKit, so mobile pages are still rendered by
Chromium: this catches responsive layout and touch problems, not Safari-only bugs. With `run`,
`--device desktop|mobile` overrides the value in a `--spec` file.

| Step           | Fields                                | What it does                                                    |
| -------------- | ------------------------------------- | --------------------------------------------------------------- |
| `goto`         | `url`, `status`?                      | Open a URL; paths resolve against the job URL. HTTP 400+ fails. |
| `reload`       | `status`?                             | Reload the page; judged like `goto`                             |
| `click`        | `target`                              | Click an element; a page it opens with HTTP 400+ fails          |
| `hover`        | `target`                              | Move the pointer over an element, for controls shown on hover   |
| `fill`         | `target`, `value`                     | Replace the value of an input                                   |
| `upload`       | `target`, `files`                     | Choose files for a file input (see [Uploads](#uploads))         |
| `press`        | `key`                                 | Press a key, such as `Enter`; a page it opens with 400+ fails   |
| `expectText`   | `text`, `frame`?                      | Expect the text to become visible (case-insensitive substring)  |
| `expectNoText` | `text`, `frame`? or `target`?         | Expect the text not to show, as text, alt text or label         |
| `expectUrl`    | `includes`                            | Expect the page URL to contain this                             |
| `expectLink`   | `target`, `href`, `match`?            | Expect a link to go to an address, without following it         |
| `waitFor`      | `target`, `state`?                    | Wait until the target is visible, hidden, attached or detached  |
| `scroll`       | one of `target`, `to`, `by`; `frame`? | Scroll, then screenshot the view                                |
| `screenshot`   | `name`                                | Save a full-page screenshot as evidence                         |

To test that a page is supposed to answer with an error, such as a real not-found page for an
unknown path, give `goto` or `reload` the exact HTTP status its page must answer with:
`{ "action": "goto", "url": "/reports", "status": 404 }`, then check the page as usual
(`{ "action": "expectText", "text": "Page not found" }`). That page (after redirects; not a later
load, nor one in a new tab) must then answer with exactly that status: any other fails the step,
a 200 included (a "soft 404"), such as `Opening /reports: The page returned HTTP 200, not the
expected 404.` Without `status`, any status below 400 is fine. The report shows it in the step
(`Go to /reports (expects HTTP 404)`).

Every step that waits (all but `screenshot`) takes an optional `timeoutMs`, from 100 to 180000
(three minutes): how long to wait for its element, text, URL, state or frame (default 5000), or
for the page it loads (`goto`, `reload`, `press`; default 15000). A page that a `click`, `fill`, `upload` or an
expectation starts loading gets at least the default 15 seconds, or the step's `timeoutMs` when
that is longer. A page load that has not finished by then blocks the case and is stopped, so the
case's screenshot and page facts show the page as it was before that load. Use it for slow work, such as generation that takes a minute:
`{ "action": "expectText", "text": "Your portfolio is ready", "timeoutMs": 120000 }`. A failed
expectation says how long it waited (`did not appear within 5 s`), and the report shows a timeout
that is not the default next to its step (`waited up to 120 s`).

### Waiting and scrolling

`waitFor` waits until its target reaches `state`: `visible` (the default; a match is visible),
`hidden` (none is), `attached` (a match is in the page, seen or not) or `detached` (none is). Use
it for work that ends without a message, such as a preview that restyles after a template switch:

```json
{ "action": "waitFor", "target": { "css": "iframe.preview--restyling" }, "state": "detached" }
```

It is an expectation: not reaching the state in time fails the case, such as
`An element matching css "iframe.preview--restyling" was still in the page after 5 s.` A
screenshot follows, with the target's box for `visible` and `attached`.

`scroll` takes exactly one of `target` (scroll that element into view, in its frame too), `to`
(`"top"` or `"bottom"`) or `by` (CSS pixels down, negative for up; at most 20000 either way); with
`to` or `by`, `frame` scrolls that frame's document instead of the page:
`{ "action": "scroll", "frame": { "css": "iframe.preview" }, "to": "bottom" }`. A screenshot of
what is in view follows, so content below the first screen, in the page or in a frame, shows up
in the evidence. A target that is not found blocks the case. Pages that scroll an inner box of
their own rather than the document need a `target` in that box.

### Checking that something is not there

`expectNoText` passes when its text does not show: not as visible text, not as the alt text of an
image (an `<img>`'s `alt`, an `<svg>` logo's label) and not as an ARIA label. So sample content
that is only images, such as client logos, fails it as it should:

```json
{ "action": "expectNoText", "text": "Acme" }
```

Without `frame` or `target`, it looks at the page and at every frame visible in it, as a person
sees the page; with `frame`, in that frame's document and the frames inside it; with `target`,
inside that element (itself included, so its own `aria-label` or `alt` counts) and the frames
inside it (give a frame in the target itself). What is not seen does not count: hidden, without
a size, or almost transparent (opacity below 0.1, with what is around it and its frame). It does
not pass just because the page has not rendered yet: it first waits until there is something to
look at (any visible text or image; an `<iframe>` counts only by what it shows) and every frame
where it looks shows something, up to its `timeoutMs` (default 5000), and then watches for 1
second, so text that shows a moment late still counts. It passes only when every look in that
second read everything it had to. The reason says where it was found:

```text
Checking that "Acme" is not shown after opening /about: "Acme" is on the page (image alt "Acme logo" in .clients).
Checking that "Hooli" is not shown: "Hooli" is on the page, in iframe css "iframe.preview" (image alt "Hooli").
```

A page (or frame, or target) that shows nothing at all within the wait blocks the case
(`Nothing showed on the page within 5 s, so there was nothing to look for "Acme" in.`), and so does
a target that is not there. Every visible frame where it looks is read, whatever its size. Only
what happens when a frame cannot be judged depends on it, and on what the frame holds:

- A frame smaller than 16×16 CSS pixels in both directions where it shows (a 1×1 tracking pixel)
  that cannot be read or stays empty blocks nothing: it cannot show text a person can read. Text
  it does show is still found.
- A frame that stays empty and is tiny, or is a blank `about:blank` frame nothing was loaded into
  (a placeholder a script may fill), is watched for the whole `timeoutMs` rather than 1 second:
  text that appears in it at any point then fails the case; if it stays empty, the case passes.

Shadow roots (custom elements, web components) are read as they render, slotted content included,
for text, alt text, labels and the frames inside them; opacity and clipping follow what renders
where (a slot, a host), not only the markup. Open roots are read like the rest of the page.
Closed ones, which no page script can reach, are found and read through the browser's DevTools
protocol (CDP), with the same rules, in every process the documents where it looks run in (a frame
of another site may have its own); when one of those cannot be reached, the case is blocked. They
are looked for as the 1-second watch starts and as it ends, and when a document where it looks
shows nothing else (so a frame whose only content is in a closed root is ready). Once a check has
found any where it looks, it reads them on every look, so text that shows in one for a moment
still counts; a page with none pays nothing more. One read lists the whole page: about 15 ms for
2,000 nodes, 80 ms for 10,000 and 300–500 ms for 50,000, plus about 1 ms per closed root. When
reading them on every look takes more than 1 second, they cannot be watched closely, and the case
is blocked. CDP's answers are checked like any other outside input; one that does not fit blocks
the case. screw-bugs only drives Chromium-based browsers, which all have CDP; without it, closed
roots would not be read. A closed root that cannot be read blocks the
case. An absence is never
told from a look that did not see everything: when, by the end of the wait, any other frame where
it looks showed nothing (such as one still loading its page) or could not be read, where it looks
shows more than 20 frames (for a check with `frame` or `target`, frames elsewhere on the page are
neither counted nor read), or a document holds more than it reads (200,000 elements and text nodes, 20,000 images
and labelled elements), the case is blocked and the reason says what was missed, such as
`Not everything could be looked at (the frame iframe css "iframe.preview" showed nothing within 5 s), so it cannot be told that "Acme" is not there.` A screenshot of what is in view follows a pass. Check after the page
has done its work, such as after an `expectText` for its success message, and in a case that
continues from the one that made it (see [Continuing a case](#continuing-a-case)).

### Images and links

Logos and icons are often images with no text of their own, so text targets never find them. A
`target` finds an image by its alternative text with `alt`: the `alt` of an `<img>` (or an
`<area>` or image button), or the ARIA label of an element with role `img`, such as an `<svg>`
logo (case-insensitive substring, like `text`):

```json
{ "action": "waitFor", "target": { "alt": "Acme logo" } }
```

`expectLink` checks where a link goes without following it. Its target is the link, or an element
inside one (such as a logo in a link); `href` is what its absolute address must contain, or with
`"match": "exact"`, what it must be (a path such as `/about` is resolved against the page URL):

```json
{
  "action": "expectLink",
  "target": { "role": "link", "name": "LinkedIn" },
  "href": "linkedin.com/in/"
}
```

A link elsewhere fails the case with where it goes
(`The link goes to https://twitter.com/ada, which does not contain "linkedin.com/in/".`), and so
does an element that is not a link, or none at all within the step's wait. A screenshot with the
link's box follows when it passes. It takes `frame` in its target, as every target does.

What a run saves says what images and links a page shows. Each screenshot's page state has, for
images, their alt text (`alt`) and source (`src`; a `data:` URL is cut to its type, such as
`data:image/png;base64,…`), and for links their absolute address (`href`); their boxes give their
size. Every case's page facts (in the ledger and `evidence.json`) list the images visible in the
page and in each visible frame when it ended, with alt text, source and size in CSS pixels, and
the links, with text and address: at most 12 of each, addresses cut to 300 characters. Decorative
images, with an empty `alt`, are left out. The evidence pack names each screenshot's page state
file (`page`).

### Frames

Pages often show content in an `<iframe>`, such as a generated portfolio's preview. A `target`
reaches into one with `frame`, itself found like a target (the first visible match is used):

```json
{ "action": "click", "target": { "frame": { "css": "iframe.preview" }, "text": "Contact" } }
```

For frames inside frames, `frame` is a list, outermost first (at most 4). `expectText` takes
`frame` too, to look for its text in that frame's document. Same- and cross-origin frames both
work. Reasons and reports name the frame: `click text "Contact" in iframe css "iframe.preview"`.
Text inside a frame is never found without `frame`, as in the browser, where the page's own
document does not hold it.

When a step did not find its text or element, and it is in a visible frame the step did not
name (or, for a step with `frame`, in the page itself or in another frame), the reason says what
to change, in the form a step takes it:

```text
Looking for "Get in touch" after clicking "Contact": Not found within 5 s; it is in an iframe: add "frame":{"css":"iframe[title='Portfolio preview']"}.
```

The frame is named as a person would: by its ID, test ID, name, title or ARIA label, else by a
class, as a selector that matches only it; up to 2 are named when several hold it. This is looked
for only after the step's own wait is over, for at most a second, so passing runs never pay for
it. A reason with a hint fits within the 150 characters `run_status` shows, so it is never cut:
the step's message is shortened first.

Screenshots save the elements of the frames that show on them, judged as the page's own are: an
element is not visible when it is almost transparent with its `<iframe>` and what is around that,
or in a part of the frame that a box around the `<iframe>` cuts away. The scroll-through before a
full-page screenshot scrolls only the page, so frames it brings into view get to show what they
show once scrolled to, and a frame stays where a `scroll` step left it.

### Uploads

```json
{
  "action": "upload",
  "target": { "role": "button", "name": "Upload résumé" },
  "files": [
    {
      "path": "fixtures/resume.pdf",
      "about": "A 2-page PDF résumé of a fictional product designer: name, 3 jobs, 3 projects"
    },
    "fixtures/photo.png"
  ],
  "timeoutMs": 10000
}
```

`files` holds 1 to 10 files, each a path or `{ "path", "about", "allowMismatch" }`. Paths are relative to the project
(the folder with `screw-bugs.json`, where `run` or the MCP server runs); absolute paths and `..`
are rejected. `about` is one plain sentence (at most 200 characters) of what the file holds, shown
next to the step in the report and in the reply that asks for a missing file; never interpreted.

screw-bugs never makes these files: whoever writes the cases creates them in the project, such as
in `fixtures/`, with synthetic test content and no real personal data. **The files are sent to the
site under test.** Before anything starts, every file is checked: it must exist inside the project
(a link that resolves outside it is refused), be a file, not be empty, be at most 50 MB, and have
content that matches its extension, by its first and last bytes: `%PDF-` and `%%EOF` for `.pdf`,
the PNG signature and end chunk for `.png`, JPEG, GIF and WebP signatures, a ZIP archive for
`.docx`, `.pptx` and `.xlsx`, and valid UTF-8 text without NUL bytes for `.txt`, `.csv`, `.json`
and `.md`. Files of other types are checked for existence and size only.

To test how a site handles an invalid file on purpose, such as a text file named `.pdf`, give it as
an object with `"allowMismatch": true`: `{ "path": "fixtures/not-a-resume.pdf", "allowMismatch":
true }`. Only the content check is skipped: the file must still exist inside the project, not be
empty and be at most 50 MB. The report says `type check skipped on purpose` next to it. When one
step sends a file without the check and another with it, the check applies.

When any file does not do, nothing starts, and the reply lists the files needed (`run` exits with
code 7):

```text
Nothing was started: 1 upload file is missing or unusable.
- fixtures/resume.pdf (PDF): missing. About: A 2-page PDF résumé of a fictional product designer: name, 3 jobs, 3 projects
Create it at that path in the project with synthetic test content (no real personal data), then start the run again.
/path/to/project
```

Each `about` is shown whole, on one line. A file with `allowMismatch` is listed as
`- fixtures/not-a-resume.pdf (PDF, type check skipped on purpose): missing`. Other reasons are
`a folder, not a file`, `empty`, `too big (63.0 MB; at most 50 MB)`,
`not really a PDF; its content does not match its extension`, `outside the project (it links to a
file elsewhere)` and `could not be read`. With `--json`, the error also has `projectRoot` and
`files`: one `{ path, type, about?, allowMismatch?, problem, reason }` each, where `problem` is one of `missing`,
`not_a_file`, `empty`, `too_big`, `wrong_type`, `outside_project` and `unreadable`.

The target is the file input itself, or the control that opens the file chooser. A file input that
the target matches, or one inside it, gets the files directly, even when it is hidden (styled
dropzones usually hide theirs); otherwise the target is clicked and the files are set on the file
chooser it opens. With neither within the step's wait, the case is blocked
(`No file input or file chooser for label "Upload" within 5 s.`), and so it is when a single-file
input or chooser is given more than one file. A screenshot after the upload shows the target, the
ledger records each file's name and size (never its contents) with the step, and the evidence pack
lists the file names. Files are never copied into the run folder.

### Continuing a case

Every case starts by opening the job URL (or its first `goto`), so what an earlier case made, such
as a page generated at a URL that only exists in this run, would be gone. A case with
`"continue": true` opens nothing: it starts on the page the case before it ended on, as it was.
That way each check of what a case made is a case of its own, and one failure hides no other:

```json
{
  "cases": [
    {
      "id": "generate",
      "title": "Generate a portfolio",
      "steps": [
        { "action": "click", "target": { "role": "button", "name": "Generate" } },
        { "action": "expectText", "text": "Your portfolio is ready", "timeoutMs": 120000 }
      ]
    },
    {
      "id": "no-sample-logos",
      "title": "The portfolio shows no sample client logos",
      "continue": true,
      "steps": [{ "action": "expectNoText", "text": "Acme" }]
    },
    {
      "id": "linkedin",
      "title": "The LinkedIn link goes to the user's profile",
      "continue": true,
      "steps": [
        {
          "action": "expectLink",
          "target": { "role": "link", "name": "LinkedIn" },
          "href": "linkedin.com/in/"
        }
      ]
    }
  ]
}
```

A continuing case runs whatever the case before it came to, failed or blocked; only a browser that
crashed stops the run, as always. Tabs and windows the case before it opened are closed, and its
page loads are not judged again (one that did not finish was stopped, so the continuing case
starts on the page as it was before that load), but a way off the web it took (such as a `data:` frame) still
blocks the continuing case. The first case of a job cannot continue: that job is rejected
(`The first case, "generate", cannot continue: there is no case before it to continue from. …`).
The ledger and the evidence pack record `continuedFrom` (the ID of the case before it), and the
report says `Continued from case generate, on the page it ended on`. Its steps are its own, from
step 1, without the added opening navigation.

A case may also have `success`: one plain sentence of what success looks like, shown in the report
next to the case and never interpreted.

Before a full-page screenshot (a `screenshot` step, or the one taken when a case stops), screw-bugs
scrolls through the page a viewport at a time and back (at most 3 seconds), so sections that only
appear once scrolled to (fade-ins, lazy images, counters) are in it. The scrolling shows in the
video.

Expectations must prove the behavior: expect what only shows when it worked (or failed), such as
the exact success or error message or a URL change. `{"action": "expectText", "text": "Welcome,
Ada! Your account is ready."}` after signing up proves something; `{"action": "expectText",
"text": "Email"}` does not, since a field label is on the page before and after.

A `target` is exactly one of `{ "role": "button", "name": "Save" }` (`name` optional),
`{ "text": "..." }`, `{ "label": "..." }`, `{ "alt": "..." }` (an image's alt text, see
[Images and links](#images-and-links)) or `{ "css": "..." }`, plus an optional `frame` (see
[Frames](#frames)). When several elements match, the first visible one is used.

Cases run one after another, in job order, in one browser session (one test user in one browser),
recorded as one continuous video (`video/session-1.webm`, at the viewport's own size: 1280×800 on a
desktop, 402×680 on a phone). Cookies and storage carry over from one case to the next, so a case can rely on what an earlier one did (signing in)
and can be affected by it. A failed or blocked case does not stop the session; only a browser that
crashes does, and the cases after it are then `not_verified`. A case whose first step is not `goto`
starts at the job URL, unless it continues (see below). A job without cases gets one "page loads" case: it opens the URL, passes when there is no HTTP
error, and takes a screenshot. Waiting for elements and expectations gives up after 5 seconds, and
page loads after 15, unless a step gives its own `timeoutMs`.

Every page load of a case is judged, in its own page and in any tab or window it opens (a
`target="_blank"` link, `window.open`), whenever it happens. Before each step runs, and before the
case is judged, screw-bugs waits until no page is loading (each for up to 15 seconds from when it
started, or the `timeoutMs` of its step), then judges every page load since the previous step against the step during which it
started:

- An HTTP error status (400 or above) fails that step, such as
  `Clicking the "Blog" link: The page it opened returned HTTP 404.` A redirect counts by the page
  it ends at. A `goto` or `reload` with `status` judges its own page by that status alone.
- A page that could not be loaded at all blocks it
  (`The page it opened in a new tab or window could not be loaded: net::ERR_CONNECTION_REFUSED.`),
  and so does one that did not get its response within 15 seconds
  (`The page it opened did not finish loading within 15 s.`).
- A page load that starts during an expectation or a screenshot is that step's, although the step
  did not cause it: `A page load that started during this step returned HTTP 404.`

Only the page itself counts: a missing image, a failing request or a frame inside it does not, and
neither does a link that only changes the hash, a download, or a navigation that a newer one
replaced. A click or key press returns as soon as it is done and then waits a quarter of a second,
so a navigation it causes (such as a form that Enter submits) starts during its step. A click that
cannot be done within 5 seconds blocks the case, whatever else is loading. Later steps act on the
case's own page, never a new tab, and every tab the case opened closes before the next case starts. A page
load that starts after the last step is over is not judged.

screw-bugs only opens `http` and `https` pages; `localhost` and private addresses are fine. The job
URL must be one, and a case is blocked at any step that would leave the web for a local file or a
`data:`, `blob:`, `javascript:`, `view-source:` or browser page: a `goto` to one is not opened, a
link to one is not clicked, and a case whose browser ends up on one anyway is blocked and nothing
more is captured from it. That last check watches every navigation of every frame in every page of
the case, new tabs included, however it happened (a link changed as it was clicked, a script, a
redirect, an iframe): `A frame in the page went to a data: URL`. Frames may also be `about:blank`
or `about:srcdoc` (HTML the page wrote itself), and a frame that failed to load shows Chromium's
own error page. A `javascript:` link that a page swaps in at the last moment is not a navigation:
it runs as the page's own script, like any other script on the page, so it is not blocked.
Chromium itself refuses an `http` page's navigation to a `file:` URL, and a page's own top-level
navigation to a `data:` URL; nothing happens then.

| Status         | Meaning                                                                |
| -------------- | ---------------------------------------------------------------------- |
| `passed`       | Every step ran and every expectation held                              |
| `failed`       | An expectation did not hold (including an HTTP error status)           |
| `blocked`      | A step could not run, such as a target not found or a failed page load |
| `not_verified` | Never reached: no browser, or the run was stopped                      |

### Test accounts

A job can run signed in as a test user. You sign in to the account once, in a live view of a
browser screw-bugs runs, and screw-bugs saves the session; every later run of a job with that
account starts signed in. What you type there goes to that browser and nowhere else: it is never
logged, recorded or saved; only the session (the app's cookies and storage) is kept.

```json
{ "url": "http://localhost:3000/billing", "account": "trial-user", "cases": [] }
```

`account` is a label, or `{ "label": "paid-user", "about": "Pro plan, paying monthly" }` to name a
new one and say what kind of user it is. Without `account`, a run is signed out: a fresh browser
with no cookies or storage, whatever accounts are saved, for public pages, the sign-up or sign-in
flow itself, or what a visitor sees. The saved accounts are listed in
`.screw-bugs/accounts.json` (label, `about`, origin, when it was saved; never a secret), so your
agent can pick the one whose `about` fits what it tests, such as a user on a trial or a paying one.

When the account has no saved session for the job URL's origin, nothing starts. Over MCP, the
reply gives a link to the live view (`http://127.0.0.1:<port>/<token>/`, or one at this machine's
tailnet name when Tailscale is running); open it, sign in as that
user (OAuth redirects and codes by email or an app work; passkeys and security keys do not, since
they need your own device), press **Save sign-in**, then
have your agent start the job again. `start_run` also takes an optional `waitSeconds` (0–600,
default 0): with it, the call waits up to that long for you to press **Save sign-in** and then
starts the run, so nobody has to tell the agent you are done. Since the link reaches you only in a
reply, an agent calls once without `waitSeconds` to get the link and show it to you, then again
with `waitSeconds` to wait. The wait counts from the call, opening the sign-in included; when it
runs out, a save already in progress gets up to 5 seconds to finish, then the call looks for a saved session once more and otherwise gives the same link again.
The live view opens the app at once, so when the account is not in `.screw-bugs/accounts.json`
yet, agents first get the app running and what that user needs to sign in (the user itself, in a
local database), then start the job before the rest of their preparation (seeding test data), so
you can sign in meanwhile. From the CLI, `screw-bugs run` exits with code 9
(`SignInNeeded`) and prints the command that opens the live view:

```sh
npx screw-bugs accounts sign-in trial-user --url http://localhost:3000 --about "On a 14-day trial"
```

- **On another device.** When Tailscale is running, the live view listens at this machine's
  MagicDNS name, so you can sign in from your phone or another computer on your tailnet; without
  it, on 127.0.0.1, so it opens only on this machine (in your coding tool's browser, for example).
  It follows `SCREW_BUGS_REPORT_HOST` (below; `127.0.0.1` keeps it on this machine), or set
  `SCREW_BUGS_SIGN_IN_HOST` for the live view alone: `tailnet`, this machine's full MagicDNS name
  or its Tailscale IP (`tailscale ip -4`). The link
  then uses what you set, and with a name the IP it resolves to works too. It never listens on
  every interface. The link holds a random token and works only while that
  sign-in is open; it closes when you save or cancel, after 15 minutes without use, or when the
  MCP server or the command stops.
- **Keeping it current.** A session is saved for one origin; a job on another origin (staging
  instead of localhost) asks you to sign in again, and saving replaces the session. A session whose
  cookies have all expired asks too. When a session stops working sooner (the run lands on a sign-in
  page), the agent sends `{ "label": "trial-user", "renew": true }` once, and you sign in again;
  `renew` does not ask again for 10 minutes after a save. Signing in again with another `--about`
  updates what the account is. `screw-bugs accounts` lists them and `accounts remove <label>`
  removes one.
- **Where it is kept.** `.screw-bugs/accounts/<label>.json`, readable by you alone (mode 0600, in a
  0700 folder; on Windows it has the folder's access), and never committed (`.screw-bugs/` ignores
  itself). Only the cookies the browser sends to the app's host and its own origin's storage are
  kept, so another site's sign-in (GitHub's, for an OAuth sign-in) is not. A cookie of a sibling
  host (`api.acme.dev` for an app at `app.acme.dev`) is not kept either.

## CLI

| Command                                         | What it does                                            |
| ----------------------------------------------- | ------------------------------------------------------- |
| `doctor`                                        | Check Node, browser, video, disk, Tailscale and updates |
| `run [--spec job.json] [--url <url>]`           | Run cases and wait; exit 1 unless all passed            |
| `status <job-id>`                               | State and case results of a run                         |
| `answer <job-id> <question-id>`                 | Answer a question a waiting run asked                   |
| `mcp`                                           | Serve the MCP server over stdio                         |
| `setup [--agent <name>] [--no-downloads]`       | Set up this project in one command (above)              |
| `install [--keep-links] [--no-downloads]`       | Install screw-bugs for your user (above)                |
| `update`, `uninstall`                           | Update that install, or remove it                       |
| `init`                                          | Write `screw-bugs.json` for this project                |
| `accounts [sign-in <label> \| remove <label>]`  | List, sign in to or remove test accounts                |
| `report <job-id> [--format markdown]`           | Write the report, or print a PR summary                 |
| `report <job-id> --serve [--port N]`            | Serve the report at a local or tailnet URL              |
| `walkthrough <job-id> [--serve]`                | Write (or serve) the run's video walkthrough            |
| `findings <job-id> <file\|->`                   | Submit an agent's write-up of an ended run              |
| `schema <job\|findings>`                        | Print the JSON Schema of a job or write-up              |
| `share <run> [--ticket <ticket>] [--api <url>]` | Share a run on Screw Bugs Cloud                         |
| `runs`                                          | List recent runs                                        |

Every command accepts `--json`. `run --url <url>` alone checks that the page loads. `init --url
<url>` saves a default URL, so a bare `run` uses it.

Runs go to `.screw-bugs/runs/<job-id>/` in your project: `job.json`, `ledger.json` (the status and
reason of every case, and when each case and step ran in the video), `evidence/` (screenshots, each
with a `.json` file of the page state at that moment), `video/` (one video per session),
`evidence.json` (the evidence pack), `findings.json` and `annotated/` (once an agent submitted a
write-up), `live.html` (see [Following a run](#following-a-run)), `report.html` (or
`report-interrupted.html`; see [Report](#report)) and `walkthrough.html` (see
[Walkthrough](#walkthrough)). The folder
ignores itself in git.

Besides screenshot steps and the page when a case stopped, a case gets a screenshot at each step
that acts on or finds an element: before a click, after a fill or a hover (showing what the hover
revealed), and when expected text appears,
with the box of that element; and after each `waitFor` and `scroll`, of what is in view. Each
screenshot's `.json` holds the elements of the page and of the frames visible on it (at most 8
frames and 150 elements each, 400 in all frames together), with their boxes on the image. Video problems (no recording possible, an empty or cut-short file)
are reported in words and never change a status.
Screenshots are numbered by case and shot, such as `evidence/01/02-after-login.png` for the second
screenshot of the first case, so names never collide on Windows or macOS, where `A` and `a` are the
same file; `ledger.json` keeps the name each was saved under in `evidenceNames`. Case IDs must be
unique ignoring case.

Ctrl+C (or SIGTERM) stops a run cleanly: the job is marked `errored`, cases it did not finish are
`not_verified`, `report.html` is written (`run` prints its path, and `--json` adds `reportPath`),
the browser closes and the command exits 130. Each write
of `report.html` or `ledger.json` gets at most 5 seconds, so a hung disk cannot hold up the first
Ctrl+C for long; writes are atomic, so one that times out leaves the old file whole. Press Ctrl+C
again to quit at once. `mcp` does the same for its runs when it gets a signal or its client
disconnects. While a run is going, its process refreshes `heartbeatAt` (and records its `pid`) in
`ledger.json` every 5 seconds. If the process is killed or crashes, `status`, `runs` and
`run_status` report the run as `errored` once the heartbeat is 30 seconds old; `ledger.json` itself
is not rewritten. A process that is only paused (a laptop asleep) is still alive and goes on when it
wakes, so `status` and `run_status` write a report showing it errored, `report-interrupted.html`,
only once the heartbeat is 10 minutes old. They never write or remove `report.html`: only the run
itself writes that. If the process comes back anyway, its `report.html` takes precedence, and it
deletes the interrupted report once it has written its own.

### Following a run

While a run is going, it writes `live.html` into its folder: a page to watch it on, with the
counts, every case (passed, failed, blocked, running or pending) and the case and step it is on.
The run writes it when it starts and again with every write of `ledger.json` (when a case ends,
and every 5 seconds with its heartbeat), and the page reloads itself every 3 seconds. `ledger.json`
keeps where the run is as `progress` (`{ "case": 2, "step": 4, "kind": "click" }`), saved with
those writes, so it may be a few seconds behind. When the run ends, its last write of `live.html`
stops the reloading and links `report.html` (and `walkthrough.html`). If the run's process dies,
the page's "last updated" time stops moving; `status` and `run_status` then report the run as
errored and give its interrupted report, as above.

`run_status` and `status` give its URL while the run is going (its path when there is no URL, see
[Viewing reports](#viewing-reports); with `--json`, `livePath` and `liveUrl`), and say which case
and step the run is on in their first sentence. `live.html` is never the report: the
report rules below do not change.

### Report

Every run that ends, finished or errored, writes `report.html` into its folder: one page, one
centred column. First the run's title and its run summary card: how long the run took and on what
device, the verdict (the agent's headline; without a write-up, the counts) as its summary, the
prompt the run was started with, and a link to where the request came from (the GitHub comment or
Slack message, when the job gives its link). On a wide screen the card stands left of the column,
staying in view as you scroll past the issues and tests, and stays there when you open the player
(it steps aside only if it would overlap the open player);
narrower, it sits under the title, folded to the tested address until you open it, and open it
shows the whole prompt. Then the issues,
numbered, most severe first: each fix with its evidence side by side (the screenshot that shows the
bug on a red tile), each screenshot with its time on the video, the mark's note and its case. Each
issue ends with a "Copy for agent" button, and "Copy all for agent" sits by the heading: they copy
the issue as Markdown for your coding agent (what is wrong, where, the steps to reproduce it, when
each screenshot was taken and its address, the runner's own error, the test and the report's
address), with what was typed into secret fields and secret-looking URL parameters hidden. Then
Tests: how many passed, failed, were blocked or not verified (and how many of those the agent's
review decided), and one compact row per case with its status and its time on the video.

Under Tests, the report's player waits as a video card: the run's video in a browser window (a
phone, for a run on a phone). Its play button, a Tests row, a case link or a timecode opens it in
place (an issue's timecode also plays from there): the player (the page's address at each moment, as the run recorded it, a timeline in one
segment per case, and the case playing now) with every case's card beside it, in a list as tall as
the player that scrolls on its own (on a narrower screen, under it, the two together as tall as the
screen). A card shows the case's status (an icon and its word), its time on the video, why it did
not pass, and its screenshots as a pile (for a case that did not pass, the page when it stopped, in
red); "Steps and details" opens its steps with their timecodes and the agent's write-up of it. The
case playing is marked in its card and its Tests row, and the list keeps it in view; with "Loop
case" on (it starts off) it plays in a loop. A button at the end of the controls (or Esc) closes
the player again. A screenshot opens in a viewer with the highlights drawn over it and the element
the step acted on, the issue's or case's title and the legend of its marks under it; the arrow keys
step through the case's screenshots. Last, three folds: what was not checked and why, what to test
next, and the run's details (what was asked and where from, what it checks, target, device,
browser, times, video, version, raw files, and which parts are the agent's write-up). The
walkthrough, when the run has one, floats in the bottom right corner
and stays there while you scroll. Code lays out the page and decides every status, except that the agent's
write-up may mark a case failed (its card then says so, as the agent's verdict, beside the code's
result); the write-up fills fixed slots and is labelled as its own.

It is one self-contained file: inline styles and one inline script allowed by its hash in the
Content Security Policy. The only thing it loads from the network is Geist and Geist Mono from
Google Fonts, when online; offline it falls back to the system's fonts. Screenshots and the video
load by relative paths, so it opens from disk and still works when the run folder is zipped or
moved. It has a light and a dark theme: it follows the
system, and a switch picks one (kept in the browser where it allows). Without script it follows the
system, the player is open with every case's card in full, the video has the browser's own
controls, and timecodes are plain links that open the video at that time. A screenshot opens only in the report's viewer (a card over the page, dimmed and
blurred), never in a tab. One video loads at a time, so the screenshots load from
any static server, also one without HTTP range requests such as `python3 -m http.server`.
`run`, `status` and the MCP tool `run_status` give its path once the run has ended.

Only the run writes its `report.html`, plus `report` and `findings` under the rules below. For a
run whose process is gone (see above), `status` and
`run_status` write `report-interrupted.html` instead (each process tries that once per run). The
path they give is `report.html` when it exists, otherwise `report-interrupted.html` when that does.

The report is built from `ledger.json`, so it can always be written again. If writing it fails, the
run's result does not change; `screw-bugs report <job-id>` writes it again. It follows the same
rules: `report.html` for a run that ended by itself, `report-interrupted.html` for one whose
heartbeat is 10 minutes old (unless its own `report.html` exists, which it then prints), and nothing
(exit code 2) for a run that is still going or stopped responding less than 10 minutes ago.

```sh
screw-bugs report <job-id>                     # (re)write the report and print its URL (or path)
screw-bugs report <job-id> --format markdown   # print a short summary for a pull request
```

The Markdown summary has the headline (the agent's, if it wrote one up, with the code's verdict
next to it), the counts, what to fix, a table of the cases that did not pass with their reasons and
where in the video they failed, the video's path, the paths of the screenshots with highlights
drawn in, and the report's path. It embeds no images, so it can be pasted into a PR as is. With
`--json`, `report` prints `{ "ok": true, "path": "...", "walkthroughPath": "...", "reportUrl":
"...", "walkthroughUrl": "..." }` (with `--format markdown`, `markdown` in place of `walkthroughPath` and the URLs;
`walkthroughPath` only when the run has a walkthrough; the URLs only when there are, see [Viewing
reports](#viewing-reports)).

### Walkthrough

With `report.html`, the run writes `walkthrough.html`: a page to click through what the run did. A
"Check out the report" card floats at its bottom right, as the walkthrough's does on the report. The
video in a browser window (a phone, for a run on a phone, with the script beside it on a wide
screen) with the page's address at each moment, controls under it (speed, "Skip inactive" to jump
over stretches where nothing happened, the cursor overlay, fullscreen), and below it the script: every
step of every case in run order, grouped by case (its title and status), each with its timecode
and the step in words (`0:01.5  Fill the field labelled "Note" with "this is a new line"`). As the
video plays, the step playing now is the script's top row, highlighted (without motion when the
system asks for less); "Expand" shows the whole script. Every timecode and row seeks the video
there (playing on if it was playing, staying paused if not), and switches to the right session's video when it is in another one; when one
session's video ends, the next one plays. The step that decided a case that did not pass says its
status and reason, in the report's words, and those cases are listed under the script, each with a
link to where it was decided.
While a step that acted on an element is playing, a box over the video shows that element: taken
from the step's screenshot of the viewport, measured as the step ran, and drawn only around the
moment it was measured. Steps with no such measurement get no box. Boxes on the video, on the
report's screenshots and on the annotated copies are placed where the screen showed the element,
also on a phone, where a page without a viewport meta tag is laid out wider than the screen and
shown smaller, or a page is zoomed in: each screenshot records the visual viewport its boxes were
measured in (`visual` in `ledger.json` and its page state). Where that cannot be told for sure,
and in runs on a phone from before it was recorded, no box is drawn and the report says why.

Over the video it also shows what the mouse and keyboard did, drawn by the page from where and when
each action happened as the run recorded it (`steps[].action` in `ledger.json`), never painted into
the video or the screenshots: a cursor that glides to each point the mouse pressed and rests there,
a ripple where it pressed, a ring around a field typed into (the step's box, when that shows), and a short label such as
`Click "Save"`, `Type "this is a new line"` or `Press Enter`, in the step's words. It follows the
video's time, so seeking or pausing anywhere shows the state at that moment. Where and when the
mouse pressed or a key went down is the trusted `pointerdown`, `mousedown` or `keydown` the browser
actually dispatched to the page, watched (in Chromium) from an isolated world that page scripts
cannot see, reading nothing from the page as it does; recording it never changes the run. The
point is where the press was on the screen, so it lands on the right spot of the video also on a
phone, where a page without a viewport meta tag is laid out wider than the screen and shown
smaller, or a page is zoomed in; when that cannot be told for sure, the step has no point. On a
phone this needs Playwright's own Chromium (its headless shell): an installed Chrome or Edge, and
any headed browser (a window of its own, as for logins), lays the page out in a window whose
position and toolbar move where the press was on the screen in a way nothing on the event tells
apart from a page zoomed in and moved, so a phone click there records only its time and label.
On a desktop, where only pinch zoom moves the page, every browser records the point. Only
those count, because a page cannot make them trusted itself. It can make trusted edits
(`document.execCommand`), so typing into a field, and files set on a file input directly, have no
time or point of their own: their label shows while the step plays. A `hover` has none either:
when a page moves or scrolls under a mouse that stands still, the browser itself sends trusted
mouse events, so no mouse move proves where or when a hover moved it. Its label shows while the
step plays, and the cursor is hidden from then until the next click (also after a hover that
failed, which may have moved the mouse all the same), never left where the mouse no longer is. A step whose input was not
seen, such as a click inside an iframe, gets no cursor point and no ripple, never a guessed one,
and its label shows while the step plays. With reduced
motion the cursor jumps instead of gliding and there is no ripple. **Show cursor** under the video
turns it off; the choice is remembered like the theme. Runs from before actions were recorded have
none of it.

Like the report it is self-contained, loads only Geist and Geist Mono from Google Fonts when
online (falling back to the system's fonts offline), links the video by relative path, follows the
light and dark theme, and works from disk and over the report server. A run with
no video, or an older run with no step times, still lists every step and error, and says why the
times cannot be played.

It is written with `report.html`: by the run when it ends, and again by `report` and
`findings`/`submit_findings`; never by status reads, and never for an interrupted run
(`report-interrupted.html` has no walkthrough). `walkthrough` rewrites only the walkthrough and
leaves the report as it is. The report links it near the top when it exists.

```sh
screw-bugs walkthrough <job-id>                # (re)write it (not the report) and print its URL
screw-bugs walkthrough <job-id> --serve        # serve it at a local or tailnet URL, as report --serve
```

With `--json`, `walkthrough` prints `{ "ok": true, "path": "...", "reportPath": "...", "reportUrl":
"...", "walkthroughUrl": "..." }` (no URLs when there are none, see [Viewing
reports](#viewing-reports)); with
`--serve`, the same as `report --serve`. For an interrupted run it exits 2.

### Viewing reports

In a normal browser, open `report.html` from the run folder: it works from disk. `run`, `status`,
`report`, `walkthrough`, `findings` and `run_status` give the report's URL instead (below), or its
path when there is none.

Browsers built into coding tools, such as Cursor's browser or the browser pane of the Claude
desktop app, cannot open `file://` pages, but they can open `http://127.0.0.1`. Use a URL instead:

- From an agent, `run_status` (and `submit_findings`) give the report's URL (and the
  walkthrough's, or while the run is going, its `live.html`'s) in place of its path. The first
  time it has a page to give, the MCP server starts the project's report server in the background
  (the same one the CLI uses, below), or uses the one already there. That server is a process of
  its own, so the links keep working after the MCP server stops or restarts, until 2 hours pass
  without a request; while the MCP server runs, it starts the server again whenever it stopped. In
  CI and on Windows the MCP server serves the pages itself instead, for as long as it runs.
  `SCREW_BUGS_SERVE=0` turns it off, and replies then give the paths.
- With [a user install that keeps links open](#links-that-stay-open), links come from its
  background service instead, and none of the above ends them.
- **If a link stops opening** (the report server stopped), run the command the reply or output
  gives on its last line, such as `npx -y screw-bugs@latest status <job-id>` in the project
  folder: it starts the report server again on the same port, so the same links work again, and
  prints the run's links (use those when a link was on another port). The command matches how
  screw-bugs is installed (`screw-bugs status …` when installed globally,
  `pnpm exec screw-bugs status …` as a pnpm dependency, and so on). When the MCP server serves the
  links itself (on Windows, in CI, or when another program holds the project's port), it is
  `report <job-id> --serve` instead, which serves the run on a free port if it has to. The MCP server's instructions tell agents this too, so they do not
  start a file server of their own.
- **If links stop working soon after an agent finishes**, the agent's host may have stopped
  the background server with the session. On Linux this is handled for hosts that run each session
  in a systemd scope, as T3 Code does: the server then runs as a systemd user unit of its own
  (`systemctl --user list-units 'screw-bugs-reports-*'` lists them). It can still happen on macOS,
  or with systemd older than 254. The saved run stays on disk: run the printed `status` command in
  the project folder, in a terminal outside the agent session.
- **To see why a link stopped,** read `.screw-bugs/report-server.log` in the project: it has a line
  for each time a report server was launched, started or stopped, and why. A start with no stop after
  it was a server that was killed.
- From a terminal (or an agent using the CLI), `run`, `status`, `report`, `walkthrough` and
  `findings` print the report's and walkthrough's URLs in place of their paths (with `--json`,
  `reportUrl` and `walkthroughUrl` beside `reportPath` and `walkthroughPath`), and `status` that of
  a running run's `live.html` (`liveUrl` beside `livePath`). They use the
  project's report server when one is up (an MCP server's, say); otherwise they start one in the
  background, which keeps serving after the command ends and stops on its own after 2 hours
  without a request. A command waits at
  most 2 seconds for it, then prints paths. They print paths, starting nothing, with
  `SCREW_BUGS_SERVE=0`, in CI (`CI=true`) and on Windows. When they print a URL, one more line on
  stderr says how to serve it again (with `--json`, `serveAgain` holds the command).
- From a terminal, `screw-bugs report <job-id> --serve` (or `walkthrough <job-id> --serve`) writes
  the report as `report` does, prints its URL (or the walkthrough's) and serves until Ctrl+C (which exits with 130, like any interrupted command). With
  `--json` it prints `{ "url": "...", "ok": true, "path": "...", "reused": false }`.
- **On another device.** When Tailscale is running, the report server listens at this machine's
  MagicDNS name (asked from Tailscale when screw-bugs starts), so its links open on your phone or
  another computer on your tailnet, and on every other device on it. Without Tailscale (and always
  in CI, `CI=true`) it listens on 127.0.0.1, so links open only on this machine. `doctor` says
  which. To keep reports and sign-ins on this machine with Tailscale running, set
  `SCREW_BUGS_REPORT_HOST=127.0.0.1` in the MCP server's environment (or the shell that runs the
  commands); on a Linux desktop, for every agent and terminal, put that line in
  `~/.config/environment.d/screw-bugs.conf` and log out and back in. You can also set it to
  `tailnet` (the MagicDNS name; when Tailscale is not running, reports stay on 127.0.0.1 and one
  line on stderr says so, until screw-bugs restarts), this machine's full MagicDNS name
  (`pop-os.tail1234.ts.net`, from `tailscale status --self`) or its Tailscale IP (`tailscale ip
  -4`). The sign-in live view follows this setting unless `SCREW_BUGS_SIGN_IN_HOST` is set. Links then use what you set. The
  server listens only on the one address that resolves to, never on every interface, and answers
  requests addressed to the name you set or to that address, so `http://100.x.y.z:…` works with
  the name set. At the machine's MagicDNS name, it also sends a page asked for by the short name
  (`http://pop-os:…`) on to the address its links have; `https://pop-os:…` cannot work, as the
  certificate has only the full name. A name is looked up each
  time a server starts. A link with the MagicDNS name is usually `https://` (see HTTPS on the
  tailnet, below). You can set the short name (`pop-os`) too, but what it resolves to depends on
  this machine's DNS setup: without Tailscale's DNS it can resolve to a LAN address (opening
  reports to your LAN) or to loopback, which is refused (many Linux systems map the machine's own
  name to 127.0.1.1). Check with `getent hosts pop-os`. The Share button works there with a
  pairing code (see Sharing below).

**HTTPS on the tailnet.** When your tailnet has [HTTPS
certificates](https://tailscale.com/kb/1153/enabling-https) turned on, links to this machine's
MagicDNS name are `https://`, for reports and for the sign-in live view. The server uses this
machine's Tailscale certificate, which Tailscale keeps and renews; screw-bugs reads it into memory
and writes it nowhere. The same port answers `http://` too, so older links keep working.

This is because of other services on the same machine: when one of them is on https and tells
browsers to use only https (HSTS), the browser does so for the machine's name on every port, and an
`http://` report link stops opening in it.

- **The machine's name becomes public.** The first certificate for a machine puts its full name
  (`pop-os.tail1234.ts.net`) in the public Certificate Transparency log, as every certificate does.
  It may take some seconds, and links are `http://` until it is there. If the machine already has a
  certificate, nothing new is published.
- **To turn it off,** set `SCREW_BUGS_HTTPS=0` where you would set `SCREW_BUGS_REPORT_HOST`. Links
  are then `http://` with the machine's Tailscale IP, which HSTS does not affect, and screw-bugs asks
  for no certificate.
- **If Tailscale refuses,** links use the Tailscale IP over `http://` too. On Linux only root and the Tailscale operator may have the certificate; `doctor` says so,
  and `sudo tailscale set --operator=$USER` makes you the operator.
- Without HTTPS certificates on the tailnet, or on 127.0.0.1 or an IP address, links stay `http://`.

**Ports.** Each project gets its own port in 41000–41999, the same one every time: a hash of the
real path of its `.screw-bugs/runs` folder picks it. So a report link keeps working across MCP
processes, sessions, CLI commands and `report --serve`, as long as one of them serves the project.
The CLI's background server only ever serves on that port: when something else holds it, the
command prints paths.

- If that port is free, the server takes it.
- If this project's report server in another screw-bugs process holds it, and proves it (below),
  that one is used: replies give its URL, and `report --serve` prints it and ends at once
  (`"reused": true`).
- If anything else holds it (another project whose hash landed on the same port, another program,
  or anything that cannot prove it), the server tries the port once or twice more (its holder may
  just have been stopping), then takes a free port, whose links last as long as it runs.
- An MCP server that is not on the project's port tries it again each time it gives a URL. Once it
  is free, it starts the background server there (or, in CI and on Windows, serves there itself)
  and gives that URL from then on; one started as a systemd unit gets up to 10 seconds to answer; a free-port server it started keeps running, so links it gave
  before still work.
- An MCP server that gave out the project's port's URL checks every 2 seconds in the background
  whether the port is still held, and starts the background server there again as soon as it is
  free. These checks do not reset the 2-hour idle timer. It runs from the last HTTP request
  or, if there has been none, from when the background server started.
- `report --serve --port <n>` uses exactly that port, and fails if it is taken (`--port 0` picks a
  free one).

**Proving a server is this project's.** Each project has a secret, `.screw-bugs/report-server.secret`:
32 random bytes, made on first use, readable by its owner only (mode 0600). A server is reused only if
it answers a challenge: `GET /.screw-bugs/identity?nonce=<64 hex digits>` (a fresh random nonce)
must return `{ "app": "screw-bugs-report-server", "root": "<hash>", "proof": "<hmac>", "https":
false }`, where `root` is a hash of the runs folder's real path (never the path), `proof` is an
HMAC-SHA256, under the secret, of the nonce, that hash and the port it answers on, and `https` says
whether links to the server can be `https://`. Only a process that can read
the secret can answer, and an answer passed on from this project's server on another port does not
fit. The endpoint has the same Host and method checks as everything else, and answers 404 when the
server has no secret. A secret that others can read is not used, and nothing is reused then.

On Windows there are no proofs: mode 0600 does not make a file private there (a folder's inherited
access rules may let other users read it), so a secret could be read and proofs forged. So on
Windows no secret is made, another process's server is never reused (not even this project's), and
a taken project port always means a free port of the server's own. Links there last as long as the
process that gave them, unless it got the project's port.

This check cannot stop a process from taking the port after it, such as one that grabs it in the
moment between another screw-bugs process stopping and this one trying the port again. Links given
out then reach that process until screw-bugs serves on the port again.

Both listen on one address: 127.0.0.1, or this machine's tailnet name when Tailscale is running
(see On another device, above). They answer only requests addressed to that host or its address (and, on
127.0.0.1, `localhost`; the short name only gets sent on, see above), and
serve only the project's run folders, read-only: reports, screenshots, videos and JSON files. They
never list folders or serve dotfiles, anything outside `.screw-bugs/runs` or symlinks out of it.
Videos are served with HTTP range requests, so they play and seek (unlike `python3 -m
http.server`). A URL works as long as some process serves the project on its port.
The one other thing they answer is the Share button's routes, under `/.screw-bugs/share/` (below).

### Links that stay open

With `screw-bugs install --keep-links` (see [Install for your user](#install-for-your-user)), one
small background service of your user serves the links of all your projects. The operating system
starts it when you log in and again whenever it stops, so a link works for as long as the run is on
disk: after the agent's session ends, after a restart, and without running any command.

- **It serves only runs whose link was given out,** by a command or an MCP server, from then on.
  Runs made in CI or with `SCREW_BUGS_SERVE=0` are never served.
- **Who can open them:** the same as without it (see "On another device" above). With Tailscale,
  anyone allowed on your tailnet who has or finds a link can read that run and start sharing it;
  without it, or with `SCREW_BUGS_REPORT_HOST=127.0.0.1`, only this machine can.
- Each project gets a port between 42000 and 42999 and keeps it, so links given before work again
  after an update or a restart. `SCREW_BUGS_REPORT_HOST`, `SCREW_BUGS_HTTPS`,
  `SCREW_BUGS_CLOUD_URL` and `SCREW_BUGS_FEEDBACK` count as they were set for the command or MCP
  server that gave the link; another setting gets another port.
- It moves to your tailnet address by itself when Tailscale starts after it.
- On Linux it stops when you log out, unless your user lingers (`loginctl enable-linger`; `doctor`
  says so); on macOS it always does. It starts again at the next login.
- When it does not answer within a few seconds, links come from the report server above, as
  without it. `doctor`'s `links` check says whether it runs. Its own output is in
  `journalctl --user -u screw-bugs-links` (Linux), and what it does with a project in that project's
  `.screw-bugs/report-server.log`.
- **To turn it off,** run `screw-bugs install --no-keep-links`.
- It is not available in containers without a user service manager, in CI or on Windows, where links
  work as without it.

### Sharing

A report or walkthrough opened through the report server (its URL) has a
**Share** button that puts the run on Screw Bugs Cloud: a link anyone can open for 7 days. Opened
from disk, or on Cloud itself, the page has no server to share it, so the button is not there. Over
`https://` the page first asks the server that served it whether it can share there, so behind a
proxy of your own that the report server does not know of, there is no button either.

1. Share sends the browser to `screwbugs.dev`, which signs you in with GitHub and shows what will
   be uploaded. Nothing has left your machine yet.
2. When you confirm, Cloud sends the browser back to the report server with a one-time ticket. The
   server uploads the run's report data, screenshots and videos (no HTML or other JSON), showing
   its progress, then sends the browser to the share's page on Cloud: its link, when it expires,
   and a button to delete it.

Opened from another device (with `SCREW_BUGS_REPORT_HOST`, above), Cloud cannot send the browser
back to this machine, so Share works as `stripe login` does: the report server asks Cloud for a
share request and shows a pairing code with a link to `screwbugs.dev`, which shows a code too.
Check that the two codes are the same, then confirm there; meanwhile the server asks Cloud for the ticket every couple of seconds, gets it once you
confirmed, and uploads as above, and the page with the code moves on to the share. Confirm only a
share you started yourself, whose code your own report shows: a share link someone else sends you
shows their code, not yours.

Only a person can share: it takes a click in the report and a confirmation on Cloud. The share
starts only from a click in a page of the same server. Where the browser does not say where a
click came from (it says so only to 127.0.0.1, localhost and over `https://`), Share first asks "Share this run on
Screw Bugs Cloud?", and only that page's button, posted from the same server, starts it. The
share's pages never show inside another site's page, the ticket goes only to the Cloud the
server was set up with, and a ticket works once, for the share it was made for.

You can also share a run from the command line, in the project folder:

```sh
npx screw-bugs share .screw-bugs/runs/<job-id>
```

It works as Share does from another device: it prints a pairing code and a link to
`screwbugs.dev`. Open the link (on any device), check that it shows the same code, and confirm
there. Meanwhile the command asks Cloud for the ticket every couple of seconds, then prints
`Confirmed on Screw Bugs Cloud; uploading the run.`, uploads and prints the report's link. With
`--json` the code and the link go to stderr, so stdout stays JSON. It waits up to an hour (Ctrl+C
stops it, and nothing is shared), and it never runs in CI (`CI=true`): there is no person there to
confirm.

An agent you connected to Screw Bugs Cloud's MCP server (`https://screwbugs.dev/mcp`, which you
sign in to and allow on its consent screen) can share a run without the code. It asks Cloud's
`create_upload_ticket` tool for a ticket (Cloud checks your limits then; the ticket works once,
within 30 minutes, in your account) and runs:

```sh
npx screw-bugs share .screw-bugs/runs/<job-id> --ticket <ticket>
```

`<run>` is the run folder, or a job ID of the project's runs; `--api <url>` names another Cloud
than `SCREW_BUGS_CLOUD_URL`'s (with a ticket, the ticket's `api`, such as a staging Cloud or
`http://localhost:3021`). The command scrubs and uploads the run exactly as the Share button does
(screenshots stay PNG, with no browser page to make them smaller), and prints one sentence on how
long the link lasts, then the report's link (`--json`: `url`, `resultUrl`, `slug`, `expiresAt` and
`permanent` when the link does not expire). Only an ended run is shared. When Cloud does not take
the ticket (expired, already used, or from another Cloud), the share request (expired or
cancelled, or not approved within the hour) or the share (one of your limits), or cannot be
reached, it says why in one sentence and exits with code 10; nothing is shared. The local MCP
server has no share tool.

Before uploading, the server takes out what it can tell is a secret: what was typed into a field
named like a password, code, PIN, token, key or card number (shown as `hidden`), the user name and
password of every URL, and the value of every secret-looking parameter (`?token=…`, `&code=…`,
`#access_token=…`; names with `key`, `session`, `sig`, …), wherever they are in the report: in a URL,
absolute or relative to the page (a `goto` to `/reset?code=…`), percent-encoded inside another
URL's parameter (`?next=%2Freset%3Fcode%3D…`), or in the text that quotes one. A secret's value is
hidden up to the next space, `&` or `#`. It cannot tell a secret in a URL's path or in free text, or one typed into a field
named like any other, and it never changes the screenshots or video: check what they show before
you share.

`SCREW_BUGS_CLOUD_URL` sets where Cloud is (default `https://screwbugs.dev`; `http:` only on this
machine, for developing Cloud).

### Feedback

The report and the walkthrough have a **Feedback** button in their top bar, for telling us what
works in them and what doesn't. On the reports screw-bugs writes on your machine it opens the
project's [GitHub issues](https://github.com/uxstudioteam/screw-bugs/issues) in a new tab, where you
can open an issue; the page itself sends nothing anywhere.

On a report shared on Screw Bugs Cloud, the button opens a form on the page instead: write what you
think, and if it helps, press **Point at something** and click the parts of the page you mean (up
to 10; the click only picks, and you can still scroll). Nothing is sent until you press **Send**,
and then only text: your message, the page's address, and for each part you pointed at its text, a
short piece of its HTML, where it was on the page and which case, step or screenshot it is. No
screenshots or video.

`SCREW_BUGS_FEEDBACK=0` leaves the button out of the reports written from then on.

### CI

With `CI=true` or no terminal, screw-bugs never waits for input. A missing `screw-bugs.json` is an
error, not a prompt. Exit codes:

| Code | Meaning                              |
| ---- | ------------------------------------ |
| 0    | OK                                   |
| 1    | A case did not pass                  |
| 2    | Bad arguments                        |
| 3    | `screw-bugs.json` missing or invalid |
| 4    | `doctor` found something missing     |
| 5    | Not implemented yet                  |
| 6    | Findings do not fit the run          |
| 7    | Upload files missing or unusable     |
| 8    | `setup` left an agent's config alone |
| 9    | A test account needs a sign-in       |
| 10   | `share` did not share the run        |
| 11   | An install, update or removal failed |
| 70   | Internal error (please report it)    |
| 130  | Stopped by Ctrl+C or SIGTERM         |

### Updates

Once a day screw-bugs asks the npm registry whether a newer version exists, in the background: it
never delays the MCP server or a command's output. When a check is due, a CLI command waits for it
after its output, so that CLI-only use gets checked too (the update check never holds a command
back more than 3 seconds in all, even when the cache folder's disk hangs); the exit code does not
change, and when no check is due the command exits at once. A check that gets no answer (offline, a
timeout) is tried again on the next start, or after an hour in a running MCP server. The result is
cached in your cache folder (`~/.cache/screw-bugs/update-check.json`, or under `$XDG_CACHE_HOME`,
`~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows), not in the project. screw-bugs never
updates itself; when a newer version is known it says so, with the exact command for how you
installed it (`screw-bugs update`, `npm i -g`, `pnpm add -g`, `<pm> add` in your project, keeping the `package.json`
section it is in, `-D` when none, `npx -y screw-bugs@latest mcp` in the MCP config, or `git pull &&
pnpm build` in a checkout). On macOS and Linux a project's or checkout's command starts with
`cd <folder> &&`; on Windows it names the folder to run it in instead, because `cd` in cmd does
not change the drive:

- `doctor` (CLI and MCP tool) shows it as an `update` warning; the exit code does not change.
- The MCP server adds one sentence to its instructions when a session connects, such as
  ``screw-bugs 0.4.0 is available (you have 0.3.2). To update, run `npm i -g screw-bugs@latest`
  (ask the user first), then restart the MCP server.`` Tool replies never mention it.
- The CLI prints that line on stderr at most once a day, only in a terminal, never with `--json`.

In a git checkout, `doctor` also works offline: if `dist/` was built from another commit than the
checkout's (`pnpm build` stamps `dist/build-info.json`), it suggests `pnpm build`; if the running
MCP server loaded an older build or version than is installed now, it says to restart the server
(in Claude Code: `/mcp`, pick screw-bugs, Reconnect).

A `next` build (see [Use from a coding agent](#use-from-a-coding-agent-mcp)) asks for the newest
`next` build instead of `latest`, keeps its own cache file (`update-check-next.json`), and its
commands use `@next` (`npx -y screw-bugs@next mcp`, `npm i -g screw-bugs@next`, …).

Turn the check off with `SCREW_BUGS_UPDATE_CHECK=0`. It is always off with `CI=true`.

## Development

```sh
pnpm install
pnpm check   # format check, lint (including module boundaries), typecheck, tests
pnpm build
```

Tests that record video need Playwright's ffmpeg; CI downloads it with
`pnpm exec playwright-core install ffmpeg`, and so can you.

CI never runs automatically; start it by hand from the Actions tab (CI → "Run workflow") or with
`gh workflow run CI -R uxstudioteam/screw-bugs --ref <branch>`.

### End-to-end test (local only)

`pnpm e2e` checks screw-bugs the way users meet it: the real `claude` CLI gets a plain-language
request ("test the signup flow") and uses the MCP tools to test a small fixture website with
planted bugs (a signup form that rejects every real email address, and a Blog link that returns
404).

Prerequisites: Node 24 (the script runs as TypeScript through Node's type stripping), the `claude`
CLI logged in, and a browser `doctor` accepts.

```sh
pnpm e2e                      # all scenarios: signup, navigation, contact, upload
pnpm e2e --scenario signup    # one scenario
pnpm e2e --model opus         # another model (default: sonnet)
pnpm e2e --keep               # also keep the tarball and npm caches in the temp folder
```

For each scenario it builds and packs screw-bugs, makes an empty project in a temp folder, and
starts `claude -p` there with only the screw-bugs MCP server, which runs from the tarball through
`npx -y file:<tarball> mcp` with an empty npm cache. Claude gets no other tools (no shell, files
or web) and none of your personal settings, hooks or plugins. You see Claude's messages and tool
calls live. Afterwards it checks that Claude called `start_run` then `run_status`, that every
reply is short, that every run finished with a `ledger.json` and wrote `report.html`, and that the outcomes are right (the
signup bug is caught, the working contact form passes). It exits 1 if any check fails.

The results page, `e2e-results/<timestamp>/index.html` (gitignored), shows each prompt, the whole
session, the case table with screenshots and a link to each run's `report.html`, the checks, duration and tokens, and a
`claude --resume` command to reopen the session. The project folders stay in the temp folder for
that; the script prints where.

It uses your Claude subscription: a full run is three Sonnet sessions, about a minute or two and
roughly 70k input tokens (mostly cached) and a few thousand output tokens. It is never run in CI.

`src/` holds one folder per module, each published as a sub-path (`screw-bugs/core`,
`screw-bugs/schema`, ...). `schema`, `core` and `report` are their own package,
[`@screw-bugs/core`](../packages/core/README.md) (`packages/core`), which screw-bugs re-exports: it
depends only on `effect` and runs on Cloudflare Workers, so it must not import Node, Playwright,
any other package or other modules' internals. `pnpm lint` enforces this, and `pnpm check:workers`
bundles it for Workers and renders a report with only Workers' globals.
