import { Clock, Effect, Option } from 'effect';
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
  type Navigation,
  PageActionFailed,
  type Refusal,
  refusedScheme,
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
/**
 * How long an action waits for a navigation it started to get its response. One that takes longer
 * is waited for before the next step, up to `NAVIGATION_TIMEOUT_MS` in all.
 */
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

/** A document an action loads: in the case's page, or in a tab or window it opened. */
interface Document {
  readonly popup: boolean;
  inFlight: boolean;
  status: number | undefined;
}

/**
 * Follows everything that navigates in the case's browser context: the page's main frame, every
 * page the case opens (popups, new tabs), and every frame in them. Boundary: Playwright reports
 * these through plain event callbacks.
 *
 * Documents: the main-frame document requests of the page and of any page an action opens, to
 * tell what an action loaded. Same-document navigations (a hash, the history API) send no
 * request, and subresources (images, XHR) and child frames are not documents, so none of them
 * counts; a redirect counts by the document it ends at.
 *
 * Refusals: every navigation of every frame in every page is checked against `refusedIn`. The
 * scheme check of links before a click gives clearer reasons, but a page can change a link as
 * it is clicked, navigate by script, or load a frame, so this is the check that holds. `javascript:`
 * URLs never show up here: a link or frame with one runs it as the page's own script, without
 * navigating, the same as any other script the page runs. That is not a way off the web, so it is
 * not blocked.
 */
const watchContext = (context: BrowserContext, page: Page) => {
  /** This action's documents, by the first request of their redirect chain. */
  let documents = new Map<Request, Document>();
  /** When the last action started, so loading it began gets `NAVIGATION_TIMEOUT_MS` in all. */
  let actionStart = 0;
  let refused: Refusal | undefined;
  let waiters: Array<() => void> = [];

  const firstOf = (request: Request) => {
    let first = request;
    for (let from = first.redirectedFrom(); from; from = from.redirectedFrom()) first = from;
    return first;
  };
  /** Whether a request loads a document of the page, of another page, or neither. */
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
  const wake = () => {
    const waiting = waiters;
    waiters = [];
    waiting.forEach((w) => w());
  };
  const landed = (request: Request, status: number | undefined) => {
    const document = documents.get(firstOf(request));
    if (document === undefined) return;
    document.inFlight = false;
    document.status = status;
    wake();
  };

  context.on('request', (request) => {
    const kind = kindOf(request);
    if (kind === undefined) return;
    const first = firstOf(request);
    const document = documents.get(first);
    if (document) document.inFlight = true;
    else documents.set(first, { popup: kind === 'popup', inFlight: true, status: undefined });
  });
  context.on('response', (response: Response) => {
    // The redirect's target is requested next; only the document it ends at counts.
    if (REDIRECTS.has(response.status())) return;
    landed(response.request(), response.status());
  });
  context.on('requestfailed', (request) => landed(request, undefined));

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

  const loading = () => [...documents.values()].find((d) => d.inFlight);

  /** Waits until no document is loading. */
  const settled = Effect.callback<void>((resume) => {
    const check = () => {
      if (loading() === undefined) resume(Effect.void);
      else waiters.push(check);
    };
    check();
    return Effect.sync(() => {
      waiters = waiters.filter((w) => w !== check);
    });
  });

  /** What the documents came to: the page's last one, and any error in a page it opened. */
  const outcome = (): Navigation => {
    let status: number | undefined;
    let popupStatus: number | undefined;
    for (const document of documents.values()) {
      if (!document.popup) status = document.status ?? status;
      else if (popupStatus === undefined && (document.status ?? 0) >= 400)
        popupStatus = document.status;
    }
    const still = loading();
    return {
      status,
      ...(popupStatus !== undefined ? { popupStatus } : {}),
      ...(still !== undefined ? { loading: still.popup ? 'window' : 'page' } : {}),
    } satisfies Navigation;
  };

  return {
    /**
     * Runs an action and returns what it loaded. `lateStart` is how long a navigation may take
     * to start after the action returns. A document still loading after `NAVIGATION_SETTLE_MS`
     * is reported as `loading`, and followed until `settle`.
     */
    navigating: (action: Effect.Effect<unknown, PageActionFailed>, lateStart: number) =>
      Effect.gen(function* () {
        documents = new Map();
        actionStart = yield* Clock.currentTimeMillis;
        yield* action.pipe(
          // Playwright's click and press wait for a navigation they start to commit. A page that
          // takes longer than the action timeout to answer is still loading, not unclickable.
          Effect.catchIf(
            (error) => isTimeout(error.cause) && loading() !== undefined,
            () => Effect.void,
          ),
        );
        if (documents.size === 0 && lateStart > 0) yield* Effect.sleep(lateStart);
        yield* Effect.timeoutOption(settled, NAVIGATION_SETTLE_MS);
        return outcome();
      }),

    /**
     * Waits for documents the last action left loading, up to the rest of the page-load timeout.
     * Fails when one is still loading after that.
     */
    settle: Effect.gen(function* () {
      const elapsed = (yield* Clock.currentTimeMillis) - actionStart;
      const done = yield* Effect.timeoutOption(
        settled,
        Math.max(0, NAVIGATION_TIMEOUT_MS - elapsed),
      );
      if (Option.isNone(done)) {
        const where = loading()?.popup ? ' in a new tab or window' : '';
        return yield* new PageActionFailed({
          message: `The page it opened${where} did not finish loading within ${seconds(NAVIGATION_TIMEOUT_MS)}.`,
        });
      }
      return outcome();
    }),

    refused: Effect.sync(() => refused),
  };
};

/** The little of a DOM element `linkUrl` uses; this project is built without DOM types. */
interface PageElement {
  readonly closest: (selector: string) => { readonly href?: unknown } | null;
}

const pageOperations = (context: BrowserContext, page: Page): BrowserPage => {
  const { navigating, settle, refused } = watchContext(context, page);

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
      ).pipe(Effect.map((page) => pageOperations(context, page))),
    ),
  );
