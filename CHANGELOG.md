# Changelog

All notable changes to screw-bugs are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `screw-bugs install` (`npx -y screw-bugs@latest install`, macOS and Linux) installs screw-bugs for
  your user: the `screw-bugs` command in every project, and what recording needs. `screw-bugs
  update` gets the newest version of the same channel; when anything about it fails, the version
  before stays in use. `screw-bugs uninstall` removes all of it, and keeps your runs, test accounts
  and project configs. `screw-bugs setup` is unchanged, and none of this is needed for it.
- Report, walkthrough and live page links that do not stop working. `install` asks whether to keep
  them open (`--keep-links` or `--no-keep-links` answers it without a terminal) with one background
  service of your user, a systemd user service or a launchd agent, which serves the links of all your
  projects, each at an address that never changes. It starts at login and again whenever it stops,
  follows Tailscale as it comes and goes, and serves only runs whose links were given out. Without
  it, and in CI and on Windows, links work as before and stop after 2 hours without a request.
- `doctor` says whether that service runs, with a new `links` check (a warning at most).

### Changed

- Links the service gives use ports 42000 to 42999, not the 41000 to 41999 of the report servers
  that commands and MCP servers start, so an older screw-bugs used in the same project never takes
  it for its own.

## [0.1.23] - 2026-12-30

### Added

- `.screw-bugs/report-server.log` says when a project's report server was launched, started and
  stopped, and why, so a link that stopped working can be explained. A server that was killed
  leaves a start with no stop.

### Fixed

- On Linux, report, walkthrough and live page links no longer stop working minutes after an agent
  finishes. A client that runs each session in a systemd scope (T3 Code does) stops that scope when
  it closes an idle session, which killed the report server with it. From such a session, the server
  now runs as a systemd user unit of its own (`systemd-run --user`, one per project), with the
  settings of the process that started it. It still stops after 2 hours without a request. From a
  login session (as over SSH), on macOS, or with a `systemd-run` older than 254, it is started as
  before.
- An MCP server waits longer (up to 10 seconds) for such a unit to answer on a busy machine, and
  never takes the project's port from it. It used to serve the links itself after 2 seconds, and
  they ended with it.
- Where there is no such unit, links an MCP server served from its own process, on the project's
  port, keep working when it stops or restarts: it starts the detached report server as it ends.
- Report links typed with the machine's short tailnet name (`http://pop-os:<port>/…`) open: the
  report server sends the browser on to the address its links have. It used to answer 403. With
  `https://` the short name still cannot work, as the certificate has only the full name.

## [0.1.22] - 2026-12-25

### Changed

- Documentation and tests only: screw-bugs works as 0.1.21 does. The reference now says why report
  links can stop soon after an agent finishes, what the report server's two idle hours count from,
  and how to get the links back.

## [0.1.21] - 2026-12-25

### Added

- Report, walkthrough, live page and sign-in links to this machine's tailnet name are `https://`
  when the tailnet has HTTPS certificates. The servers use the machine's own Tailscale certificate,
  kept in memory only, and still answer `http://` on the same port. A machine's first certificate
  puts its name in the public Certificate Transparency log; `SCREW_BUGS_HTTPS=0` keeps links on
  `http://`, with the tailnet IP, and asks for no certificate. `doctor` has an `https` check that says which it is.

### Changed

- Every fix in an agent's findings must say what shows it: `evidence` (marks on screenshots, as
  before), the new `video` (a case and one of its timecodes, for what only the video shows) or the
  new `notShown` (one line on how it was seen, when nothing in the run shows it).
  `submit_findings` and `screw-bugs findings` refuse a fix that says none of these and list the
  screenshots of its cases, and a `video` moment the saved video does not have. Such a fix used to be saved without a word, and the report showed an issue
  with text only. Findings already saved still show.

  Cloud: its reviewer's findings go through the same check (`checkFindings`), so ask its model for
  one of the three per fix (its prompt and the schema it is given), and to look at the screenshots
  before it gives one.

### Fixed

- Every issue in the report links to the video, when it was saved. An issue whose screenshots do not say when they
  were taken has a line with the moment that shows it, else its test in the video, from the step
  that decided it when it did not pass. An issue the run does not show says "Not shown in this
  run" and how it was seen, and links only to the related test.
- A timecode in an issue of the report plays the video from there. It opened the player at that
  time but left it paused, and did not bring a player that was already open into view.
- The Share button shows on a report opened over HTTPS, when the report server knows it is reached
  that way. It showed only over `http:`. The page asks the server that served it
  (`/.screw-bugs/share/ready`); on any other host, or through a proxy the server does not know of,
  there is still no button.
- `screw-bugs share <run folder>` shares a run of another project than the one the command runs in.
  It looked for the run in the current project, so it said it could not read the run, or, had that
  project a run with the same ID, would have shared that one.
- Links to this machine's tailnet name no longer fail with `ERR_SSL_PROTOCOL_ERROR` in a browser
  that has opened another service of the machine over https that sends HSTS (such as Immich behind
  `tailscale serve`), which makes the browser use https for that name on every port. Where Tailscale
  does not give this user a certificate, links use the tailnet IP, to which HSTS does not apply.

## [0.1.20] - 2026-12-25

### Added

- `screw-bugs share <run>` works without `--ticket`: it shares the run on Screw Bugs Cloud the way
  the report's Share button does from another device. It prints a pairing code and a link to
  Screw Bugs Cloud; open the link, check that it shows the same code and confirm there, and the
  command uploads the run and prints the report's link. With `--json` the code and link go to
  stderr. It waits up to an hour, and never runs in CI. `--ticket` works as before.

  Cloud: the confirm page of a share request (`apps/web/src/routes/share/new.tsx`) says "Check
  that your report shows this code"; a request can now come from `screw-bugs share` in a terminal
  too, so say "your report or terminal" (the protocol is unchanged).

## [0.1.19] - 2026-12-21

### Fixed

- Cropped screenshots in reports now load on iPhone Safari. The report keeps loading screenshots
  lazily and waits for an error before saying a screenshot didn't load.
- A run's video no longer shows, for a moment, the top of a page a full-page screenshot was taken
  of while it was scrolled down, on a desktop. The screenshot lays the page out at its whole
  height, and Chrome can send a frame of that at the viewport's size, which no size check can
  tell apart, from a window larger than the viewport (as macOS's, which counts its toolbar's
  room). The full-page screenshot is now kept off the video on every device, as the scrolling
  before it already was, not only on a phone.

## [0.1.18] - 2026-12-10

### Fixed

- On a wide window the report's run summary card no longer disappears when the report player is
  opened. It hid while at least half of the open player was on screen, so on a short report in a
  tall window, which cannot scroll the player away, it stayed hidden. It now steps aside only while
  its box overlaps the open player's, which the card, sticking only beside the title, Issues and
  Tests, never does in the current layout.

### Changed

- On a narrower window the report's run summary card, once opened, shows the whole prompt. It was
  cut to one line until tapped, which hid most of it right after the reader asked to see the card.
- The report names the issues found in a test on that test, also when it passed its checks: its
  card beside the player lists each issue (its number in Issues and its title, linking to it), the
  step whose screenshot shows it carries the issue's number, and its row in Tests says `Issue 1` (or
  how many). A test that passed with an issue gets a warning sign after its check, on its card and
  its row ("Unrelated issue found"). A fix concerns a case when it names the case or its evidence is on one of the case's
  screenshots. The walkthrough is unchanged.
- Two red-tinted screenshots side by side in an issue have a clear gap between them (12 px);
  the tint, which reaches past each one, had left them almost touching.

## [0.1.17] - 2026-12-09

### Added

- `screw-bugs setup` registers the MCP server with Google Antigravity (`--agent antigravity`), in
  its workspace config `.agents/mcp_config.json` (under `mcpServers`, as Cursor's). Without
  `--agent`, it is set up when that file is in the project or Antigravity's CLI, `agy`, is on the
  PATH; an `.agents/` folder alone (which other tools keep skills in) does not count. Antigravity
  does not say which folder it starts a server in (its CLI starts plugin servers in the plugin's
  own folder), and `screw-bugs mcp` takes its project from its working directory, so the entry
  also sets `cwd` to the project folder, by its full path: run `setup` again on another machine or
  after moving the project. Setup's closing hint says how Antigravity loads it (refresh its MCP
  servers; `/mcp` in `agy`). Cloud: the landing page's setup prompt can list Antigravity as
  `--agent antigravity` (config file `.agents/mcp_config.json`, entry under `mcpServers`).

## [0.1.16] - 2026-12-09

### Changed

- The report says why a case did not pass in plain words a person understands, made from the step
  that decided it: `The "docktest/dock-demo" button never showed up (waited 10 s).` rather than
  `Waiting for the element [data-dock-root] button[aria-label="docktest/dock-demo"]… to show: No
  element matching css "…" became visible within 10 s.`, and `The address should include
  "/dock-demo", but the page was at /new.` An element is named as a person sees it (its label,
  name or text, and what kind it is), never by a css selector. The run's own reason, word for
  word, stays one click away under "More info" (in Issues, the case cards and "What I didn't
  check"), and in `ledger.json`, `evidence.json`, `run_status` and "Copy for agent", which are
  unchanged. A screenshot in an issue no longer carries an "Actual" label when no Expected
  screenshot stands beside it.
- A case's `title` has a description in the job's schema (`start_run`, `screw-bugs schema job`):
  the report shows a title on its own as an issue's heading, so the agent writing it should spell
  out any setting the case runs under ("In dark mode: create a repository", not "Dark: create a
  repository"). Cloud: have the planner (`apps/web/src/server/jobs/planner.ts`) write titles the
  same way.
- The Feedback button of the reports and walkthroughs screw-bugs writes locally opens the project's
  GitHub issues in a new tab, instead of a form that sent to Screw Bugs Cloud; those pages no
  longer connect anywhere for it, and `SCREW_BUGS_CLOUD_URL` no longer decides whether they have
  the button (`SCREW_BUGS_FEEDBACK=0` still leaves it out). The pages Cloud hosts keep the form,
  byte for byte (`RenderOptions.feedback` takes `'issues'` for the link; unset or a
  `FeedbackOptions`, it is the form as before). Cloud: nothing to change.
- Sharing a report opened from another device no longer asks you to copy and paste its pairing
  code: the report shows the code, Screw Bugs Cloud's confirm page shows its own, and you share
  there once you see they are the same. The Copy button is gone. The protocol is unchanged. Cloud:
  the confirm page (`/share/new?request=<id>`) shows the request's code and approves it without
  the person typing it, done in screw-bugs-cloud#163.

## [0.1.15] - 2026-12-08

### Changed

- On a narrower window the report's run summary card (under the title) starts folded to the
  tested address, so the issues come into view sooner; its chevron, or a tap on the row beside the
  address, opens and folds it in one quick motion (its height, its contents fading with it and the
  chevron turning; at once with reduced motion). On a wide window, where it stands beside the
  column, it stays open as before, and without script it is open in full. Cloud: the hosted
  reports get it from the new renderer; nothing else to change.
- screw-bugs is in beta, and says so: a "Beta" pill after the name in the bar of every page (the
  report, the walkthrough, the share pages and the sign-in page), "screw-bugs is in beta." in
  `--help`, `screw-bugs --version` printing `v<version> (beta, commit <short>)`, and the README,
  the reference and both packages' descriptions. Cloud: the hosted reports get the pill from the
  new renderer; nothing else to change.
- The detached report server runs with a small V8 young generation
  (`--max-semi-space-size=1`): about 57 MB less memory per server (225 MB to 168 MB measured on
  Linux), which V8 otherwise kept reserved, empty, for as long as the server ran.
- Every screw-bugs process (the MCP server, CLI commands, the report server) starts faster: it
  imports only the parts of `@effect/platform-node` it uses, no longer the package's index, which
  loaded about 1,160 modules it never used (redis's client among them). The detached report server
  measured 1.07 s of CPU at start instead of 1.36 s, and 11 MB less memory.
- The detached report server no longer loads the CLI's commands, the MCP server or the browser
  adapter when it starts, nor builds the run engine: only when someone presses Share in one of its
  pages. When screw-bugs was updated or rebuilt on disk since it started and that code no longer
  loads, Share says it is not available there (not that the run is missing) and the server stops,
  so the next command starts a fresh one. It starts with 476 modules instead of about 1,170, in
  0.5 s of CPU instead of 1.07 s, and with the smaller young generation above uses 101 MB of memory
  instead of 168 MB (154 MB once a share loaded the engine). Together with the two changes above, a
  server that used 225 MB now uses 101 MB.

## [0.1.14] - 2026-12-02

### Added

- The players' link button (report and walkthrough) opens a menu: copy a link to the moment shown,
  or to the whole video from 0:00 (`#t=0`). Arrow keys, Home and End move in it; Escape or a tap
  elsewhere closes it.
- The report's run summary card starts with the tested address: a link, without `https://` and a
  trailing `/` (`staging.copyfol.io`), cut with an ellipsis when it is long, with a divider under
  it. Local reports too.
- `RenderOptions` for the reports Cloud hosts, checked before use (a value that is not what it
  should be is left out, as if not given), and changing nothing without them: `costUsd` (a pill
  after the device, `$0.49`, `<$0.01` under a cent, none at 0); `reply` (`{ source: 'github' |
  'slack', url }`, an `http:` or `https:` URL: the card's link goes there, "Read the report on
  GitHub" or on Slack, in the place of the link to where the request came from); and `account`
  (`{ origin }`, a Cloud origin: a "Sign in" button beside Feedback, to
  `<origin>/sign-in?next=%2Fshares`, which becomes "My shares" (`<origin>/shares`) when `GET
  <origin>/api/report-viewer` with Cloud's cookies answers `{ "signedIn": true }`; the report's
  policy then also connects to that origin and allows the button's own script). The walkthrough
  is unchanged.
  Cloud: pass `costUsd`, `reply` and `account` to `renderHtmlReport` for renderer releases from
  this one (screw-bugs-cloud PR #128).

### Fixed

- A full-page `screenshot` step no longer shows on the video and in the walkthrough as the page
  jumping to its bottom and back. Before such a screenshot screw-bugs scrolls through the page (so
  what loads or fades in only once scrolled to is in the image), and the video recorded that
  scrolling, which the app and the person never did. The video now holds the page as it was until
  the scrolling is done and the page is back where it was. Timecodes, the steps' times and the
  screenshots are unchanged. Step screenshots (of the viewport) never scrolled and are unchanged.

- On a phone, fullscreen in the report's and the walkthrough's player takes the whole screen: no
  top bar, the video with its overlay as big as fits, centred, and the controls under it. Also on
  an iPhone, whose browser gives no element the screen, where it only laid the page out again
  with the video at the top.
- On a phone, the floating walkthrough card (and the walkthrough's report card) stays in the
  corner while the page scrolls, where it used to slide away while scrolling down.

### Removed

- The `analytics` command, and the `SCREW_BUGS_ANALYTICS` and `DO_NOT_TRACK` settings it read.
  screw-bugs never collected anything: `analytics` only said whether those were set, and
  `analytics on|off` were not implemented.

## [0.1.13] - 2026-12-01

### Added

- A **Feedback** button in the top bar of the report and the walkthrough, local and hosted: a
  popover to write what you think, and "Point at something" to pick parts of the page (up to 10,
  outlined and numbered; the click only picks). The draft stays in the browser between the report
  and the walkthrough. Send posts it to Screw Bugs Cloud (`POST <Cloud>/api/report-feedback`, the
  `ReportFeedback` schema in `@screw-bugs/core/schema`): the message and, for each pick, its
  selector, text, label, a short piece of its HTML and where it was. A local page sends it
  anonymously, without its address or job ID, to `SCREW_BUGS_CLOUD_URL`'s Cloud;
  `SCREW_BUGS_FEEDBACK=0` leaves the button out. The pages' policy now allows `connect-src` to that
  origin, and nothing else. `RenderOptions` takes `feedback` (`{ origin, credentials? }` or
  `false`) and `metadata`: with `metadata: true` the parts of the page say which case, step,
  screenshot, issue or video they are (`data-fb-*` attributes), and each pick sends that as its
  `part`, with the video's session and time when it is in the player. Without it a page carries
  none and is otherwise the same.
  Cloud: add `POST /api/report-feedback`, decoding `ReportFeedback`: CORS for any origin (`null`
  too, for reports opened from disk) without credentials, and with credentials only for the reports
  host; a preflight (the body is JSON); a limit by address; the sender when its session cookie
  came along; the share from `page.url`; never keep the request's `Origin` (a local report's
  host and port, such as a tailnet name) or address; an error's `{ "message" }` is shown in the popover. Render
  the hosted pages with `{ assetBaseUrl, share: false, metadata: true, feedback: { origin:
  <app origin>, credentials: true } }` in `renderers.ts` for the releases that have it, and show
  each pick's `part` on `/feedback` and in its prompt.

- Every new job says what started it: `trigger` (required in `start_run`, `screw-bugs run` and a
  `--spec` file), with `source` (`github`, `slack` or `local-agent`), `prompt` (the request in the
  requester's own words) and an optional `url` to the GitHub comment or Slack message. `run` takes
  `--trigger`, `--prompt` and `--trigger-url` to set or override its parts. It replaces
  `instructions` in `start_run` and `run` (`--instructions` is gone); runs recorded before it still
  read, and show their `instructions` as what was asked. `status` says `Asked (<where from>):`,
  and `status --json` gives `trigger`.
  Cloud: the planner must give every job a `trigger` (`slack` or `github` with the message's or
  comment's link, by where the request came from), since `NewJobSpec` now requires one.

- `screw-bugs share <run> --ticket <ticket> [--api <url>]` shares an ended run on Screw Bugs Cloud
  with an upload ticket an agent got from Cloud's MCP tool `create_upload_ticket` (Cloud's upload
  protocol, section 1c). `<run>` is the run folder (`.screw-bugs/runs/<job-id>`, of any project) or
  a job ID of this project's runs. It scrubs and uploads the run with the Share button's own code,
  prints how long the link lasts and the report's link (`--json`: `url`, `resultUrl`, `slug`,
  `expiresAt`, `permanent`), and says in one sentence why when Cloud does not take the ticket or
  the share, or cannot be reached (new exit code 10, `ShareFailed`). `--api` defaults to
  `SCREW_BUGS_CLOUD_URL`, else `https://screwbugs.dev`. `--ticket <ticket>` takes a ticket that
  starts with `-` too, as base64url tickets sometimes do.
  Cloud: when `create_upload_ticket`'s `api` is not `https://screwbugs.dev`, add `--api <api>` to
  its `command`, or the CLI sends the ticket to screwbugs.dev, which does not know it.

- Opt-in: an agent's review may turn a case the checks failed or blocked into a pass, when the
  failure came from the test itself (a wrong target, check or expectation) and the evidence shows
  the site did what the case's `success` says. A case's findings take `passed`, one line saying
  why. It is off unless the project sets `"review": {"agentMayPass": true}` in `screw-bugs.json`
  (`submit_findings` and `screw-bugs findings` read it); otherwise findings with `passed` are
  rejected, saying how to turn it on. `@screw-bugs/core`'s `Engine.submitFindings` takes
  `{ agentMayPass }` (default false). Such a case shows as passed everywhere results are shown,
  labelled "Passed by the agent's review" with the code's result beside it (`agentPassed` on
  `JudgedCase` and in `--json`); `ledger.json` and `evidence.json` keep the code's status.
  Cloud: call `submitFindings(jobId, findings, { agentMayPass: true })` for Cloud's own review,
  and have its review prompt give `passed` for a case whose failure was the test's mistake.
- Links to a moment of a run: `report.html#t=12.5` (and `walkthrough.html#t=12.5`; `&s=2` for a
  session other than the first) opens the player at that time, paused, with the case (or step)
  playing then marked. A link button beside fullscreen puts the moment shown in the address bar
  and copies that link, to share. On a local page (not one Cloud hosts) it warns that the link
  opens only on this computer, or only on devices that reach the report server while it runs, and
  points to Share to put the run on Screw Bugs Cloud for others.

### Changed

- The walkthrough has a floating "Check out the report" card at its bottom right, the mirror of the
  report's "Watch the walkthrough" card, with the same entrance and the same slide away on a phone.

- The report follows the v4.1 design: a run summary card (length and device as pills, the
  verdict as its summary, the prompt in italics, and a link to the Slack message or GitHub comment
  the run came from) replaces the meta row, the verdict paragraph and the trigger row, beside the
  column on a wide screen (sticky, and hidden while at least half of the open report player is on screen) and under the
  title on a narrower one. Each issue has "Copy for agent",
  and the Issues heading "Copy all for agent": they copy the issue as Markdown for the reader's
  coding agent (steps, the evidence's times and addresses, the runner's error, the test and the
  report's address), with secrets the report can tell apart hidden.

- The report is one centred column, after the v4 design: title, length and device, the verdict,
  what started the run (expandable), Issues, Tests as one compact list (counts per status, one row
  per case with its times), the report's player as a video card that opens in place (the player
  with every case's card beside it in a list as tall as the player that scrolls on its own; under
  it on a narrower screen, the two fitting the screen), then the folds. A Tests row, a case link, a
  timecode or a `#t=` link opens the player; its collapse button or Esc closes it. The walkthrough
  floats in the bottom right corner (on a phone it slides away while scrolling down). Passed and
  problem icons in the summary parts are green and red, with dark marks in the dark theme.

- The report's fullscreen button now opens the walkthrough's fullscreen, not only the video: the
  whole page, with the top bar, the video as large as fits with its address over it and the step
  playing now as a caption under it, and the controls ("Loop case" and "Skip inactive" too); the
  cases are left out. On a wide screen it stays in the browser's window, and Escape leaves it,
  back at the case that is playing. Both pages share its styles (`fullscreenStyles`).
- The report's player draws what the mouse and keyboard did over the video, as the walkthrough's
  does: the cursor, click ripples, typing rings and action labels, with a "Cursor" switch beside
  "Skip inactive" (remembered as one setting with the walkthrough's). On a phone the controls wrap
  onto a second row when the switch shows. Both pages share the overlay's code (`overlay.ts`).
- The walkthrough's big play button only plays the video, in place; it no longer opens the page
  in fullscreen on a wide screen. A click on the video itself still does.
- The report server a CLI command starts in the background (when no MCP server's is up) keeps
  serving for 2 hours without a request before it stops, not 30 minutes, so report and walkthrough
  links stay open longer, such as on another device on the tailnet.
- The MCP server's report links outlive the MCP server. It now uses the same background report
  server as the CLI (started on the project's port when none is there), instead of serving in its
  own process, so the links in `run_status` and `submit_findings` replies keep working after the
  MCP server stops or restarts, until 2 hours pass without a request. While it runs it starts that
  server again whenever it stopped. In CI and on Windows, where there is no background server, it
  still serves in its own process.
- Every report, walkthrough or live page link comes with how to serve it again if it stops
  opening: the last line of `run_status` and `submit_findings` replies, and a stderr line after
  the output of `run`, `status`, `report`, `walkthrough` and `findings` (`--json`: `serveAgain`),
  such as ``If a link doesn't open, run `npx -y screw-bugs@latest status <job-id>`: it serves
  the run again and prints its links.`` The command matches how screw-bugs is installed; it starts
  the report server again on the same port, so the same links work (`report <job-id> --serve`
  where the MCP server serves the links itself: on Windows, in CI, or when another program holds
  the project's port). The MCP server's instructions say this too, so agents
  run it instead of starting a file server of their own.
- The players' "Reloading page" address bar also shows while a goto loads the address the page
  is already at, such as the goto every case starts with on an app that stays at one address
  (one inside iframes). Before, the video went blank there with the address unchanged and the
  next step's label already showing, so it looked as if that step had reloaded the page. A goto
  to another address is still not marked: its address changes.

### Fixed

- The report's and the walkthrough's player never show a blank page paused: at a time before
  the session's first page loaded (the first case's start, before its goto ended), they show the
  frame where it had loaded, while the clock keeps the time chosen and playing starts from it.

- A share no longer keeps the secrets of a URL relative to the page: a `goto` to
  `/reset?code=…` (or `reset?…`, `?…`, `//user:pw@host/…`) kept them in the step, in the reasons
  that quote it (`after opening /?token=…`) and in the address Cloud's player resolves from it.
  The scrubber (`scrubText`, `scrubUrl`) now hides the value of every secret-looking parameter
  (`?token=`, `&code=`, `#access_token=`, …) up to the next space, `&` or `#`, and the user name
  and password after a host's `//`, wherever they are in the report's text, absolute URL or not,
  also percent-encoded inside another URL's parameter (`?next=%2Freset%3Ftoken%3D…`); it
  no longer has to find where a URL ends, so URLs in markdown, JSON or quotes, side by side, are
  covered, and nothing else changes. This applies to the Share button and `screw-bugs share`
  alike.

## [0.1.12] - 2026-11-26

### Added

- `goto` and `reload` take an optional `status`, the exact HTTP status their page must answer
  with, so a case can check that a page is supposed to be an error, such as a not-found page:
  `{ "action": "goto", "url": "/reports", "status": 404 }`. That status no longer fails the step;
  any other does, 200 included (`Opening /reports: The page returned HTTP 200, not the expected
  404.`). The report shows it in the step: `Go to /reports (expects HTTP 404)`. Cloud: have the
  planner (`apps/web/src/server/jobs/planner.ts`) give `status` to a `goto` (or `reload`) that
  checks a not-found or error page.
- While a reload step plays in the report's or the walkthrough's video, the window's address bar
  says "Reloading page" with a spinning icon, for at least 1.5 s so a quick reload can be read.
  "Skip inactive" never skips it. A goto, or a click that opens another page, is not marked. The
  address bar's corners are now fully rounded.

### Changed

- A case's reason now says in plain words what the step was doing, and for a check, which action
  it came after: `Looking for "Saved" after clicking the "Save" button: The text did not appear
  within 10 s.` instead of `Step 6 (expectText "Saved"): The text "Saved" did not appear within
  10 s.` The report, walkthrough, live page, PR summary, `run_status` and the CLI all show it.
  The step's number stays in the ledger (`step`) and in `run_status`'s detail line.

### Fixed

- Runs on macOS with Chrome's headless mode (Chrome 158) failed before their first step with
  "ffmpeg did not start writing the video within 3 s": the headless window kept room for a
  toolbar, so Chrome sent 1280×713 frames for a 1280×800 page and the recorder could use none.
  Each session now makes its window's contents the viewport's size before recording starts.
- When the browser sends frames of the wrong size, the run's error now says which size it sent
  and which the video needs, instead of saying ffmpeg did not start.
- Phone runs (`--device mobile`) record on macOS with Chrome's headless mode too. macOS keeps a
  window at least 500 pixels wide, wider than a phone, so the recorder now takes the window's
  frames and crops the phone's viewport out of their top left corner.
- Videos on macOS with Chrome's headless mode no longer freeze on a page the run already left.
  Chrome there often sends no frames of a page loaded after recording started, so a video could
  show the first page for the whole run, or stay blank on a phone. Recording now starts again
  each time the tab loads a page and after each step's screenshot. If it cannot start again, the
  session ends with an error instead of carrying on unrecorded.
- Videos on macOS with Chrome's headless mode no longer show a frame of the page's top for a
  moment when a step takes a full-page screenshot.
- The sign-in live view on macOS with Chrome's headless mode shows the whole page, not the page
  minus a toolbar's height, and on a phone-sized view only the viewport, not the wider window
  around it. It also keeps showing the page after the browser goes to another page, instead of
  staying on the one before.

### Added

- `doctor` makes a short test recording the way a run does and reads it back, so a machine that
  cannot record says so before a run, and says why: frames of the wrong size, no frames from the
  browser, ffmpeg could not encode, or the video could not be saved. It records a desktop and
  then a phone, and a phone's failure starts "On a phone,".

## [0.1.11] - 2026-11-20

### Changed

- The report is redesigned. The player keeps its size, on one side (on a phone, pinned at the top
  with the header). On the other side come the run's title, its length and counts and the verdict,
  then the issues, numbered and most severe first, each with its evidence side by side (zoomed in
  on its marks; a single screenshot takes the issue's whole width), then the tests, then three
  closed folds: "What I didn't check", "What to test next" and "Run details". Screenshots open in a
  viewer card over the dimmed page.

### Added

- Findings can mark only a part of an element with a highlight's `region` (fractions of its box,
  such as one line of text inside a picture).
- A fix's `evidence` (at most 4 marks, on screenshots of any case of the run) shows the fix side by
  side in its issue, such as a preview next to the page it should match.
- A `notTested` area can name the `caseId` that should have covered it but did not finish.

## [0.1.10] - 2026-11-19

### Changed

- When Tailscale is running, reports and sign-ins are served at this machine's MagicDNS name, so
  their links open on your other devices on the tailnet (and on every device on it). Set
  `SCREW_BUGS_REPORT_HOST=127.0.0.1` to keep them on this machine. Without Tailscale, and in CI,
  they stay on 127.0.0.1. `doctor` says which.
- `SCREW_BUGS_SIGN_IN_HOST`, when unset, follows `SCREW_BUGS_REPORT_HOST`, so one variable covers
  both reports and sign-ins.
- The sign-in live view shows the browser as soon as you press Start, instead of first waiting
  up to 6 seconds for the bug to kick the lock. The animation, now shorter, plays on a loop by
  itself while the explainer shows.

### Added

- `@screw-bugs/core`, a new package with the platform-free part of screw-bugs (`schema`, `core` and
  `report`: the job and report bundle schemas, the run engine and its service interfaces, and the
  report renderer). It depends only on `effect` and runs on Cloudflare Workers. screw-bugs depends
  on it at the same version and re-exports it, so `screw-bugs/schema`, `screw-bugs/core` and
  `screw-bugs/report` work as before.
- `renderHtmlReport`, `renderWalkthrough` and the new engine layer `reportRendererHtml(options)` take
  `share: false` to leave the Share button out, for pages that are already on screw-bugs Cloud.
  Local reports keep it.
- `SCREW_BUGS_REPORT_HOST=tailnet` asks for the tailnet explicitly: it is the MagicDNS name, and
  when Tailscale is not running one line says reports stay on 127.0.0.1.

## [0.1.9] - 2026-11-18

### Fixed

- Videos of runs on a phone (`--device mobile`) are recorded at the phone's full resolution
  (1206x2042 for the iPhone 17, not 402x680), so text is as sharp as in the screenshots. They no
  longer flicker at every step (text turning crisp and dark for a moment as the step's screenshot
  was taken) and no longer show a single frame of the page's top left corner magnified 3x.
  screw-bugs now records the video itself from the browser's screencast, through the same ffmpeg,
  and a phone run's browser renders at the phone's scale. The timing and "Skip inactive" are
  unchanged.

- Session videos are smaller and take less CPU to record: they keep only the frames where the
  page changed (at most 25 a second, as before), instead of encoding 25 a second also while it
  stands still, at a quality that looks the same for text. A phone video at full resolution is
  smaller per second than the old 402x680 one.

## [0.1.8] - 2026-11-18

### Added

- `screw-bugs schema <job|findings>` prints the JSON Schema of the file a caller writes (a job for
  `run --spec`, or the write-up for `findings`) on one line, with the decoder's own rules in it, so
  an agent on the CLI can write a job file without the MCP server. `run --help` and
  `findings --help` point to it.
- The report's player has "Skip inactive" too, beside "Loop case": on by default, it jumps over
  the stretches where nothing happened, marked on the scrubber over the case segments. It shares
  its setting with the walkthrough's switch. Where a stretch runs past the end of the case being
  looped, the case starts again.

- `SCREW_BUGS_REPORT_HOST`: set it to this machine's MagicDNS name or Tailscale IP, and the
  report server listens there instead of on 127.0.0.1, so report, walkthrough and `live.html`
  links open from another device. With a name, it also answers the address the name resolved to.
  One address, never every interface. The Share button works there too, after asking "Share this
  run?": as `stripe login` does, the report shows a pairing code, you type it on screwbugs.dev, and
  the report server fetches the upload ticket from Cloud (on 127.0.0.1 it still uses Cloud's
  callback, with no code). The Share pages now look like the reports (their menu bar, theme and
  type), and the pairing code has a Copy button.

- A `hover` step: `{ "action": "hover", "target": … }` moves the pointer over an element (frames
  included), so the page's own `:hover` styles and `mouseover`/`mouseenter` handlers run, for
  controls that only show on hover, such as a message's Reply button. The pointer stays there
  until the next action moves it. Like a click, it waits a moment after moving the pointer, so a
  page load the hover starts (a `mouseenter` handler that navigates) is judged as the hover's
  step, and a load that fails fails it. Its screenshot and on-screen measurement are taken after it, as
  for a fill, so they show what the hover revealed. In the walkthrough it is labelled while its
  step plays; it records no cursor point or time (the browser sends trusted mouse moves of its own
  when a page moves under the pointer), and the cursor hides from then until the next click,
  also after a hover that failed or was blocked.
- `start_run` takes `waitSeconds` (0–600, default 0). When the job's test account still needs a
  sign-in, it waits up to that long for the user to press Save sign-in in the live view and then
  starts the run, instead of the agent asking the user whether they are done. A cancelled sign-in
  says so; when the time runs out (counted from the call, opening the sign-in included), it looks
  for a saved session once more, and otherwise the reply gives the same link again. The link reaches the user only
  in a reply, so an agent calls once without `waitSeconds` to get it, then again to wait. While it
  waits, a client that asked for progress gets a progress notification with the link every 15
  seconds.
- Watch a run while it is going: the run writes `live.html` into its folder when it starts and
  with every ledger write, showing the counts, every case (running and pending ones too) and the
  case and step it is on, and reloading itself every 3 seconds. When the run ends, it links the
  report and the walkthrough. `run_status` and `screw-bugs status` give its URL on the report
  server for a running run (its path when there is no URL; `--json`: `livePath`, `liveUrl`).
- A running run's `run_status` and `screw-bugs status` say which case and step it is on: `Job …
  is running case 2 of 3 (reply-maya), step 4 (click): 0 passed, 1 failed, 0 blocked, 1 not
  verified; follow it as it runs in live.html (the URL below).` `ledger.json` keeps it as
  `progress`, saved with the heartbeat and each case's end.

### Changed

- Sharing a run is faster: files go up four at a time instead of one after another, and before
  the share starts the progress page re-encodes the run's PNG screenshots as WebP in your browser
  (about 4.5 times smaller). The server keeps a copy only when it is one whole still WebP of the
  screenshot's exact size and smaller; otherwise, or when the page is closed or slow, the PNG goes
  up. The progress page now follows the upload live and shows the screenshot going up.

### Fixed

- `SCREW_BUGS_SIGN_IN_HOST` is read as `SCREW_BUGS_REPORT_HOST` is: spellings of every interface
  such as `0` or `::0` are refused (they listened on every interface), values are written as a
  browser writes them (`Pop-OS`, `LOCALHOST` or `127.1` gave links that answered 403), an empty
  value means unset, a name that resolves to loopback is refused, and the address a name resolved
  to opens the link too.

### Changed

- The `account` descriptions tell agents to read `.screw-bugs/accounts.json` first and, when the
  account the cases need is not saved there, to get the app running and that user in place (the
  sign-in opens the app at once), then start the job before the rest of their preparation, so the
  user can sign in while the agent prepares.

## [0.1.7] - 2026-11-13

### Changed

- The Share page, its messages, the Share button's tooltip and the `share` command call the
  Cloud product by its name, Screw Bugs Cloud (was screw-bugs Cloud).
- The walkthrough's "Skip inactive" now skips where nothing happens on screen, also while a step
  waits: when a session ends, Playwright's ffmpeg reads its video as small grey frames and the run
  records where the picture stood still (`still` on the session in `ledger.json`). Time around
  each click and key press always plays. Before, it skipped only gaps between steps, so a long
  wait on a frozen page (a `waitFor` that timed out after two minutes) played in full and the
  switch often did not show at all. Runs recorded before keep the old behaviour. The switch is now
  remembered in the browser, like Cursor.
- In a window 641–900 px wide, the report's single column is at most 440 px wide and centred, so
  the pinned player no longer grows tall and leaves little room for the cases. In a narrower
  window the cases take its whole width, and the player stays at most phone-sized.

## [0.1.6] - 2026-11-13

### Added

- Findings can mark a case failed: a case's `failed` (one line, at most 160 characters) says what
  is wrong when the agent's own evidence (the app's database, logs, the screenshots) shows the
  case did not do what its `success` says, even though its checks passed. The case then shows as
  failed everywhere results are shown: the report (labelled as the agent's verdict, with the
  code's result, such as "Checks passed", beside it) and its counts, the walkthrough, the PR
  summary, the `submit_findings` reply, `run_status` (its counts and case order) and the CLI's
  `status`, `findings`, `report` (also `--format markdown`) and `runs` (`--json` adds `cases` with each case's status as
  shown, the code's `checkStatus` and `agentFailed`). Findings can never make a case pass, and
  `ledger.json` and `evidence.json` keep the code's statuses.
- When a run's video does not load, the note in the report and the walkthrough has a button that
  copies a prompt for your coding agent: the run, the video file, the page's address, the browser
  and the video's error, and what to check (the file, `doctor`, WebM support, the report server).
  It uses the clipboard where the page allows it, else shows the prompt selected in a box. Only
  local pages offer it.

### Changed

- The live view's Start button shows a spinner and cannot be pressed again until the browser
  shows. When the sign-in's server cannot be reached, the button comes back with a short note.

## [0.1.5] - 2026-11-13

### Changed

- The favicon is redrawn: a pixel page with a folded corner, outlined in dark, or in lime in dark
  mode, with no square behind it.

## [0.1.4] - 2026-11-13

### Changed

- The walkthrough's menu bar names its link back to the report Report (was Full report), as the
  report names its link Walkthrough. On a phone, the menu bar's icon-only links (the other page,
  GitHub) are 32 px targets, as the theme button is, instead of 16 px.
- The report, the walkthrough and the sign-in page have a new favicon, a page in screw-bugs' lime
  and dark, and it follows the page's theme button: light, dark, or the browser's mode on system.

### Fixed

- A report rendered with an asset base URL (`renderHtmlReport(bundle, { assetBaseUrl })`, as
  screw-bugs Cloud hosts shared reports) leaves out the "Raw data" row: the host stores only the
  screenshots and videos, so its links to `ledger.json`, `job.json`, `evidence.json` and the
  findings only gave a 404. The local report keeps the row.

## [0.1.3] - 2026-11-13

### Changed

- The report and the walkthrough have screw-bugs Cloud's menu bar, as the sign-in page does: the
  brand, when the run started, and the other page, GitHub, Share and the theme button (now light,
  dark, then system). On a phone it stays one row.

### Fixed

- A run shared on screw-bugs Cloud now includes its walkthrough. Before, the shared report had no
  Walkthrough link and the walkthrough was not there; share the run again to add it.

- Node.js 22.19 or newer is now required (was 22.13), as screw-bugs' own HTTP library needs. On
  older Node, serving a report file crashed the report server (`ERR_HTTP_CONTENT_LENGTH_MISMATCH`),
  leaving report and walkthrough links dead. The launcher and `doctor` now say to update Node
  instead.

## [0.1.2] - 2026-11-13

### Added

- Test accounts: a job's `account` (a label from `.screw-bugs/accounts.json`, or `{ label, about }`
  for a new one) runs every case signed in, from a session a person saved once. When there is none
  for the job URL's origin, nothing starts: `start_run` replies with a link to a live view of a
  browser, where the person signs in (OAuth included) and presses Save sign-in; `screw-bugs run`
  exits with code 9 (new, `SignInNeeded`) and prints `screw-bugs accounts sign-in`, which opens one.
  Set `SCREW_BUGS_SIGN_IN_HOST` (such as to a Tailscale IP) to sign in from another device. Only the
  app's own cookies and storage are kept, readable by the user alone; `renew` asks for a fresh
  sign-in, and `screw-bugs accounts` lists or removes accounts.

### Changed

- On a wide screen, the walkthrough's fullscreen button no longer takes the browser's whole
  screen: it lays the page out as fullscreen did (the video as big as fits, the step playing as a
  caption, the script hidden) inside the window, and the button or Escape brings the page back.
  On a phone it is still real fullscreen.

- Clicking the video in the report or the walkthrough plays or pauses it, as the play button does.

- On a wide screen, clicking the walkthrough's video (or its big play button) opens it large in
  the page, as the fullscreen button does, and plays it; once open, a click plays or pauses it.

- The walkthrough's script lists what the run did and leaves out the checks (`Expect …` steps),
  also one that decided its case: that case says why under its title, and in "Did not pass". The
  note under the page is gone.

## [0.1.1] - 2026-11-12

### Added

- `screw-bugs setup`: one command (`npx -y screw-bugs@latest setup`) sets a project up. It adds the
  MCP server to the project config of each coding agent it finds (Claude Code's `.mcp.json`,
  Codex's `.codex/config.toml`, Cursor's `.cursor/mcp.json`, VS Code's `.vscode/mcp.json`, OpenCode's `opencode.json`; or the
  ones named with `--agent`), keeping everything else in those files, on the channel it was run
  from (`@latest` or `@next`). It writes `screw-bugs.json` when there is none, downloads
  Playwright's ffmpeg (and Chromium, when there is no browser) unless `--no-downloads`, and ends
  with doctor's report. A config it cannot edit safely is left alone, with the entry to add
  printed and exit code 8 (new).
- A `next` channel: a commit on `main` is published, when the maintainers choose, as a prerelease
  to npm under the tag `next` (`<next patch>-next.<run>.g<commit>`, for example
  `0.1.1-next.57.gfa82ee8`), after `pnpm check` and a smoke test of the exact tarball. Try it with `npx -y screw-bugs@next mcp`. Stable releases
  are unchanged. A `next` build's update check asks for the newest `next` build, keeps its own
  cache, and suggests `@next` commands.
- `doctor` starts with a `version` check naming the version running and the commit and time it
  was built (`screw-bugs 0.1.1-next.57.gfa82ee8 (commit fa82ee8, built 2026-11-08T14:02Z)`), and
  `screw-bugs --version` shows the commit too; `--version --json` prints them as JSON.

- Jobs take an optional `title`, a short name for the run (one line, at most 80 characters), as
  the report's heading: through `start_run`, a `--spec` file or `screw-bugs run --title`. Without
  one, the report is headed with the app's page title as the run recorded it, else the target's
  host, as before.
- The report bundle records the screw-bugs version that built it (`generator`), which can be
  newer than the one that ran the job (`ledger.version`) when `screw-bugs report` or findings
  re-render an older run. `report.html` and `walkthrough.html` carry it as
  `<meta name="generator">`, and the report's run details name it when it differs.

### Changed

- Doctor's passing `update` check no longer repeats the version (the `version` check has it); it
  says `Up to date`, `No newer version known` or `Update check off`.

- `report.html` and `walkthrough.html` are redesigned. The report is one page with one player:
  scrolling the cases plays each one in a loop, beside an evaluation (verdict, issues, fix first)
  and a card per case with its "Actual" screenshot, a screenshot viewer, and status filters. Both
  pages have custom player controls (speed, fullscreen, a scrubber with each case or idle stretch
  on it) and show the page's address at each moment of the video, from the URLs the run recorded.
  The walkthrough can skip stretches where no step ran.
  Both have the screw-bugs favicon, which follows the browser's light or dark mode. Both load
  Geist and Geist Mono from Google Fonts when online, and fall back to system fonts offline.
- Desktop session videos are recorded at the viewport's own size (1280x800) instead of being
  scaled down to 1152x720, so text in them is sharp.
- `screw-bugs walkthrough` rewrites only `walkthrough.html` and leaves `report.html` as it is.

### Fixed

- Report links from the MCP server no longer stop working when the MCP server that served them
  ends while another one of the same project is still running: an MCP server that gave out
  another one's report URL takes the project's port over in the background as soon as it is free.
- A case blocked because a page load never finished now stops that load once it is judged, so its
  failure screenshot and page facts are taken at once from the page as it was before the load,
  instead of each timing out in turn for about 23 more seconds. A case that continues from it
  starts on that page.

## [0.1.0] - 2026-11-04

First public release.

### Added

- MCP server (`screw-bugs mcp`) with five tools for coding agents: `doctor`, `start_run`,
  `run_status`, `answer_question` and `submit_findings`.
- CLI: `doctor`, `init`, `run`, `status`, `report` (HTML, Markdown PR summary, `--serve`),
  `walkthrough`, `findings` and `runs`; every command accepts `--json` and exits with stable codes.
  `answer`, `accounts`, `share` and `analytics on|off` exit with code 5 (not implemented yet).
- Jobs of caller-written cases made of structured steps, run in one recorded headless Chromium,
  Chrome or Edge session per job, with desktop and phone viewports, frames, uploads, waiting,
  scrolling and checks that something is not there.
- Run folders with `ledger.json`, step screenshots with page-state sidecars, session videos,
  `evidence.json`, `findings.json` and annotated screenshots.
- `report.html` and `walkthrough.html` (the video with every step as a clickable script and an
  overlay of the cursor, clicks and typing), served on a local report server with a stable port.
- Statuses decided only by code; an HTTP error page fails a case; navigation limited to http and
  https.
- Clean stops on Ctrl+C or SIGTERM, a heartbeat for runs whose process died, and
  `report-interrupted.html` for those.
- A daily check for a newer version (off with `CI=true` or `SCREW_BUGS_UPDATE_CHECK=0`), shown in
  `doctor`, the MCP server's instructions and once a day in the CLI, with the exact update command
  for how screw-bugs was installed; `doctor` also says when a checkout needs `pnpm build` or the MCP
  server needs a restart.

[Unreleased]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.23...HEAD
[0.1.23]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.22...v0.1.23
[0.1.22]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.21...v0.1.22
[0.1.21]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.20...v0.1.21
[0.1.20]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.19...v0.1.20
[0.1.19]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.17...v0.1.18
[0.1.17]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/uxstudioteam/screw-bugs/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/uxstudioteam/screw-bugs/releases/tag/v0.1.0
