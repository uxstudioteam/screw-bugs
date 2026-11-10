import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber } from 'effect';
import { TestClock } from 'effect/testing';
import type { Browser as PlaywrightBrowser, Page } from 'playwright-core';
import {
  FIRST_FRAME_TIMEOUT_MS,
  firstFrameAt,
  newSession,
} from '../src/browser-playwright/page.js';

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

describe("the video's first frame", () => {
  it.effect('lets go of its listener when no frame comes, even while a repaint is stuck', () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      // A tab that never sends a frame, and whose first repaint never answers.
      const page = {
        screencast: {
          start: async () => {
            calls.push('start');
            return { dispose: async () => void calls.push('dispose') };
          },
        },
        evaluate: (expression: string) => {
          calls.push(`evaluate ${expression}`);
          return new Promise(() => undefined);
        },
      } as unknown as Page;
      const fiber = yield* Effect.forkChild(firstFrameAt(page));
      yield* TestClock.adjust(FIRST_FRAME_TIMEOUT_MS);
      expect(yield* Fiber.join(fiber)).toBeUndefined();
      expect(calls[0]).toBe('start');
      expect(calls.at(-1)).toBe('dispose');
      // Only one repaint was asked for, and only of a blank tab.
      expect(calls.filter((c) => c.startsWith('evaluate'))).toEqual([
        "evaluate location.href === 'about:blank' && (document.documentElement.style.backgroundColor = '#fefefe')",
      ]);
    }),
  );
});
