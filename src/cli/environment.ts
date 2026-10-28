/**
 * Non-interactive when running in CI or when there is no terminal to ask in. In that mode
 * screw-bugs never waits for input: anything it would ask for becomes a clear error.
 */
export const isNonInteractive = (
  env: NodeJS.ProcessEnv = process.env,
  stdinIsTty: boolean = process.stdin.isTTY === true,
): boolean => isTruthy(env['CI']) || !stdinIsTty;

/**
 * Anonymous usage analytics are off unless `SCREW_BUGS_ANALYTICS=1`. `DO_NOT_TRACK=1` always
 * wins. Nothing is collected yet; this is the switch future collection must respect.
 */
export const analyticsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  isTruthy(env['SCREW_BUGS_ANALYTICS']) && !isTruthy(env['DO_NOT_TRACK']);

const isTruthy = (value: string | undefined): boolean =>
  value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
