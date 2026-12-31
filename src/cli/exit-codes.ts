/** Process exit codes. Stable: CI scripts may branch on them. */
export const ExitCode = {
  Ok: 0,
  /** A run ended with at least one case that did not pass. */
  TestsFailed: 1,
  /** Bad arguments or flags. */
  Usage: 2,
  /** `screw-bugs.json` is missing or invalid. */
  Config: 3,
  /**
   * `doctor` found something missing (Node, browser, ffmpeg for video, disk), or a run could not
   * start because the machine cannot record its video.
   */
  NotReady: 4,
  /** The command exists but is not built yet. */
  NotImplemented: 5,
  /** Findings were not valid for the run; nothing was saved. The message says what to fix. */
  InvalidFindings: 6,
  /**
   * Files the job's upload steps give are missing or unusable, so nothing was started. The
   * message (and `--json`) lists each with why; create them and start the run again.
   */
  FilesNeeded: 7,
  /**
   * `setup` could not add the MCP server to an agent's config (not plain JSON or TOML it can edit
   * safely, or not writable), so it left the file alone. The output gives the entry to add.
   */
  SetupIncomplete: 8,
  /**
   * The job's test account has no session a run can start from (none saved, saved for another
   * origin, expired, or `renew`), so nothing was started. The message gives the link (MCP) or
   * the command (CLI) for a person to sign in; then start the run again.
   */
  SignInNeeded: 9,
  /**
   * `share` did not put the run on screw-bugs Cloud: Cloud did not take the ticket (expired,
   * already used, from another Cloud), refused the share (a limit), or could not be reached. The
   * message says which, in one sentence; nothing was shared.
   */
  ShareFailed: 10,
  /**
   * `install` or `update` could not download the new version, switch to it or start its link
   * service, or `uninstall` could not stop that service. The message says which; what was
   * installed before still is.
   */
  InstallFailed: 11,
  /** A bug in screw-bugs. */
  Internal: 70,
  /**
   * Stopped by Ctrl+C or SIGTERM (128 + SIGINT, as shells report it). Runs in progress were
   * marked errored, with unfinished cases not verified.
   */
  Interrupted: 130,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
