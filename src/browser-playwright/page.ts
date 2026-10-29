import { Effect } from 'effect';
import {
  devices,
  errors,
  type Browser as PlaywrightBrowser,
  type Page,
  type Request,
  type Response,
} from 'playwright-core';
import {
  type BrowserPage,
  describeTarget,
  type Navigation,
  PageActionFailed,
} from '../core/index.js';
import type { Device, Target } from '../schema/index.js';

/** Waiting for an element to appear before acting on it. */
export const ACTION_TIMEOUT_MS = 5_000;
/** Loading a page, up to its `load` event. */
export const NAVIGATION_TIMEOUT_MS = 15_000;
/** How long expectText and expectUrl wait for the page to get there. */
export const EXPECT_TIMEOUT_MS = 5_000;
export const SCREENSHOT_TIMEOUT_MS = 10_000;
/**
 * How long after a click or key press a navigation may still start and count as the action's,
 * such as a form that the Enter key submits.
 */
export const NAVIGATION_START_MS = 250;
/** How long an action waits for a navigation it started to get its response. */
export const NAVIGATION_SETTLE_MS = 3_000;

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

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Follows the main frame's document requests, to tell what an action navigated to. Boundary:
 * Playwright reports them through plain event callbacks. Same-document navigations (a hash, the
 * history API) send no request and subresources (images, XHR) are not navigation requests, so
 * neither counts; a redirect counts by the document it ends at.
 */
const watchNavigations = (page: Page) => {
  let started = false;
  let inFlight = false;
  let status: number | undefined;
  let waiters: Array<() => void> = [];
  const isDocument = (request: Request) => {
    try {
      return request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      // Service worker requests have no frame.
      return false;
    }
  };
  const land = () => {
    inFlight = false;
    const waiting = waiters;
    waiters = [];
    waiting.forEach((wake) => wake());
  };
  page.on('request', (request) => {
    if (!isDocument(request)) return;
    started = true;
    inFlight = true;
  });
  page.on('response', (response: Response) => {
    if (!isDocument(response.request())) return;
    // The redirect's target is requested next; only the document it ends at counts.
    if (REDIRECTS.has(response.status())) return;
    status = response.status();
    land();
  });
  page.on('requestfailed', (request) => {
    if (isDocument(request)) land();
  });

  /** Waits until no document request is in flight. */
  const landed = Effect.callback<void>((resume) => {
    if (!inFlight) return resume(Effect.void);
    const wake = () => resume(Effect.void);
    waiters.push(wake);
    return Effect.sync(() => {
      waiters = waiters.filter((w) => w !== wake);
    });
  });

  /**
   * Runs an action and returns the document it navigated to. `lateStart` is how long a
   * navigation may take to start after the action returns.
   */
  return (action: Effect.Effect<unknown, PageActionFailed>, lateStart: number) =>
    Effect.gen(function* () {
      started = false;
      status = undefined;
      yield* action;
      if (!started && lateStart > 0) yield* Effect.sleep(lateStart);
      yield* Effect.timeoutOption(landed, NAVIGATION_SETTLE_MS);
      return { status } satisfies Navigation;
    });
};

/** The little of a DOM element `linkUrl` uses; this project is built without DOM types. */
interface PageElement {
  readonly closest: (selector: string) => { readonly href?: unknown } | null;
}

const pageOperations = (page: Page): BrowserPage => {
  const navigating = watchNavigations(page);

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
      navigating(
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
        NAVIGATION_START_MS,
      ),

    fill: (target, value) =>
      navigating(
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
        // Filling rarely navigates; it is not worth a pause after every field.
        0,
      ),

    press: (key) =>
      navigating(
        attempt(
          () => page.keyboard.press(key),
          (error) => `Could not press ${key}: ${firstLine(error)}`,
        ),
        NAVIGATION_START_MS,
      ),

    linkUrl: (target) =>
      element(target).pipe(
        Effect.flatMap((locator) =>
          attempt(
            // Runs in the page. `href` there is already resolved against the page's URL.
            () =>
              locator.evaluate(
                (element): unknown =>
                  (element as unknown as PageElement).closest('a[href], area[href]')?.href,
                undefined,
                { timeout: ACTION_TIMEOUT_MS },
              ),
            firstLine,
          ),
        ),
        Effect.map((href) => (typeof href === 'string' ? href : undefined)),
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
