import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import type { Browser as PlaywrightBrowser } from 'playwright-core';
import { newSession } from '../src/browser-playwright/page.js';

/**
 * A Playwright browser that cannot record, as when its ffmpeg is gone: a context asked to record
 * fails, one that is not would open. It counts the contexts asked for.
 */
const browserThatCannotRecord = () => {
  const asked: Array<{ readonly recorded: boolean }> = [];
  const browser = {
    newContext: async (options: { readonly recordVideo?: unknown }) => {
      asked.push({ recorded: options.recordVideo !== undefined });
      if (options.recordVideo !== undefined)
        throw new Error("Executable doesn't exist at /cache/ffmpeg-1013/ffmpeg-linux");
      throw new Error('An unrecorded context must not be asked for.');
    },
    on: () => browser,
  };
  return { browser: browser as unknown as PlaywrightBrowser, asked };
};

describe('a session that cannot be recorded', () => {
  it.effect('fails, and never runs unrecorded instead', () =>
    Effect.gen(function* () {
      const { browser, asked } = browserThatCannotRecord();
      const error = yield* Effect.scoped(
        newSession(browser, 'desktop', {
          dir: '/runs/1/video',
          path: '/runs/1/video/session-1.webm',
        }),
      ).pipe(Effect.flip);
      expect(error._tag).toBe('PageActionFailed');
      expect(error.message).toContain('could not be recorded as video');
      expect(error.message).toContain('npx screw-bugs doctor');
      expect(error.message).toContain('ffmpeg-linux');
      // Only the recorded context was asked for: no second, unrecorded try.
      expect(asked).toEqual([{ recorded: true }]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
