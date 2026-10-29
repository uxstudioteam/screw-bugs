import { Data } from 'effect';

/** A planned feature that this version does not have yet. */
export class NotImplemented extends Data.TaggedError('NotImplemented')<{
  readonly feature: string;
}> {
  override get message() {
    return `${this.feature} is not implemented yet.`;
  }
}

/** None of the supported browsers could be launched. */
export class BrowserNotFound extends Data.TaggedError('BrowserNotFound')<{
  readonly tried: ReadonlyArray<string>;
  readonly cause?: unknown;
}> {}

export class RunNotFound extends Data.TaggedError('RunNotFound')<{
  readonly jobId: string;
}> {}

/** Run files could not be read or written. */
export class StorageFailed extends Data.TaggedError('StorageFailed')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * A page action could not be carried out: no element matched, navigation failed, the page
 * crashed. `message` is plain language and short; it never holds DOM or browser logs.
 */
export class PageActionFailed extends Data.TaggedError('PageActionFailed')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}
