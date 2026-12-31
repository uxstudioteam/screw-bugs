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
  (`FileSystem` has none), zlib's `inflateSync` for the PNG frames of `stillVideo`
  (`src/browser-playwright/still.ts`; Effect has no zlib), and the few process details `NodeRuntime.runMain` does not cover
  (`src/cli/signals.ts`, the process ID layer, `process.platform` for the user's cache folder
  and the user's service manager, and `process.execPath` for the detached report server and the
  user install, in `src/cli/app.ts`, and for
  Playwright's own CLI in `src/cli/setup.ts`), and `node:http`'s `createServer` and `node:tls` for the
  server that answers http and https on one port (`src/cli/https.ts`), which the report server
  (`src/cli/report-server.ts`) and the sign-in server (`src/cli/sign-in.ts`) use
  (`NodeHttpServer` serves a Node server). Functions that run inside the page under test
  (`src/browser-playwright/capture.ts`, `src/browser-playwright/frames.ts`,
  `src/browser-playwright/onscreen.ts`, and the input observer in an isolated world of it,
  `src/browser-playwright/input.ts`) are plain browser code, and so are the live view's script
  (`SIGN_IN_SCRIPT` in `packages/core/src/report/sign-in.ts`) and the share pages'
  (`SHARE_PAGE_SCRIPT` in `packages/core/src/report/share-page.ts`), which run in the person's own
  browser.

## Module boundaries

- The modules `schema`, `core` and `report` are the package `@screw-bugs/core`
  (`packages/core/src/<module>`), which screw-bugs Cloud (a Cloudflare Workers app) depends on.
  They stay pure: `effect` is the package's only dependency, and they use no Node built-ins or
  globals, Playwright, Node platform layers or MCP SDK, only the Web APIs Workers have. `screw-bugs`'
  own `src/schema`, `src/core` and `src/report` only re-export `@screw-bugs/core/<module>`, so
  `screw-bugs/<module>` and the module boundaries below keep working.
- Modules import each other only through `../<module>/index.js`, and only the ones they may depend
  on. `pnpm lint` enforces both (`.oxlintrc.json`). `pnpm check` also runs `@screw-bugs/core`'s
  `check:workers` (`packages/core/scripts/check-workers.ts`): it bundles every entry for a Workers
  target, failing on any Node builtin or other package, and renders a report in a context with
  only Workers' globals.
- `@screw-bugs/core`'s version is always screw-bugs' (both are released together, see
  `RELEASING.md`). screw-bugs depends on it as `workspace:*`, which `pnpm pack` and `pnpm publish`
  turn into that exact version, so publish both packages with pnpm, never `npm publish` from the
  folder. Typecheck and tests run its source (the `@screw-bugs/source` export condition and
  `vitest.config.ts`'s aliases), so they need no build of it first.

## MCP contract

- Exactly 5 tools: `doctor`, `start_run`, `run_status`, `answer_question`, `submit_findings`.
  One-line descriptions.
- Replies are 1–2 sentences plus file paths. Never DOM, snapshots or logs.
- One documented exception: `run_status` for an ended run gives a compact evidence pack. Its first
  line stays the counts sentence (for a run with a walkthrough, still one sentence, ending
  `; watch it step by step in walkthrough.html (the URL below).`, or `(the path below)` when
  there is no URL); then every case, cases that did not pass first (counting a case the agent's
  findings mark failed), then passed cases with a
  flagged step, then the rest, each in two lines: `- <id> (<status>): <reason>` (reason on one line, cut to 150 characters; no reason
  for passed cases; for a case the agent's findings mark failed, `agent's review: <failed>
  (checks passed)` then the code's reason, if any), then one indented line of short `;`-separated fields: the deciding step and
  its timecode, screenshot IDs (at most 8), timecodes in ms (at most 12), the page URL (cut to 100),
  at most 2 HTTP errors, and for a case that did not pass the visible text near where it stopped
  (cut to 100) and the start of the first visible frame's text (`frame "…"`, cut to 100). After them, one indented line per step whose element code
  measured as not showing on the screen (`StepTiming.onScreen`): `  step <n> (<step>): <how>;
  shot <ID>`, such as `0% on screen: clipped by div[role="menu"]`. Data, never a verdict or an
  instruction. Then one line per missing or incomplete video; then the paths (run folder,
  `ledger.json`, `evidence.json`, the video only when the run has no walkthrough (the
  walkthrough plays it), then the report, then the walkthrough when the run has one, each as its
  URL, see below), then, when a page is a URL, the line on serving it again (below). Never
  instructions, summary, DOM, snapshots or logs. The full pack is `evidence.json`.
- `run_status` (and `screw-bugs status`) for a queued or running run: the counts sentence, which
  for a running run with a `progress` says where it is (`Job … is running case 2 of 3
  (reply-maya), step 4 (click): 0 passed, 1 failed, 0 blocked, 1 not verified`), and once the run
  wrote its `live.html` ends `; follow it as it runs in live.html (the URL below).` (`(the path
  below)` when there is no URL); then the run folder and `ledger.json`, then `live.html` on its own
  line as its URL on the report server like the report (below), its path when there is none
  (`status --json`: `livePath` and `liveUrl`). Only while the ledger reads queued or running: a run
  whose process is gone reads errored and gets its reports as below, never `live.html`.
- A second documented exception: `start_run` (and `screw-bugs run`) whose upload files are
  missing or unusable starts nothing and lists the files needed. First line: the count sentence;
  then at most 10 lines `- <path> (<type>): <why>` (`(<type>, type check skipped on purpose)` for a
  file with `allowMismatch`), plus `. About: <about>` (whole, on one line; at most 200 characters)
  when the job gave one; then `- and N more.`; then one sentence asking the caller to create them
  with synthetic test content and start again; then the project folder. Never DOM or logs.
  `screw-bugs run` exits with `FilesNeeded` (7), and `--json` lists the files. screw-bugs never
  creates the files itself.
- `start_run` (and `screw-bugs run`) whose test account has no session a run can start from
  (`needsSignIn`: none saved, saved for another origin, every cookie expired, or `renew` and not
  saved in the last `RENEW_GRACE_MS`) starts nothing and records nothing. `start_run` opens a
  sign-in (`SignIns`) and replies with one sentence (`Nothing was started: test account "<label>"
  (<about>) <why>. Ask the user to open the link below, sign in there as that user and press Save
  sign-in, then start the same job again.`), then the live view's link, then `accounts.json`.
  `start_run`'s optional `waitSeconds` (0–`MAX_SIGN_IN_WAIT_SECONDS`, 600; default 0) first
  waits that long for the person to save that sign-in (the `SignInHandle` that `SignIns.begin`
  gave, bound to that sign-in and never to one that replaced it; never polling files). The time
  counts from the call (its checks before the sign-in and the opening included); the opening is never cut short (every reply
  needs its link), but no save is waited for past the deadline. On a save it checks the session
  again and starts as if called afresh (a normal `start_run` reply);
  on a cancel it replies `Nothing was started: the sign-in to test account "<label>" (<about>)
  was cancelled. Start the same job again only if the user wants to sign in; it gives a new
  link.` and `accounts.json`; when the time runs out (or the sign-in was left idle) it first lets a
  save in progress finish (`SignInHandle.outcome`, for at most `SAVE_SETTLE`, 5 s) and checks the session once more, starting the
  run when it is saved by then; otherwise it replies as without a wait, with the link of the
  sign-in it waited on while that is still open (never opening another), `<why>` ending `, and the user did not save one within <N> seconds` and the
  sentence `…, then start the same job again, with waitSeconds to wait for the save.` A reply is
  the only sure way to get the link to the person (Claude Code shows a call's progress message
  only as a one-line status that may cut it), so the documented flow is: call once without
  `waitSeconds` for the link, show it, then call again with `waitSeconds`. While it waits it sends
  a `notifications/progress` with the link every `SIGN_IN_PROGRESS_INTERVAL` (15 s) when the call
  carried a `progressToken` (for clients that time out a call making no progress), and a call the
  client cancels is interrupted, so no run starts unseen. Both `account` descriptions tell the
  agent to read `accounts.json` first and, when the account is not saved there, get the app
  running and that user in place (the live view opens the app at once), then start the job before
  the rest of its preparation, so the person signs in while it prepares.
  `screw-bugs run` opens nothing: it exits with `SignInNeeded` (9) and gives the `npx screw-bugs
  accounts sign-in <label> --url <url> [--about <about>]` command (`--json`: `command`).
- Wherever a reply gives the report (`run_status`, `submit_findings`), it gives the report's
  `http://<host>:<port>/…` URL (127.0.0.1, or the tailnet host, below, then usually `https://`) on the MCP server's report server in place of its path, on its
  own line, for browsers built into coding tools that cannot open `file://` (and file viewers that
  do not play its video); the path only when there is no URL (`SCREW_BUGS_SERVE=0`, the server
  failed, or it gives none). The CLI does the same (see the CLI section). The server
  starts on first need; `SCREW_BUGS_SERVE=0` turns it off. It is the project's detached report
  server, the CLI's (see the CLI section; `ReportServer` with a `ReportServerLauncher`,
  `detachedServer`), not one in the MCP process, so the links an MCP server gave keep working after
  it stops or restarts, until that server's `IDLE_TIMEOUT` (2 hours without a request; with the
  user's link service on, links are on that instead and do not end, see User install and link
  service): the one on
  the stable port when it passes the identity check, else one it starts there, waiting for it at
  most `LINK_WAIT`. While the MCP server runs it checks that port every `TAKEOVER_INTERVAL` by
  binding it for a moment (no request, so it never keeps the server from idling) and starts the
  detached server again when the port is free, so the server lives at least as long as any of the
  project's MCP servers that gave links to it. Only where there is no detached server (in CI, on
  Windows), or none answers in time, or something else holds the stable port, does the MCP server
  serve in its own process, as below; nothing it serves needs the MCP process (`live.html` is a
  file like the others). Where it launches the server as a systemd unit (see the CLI section), it never serves on the
  stable port itself unless systemd refused the unit (one not yet launched when the wait ends may
  still start), as a client may kill it with its session (SIGKILL)
  before it can hand the port over: it waits up to `UNIT_WAIT` (10 s; `LINK_WAIT` once that failed,
  or while something else answers on the port), then serves on a free port until a later call finds
  the unit's server. When it served the stable port itself (no unit; with a launcher, so not in CI
  or on Windows), it starts the detached server as it ends, which takes the
  port over, so those links outlive it too; whether it does is decided when it starts serving
  there, so ending reads no files. It binds
  `SCREW_BUGS_REPORT_HOST` (unset: the machine's tailnet host when Tailscale is running, as for
  `tailnet` below but silent, never in CI (`CI=true`), else 127.0.0.1; `127.0.0.1` turns the
  tailnet off; one address or a name such as the machine's
  MagicDNS name, which binds the one address it resolves to, never every interface, so reports
  open from another device on the tailnet; its links then use exactly that value; a name other
  than localhost that resolves to loopback is refused; `tailnet`, in any case, is the machine's
  MagicDNS name (its tailnet IPv4 when MagicDNS is off) from `tailscale status --json`, looked up
  once per process (`Tailnet`, `TailnetLive`), and 127.0.0.1 with one stderr line when Tailscale
  is not running), checks the Host header (only that value
  and the address it bound, plus 127.0.0.1 and localhost when it is loopback) and serves only
  report files inside `.screw-bugs/runs`, plus the Share button's routes (below). The one other
  Host it knows is this machine's short name on the tailnet (`shortNameOf`: `pop-os` for
  `pop-os.<tailnet>.ts.net`, only when the server is at that MagicDNS name and Tailscale says it is
  this machine's): a GET or HEAD of a path it may serve there gets a 307 to the same path at the
  origin links have (`linkOrigin`), never content; a post, a share route, the identity check and
  anything else get the 403. Sign-in servers have no short name.
  Each project has a stable port in 41000–41999 (a hash of its runs folder's real path). A server
  already there is reused only if it answers `GET /.screw-bugs/identity?nonce=…` with an
  HMAC-SHA256 of the nonce, the folder's hash and its port under the project's private secret
  (`.screw-bugs/report-server.secret`, mode 0600); anything else means a free port (after retrying
  the stable one). An MCP server serving in its own process tries the stable port again on later
  calls and moves there when it is free, keeping any free-port server running so links already
  given keep working. One that gave out another process's server URL also keeps trying to take
  the stable port over in the background (`TAKEOVER_INTERVAL`, ending with its scope). On
  Windows (0600 is no private ACL there) no secret is made and no other server is ever reused.
  The Node server holds requests that arrive before its handler is attached, and hands them over.
- On this machine's MagicDNS name, report and sign-in servers answer https as well as http, on the
  same port (`src/cli/https.ts`: `dualServer` tells a TLS connection by its first byte), and links
  are `https://`. A browser that once opened an https site of this machine that sends HSTS turns
  every `http://` link to that name into https, on any port, so a server that only spoke http could
  not be opened there; http links given before keep working. Only when the host is that name and
  Tailscale gives certificates for it (`CertDomains`), and `SCREW_BUGS_HTTPS` is not `0`; never on
  127.0.0.1 or an IP address. The certificate is Tailscale's (`tailscale cert`, printed to stdout:
  the key stays in memory, `Redacted`, never on disk or in a log), asked for once the server has
  its port, waited for at most `CERTIFICATE_WAIT` (a machine's first one takes longer, puts its name
  in the public Certificate Transparency log, and is used once it comes) and asked for again every
  `CERTIFICATE_REFRESH`. A server without one answers http alone, and its links then, as with
  `SCREW_BUGS_HTTPS=0`, use the tailnet IPv4, to which HSTS never applies (the name when the person set the host themselves, or the
  server does not answer there). Whether a server in another process answers https is its identity
  answer's `https` (missing from versions up to 0.1.20): never link to https without it. Never
  `tailscale serve` or `funnel`; the Host check and the address bound are the same for both. The
  scheme of a request (`schemeOf`, for the `Origin` a post must have) comes from its own socket,
  never from a header. screw-bugs itself never sends HSTS.
- The Share button (both pages; shown when the page came over `http:`, as from a report
  server, and over `https:` only once the server that served it says sharing works at the page's own
  origin (`/.screw-bugs/share/ready?origin=`, an image, which the page's policy allows: 200 only
  when that is the origin the server knows it is reached by, the routes' `base`, which every post's
  `Origin` is checked against); never from disk, on another host or behind a proxy the server does
  not know of; left out of pages rendered with `share: false`, as Cloud renders its hosted ones) puts a run on
  screw-bugs Cloud through Cloud's upload protocol (`src/cli/share.ts`, `packages/core/src/schema/share.ts`),
  served by every report server of a process that has a `ShareSource`: only after a person clicks
  it in a page of that server and confirms on Cloud. A start whose `Sec-Fetch-Site` is same-origin
  or none goes ahead; one without it (browsers send it only to trustworthy origins, so not to an
  `http:` tailnet address) only shows "Share this run on Screw Bugs Cloud?", whose form posts the
  start, taken only with this server's own `Origin` (one of the two POSTs the server takes; the
  other is the upload page's WebP screenshots, below). The share
  pages (`renderSharePage`, in the reports' look) send `frame-ancestors 'none'`; their one script, allowed by its
  hash, keeps the theme and moves the page on (a meta refresh without it). Reached on 127.0.0.1,
  localhost or [::1], Cloud hands the ticket to the server's loopback callback. Only otherwise (a
  tailnet address, where the button would not work any other way) it uses the pairing hand-off:
  the server makes a share request with the challenge of a secret it keeps, shows its pairing
  code with a link to Cloud's confirm page, which shows the same code for the person to compare by eye before they approve (the code is never copied, nor put in that link), and claims the ticket with
  the secret every `interval` seconds (an unreachable Cloud or a 5xx is tried again, a 4xx ends
  it). The ticket goes only to the
  configured Cloud origin (`SCREW_BUGS_CLOUD_URL`), works once, and the bundle is scrubbed first
  (`scrubBundle`). The local MCP server never shares (no tool for it); the one other path is
  `screw-bugs share` (CLI section), with a ticket from Cloud's own MCP server or the same pairing
  hand-off.
  Up to `UPLOAD_CONCURRENCY` files go up at a time. The upload's page (`renderSharePage` with
  `follow`, the same script) follows the upload live and shows the file going up. Before the share
  starts on Cloud, that page re-encodes the PNG screenshots the ledger describes as WebP at their
  own size (at most `WEBP_MAX_SIDE` on a side) and hands them back (POST, `image/webp`, with this
  server's own `Origin` and no other `Sec-Fetch-Site` than same-origin, only while the share
  prepares); the server takes one only when it is a whole WebP of the
  screenshot's exact size and smaller, and the share holds it as `<name>.webp` (`renameFiles`).
  The upload never depends on the page: whatever it has not handed back by `ENCODE_FIRST_WAIT`,
  `ENCODE_IDLE` or `ENCODE_WINDOW` goes up as the original PNG, also with the tab closed.
- The Feedback button (both pages) differs between local and hosted pages. On the local pages
  (`RenderOptions.feedback: 'issues'`, `src/cli/report-feedback.ts`) it is a plain link to the
  project's GitHub issues (`ISSUES_URL`), opened in a new tab and shown without script: no form,
  and the pages connect nowhere for it; `SCREW_BUGS_FEEDBACK=0` leaves it out (`feedback: false`).
  On the pages Cloud hosts (and with `feedback` unset or a `FeedbackOptions`) it is the in-page form
  (`packages/core/src/report/feedback.ts`), which sends what a person writes, and the parts of the
  page they point at (selector, text, label, a short piece of HTML, where it was), to Cloud's
  `POST /api/report-feedback` (`ReportFeedback`, `packages/core/src/schema/feedback.ts`), only when
  they press Send, naming neither the page's address nor its job unless hosted (no `Referer`; only
  the browser's own `Origin` header, which Cloud does not keep); a `FeedbackOrigin` not allowed is
  refused. Those pages' policy allows `connect-src` to that origin only (and, on a report Cloud
  renders with `RenderOptions.account`, to that Cloud app, whose "Sign in" / "My shares" button
  sits beside Feedback; a local page has neither). Which case, step,
  screenshot, issue or moment of the video a part is (`data-fb-*` attributes, `ReportPart`) is on
  the page only with `RenderOptions.metadata`, which Cloud sets for the pages it hosts (with
  `feedback.credentials`, so its cookies go too); a local page carries none, and with or without
  it a page is otherwise the same, byte for byte.
- Wherever a reply gives the report, the run's `walkthrough.html` follows on its own line the
  same way (its URL, else its path), when the run has one, and the reply's sentence names it as
  where to watch the run (`submit_findings`: `…; the report now shows them, and walkthrough.html
  plays the run step by step (the links below).`).
- Wherever a reply gives a page as a URL (`run_status`'s report, walkthrough or `live.html`,
  `submit_findings`' report or walkthrough), its last line says how to serve the links again if
  they stop answering (`ServeAgain`, `src/cli/serve-again.ts`): ``If a link doesn't open, run
  `<command>`: it serves the run again and prints its links.`` The command is `<invocation>
  status <job-id>`, which starts the detached report server again on the stable port, so the
  links given there work again, returns at once and prints the run's links (a link an MCP server
  gave on another port, because something else held the stable one, never comes back: the agent
  uses the one printed). When the links are not on the detached server (`ReportServer.detached`:
  the MCP server serves them itself, in CI, on Windows, or because something else holds the
  stable port) it is `<invocation> report <job-id> --serve`, which serves on the stable port or a
  free one; that cannot serve a run still going, so a reply whose only URL is such a run's
  `live.html` has no line. The instructions' sentence uses `report --serve` on Windows and in
  CI. The invocation is the one for how this copy was installed
  (`npx -y screw-bugs@<channel>` for npx or when unsure, `screw-bugs` when global, `npx`,
  `pnpm exec`, `yarn` or `bunx` then `screw-bugs` for a project dependency,
  `node <checkout>/bin/screw-bugs.js` for a git checkout). No such line when every page is a
  path. `start_run` gives no report link, so it has none.
- The server's `instructions` (sent once, when a session connects) are, in this order: one
  sentence when the update-check cache already knows a newer version: ``screw-bugs <latest> is
  available (you have <current>). To update, run `<command>` (ask the user first), then restart
  the MCP server.`` The command is the exact one for how this copy was installed (global npm or
  pnpm, a project dependency with its package manager, a git checkout; for npx, the MCP config's
  command `npx -y screw-bugs@latest mcp`), npm's when unsure. No tool reply mentions updates.
  Then, unless `SCREW_BUGS_SERVE=0`, one sentence on serving links again, with the command above
  for `<job-id>`: ``Report, walkthrough and live page links are served by screw-bugs over http;
  if one does not open, run `<command>` in the project folder, which serves the run again and
  prints its links, rather than starting a file server of your own.``
- `submit_findings` replies with one sentence (when the findings mark cases failed or passed, it gives the
  counts they make: `with them it is 0 passed, 2 failed (1 by the agent's review), 0 blocked, 0 not
  verified; `), at most one more about highlights that could not be drawn, then the paths. Findings that do not fit the run are an error reply listing what to fix.
- Every fix says what shows it: `evidence` (marks on screenshots), `video` (`{caseId, ms}`, a
  timecode of that case, for what only the video shows) or `notShown` (one line, at most 160
  characters: how it was seen, when nothing in the run shows it; never beside the other two).
  `checkFindings` refuses a fix that says none, listing the screenshots of its cases, and a `video`
  moment nobody can watch (its session's video was not saved, or ends before it); the schema
  keeps all three optional, as findings saved before that have fixes without any and still render.
  screw-bugs never picks a screenshot for a fix that gives `video` or `notShown`: for `notShown` the
  report says "Not shown in this run" with the line, and links one of its cases (the first that did not pass, else the first) only as the
  related test.
- Code sets each case's status. The agent's findings can mark a case failed (a case's
  `failed`: one line, at most 160 characters, saying what is wrong, for when its own evidence shows
  the case did not do what its `success` says, even if the checks passed; never inferred from
  `didnt`). That verdict then wins everywhere results are shown (`judgedLedger`): the report (the
  card shows failed, labelled as the agent's verdict with its reason and the code's result beside
  it, such as "Checks passed"; the counts), the walkthrough, the PR summary, the
  `submit_findings` reply, `run_status` (its counts sentence, `… N failed (M by the agent's
  review) …`, and its case order), and the CLI's `run`, `status`, `findings`, `report` and `runs`
  (`--json`: `cases` with each `status` as shown, the code's `checkStatus` and `agentFailed`).
  Only where its caller allows it (opt-in, never the agent's choice: `Engine.submitFindings`'
  `{ agentMayPass }`, off by default; locally `"review": {"agentMayPass": true}` in
  `screw-bugs.json`, which `submit_findings` and `screw-bugs findings` read; screw-bugs Cloud
  turns it on for its own review) may a case's `passed` (one line, at most 160 characters, why
  the failure came from the test itself, a wrong target, check or expectation, and the evidence
  shows the site did what `success` says) turn a case the code failed or blocked into a pass,
  the mirror of `failed` everywhere results are shown (`agentPassed`; the card's "Passed by the
  agent's review" with the code's result and reason beside it; `… N passed (M by the agent's
  review) …`; in `run_status` listed after the cases that did not pass, with the verdict and the
  code's reason). `checkFindings` rejects a `passed` where it is not allowed, beside `failed`, or
  for a case the code passed or could not verify. Renderers show a saved `passed` whatever the
  setting now. `ledger.json` and `evidence.json` keep the code's status. A finding for a case the
  run does not have is an error reply.
- How a step's element showed on the screen (`OnScreen`: how much of it was on the screen after
  clipping, and whether it was clipped, covered, off screen or faded out) is measured by code for
  every check of an element or text that held (waitFor visible, expectText, expectLink), before a
  click and after a fill or a hover. It is recorded on the step, listed in `evidence.json` with the step's
  screenshot ID and flagged in `run_status`, for the agent to compare with the screenshot. It
  never changes a status. A check scrolls the page to an element that only the page's own
  scrolling keeps away, as the step's screenshot does next; an action's measurement does not
  scroll, and does not flag what the action scrolls to by itself.

## Test accounts

- A job without `account` runs signed out: a fresh context with no cookies or storage, whatever
  accounts are saved; the agent chooses that for public pages and sign-in flows. Both `account`
  descriptions (the job's and `start_run`'s) say so.
- A job's `account` (a label, or `{label, about?, renew?}`) makes its session start from a session
  a person saved: Playwright's storage state at `.screw-bugs/accounts/<label>.json` (mode 0600, in
  a 0700 folder), listed without secrets in `.screw-bugs/accounts.json` (label, about, origin,
  savedAt) for agents to pick from. The session file holds its own label, origin and savedAt
  (written with it in one atomic rename), which runs go by: the list may lag behind it. A run
  reads the session once, when it checks it (`needsSignIn`), and starts from that text, never
  from the file again. The agent picks; screw-bugs never decides which user a test
  needs, never signs in by itself and never stores a password. Only a person saves a session,
  by pressing Save in the live view.
- The live view opens on an explainer (what the agent asked for, the three steps, what is kept
  and where, that passkeys do not work), with Start and Not now. The browser is already open at the
  app when the link is given; the live view and its frame polling start only after Start, which
  first checks `/status`.
- The live view (`renderSignInPage`) drives a headless browser of its own (`Browser.signIn`): its
  active tab (popups followed) streamed as JPEG frames through CDP's screencast (its window fit
  to the viewport first, as a run's is; each frame says the window contents it shows, and the page
  draws only the viewport's top left corner of them, as macOS keeps a window at least 500 wide;
  started again when the tab loads a document, since Chrome sends a screencast started on the
  document before no frame of the new one), the person's
  pointer, wheel, keys, text and back/reload played in with Playwright's mouse and keyboard, its
  viewport fit to theirs. What they type is never logged, recorded or saved. Saving keeps only the
  cookies the browser sends to the origin's host (`sentTo`, RFC 6265 domain matching) and that
  origin's own storage, so another site's sign-in (GitHub's) is dropped.
- Each sign-in has its own server (`src/cli/sign-in.ts`) on a free port, bound to
  `SCREW_BUGS_SIGN_IN_HOST` (when unset or empty, `SCREW_BUGS_REPORT_HOST`'s value, so one
  variable covers both; read as `SCREW_BUGS_REPORT_HOST` is, `hostSetting` and
  `boundAddress`: unset, the tailnet when Tailscale runs, else 127.0.0.1; `tailnet` included; one address or name, never every interface, never a name
  that resolves to loopback), so a person can sign in from another device on their tailnet, over
  https on the MagicDNS name as reports are (see the MCP contract). It
  answers only under a 256-bit token, only to its own Host (the value set, or the address bound), posts only as JSON from its own page (`Sec-Fetch-Site`, `Origin`), with
  `no-store`, `no-referrer`, `nosniff`, `DENY` and its script allowed by hash; every route answers
  410 once it ended. It ends on save or cancel, after `SIGN_IN_IDLE` (15 minutes) without a
  request, or with its process. The MCP server keeps one open per label and gives the same link
  again for the same origin.

## User install and link service

- `screw-bugs install` (macOS and Linux; `src/cli/user-install.ts`) installs one copy for the user
  in their screw-bugs folder (`userHome`: `$XDG_DATA_HOME/screw-bugs`, `~/.local/share/screw-bugs`,
  `~/Library/Application Support/screw-bugs`; `SCREW_BUGS_HOME` elsewhere, which the tests set so they never
  touch the user's own): npm installs the exact version into `versions/<version>` (`--ignore-scripts`,
  no lockfile), marked `VERSION_MARK` once whole, and `current` is a symbolic link to the one in use.
  The copy that runs `install` or `update` only downloads; the new version then switches to itself
  (the hidden command `screw-bugs __activate <json>`): what can fail comes first, the switch is one
  rename, and until the receipt is written any failure or a signal undoes it, such as the link service
  not starting on the new version (exit `InstallFailed`, 11). No change of a file is interrupted while the lock is held (Node cannot take back one it was asked for): of the switch only its wait for the link service is, of `uninstall` nothing. `install.json` is the receipt: version, the answer about links, the launcher,
  and when each old version was replaced (kept `REPLACED_KEPT`, 7 days, and the one before always, as running
  MCP servers still load from it). The launcher is `~/.local/bin/screw-bugs`; a file there that is
  not ours is never replaced or removed. One `install`, `update` or `uninstall` at a time
  (`install.lock`, a folder with one file named for its owner, changing hands only by renaming that
  file: from a process that no longer runs, or from the installer to the version that activates
  itself, which gives it back).
- `update` installs the newest version on the installed one's channel, never an older one.
  `uninstall` removes only what `install` made, and never runs, test accounts, project configs or
  Playwright's downloads. Nothing else installs or updates screw-bugs. Windows gets the `npm i -g` command.
- The link service (`src/cli/link-service.ts`, the hidden command `screw-bugs __serve-links <user's
  folder>`) is one process per user that the operating system keeps running (`LoginService`: the
  systemd user service `screw-bugs-links.service`, or the launchd agent `dev.screwbugs.links`). Only `install` turns it on,
  after the user said yes: asked once, only at an interactive terminal outside CI and `--json`,
  with who can then read a run; `--keep-links` and `--no-keep-links` answer it. Without an answer
  nothing is started, and the output tells an agent to ask the user. Never in CI.
- It serves files and the Share routes with the report servers' own code (`listen`), never a job or
  a browser, and loads `app.js` only for a share. One listener per project and settings
  (`LINK_SETTINGS`, as the process that gave the link had them; the service's own environment
  counts for none), each on a port of its own in 42000–42999, saved once it has one and never
  changed after: a busy one is tried again. Not the report servers' 41000–41999, or an older
  screw-bugs would take it for its own server.
- It serves only runs whose link was given out: `linkRegistry` (`links/` in the user's folder,
  files only, read and written by any version) has one file per run, written by whatever gives the
  link. A run of the same folder that is not there is a 404 and cannot be shared. Runs in CI or
  with `SCREW_BUGS_SERVE=0` are never registered. A project whose folder is gone, or is another
  folder now, is not served, and is dropped after `GONE_KEPT` (7 days).
- It asks Tailscale again as it runs (`TAILNET_EVERY`) and moves its listeners when the answer or a
  project's secret changed, never while a share uploads; a tailnet that only went down changes
  nothing. Told to stop, it serves until running uploads end (`UploadsRunning`, at most
  `DRAIN_WAIT`, under the unit's `TimeoutStopSec`).
- Whatever gives a link (`ReportLinks`, `ReportServer`) asks `LinkService` first: it registers the
  run and waits for a proven server (`provenBase`, the identity check) for at most `SERVICE_WAIT`
  (4 s), asking for the service to be started when it does not answer at once. When it is off or does not
  answer, links come from the report servers as described above and below. `status` is still the command
  that brings a link back.
- `.github/scripts/npm-registry.mjs` serves packed tarballs as an npm registry, to try `install` and
  `update` with an unreleased build (CI's `install` job, or by hand in a temporary `HOME`).

## Run files

- Only the run itself writes its `report.html`; also `screw-bugs report` once the run has ended,
  and `submit_findings` / `screw-bugs findings`, which re-render it after saving findings (under
  the same rules as `report`). Read paths (`status`, `run_status`) never write or remove it; for a
  run whose process is long gone they write `report-interrupted.html`. The path reported is
  `report.html` when it exists, otherwise `report-interrupted.html`.
- `report.html` (`renderHtmlReport`) is one centred column (549 px on a desktop): the run's
  title and its run summary card (the tested address first, a link without its scheme and trailing
  `/`, cut with an ellipsis, under it a divider; its length and device as pills, and on Cloud what
  the run cost, `RenderOptions.costUsd`; the verdict as its Summary, the
  request it was started with as its Prompt, in italics: its `trigger`'s prompt, for an older run
  its `instructions`, left out when it has neither; and a link to where Cloud posted the report,
  `RenderOptions.reply`, or else to where the request came from, its
  `trigger`'s URL, when it has one), beside the column on a wide window (sticking under the top
  bar while the title, Issues and Tests scroll by, and hidden only while its box overlaps the
  open report player's, which its grid area keeps from happening)
  and under the title on a narrower one, folded to its address row until its button (or the row) opens
  it, and folds it again, in one quick motion (the page's script; open in full without script; on a wide window never folded), and open
  it shows the prompt in full; then Issues (every fix of the findings, most
  severe first, numbered, and every failed case no fix names; each linked to the video, by the
  times on its evidence, and by a line with the fix's `video` moment, else, when no evidence has a
  time that can be watched, its test's (the step that decided it, or its start); that line never
  names a moment of a video that was not saved or ends before it; each with "Copy for agent", and
  "Copy all for agent" by the heading, which copy the issue as Markdown for the reader's coding
  agent: its steps from the scrubbed bundle (`scrubBundle`), its evidence's times and file
  addresses, the runner's error, the test and the report's address, scrubbed again as text;
  `agent-copy.ts`; a case's reason, there, in its card and in "What I didn't check", is said
  plainly from the step that decided it, `plainFailure`, naming elements as a person sees them,
  with the run's own reason folded under "More info"), then Tests (the counts per status, with how many the agent's
  review decided, and one compact row per case with its times and its issues), then the report's player, then
  three folds, each closed: "What I didn't check" (every blocked or not verified case with its
  reason, and every `notTested` area, linked to its `caseId`), What to test next, and Run details
  (also what was asked and where from, the device and browser, and whose is which: code's
  statuses, the agent's write-up). The player starts closed, as a video card ("Watch the
  report"); its play button, a Tests row, a case link, a timecode or a `#t=` link opens it in
  place, never as a popup (an issue's timecode brings it into view, also when it is open, and plays
  from there, "Skip inactive" skipping nothing for its first 1.5 s; a case card's only seeks it; a `#t=` link opens it paused): on a wide window the player on the left and every case's card beside it,
  in a list exactly as tall as the player block that scrolls on its own; narrower, the list under
  the player, the two together as tall as the view under the top bar. Each case's card (and
  its row in Tests) names every issue that concerns it, a fix that names the case or whose
  evidence is on one of its screenshots, also for a case that passed its checks, by its number in
  Issues and its title, linking there; the steps whose screenshots are that evidence carry its
  number; a passed case with one gets a warning sign after its check ("Unrelated issue found"). Its collapse button (and
  Esc) closes it. Without script it is open with every card in full. The walkthrough, when the run
  has one, also floats at the bottom right, staying there while the page scrolls. Nothing that went wrong lives only in a case's card.
- When a session ends (not when its run was interrupted), Playwright's ffmpeg reads its saved
  video as small grey frames (`STILL_FPS`, `STILL_WIDTH`) and code records where the picture stood
  still on the session (`Session.still`, `stillStretches`), cut at the video's end
  (`stillWithin`). "Skip inactive" in the walkthrough and
  the report (on by default, one setting remembered in the browser for both; the report's starts
  a looped case again where a stretch runs past its end) jumps over those stretches (`idleStretches`), except
  around each recorded action, and for older runs without it over the stretches where no step ran.
  Measuring never changes the video, a status or what the run did; when it fails there is no
  `still`.
- In both players the window's URL field says "Reloading page" (a spinning icon, crossfaded with
  the address) while what plays is in a reload step that ran (`reloads`), or in a goto that ran
  to the address the field shows as it starts (`urlTimeline`, resolved URLs; such as the goto
  every case starts with on an app that stays at one address): from its start until it ended,
  and at least `RELOAD_MIN_MS` (1.5 s); never for a goto elsewhere or with no address before it,
  nor for a click or a key that loads a page. "Skip inactive" never skips that time
  (`idleStretches`).
- `walkthrough.html` (the video with its steps as a clickable script; checks are left out, and a case a check
  decided says why under its title; "Check out the report" floats at its bottom right, as "Watch
  the walkthrough" does on the report, `float.ts`) is written with
  `report.html`, by whoever writes that (the run, `report`, `findings` / `submit_findings`), just
  before it; the report links it only when it was written. `screw-bugs walkthrough` writes only
  the walkthrough, never the report, and only for a run that may have its own `report.html`. Never
  by read paths, and never with `report-interrupted.html`. Its boxes over the video come only from
  a step's viewport screenshot that measured the acted-on element, drawn only around that moment.
  Its cursor, click ripples, typing rings and action labels are an overlay drawn by its script
  from each step's recorded action (`StepTiming.action`: kind, time on the video's clock, the
  mouse point in viewport CSS pixels, the viewport size; never typed text), following the
  player's time; the report's player draws the same overlay (`overlay.ts`), with its own
  "Cursor" switch, remembered as one setting with the walkthrough's. The video and screenshots
  are never altered for it. A click's (and a
  file-chooser upload's) point and time, and a key's time, are taken from the trusted
  `pointerdown`/`mousedown` or `keydown` the browser actually dispatched to the page for it, seen
  by listeners in a CDP isolated world (Chromium only): page scripts cannot see them, their
  globals or their binding, the page's own listeners run as before, and nothing is added to the
  DOM. The listeners read only the event's plain fields and the clock: nothing that makes the
  browser update style or layout mid-dispatch (no element boxes, `offsetX`, computed style or
  `innerWidth`), which a page could notice. Only those three event types count, because a page
  cannot make them trusted itself; it can make a trusted `click` (key activation, labels, form
  submission) and trusted `beforeinput`/`input` (`document.execCommand`), so a fill, and files set
  on an input directly, record no point or time at all; the typing ring is the step's own
  screenshot box, drawn when that is. Only an event that reached its target counts (not one
  Playwright stopped because something covered the element), only the first one while the action
  runs, and only in the main frame. When none was seen (a child frame, a document rewritten with
  `document.open`, no CDP), the step gets no point and no time, never a guessed one; its label
  still shows while it plays. On a desktop the point is the event's `clientX`/`clientY` while the
  visual viewport's `scale` is 1 (then it is the layout viewport), in any browser. On a phone it is
  `screenX`/`screenY`, and only in Chromium's headless shell (`widgetAtOrigin`: CDP's product is
  `HeadlessChrome/`): Chrome's and Edge's headless mode and a headed browser have windows of their
  own, whose position and toolbar shift `screenY` by an amount nothing on the event tells apart
  from a visual viewport moved down, so there a phone step gets no point, only its time
  (`framePoint`). Recording never changes how an action behaves, whether it passes,
  its error or its timing, nor anything the page can observe: it never scrolls, measures or sends
  input.
- `live.html` (`runFiles.live`, `renderLivePage`): the page a person watches a run on while it
  goes. Only the run writes it: when it starts and with every ledger write (each case's end and
  the heartbeat), just before the ledger, from that ledger: the counts, every case (running and
  pending ones too) and the case and step it is on. While the run goes it reloads itself
  (`LIVE_REFRESH_S`, a meta refresh; no script); its last write, after the report, stops that and
  links `report.html` and `walkthrough.html` when they were written; no write after it (a heartbeat
  that waited its turn) touches it or the ended ledger. A failed write changes nothing else. It is
  never the report: no rule about `report.html`, `report-interrupted.html` or `walkthrough.html`
  depends on it, read paths never write it, and a run whose process died leaves it as it was (its
  "last updated" time stops moving). The report server serves it like the other report files.
- Where a running job is (`CaseLedger.progress`: the case, and the step as `CaseEntry.step`
  numbers steps with its action) is told by `runCase` (`onStep`) and saved only with the next
  ledger write (the heartbeat, a case's end, which names the next case without a step), never in a
  write of its own. Only a running ledger has it; `withLiveness` drops it.
- A session's video is recorded by screw-bugs (`src/browser-playwright/recorder.ts`), never by
  Playwright's `recordVideo`: the session's tab's screencast frames (`page.screencast`, JPEG) go
  to Playwright's ffmpeg as Matroska on its stdin, written much as Playwright's recorder writes
  them (VP9 WebM, each frame at its paint time from the first kept frame, which is
  `videoStartedAt`, the last again at least a second later), into `<video>.part`, moved into
  place when the session closes. Unlike Playwright's, the video has only the frames the page
  changed in, at most `VIDEO_FPS` (25) a second (`framePacer`, which never loses the page's latest
  state; ffmpeg's `-fps_mode passthrough`), at `-crf 30`, not 8: a still page costs next to
  nothing to encode and store. Whatever reads it back as frames sets a rate (`-r`; the still
  measurement's is `STILL_FPS`). The video has the resolution it was recorded at, never scaled:
  the viewport at the scale the browser renders at (`videoSize`), each side rounded down to even
  (an odd last row or column of the page is left out; ffmpeg crops before it pads, as `pad` greys
  the last row of an odd-height 4:2:0 frame). The screencast sends frames at
  the browser's own scale, not the emulated one, so a run launches its browser at its device's
  scale (`launchArgs`, `--force-device-scale-factor`; `Browser.open`'s `device`), and a phone's
  video is at its device pixels. It leaves out a frame that does not fit the video (in a browser
  at 1x, the full-size frame a device-pixel capture sends, which would show the page's corner
  magnified) and, on a device above 1x, every frame painted while a step's screenshot is taken
  (`Recorder.hold`, by paint time, also for frames that arrive after it), which render the page
  differently for a moment (a flicker), also in a browser at the device's scale; and, on every
  device, every frame painted while screw-bugs scrolls through the page before a full-page
  screenshot (`revealPage`), which nobody else did, and while it takes that screenshot, which lays
  the page out at its whole height for a moment; the video holds its last kept frame meanwhile.
  Recording never touches the page and never changes a screenshot. Tabs a case opens are not
  recorded. The screencast is started again whenever the tab loads a document (`domcontentloaded`
  and `load`, one restart after another), as Chrome's headless mode on macOS (158) may send no
  frame of a document loaded after it started, which left the video on the page before; and after
  each held screenshot, since a page that paints nothing after it would leave the frame before it
  on the video. A started screencast sends the page as it is, stamped with when it started, which
  can be before the last frame kept: frames go on the video in the order they came, one stamped at
  or before the last kept a millisecond after it. A restart that fails twice on a tab still open
  ends the session as ffmpeg ending does (`Recorder.stopped`), never leaving it unrecorded. A session starts only once ffmpeg has opened the video (`Recorder.ready`); an ffmpeg
  that ends during the session ends it as a crashed browser does (`crashed`), and one that falls
  behind gets no more frames (at most `BACKLOG_FRAMES` wait) until it catches up.
  Before the screencast starts, the session's window contents are made the viewport's size in CSS
  pixels (`fitWindow`: CDP's `Browser.getWindowForTarget`, then `Browser.setContentsSize`, its
  session detached after), since the frames show only what the window's contents show, and
  Chrome's headless mode on macOS leaves a toolbar's height of a window Playwright sized to the
  viewport (1280×713 frames for 1280×800). It never changes the emulated viewport; a browser
  without the method is left as it is. A window can stay wider than the viewport (macOS keeps one
  at least 500 wide, wider than a phone's 402): the frames then show the whole window's contents
  with the viewport in their top left corner, so `fitWindow` gives the window's size afterwards,
  the screencast is asked for frames that large (at the browser's scale, `windowFrames`), and a
  frame up to that size fits too, ffmpeg cropping the viewport out of its corner; one larger than
  the window (the device-pixel capture's, above) still never does. The window's size counts the
  toolbar's room its contents lack (1280×887), so once a frame is kept, later ones fit only up to
  its height and a pixel (`firstBound`): a full-page screenshot makes the screencast send a frame
  the size of the page, whose corner is the page's top, not the viewport, and its size keeps it
  off the video, whenever it was painted. It can also send one of the viewport's size showing the
  page's top, which only its paint time tells apart: so the full-page screenshot is held on every
  device. When every frame is left out for its size, `ready` fails
  saying the size the browser sent and the size the video needs (`RecordingFailed`, whose
  `reason` tells that apart from no frames, an ffmpeg that could not start or encode, and a
  video that could not be written).
- A run folder also holds: `video/session-<n>.webm` (one continuous video per browser session),
  `evidence/<NN>/<MM>-<name>.png` screenshots with a `.json` sidecar each (the page state that
  highlights are resolved against), `evidence.json` (the evidence pack, written by the run when it
  ends), `findings.json` (the agent's validated write-up) and `annotated/<shot ID>-<revision>.png`
  (copies with the highlights drawn in, for pull requests, named for the `findings.json` they were
  drawn for; copies for older findings are never shown). Only code draws boxes; agents name
  elements, and a highlight gets a box only when its element provably is the only match, also on
  a page with more elements than the sidecar saved. A mark's `region` (fractions of its
  element's box, 0 to 1) marks only a part of the element code found, clipped to its box
  (`PlacedMark.part`); never coordinates on the screenshot. A fix's `evidence` is marks on
  screenshots of any case of the run, placed with the case highlights on that screenshot (a mark
  that is both is kept once, with the fixes it shows, `PlacedMark.fixes`), so wherever a
  screenshot is shown, every mark on it is: the report shows each fix's evidence side by side in
  its issue, each zoomed in on that fix's marks (one crop at the image's own shape), and never
  leaves out the case's own highlights there. Step boxes (the report's dashed boxes, the
  walkthrough's box, cursor and action overlay) are exempt: they mark the element the step itself
  acted on, measured as it ran (the cursor: from the input event the browser dispatched for it),
  so nothing is matched; none is drawn where it was not measured or seen.
- A report is written without locks: after writing, the writer reads what it was made from again
  and renders again while that changed (`REPORT_ATTEMPTS`), so the write that lands last is current.

## CLI

- Never prompt in CI (`CI=true`) or without a TTY.
- Every command accepts `--json`.
- Exit codes are stable; they live in `src/cli/exit-codes.ts`. Add new ones, never renumber.
- `screw-bugs findings <job-id> <file|->` is the CLI twin of `submit_findings`.
- `screw-bugs schema <job|findings>` prints the JSON Schema of the file a caller writes (for
  `run --spec`, or `findings`) on one line; `run --help` and `findings --help` point to it.
- `screw-bugs accounts` lists the test accounts; `accounts sign-in <label> --url <url> [--about
  <text>]` opens a live view, prints its link (to stderr with `--json`) and waits until the person
  saves (exit 0) or cancels or leaves it (`SignInNeeded`, 9); never in CI. `accounts remove
  <label>` removes one and its session.
- `screw-bugs share <run> [--ticket <ticket>] [--api <url>]` (`src/cli/share-ticket.ts`) shares an
  ended run. With `--ticket`, an upload ticket an agent got from Cloud's MCP tool
  `create_upload_ticket` (Cloud's upload protocol, section 1c): the person connected that agent to
  Cloud and allowed it there, and Cloud checked their limits when it gave the ticket. Without one,
  the Share button's pairing hand-off (`shareByPairing`, through the same `requestShare` and
  `claimShare`): it prints the pairing code and Cloud's confirm link (to stderr with `--json`)
  before it waits, claims every `interval` seconds for at most `SHARE_WAIT_MS` (an unreachable
  Cloud, a 5xx or a slow answer tried again; Cloud's refusal ends it, `share_not_approved`), says
  `Confirmed on Screw Bugs Cloud; uploading the run.` once claimed, and never runs in CI
  (`share_in_ci`, `Usage`). `<run>` is a run folder
  (`<project>/.screw-bugs/runs/<job-id>`, by its real path, of any project, read by that project's
  engine: `ProjectShares`) or a job ID of this project's runs. The upload is the Share button's own
  `uploadShare` (the same `scrubBundle`, files and checks; screenshots stay PNG, there being no
  page to encode them), to `--api` (an origin `originOf` allows; default `cloudOrigin`). It prints
  one sentence on how long the link lasts, then Cloud's `url` (`--json`: `url`, `resultUrl`,
  `slug`, `expiresAt`, `permanent`). A failure is one sentence: Cloud's 401 (expired, done or
  another Cloud's ticket), `ticket_used`, Cloud's own `message` for any other refusal (a limit),
  or why it could not be reached (`ShareFailed`, 10); a bad flag or run is `Usage` (2).
- `screw-bugs walkthrough <job-id> [--serve] [--port N]` rewrites only the walkthrough, not the report;
  `--serve` shares `report --serve`'s code and port.
- Wherever a command's output gives the report or walkthrough (`run`, `status`, `report`,
  `walkthrough`, `findings`), it gives its URL on the project's report server in place of the path
  (`--json`: `reportUrl` and `walkthroughUrl` beside the paths, which stay), and the counts or
  findings sentence names the walkthrough as `run_status` and `submit_findings` do. The server is
  the one already on the project's stable port when it passes the identity check (an MCP server's
  or an earlier command's); otherwise the command starts one as a detached process (the hidden
  command `screw-bugs __serve-reports <runs folder>`, `src/cli/report-links.ts`; from a process under the systemd user
  manager (`underUserManager`: a client's scope for its session, as T3 Code makes, which it
  stops with everything in it when it closes the session) started as a transient systemd user
  unit, `systemd-run --user --expand-environment=no` (`reportUnitName`, one per runs folder and report host, with
  each variable it reads, `UNIT_ENVIRONMENT` (a setting the server starts to read belongs there
  too), Node's TLS and proxy ones and `NODE_OPTIONS`
  included, set to this process's value, by name and never by value on a command line, or unset as
  here), so it leaves that cgroup; a unit of that name already loaded counts as started, and so
  does one systemd did not answer about within `UNIT_START_TIMEOUT` (1 s, well within `LINK_WAIT`),
  as it may still start: a server spawned beside it could take its port, then end with the session; otherwise (a login session's scope, whose detached process
  outlives a logout without linger; macOS) or where systemd refuses (a `systemd-run` older than 254) or is missing,
  spawned through `ChildProcessSpawner`, detached, no stdio, unreferenced), with the same `listen` code, port,
  secret and check. It serves only on the stable port (ending at once if that is taken, then the
  command gives paths) and stops after `IDLE_TIMEOUT` (2 hours) without a request; the project's
  MCP servers use the same server and start it again while they run (see the MCP contract). The
  command waits for it at most `LINK_WAIT`
  (2 s) in all, then gives the path. Why a report server was launched, started, did not start or stopped, and when
  a process serves reports itself, is a line in `.screw-bugs/report-server.log` (`logServer`, mode
  0600, moved to `.log.1` past 256 KiB; best effort, never delaying a server or a reply by more than
  a second), never in a reply. Paths only, starting nothing, with `SCREW_BUGS_SERVE=0`, in CI
  (`CI=true`) and on Windows (no secret, so it could never be reused). `report --serve` and
  `walkthrough --serve` are unchanged. `--format markdown` starts nothing. When any page is given
  as a URL (`status`: also `live.html`), the command writes the MCP replies' line on serving it
  again to stderr after its output, so stdout stays as it was (`report` and `walkthrough` print
  one URL); `--json` gives the command as `serveAgain` instead.
- The update check asks `https://registry.npmjs.org/<name>/latest` (3 s timeout) in the
  background, never delaying the MCP server's start or a command's output: on every start when the
  last check that got an answer is 24 hours old, and in a running MCP server daily, or an hour
  after a check that got none (never sooner than a minute; the loop does not start when the check
  is off or has no cache folder). A 404 is an answer (nothing known). A CLI command that started a
  due check waits for it after writing all its output, and exits with the same code; with no
  check due it exits at once. The line before a command and the wait after it hold the command
  back at most 3 s together, whatever the registry or filesystem does: all cache file work is
  interruptible (never `Effect.uninterruptible`), so neither that cap, the MCP server's shutdown
  nor the process's exit ever waits on a stalled filesystem. It is cached outside the project
  (`<user cache folder>/screw-bugs/update-check.json`, written through a temporary file of its own
  and an atomic rename; a write cut short may leave its temporary file, which nothing reads and
  the next write removes after an hour; a broken cache file is empty). Off with `CI=true` or
  `SCREW_BUGS_UPDATE_CHECK=0`.
  The CLI says a newer version in one stderr line at most once a day, only to a terminal, never
  with `--json` and never for `mcp`. screw-bugs never installs an update on its own; only
  `screw-bugs update` does, for a copy that `screw-bugs install` installed (its update command).
- A running version whose prerelease starts with `next` (`0.1.1-next.57.gfa82ee8`, from `next.yml`)
  is on the `next` channel: its update check asks `…/<name>/next` instead of `…/latest`, keeps its
  own cache (`update-check-next.json`, so the channels never mix) and every command it suggests
  uses `@next` instead of `@latest` (`npx -y screw-bugs@next mcp`, `npm i -g screw-bugs@next`, a
  project's `<pm> add … screw-bugs@next`). Newer is still semver. A stable version behaves as
  above, unchanged.
- `pnpm build` stamps `dist/build-info.json` (a build ID, time and commit). Doctor's first check,
  `version`, always passes and names what this process loaded: `screw-bugs <version> (commit
  <short>, built <UTC time to the minute>)`, the version alone without a stamp.
  `screw-bugs --version` prints `screw-bugs v<version> (beta, commit <short>)` (`(beta)` when the
  commit is not known); with `--json`, `{ name, version, commit?, builtAt? }`. Doctor's `update`
  check (a warning) says, first that applies: restart the MCP server (it runs an older build or
  version than is installed now), `cd <checkout> && pnpm build` (a git checkout whose `dist/` was
  built from another commit; skipped without a stamp), or the update command.
- A command for a folder (a project dependency's or a checkout's update, the rebuild) is
  `cd <folder> && <command>` only for a POSIX path, single-quoted when needed. For a Windows path
  (drive letter or UNC) it is never `cd …&&`: in cmd that does not change the drive, and `cd /d`
  is not PowerShell's or Git Bash's. The command is given alone, with `in the folder <path>` in
  the text (doctor's action, the MCP instructions' sentence, the CLI line).
- `screw-bugs setup` is the one-command install: it adds the MCP server (`npx -y <name>@<channel>
  mcp`, the channel of the copy running it; `cmd /c npx …` for Claude Code on Windows) to each
  agent's project config (`.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`,
  `.vscode/mcp.json`, `opencode.json` (`opencode.jsonc` when only it is there; the file's own
  `mcp` or `mcp.servers` layout kept, the flat `mcp` for a new file), `.agents/mcp_config.json`
  (Antigravity, whose entry also sets `cwd` to the project's absolute path, as Antigravity does
  not say which folder it starts a server in and `screw-bugs mcp` takes its project from its
  working directory; found by that file, never by `.agents/` alone, which other tools use for
  skills); the agents found by a marker in the project (`.claude/`, `CLAUDE.md`,
  `.codex/`, …) or their command on the PATH (`agy` for Antigravity), or `--agent`), writes `screw-bugs.json` when missing
  (exit 3 when it cannot), downloads what doctor finds missing (ffmpeg;
  Chromium only without a browser) with the bundled Playwright's CLI unless `--no-downloads`, and
  ends with doctor's report (exit 4 when not ready). It never prompts. It keeps every other key
  and server in those files and edits Codex's TOML as lines, after a small lexer marks the lines that start outside strings
  and arrays; a file it cannot edit safely is left
  untouched, and it prints the entry to add (`SetupIncomplete`, 8). Running it again changes only
  what is out of date. Project scope only: it never writes a user-wide config.
- `doctor` installs nothing; it suggests commands. A check with `severity: 'warning'` (the update
  check, the tailnet check, the https check, the `links` check, which comes only when the user's
  link service is on) never fails doctor or changes its exit code.
- Doctor's `tailnet` check (`checkTailnet`) comes only when Tailscale is running or a host setting
  is `tailnet`, and not for a report host set otherwise. With `SCREW_BUGS_REPORT_HOST` unset and
  Tailscale running (not in CI), it passes, saying reports (and sign-ins, unless their host is set)
  are served at the MagicDNS name for every device on the tailnet and that
  `SCREW_BUGS_REPORT_HOST=127.0.0.1` keeps them on this machine. Set to `tailnet` with Tailscale not running, it is a warning (`tailscale up`).
- Doctor's `https` check (`checkHttps`) comes only when reports or sign-ins are served at a MagicDNS
  name Tailscale gives certificates for. It passes, saying links use https, that a first certificate
  makes the name public and that `SCREW_BUGS_HTTPS=0` turns it off (or that it is off); it is a
  warning when Tailscale refuses this user the certificate (on Linux only root and the operator may
  have it: `sudo tailscale set --operator=$USER`). It never has a certificate issued: it asks for one
  for a name that cannot exist, and Tailscale checks the user first.
- Video is not optional. Playwright's ffmpeg missing is a doctor failure, not a warning; without it
  `start_run` and `screw-bugs run` start nothing (`NotReady`, 4, reason `video_unavailable`) and
  give the download command, and a session whose recording cannot start fails instead of running
  unrecorded. With a browser and ffmpeg there, doctor's `recording` check
  (`Browser.checkRecording`) records a blank page for a moment on a desktop, then on a phone (at
  its scale, from a window that can be wider than it), each through the path a run takes (`open`,
  its `newSession` with the run's recorder), saves the videos in a temporary folder and reads them
  back with ffmpeg; the first failure names what went wrong (frames of the wrong size, with both
  sizes; no frames; ffmpeg could not encode; the video could not be saved or read back; no browser
  session), a phone's starting `On a phone,`.

## CI and repo

- No workflow runs automatically; a person starts every one. CI is started by hand only, because
  it is expensive.
- Don't push or open PRs unless asked.
- Releases (`@screw-bugs/core`, then `screw-bugs`, at one version) go to npm only through
  `.github/workflows/release.yml`, started by hand on a version tag (see `RELEASING.md`), never
  on push or tag. Never publish, bump the version, tag or start
  that workflow unless asked.
- Once a release you were asked to make is on npm (the Release workflow succeeded), open its
  Screw Bugs Cloud PR in
  `uxstudioteam/screw-bugs-cloud` (`RELEASING.md` step 6): the renderer (the `report-<x>-<y>-<z>`
  alias and the `renderers.ts` entry, one per release) and the engine (the `@screw-bugs/core`
  entry in the `catalog` of Cloud's `pnpm-workspace.yaml`, which its planner, runner and reviewer
  use, moved to the new version, with whatever Cloud's engine code needs for it, as the version's
  `Cloud:` notes say), Cloud's one `effect` (catalog and overrides) moved too when the release
  raises core's `effect` dependency, `minimumReleaseAgeExclude` while the release is under a day
  old, and the lockfile. The request to release covers pushing that PR's branch and opening it; no
  other is needed. Its description lists every `Cloud:` note in that version's CHANGELOG section.
  Link it; never merge or deploy it.
- A change Cloud should act on (a new step field its planner should use, such as `goto`'s
  `status`, in `apps/web/src/server/jobs/planner.ts`) ends its CHANGELOG entry with a `Cloud:`
  note saying what to change there.
- `.github/workflows/next.yml` runs when someone moves the git tag `next` to a commit (only
  repository admins may: the "next tag" ruleset), or by hand on `main`. Its first step after the
  checkout refuses any commit that is not on `main`; it only ever publishes commits on `main`.
  Never add a trigger that runs it on its own (a push to a branch, a schedule), and never weaken
  that check. It runs `pnpm check`, packs a prerelease `<major>.<minor>.<patch+1>-next.<run
  number>.g<short commit>` (never committed or tagged), smoke-tests that tarball and publishes it
  to npm under the dist-tag `next` (environment `npm-next`, trusted publishing), with
  `@screw-bugs/core` at the same version first (screw-bugs depends on exactly that version). It
  never touches `latest`; stable releases are unchanged. Don't change it to publish anything else,
  and never move the `next` tag or start it unless asked.
- Ask before adding a dependency.

## Commands

- `pnpm check`: format check, lint (with the module-boundary rules), typecheck (both packages)
  and tests, then `@screw-bugs/core`'s Workers check.
- `pnpm build`: compile `@screw-bugs/core` to `packages/core/dist/`, then screw-bugs to `dist/`.
- `pnpm e2e`: local only. It drives the real `claude` CLI on the developer's Claude subscription,
  so run it only when asked. Never in CI.
