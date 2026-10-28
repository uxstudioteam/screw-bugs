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
