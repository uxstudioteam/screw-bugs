import { Data } from 'effect';
import type { NotImplemented } from '../core/index.js';
import { ExitCode } from './exit-codes.js';

/** An expected failure with a plain-language message, shared by the CLI and the MCP server. */
export class Failure extends Data.TaggedError('Failure')<{
  readonly code: ExitCode;
  /** Machine-readable reason for `--json` output. */
  readonly reason: string;
  readonly message: string;
  /** Absolute paths to give after the message, one per line. */
  readonly paths?: ReadonlyArray<string> | undefined;
  /** More machine-readable fields for the `--json` error, such as the files a job needs. */
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}> {}

export const notImplemented = (command: string) =>
  new Failure({
    code: ExitCode.NotImplemented,
    reason: 'not_implemented',
    message: `\`screw-bugs ${command}\` is not implemented yet. This release is an early scaffold.`,
  });

export const fromNotImplemented = (error: NotImplemented) =>
  new Failure({
    code: ExitCode.NotImplemented,
    reason: 'not_implemented',
    message: `${error.message} This release is an early scaffold.`,
  });
