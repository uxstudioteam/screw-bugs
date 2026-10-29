import { Effect } from 'effect';
import { devices, errors, type Browser as PlaywrightBrowser, type Page } from 'playwright-core';
import { type BrowserPage, describeTarget, PageActionFailed } from '../core/index.js';
import type { Device, Target } from '../schema/index.js';

/** Waiting for an element to appear before acting on it. */
export const ACTION_TIMEOUT_MS = 5_000;
/** Loading a page, up to its `load` event. */
export const NAVIGATION_TIMEOUT_MS = 15_000;
/** How long expectText and expectUrl wait for the page to get there. */
export const EXPECT_TIMEOUT_MS = 5_000;
export const SCREENSHOT_TIMEOUT_MS = 10_000;

const seconds = (ms: number) => `${ms / 1000} s`;

/**
 * The Playwright device profile behind `device: mobile`: an iPhone's viewport, user agent, pixel
 * ratio and touch. We only launch Chromium-based browsers (never WebKit), so the page is still
 * rendered by Chromium; this catches layout and touch problems, not Safari engine quirks.
 */
export const MOBILE_DEVICE = 'iPhone 17';

/** The device as reports show it; the engine is named because mobile is not real Safari. */
export const deviceLabel = (device: Device): string =>
  device === 'mobile' ? `${MOBILE_DEVICE} (Chromium)` : 'Desktop';

const contextOptions = (device: Device) =>
  device === 'mobile' ? devices[MOBILE_DEVICE] : { viewport: { width: 1280, height: 800 } };

const locate = (page: Page, target: Target) => {
  const locator =
    target.role !== undefined
      ? page.getByRole(
          target.role as Parameters<Page['getByRole']>[0],
          target.name !== undefined ? { name: target.name } : {},
        )
      : target.text !== undefined
        ? page.getByText(target.text)
        : target.label !== undefined
          ? page.getByLabel(target.label)
          : page.locator(target.css ?? '');
  return locator.visible().first();
};

/**
 * Playwright messages carry call logs over several lines; only the first line is kept so a
 * reason stays one short sentence.
 */
const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]!.trim();

const isTimeout = (error: unknown) => error instanceof errors.TimeoutError;

/** Boundary: Playwright's API is promises; every call goes through here, as a PageActionFailed. */
const attempt = <A>(run: () => Promise<A>, describe: (error: unknown) => string) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => new PageActionFailed({ message: describe(error), cause: error }),
  });

/** True when the wait succeeded, false when it timed out; any other failure stays a failure. */
const untilTimeout = <A>(wait: Effect.Effect<A, PageActionFailed>) =>
  wait.pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => isTimeout(error.cause),
      () => Effect.succeed(false),
    ),
  );

const pageOperations = (page: Page): BrowserPage => {
  /** Finds the first visible match, or fails with a plain "not found". */
  const element = (target: Target) =>
    Effect.gen(function* () {
      const locator = locate(page, target);
      yield* attempt(
        () => locator.waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS }),
        (error) =>
          isTimeout(error)
            ? `No visible element matched ${describeTarget(target)} within ${seconds(ACTION_TIMEOUT_MS)}.`
            : firstLine(error),
      );
      return locator;
    });

  return {
    goto: (url) =>
      attempt(
        () => page.goto(url, { timeout: NAVIGATION_TIMEOUT_MS, waitUntil: 'load' }),
        (error) =>
          isTimeout(error)
            ? `The page did not load within ${seconds(NAVIGATION_TIMEOUT_MS)}.`
            : `Could not open ${url}: ${firstLine(error)}`,
      ).pipe(Effect.map((response) => ({ status: response?.status() }))),

    click: (target) =>
      element(target).pipe(
        Effect.flatMap((locator) =>
          attempt(
            () => locator.click({ timeout: ACTION_TIMEOUT_MS }),
            (error) =>
              isTimeout(error)
                ? `The element was found but could not be clicked within ${seconds(ACTION_TIMEOUT_MS)}.`
                : firstLine(error),
          ),
        ),
      ),

    fill: (target, value) =>
      element(target).pipe(
        Effect.flatMap((locator) =>
          attempt(
            () => locator.fill(value, { timeout: ACTION_TIMEOUT_MS }),
            (error) =>
              isTimeout(error)
                ? `The element was found but could not be filled within ${seconds(ACTION_TIMEOUT_MS)}.`
                : `The element could not be filled; it may not be an input. ${firstLine(error)}`,
          ),
        ),
      ),

    press: (key) =>
      attempt(
        () => page.keyboard.press(key),
        (error) => `Could not press ${key}: ${firstLine(error)}`,
      ),

    hasText: (text) =>
      attempt(
        () =>
          page
            .getByText(text)
            .visible()
            .first()
            .waitFor({ state: 'visible', timeout: EXPECT_TIMEOUT_MS }),
        firstLine,
      ).pipe(untilTimeout),

    urlIncludes: (includes) =>
      attempt(
        () =>
          page.waitForURL((url) => url.href.includes(includes), {
            timeout: EXPECT_TIMEOUT_MS,
            waitUntil: 'commit',
          }),
        firstLine,
      ).pipe(untilTimeout),

    url: Effect.sync(() => page.url()),

    screenshot: (path) =>
      attempt(
        () => page.screenshot({ path, fullPage: true, timeout: SCREENSHOT_TIMEOUT_MS }),
        (error) => `Could not take a screenshot: ${firstLine(error)}`,
      ).pipe(Effect.asVoid),
  };
};

/** A page in a fresh context (no shared cookies or storage), closed with its scope. */
export const newPage = (browser: PlaywrightBrowser, device: Device) =>
  Effect.acquireRelease(
    attempt(
      () => browser.newContext(contextOptions(device)),
      (error) => `Could not open a new browser tab: ${firstLine(error)}`,
    ),
    (context) => Effect.promise(() => context.close()).pipe(Effect.ignore),
  ).pipe(
    Effect.flatMap((context) =>
      attempt(
        () => context.newPage(),
        (error) => `Could not open a new browser tab: ${firstLine(error)}`,
      ),
    ),
    Effect.map(pageOperations),
  );
