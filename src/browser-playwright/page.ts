import { Clock, Effect } from 'effect';
import {
  type BrowserContext,
  devices,
  errors,
  type Frame,
  type Browser as PlaywrightBrowser,
  type Page,
  type Request,
  type Response,
} from 'playwright-core';
import {
  type BrowserPage,
  describeTarget,
  type LoadProblem,
  PageActionFailed,
  type Refusal,
  refusedScheme,
} from '../core/index.js';
import type { Device, Target } from '../schema/index.js';

/** Waiting for an element to appear before acting on it. */
export const ACTION_TIMEOUT_MS = 5_000;
/**
 * Loading a page: goto waits up to its `load` event; any other page load gets this long from its
 * start to its response.
 */
export const NAVIGATION_TIMEOUT_MS = 15_000;
/** How long expectText and expectUrl wait for the page to get there. */
export const EXPECT_TIMEOUT_MS = 5_000;
export const SCREENSHOT_TIMEOUT_MS = 10_000;
/**
 * How long a click or key press waits after it is dispatched, so that a navigation it causes
 * starts while it is still the current step, such as a form that the Enter key submits.
 */
export const NAVIGATION_START_MS = 250;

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
 * Chromium's placeholder for a page or frame whose load failed, such as a port that refused the
 * connection. It holds only Chromium's own error text, never anything off the machine, so it is
 * not a refused URL.
 */
const LOAD_ERROR_URL = 'chrome-error://chromewebdata/';

/**
 * The scheme of a URL a page or frame must not show, or undefined when it may: http and https,
 * `about:blank` (where every page and frame starts), Chromium's load-error placeholder, and, for
 * a frame inside a page, `about:srcdoc` (an iframe whose HTML the page itself wrote).
 */
const refusedIn = (url: string, child: boolean): string | undefined =>
  url === '' || url === LOAD_ERROR_URL || (child && url === 'about:srcdoc')
    ? undefined
    : refusedScheme(url);

/** A main-frame document load in one of the case's pages. */
interface Load {
  /** The step during which it started (see `BrowserPage.settle`). */
  readonly step: number;
  readonly inNewTab: boolean;
  readonly startedAt: number;
  /** Unset while it is loading. */
  outcome: { readonly status: number } | { readonly error: string } | 'ignored' | undefined;
}

/**
 * Follows everything that navigates in the case's browser context: every page of the case (its
 * own, and every popup or new tab), and every frame in them. Boundary: Playwright reports these
 * through plain event callbacks.
 *
 * Loads: every main-frame document request, in any of the case's pages, is one load, recorded
 * with the step during which it started. A redirect chain is one load, judged by the document
 * it ends at. Same-document navigations (a hash, the history API) send no request, and
 * subresources (images, XHR) and child frames are not main-frame documents, so none of them is
 * a load. `settle` waits for loads and judges them:
 * - A load is in flight from its request until its final response or its failure. It is waited
 *   for up to `NAVIGATION_TIMEOUT_MS` from its start; one still in flight then did not finish.
 * - A final response of 400 or above is an HTTP error; any other response is fine. A failure
 *   reported after the response is ignored: the response already decided. That is how Chromium
 *   ends a download (a response with `content-disposition: attachment`, then `ERR_ABORTED`), so a
 *   download link does not count against the case, unless the server answered it with an error.
 * - A failure without a response is a load that failed, such as a refused connection, except
 *   `net::ERR_ABORTED`: Chromium reports that when it cancels the navigation itself, because a
 *   newer navigation of the same frame replaced it, the page stopped it, or its tab closed. The
 *   site did not fail then. (Whether a newer navigation replaced it cannot be told reliably at
 *   that point: Chromium reports the abort before the newer request.)
 *
 * Refusals: every navigation of every frame in every page is checked against `refusedIn`. The
 * scheme check of links before a click gives clearer reasons, but a page can change a link as
 * it is clicked, navigate by script, or load a frame, so this is the check that holds. `javascript:`
 * URLs never show up here: a link or frame with one runs it as the page's own script, without
 * navigating, the same as any other script the page runs. That is not a way off the web, so it is
 * not blocked.
 */
const watchContext = (context: BrowserContext, page: Page, clock: Clock.Clock) => {
  /** Loads since the last settle, by the first request of their redirect chain. */
  let loads = new Map<Request, Load>();
  let step = 0;
  /** How many loads have ended so far, so a wait cannot miss one that ends as it starts. */
  let endings = 0;
  let refused: Refusal | undefined;
  let waiters: Array<() => void> = [];

  const firstOf = (request: Request) => {
    let first = request;
    for (let from = first.redirectedFrom(); from; from = from.redirectedFrom()) first = from;
    return first;
  };
  /** Whether a request loads a document of the case's page, of another page, or neither. */
  const kindOf = (request: Request): 'page' | 'popup' | undefined => {
    if (!request.isNavigationRequest()) return undefined;
    let frame: Frame;
    try {
      frame = request.frame();
    } catch {
      // No frame yet: a new page's first document, unless it comes from a service worker.
      return request.serviceWorker() === null ? 'popup' : undefined;
    }
    if (frame === page.mainFrame()) return 'page';
    return frame === frame.page().mainFrame() ? 'popup' : undefined;
  };
  const ended = (request: Request, outcome: NonNullable<Load['outcome']>) => {
    const load = loads.get(firstOf(request));
    if (load === undefined || load.outcome !== undefined) return;
    load.outcome = outcome;
    endings++;
    const waiting = waiters;
    waiters = [];
    waiting.forEach((w) => w());
  };

  context.on('request', (request) => {
    const kind = kindOf(request);
    const first = firstOf(request);
    if (kind === undefined || loads.has(first)) return;
    loads.set(first, {
      step,
      inNewTab: kind === 'popup',
      startedAt: clock.currentTimeMillisUnsafe(),
      outcome: undefined,
    });
  });
  context.on('response', (response: Response) => {
    // The redirect's target is requested next; only the document it ends at counts.
    if (REDIRECTS.has(response.status())) return;
    ended(response.request(), { status: response.status() });
  });
  context.on('requestfailed', (request) => {
    const error = request.failure()?.errorText ?? 'unknown error';
    ended(request, error === 'net::ERR_ABORTED' ? 'ignored' : { error });
  });

  const check = (frame: Frame, where: Refusal['where']) => {
    if (refused !== undefined) return;
    const child = frame.parentFrame() !== null;
    const scheme = refusedIn(frame.url(), child);
    if (scheme !== undefined) refused = { scheme, where: child ? 'frame' : where };
  };
  const watchPage = (watched: Page, where: Refusal['where']) => {
    watched.on('framenavigated', (frame) => check(frame, where));
    // A new page may have navigated before it was handed over.
    for (const frame of watched.frames()) check(frame, where);
  };
  watchPage(page, 'page');
  context.on('page', (opened) => {
    if (opened !== page) watchPage(opened, 'window');
  });

  /** The earliest time a load still in flight runs out of time, if one is in flight. */
  const nextDeadline = () => {
    const now = clock.currentTimeMillisUnsafe();
    let deadline: number | undefined;
    for (const load of loads.values()) {
      const end = load.startedAt + NAVIGATION_TIMEOUT_MS;
      if (load.outcome === undefined && end > now) deadline = Math.min(deadline ?? end, end);
    }
    return deadline === undefined ? undefined : deadline - now;
  };
  /** Resumes when a load ends, or at once if one has since `seen` endings. */
  const anyEnds = (seen: number) =>
    Effect.callback<void>((resume) => {
      const wake = () => resume(Effect.void);
      if (endings !== seen) return wake();
      waiters.push(wake);
      return Effect.sync(() => {
        waiters = waiters.filter((w) => w !== wake);
      });
    });

  const problemOf = (load: Load): LoadProblem | undefined => {
    const { outcome } = load;
    const base = { step: load.step, inNewTab: load.inNewTab };
    if (outcome === undefined)
      return { ...base, _tag: 'Unfinished', timeoutMs: NAVIGATION_TIMEOUT_MS };
    if (outcome === 'ignored') return undefined;
    if ('error' in outcome) return { ...base, _tag: 'LoadFailed', error: outcome.error };
    return outcome.status >= 400
      ? { ...base, _tag: 'HttpError', status: outcome.status }
      : undefined;
  };

  return {
    settle: (next: number) =>
      Effect.gen(function* () {
        for (let wait = nextDeadline(); wait !== undefined; wait = nextDeadline())
          yield* Effect.timeoutOption(anyEnds(endings), wait);
        // From the last check on, this runs without yielding: no load can start in between.
        const judged = [...loads.values()];
        loads = new Map();
        step = next;
        let first: LoadProblem | undefined;
        for (const load of judged) {
          const problem = problemOf(load);
          if (problem !== undefined && (first === undefined || problem.step < first.step))
            first = problem;
        }
        return first;
      }),

    refused: Effect.sync(() => refused),
  };
};

/** The little of a DOM element `linkUrl` uses; this project is built without DOM types. */
interface PageElement {
  readonly closest: (selector: string) => { readonly href?: unknown } | null;
}

const pageOperations = (context: BrowserContext, page: Page, clock: Clock.Clock): BrowserPage => {
  const { settle, refused } = watchContext(context, page, clock);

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

  /** Gives a navigation the input causes time to start during its step. */
  const thenPause = Effect.andThen(Effect.sleep(NAVIGATION_START_MS));

  return {
    goto: (url) =>
      attempt(
        () => page.goto(url, { timeout: NAVIGATION_TIMEOUT_MS, waitUntil: 'load' }),
        (error) =>
          isTimeout(error)
            ? `The page did not load within ${seconds(NAVIGATION_TIMEOUT_MS)}.`
            : `Could not open ${url}: ${firstLine(error)}`,
      ).pipe(Effect.asVoid),

    click: (target) =>
      element(target).pipe(
        Effect.flatMap((locator) =>
          attempt(
            // `noWaitAfter`: return once the click is dispatched rather than wait for a
            // navigation it starts, so a timeout here always means the click did not happen.
            // Page loads are waited for and judged by `settle`.
            () => locator.click({ timeout: ACTION_TIMEOUT_MS, noWaitAfter: true }),
            (error) =>
              isTimeout(error)
                ? `The element was found but could not be clicked within ${seconds(ACTION_TIMEOUT_MS)}.`
                : firstLine(error),
          ),
        ),
        thenPause,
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

    // The keyboard never waits for navigations; it returns once the key is dispatched.
    press: (key) =>
      attempt(
        () => page.keyboard.press(key),
        (error) => `Could not press ${key}: ${firstLine(error)}`,
      ).pipe(thenPause),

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

    settle,

    refused,

    screenshot: (path) =>
      attempt(
        () => page.screenshot({ path, fullPage: true, timeout: SCREENSHOT_TIMEOUT_MS }),
        (error) => `Could not take a screenshot: ${firstLine(error)}`,
      ).pipe(Effect.asVoid),
  };
};

/**
 * A page in a fresh context (no shared cookies or storage), closed with its scope. Every tab or
 * window the case opened is in that context, so they close with it at the end of the case.
 */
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
      ).pipe(
        Effect.flatMap((page) =>
          Effect.clockWith((clock) => Effect.succeed(pageOperations(context, page, clock))),
        ),
      ),
    ),
  );
