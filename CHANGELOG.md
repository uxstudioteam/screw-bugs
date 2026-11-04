# Changelog

All notable changes to screw-bugs are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/uxstudioteam/screw-bugs/commits/main
