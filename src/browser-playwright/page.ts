import { Clock, Deferred, Effect, Option, Schema, type Scope } from 'effect';
import type { PlatformError } from 'effect/PlatformError';
import {
  type BrowserContext,
  type BrowserContextOptions,
  devices,
  errors,
  type CDPSession,
  type ElementHandle,
  type Frame,
  type FrameLocator,
  type Locator,
  type Browser as PlaywrightBrowser,
  type Page,
  type Request,
  type Response,
} from 'playwright-core';
import {
  type ActionTrace,
  type BrowserPage,
  type BrowserSessionPage,
  clampBox,
  describeFrames,
  describeTarget,
  type Elsewhere,
  layoutToScreen,
  type Frames,
  type LoadProblem,
  PageActionFailed,
  type Refusal,
  refusedScheme,
  type ShotCapture,
  type TextWatch,
} from '../core/index.js';
import {
  AncestorNode,
  ATTR_VALUE_MAX,
  ATTRS_MAX,
  Box,
  CANDIDATES_MAX,
  Candidate,
  DEFAULT_LOAD_MS,
  DEFAULT_WAIT_MS,
  type Device,
  type ElementTarget,
  elementOf,
  FACT_FRAMES_MAX,
  FACT_TEXT_MAX,
  FRAME_CANDIDATES_MAX,
  FRAME_CANDIDATES_TOTAL,
  FACT_IMAGES_MAX,
  FACT_LINKS_MAX,
  FRAME_ANCESTORS_MAX,
  FRAMES_MAX,
  framesOf,
  type HttpErrorFact,
  ImageFact,
  LinkFact,
  HTTP_ERRORS_MAX,
  isWebUrl,
  NODES_MAX,
  type OnScreen,
  OnScreenProblem,
  type PageFacts,
  PageNode,
  type Point,
  type ShotFrame,
  type Target,
  Truncated,
  URL_MAX,
  type VisualViewport,
} from '../schema/index.js';
import {
  captureState,
  contentOf,
  findText,
  hasContent,
  type MediaFacts,
  mediaFacts,
  nearText,
  revealPage,
} from './capture.js';
import { frameElementInfo, frameSelector, scrollDocument } from './frames.js';
import { INPUT_BINDING, INPUT_EVENTS, INPUT_WORLD, inputObserverSource } from './input.js';
import { hiddenReason, measureOnScreen } from './onscreen.js';
import type { FrameSize, Recorder } from './recorder.js';

/** Waiting for an element to appear before acting on it, unless the step gives `timeoutMs`. */
export const ACTION_TIMEOUT_MS = DEFAULT_WAIT_MS;
/**
 * Loading a page: goto and reload wait up to its `load` event; any other page load gets this long
 * from its start to its response. A step's `timeoutMs` changes it (see `loadTimeoutOf`).
 */
export const NAVIGATION_TIMEOUT_MS = DEFAULT_LOAD_MS;
/** How long expectText and expectUrl wait for the page to get there, unless given `timeoutMs`. */
export const EXPECT_TIMEOUT_MS = DEFAULT_WAIT_MS;
export const SCREENSHOT_TIMEOUT_MS = 10_000;
/**
 * How long a click, hover or key press waits after it is dispatched, so that a navigation it
 * causes starts while it is still the current step, such as a form that the Enter key submits.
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
  device === 'mobile' ? devices[MOBILE_DEVICE]! : { viewport: { width: 1280, height: 800 } };

/** `device`'s viewport, in CSS pixels. */
export const deviceViewport = (
  device: Device,
): { readonly width: number; readonly height: number } => contextOptions(device).viewport;

/** The device pixels per CSS pixel `device` is shown at (3 on the phone). */
export const deviceScale = (device: Device): number => {
  const options = contextOptions(device);
  return 'deviceScaleFactor' in options ? options.deviceScaleFactor : 1;
};

/**
 * Chromium's flags for a browser whose sessions are on `device`: one above 1x renders at its
 * device pixels (`--force-device-scale-factor`), so the screencast, which sends frames at the
 * browser's own scale and ignores the emulated one, records the phone at full resolution. The
 * emulated scale stays what pages see (`devicePixelRatio`) and what screenshots are taken at.
 */
export const launchArgs = (device: Device): ReadonlyArray<string> => {
  const scale = deviceScale(device);
  return scale > 1 ? [`--force-device-scale-factor=${scale}`] : [];
};

/**
 * The size of a session's video: the viewport at the scale the browser renders at (`launchArgs`),
 * the size of the screencast's frames, so a video is never scaled. Each side is rounded down to
 * an even number, as video needs: an odd last row or column of the page (an iPhone 17's 2043rd
 * row at 3x) is left out (see `ffmpegArgs`).
 */
export const videoSize = (
  viewport: { readonly width: number; readonly height: number },
  scale: number,
) => {
  const even = (n: number) => Math.max(2, Math.floor((n * scale) / 2) * 2);
  return { width: even(viewport.width), height: even(viewport.height) };
};

/** How long fitting a session's window to its viewport (`fitWindow`) may take. */
export const FIT_WINDOW_TIMEOUT_MS = 2_000;

/**
 * Makes the contents of `page`'s browser window at least as big as `viewport` (CSS pixels, so
 * the window's DIP whatever scale it renders at), through CDP's `Browser.setContentsSize`, before
 * the screencast starts: its frames show what the window's contents show. Playwright sizes a
 * headless window to the viewport as a whole, so where the window keeps room for a toolbar
 * (Chrome's headless mode on macOS: 87 px of a 1280×800 window), the frames come that much
 * shorter than the viewport and the video, which needs them whole, gets none. Elsewhere the
 * contents already fit and nothing changes. The emulated viewport, and so the page, is as before.
 * A browser without the method (or without CDP) is left as it is: the recorder then says which
 * size of frames it got.
 *
 * Gives the window's size afterwards (CSS pixels, the toolbar's room included), or undefined when
 * it could not be read: a window may stay wider than the viewport (on macOS no narrower than 500,
 * wider than a phone's 402), and the screencast then sends the whole window's contents with the
 * viewport in their top left corner (`windowFrames`).
 */
export const fitWindow = (
  page: Page,
  viewport: { readonly width: number; readonly height: number },
): Effect.Effect<FrameSize | undefined> =>
  Effect.gen(function* () {
    const session = yield* Effect.acquireRelease(
      attempt(() => page.context().newCDPSession(page), firstLine),
      (session) =>
        attempt(() => session.detach(), firstLine).pipe(
          Effect.timeoutOption(FIT_WINDOW_TIMEOUT_MS),
          Effect.ignore,
        ),
    );
    const before = yield* attempt(() => session.send('Browser.getWindowForTarget'), firstLine);
    const resized = yield* attempt(
      () =>
        session.send('Browser.setContentsSize', {
          windowId: before.windowId,
          width: viewport.width,
          height: viewport.height,
        }),
      firstLine,
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    const { bounds } = resized
      ? yield* attempt(() => session.send('Browser.getWindowForTarget'), firstLine)
      : before;
    // A browser may leave the bounds, or their size, out.
    return bounds?.width !== undefined && bounds.height !== undefined
      ? { width: bounds.width, height: bounds.height }
      : undefined;
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(FIT_WINDOW_TIMEOUT_MS),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * The largest frame the screencast may send for a window of `window` CSS pixels (`fitWindow`) at
 * `scale`: the window's contents at the scale the browser renders at, the viewport in their top
 * left corner, which the video crops (`ffmpegArgs`). Undefined (frames the video's size only)
 * when the window's size is not known.
 */
export const windowFrames = (window: FrameSize | undefined, scale: number): FrameSize | undefined =>
  window === undefined
    ? undefined
    : { width: Math.ceil(window.width * scale), height: Math.ceil(window.height * scale) };

/** How long closing a session (and saving its video) may take. */
export const CLOSE_TIMEOUT_MS = 30_000;
/** How long measuring an element for a screenshot or reading page facts may take. */
export const MEASURE_TIMEOUT_MS = 1_000;
/**
 * Measuring how a step's element shows on the screen (see `measureOnScreen`): less than `minPx`
 * of it in either direction is not on screen, below `minOpacity` (as `capture.ts` sees it) it is
 * faded out, and an element painted over it at `coverAlpha` or more covers it. At most
 * `matchesMax` matches of a check are measured, each look `pollMs` after the last, for at most
 * `settleMs` (or the step's timeout, when shorter) while it does not show: long enough for a
 * menu or dialog to finish moving into place, short enough that a flag costs a run little. The
 * first match always gets one whole look; every call after it fits in the time left.
 */
export const ON_SCREEN = {
  minPx: 4,
  minOpacity: 0.1,
  coverAlpha: 0.9,
  observeMs: 500,
  describeMax: 100,
  matchesMax: 10,
  pollMs: 100,
  settleMs: 3_000,
} as const;
/** How long setting up the input observer (`watchInput`) or taking it down may take. */
export const INPUT_SETUP_TIMEOUT_MS = 2_000;
/** How long stopping a load judged unfinished may take (see `watchContext`'s `settle`). */
export const STOP_LOADING_TIMEOUT_MS = 2_000;

/** How long saving what a screenshot needs besides the image may take. */
export const CAPTURE_TIMEOUT_MS = 3_000;
/**
 * Scrolling through a page before a full-page screenshot (see `revealPage`): at most this many
 * viewports, this far apart, and this long in all, the last part of it for what the scrolling
 * revealed to settle once the page is back where it was.
 */
export const REVEAL = {
  steps: 20,
  stepMs: 120,
  settleMs: 400,
  budgetMs: 3_000,
} as const;

/** The page, or the document of a frame in it. */
type Scope = Page | Frame | FrameLocator;

/**
 * Images whose alternative text contains `alt`, ignoring case: by their `alt` attribute or ARIA
 * label, as `captureState` reads it, and by their accessible name as an image.
 */
const imagesIn = (scope: Scope, alt: string) => {
  const value = JSON.stringify(alt);
  return scope
    .locator(
      [
        `img[alt*=${value} i]`,
        `area[alt*=${value} i]`,
        `input[type=image][alt*=${value} i]`,
        `[role=img][aria-label*=${value} i]`,
        `svg[aria-label*=${value} i]`,
      ].join(', '),
    )
    .or(scope.getByRole('img', { name: alt }));
};

/** Every element `target` matches in `scope`, visible or not, in page order. */
const matchesIn = (scope: Scope, target: ElementTarget) =>
  target.alt !== undefined
    ? imagesIn(scope, target.alt)
    : target.role !== undefined
      ? scope.getByRole(
          target.role as Parameters<Page['getByRole']>[0],
          target.name !== undefined ? { name: target.name } : {},
        )
      : target.text !== undefined
        ? scope.getByText(target.text)
        : target.label !== undefined
          ? scope.getByLabel(target.label)
          : scope.locator(target.css ?? '');

/**
 * The document `frames` lead to, outermost first: each the first visible match of its target in
 * the one before. Playwright reaches same- and cross-origin frames alike, and waits for each.
 */
const scopeOf = (page: Page, frames: Frames): Scope =>
  frames.reduce<Scope>(
    (scope, frame) => matchesIn(scope, frame).visible().first().contentFrame(),
    page,
  );

/** Every element `target` matches, in its frame when it has one. */
const matches = (page: Page, target: Target) =>
  matchesIn(scopeOf(page, framesOf(target.frame)), elementOf(target));

const locate = (page: Page, target: Target) => matches(page, target).visible().first();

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
  /**
   * The page it loads in, when known. A new tab's first document is requested before Playwright
   * hands over its page (it does so once a document commits), so such a load has none.
   */
  readonly page: Page | undefined;
  readonly startedAt: number;
  /** How long it may take from its start, as its step gives (see `loadTimeoutOf`). */
  readonly timeoutMs: number;
  /** Unset while it is loading. */
  outcome: { readonly status: number } | { readonly error: string } | 'ignored' | undefined;
  /** The status its goto or reload expects it to answer with, if any (see `Navigation`). */
  expected?: number;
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
 *   for up to its step's load timeout from its start (`NAVIGATION_TIMEOUT_MS` unless the step gives
 *   `timeoutMs`); one still in flight then did not finish. Once judged, it is stopped (CDP
 *   `Page.stopLoading` in its page, best effort): while a navigation hangs, every read of the
 *   page (scripts, screenshots) waits on it too, so the case's evidence would time out one read
 *   after another. Stopped, the page shows the document it had before.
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
  /** How long loads of `step` may take. */
  let stepTimeoutMs = NAVIGATION_TIMEOUT_MS;
  /** How many loads have ended so far, so a wait cannot miss one that ends as it starts. */
  let endings = 0;
  let refused: Refusal | undefined;
  let waiters: Array<() => void> = [];
  /** Responses with an HTTP error status in this case, documents or not; a fact, not a verdict. */
  let httpErrors: Array<HttpErrorFact> = [];

  const firstOf = (request: Request) => {
    let first = request;
    for (let from = first.redirectedFrom(); from; from = from.redirectedFrom()) first = from;
    return first;
  };
  /** The page a document request loads in, if its frame is known yet. */
  const pageOf = (request: Request): Page | undefined => {
    try {
      return request.frame().page();
    } catch {
      return undefined;
    }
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
      page: kind === 'page' ? page : pageOf(first),
      startedAt: clock.currentTimeMillisUnsafe(),
      timeoutMs: stepTimeoutMs,
      outcome: undefined,
    });
  });
  context.on('response', (response: Response) => {
    const url = response.url();
    if (response.status() >= 400 && httpErrors.length < HTTP_ERRORS_MAX && isWebUrl(url))
      httpErrors.push({ url: url.slice(0, 300), status: response.status() });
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
      const end = load.startedAt + load.timeoutMs;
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
    if (outcome === undefined) return { ...base, _tag: 'Unfinished', timeoutMs: load.timeoutMs };
    if (outcome === 'ignored') return undefined;
    if ('error' in outcome) return { ...base, _tag: 'LoadFailed', error: outcome.error };
    if (load.expected !== undefined)
      return outcome.status === load.expected
        ? undefined
        : { ...base, _tag: 'UnexpectedStatus', status: outcome.status, expected: load.expected };
    return outcome.status >= 400
      ? { ...base, _tag: 'HttpError', status: outcome.status }
      : undefined;
  };

  /**
   * Stops the loads still in flight whose page is known, in that page. Best effort, each bounded:
   * without CDP (not Chromium), or when it fails, the load goes on as before. (A new tab stuck on
   * its first document has no page yet, and no read of the case waits on it.) Boundary: CDP
   * sessions are Playwright promises.
   */
  const stopLoading = (unfinished: ReadonlyArray<Load>) =>
    Effect.forEach(
      new Set(unfinished.flatMap((load) => (load.page?.isClosed() === false ? [load.page] : []))),
      (target) =>
        within(
          STOP_LOADING_TIMEOUT_MS,
          // All of it interruptible, so the bound holds; a session cut short goes with the
          // context.
          Effect.gen(function* () {
            const session = yield* attempt(() => context.newCDPSession(target), firstLine);
            yield* attempt(() => session.send('Page.stopLoading'), firstLine).pipe(Effect.ignore);
            yield* attempt(() => session.detach(), firstLine);
          }),
        ),
      { concurrency: 'unbounded', discard: true },
    );

  return {
    settle: (next: number, loadTimeoutMs: number) =>
      Effect.gen(function* () {
        for (let wait = nextDeadline(); wait !== undefined; wait = nextDeadline())
          yield* Effect.timeoutOption(anyEnds(endings), wait);
        // From the last check on, this runs without yielding: no load can start in between.
        const judged = [...loads.values()];
        loads = new Map();
        step = next;
        stepTimeoutMs = loadTimeoutMs;
        let first: LoadProblem | undefined;
        for (const load of judged) {
          const problem = problemOf(load);
          if (problem !== undefined && (first === undefined || problem.step < first.step))
            first = problem;
        }
        // Only after the verdict, so it changes nothing judged. A stopped load ends as aborted,
        // and it is no longer among the loads watched.
        yield* stopLoading(judged.filter((load) => load.outcome === undefined));
        return first;
      }),

    refused: Effect.sync(() => refused),

    /**
     * Makes the load that `response` (the page a goto or reload ended at) ends expect `status`.
     * The load ends with that response, if it has not yet: a 3xx without a place to go is the
     * page itself, which the response listener above never ends a load with. False when that
     * load is not one of those watched.
     */
    expect: (response: Response, status: number) => {
      const request = response.request();
      const load = loads.get(firstOf(request));
      if (load === undefined) return false;
      load.expected = status;
      ended(request, { status: response.status() });
      return true;
    },

    httpErrors: () => httpErrors,

    /**
     * Forgets everything of the last case: its loads (one still going is no longer judged), where
     * it went and its HTTP errors. Loads from now on are the new case's step 0. With `keepRefused`,
     * a way off the web it took is kept, for a case that goes on from its page.
     */
    reset: (keepRefused = false) => {
      loads = new Map();
      step = 0;
      stepTimeoutMs = NAVIGATION_TIMEOUT_MS;
      if (!keepRefused) refused = undefined;
      httpErrors = [];
    },
  };
};

/** The little of a DOM element `linkUrl` uses; this project is built without DOM types. */
interface PageElement {
  readonly closest: (selector: string) => { readonly href?: unknown } | null;
}

/** Width and height of a PNG, from its header. */
export const pngSize = (bytes: Uint8Array): { width: number; height: number } => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return bytes.byteLength >= 24
    ? { width: view.getUint32(16), height: view.getUint32(20) }
    : { width: 0, height: 0 };
};

const scaled = (box: Box, scale: number): Box => ({
  x: box.x * scale,
  y: box.y * scale,
  width: box.width * scale,
  height: box.height * scale,
});

/** Gives up on `effect` after `ms`, with undefined. Page scripts have no timeout of their own. */
const within = <A>(ms: number, effect: Effect.Effect<A, PageActionFailed>) =>
  effect.pipe(
    Effect.timeoutOption(ms),
    Effect.map((value) => (value._tag === 'Some' ? value.value : undefined)),
    Effect.orElseSucceed(() => undefined),
  );

/** The part of `box` inside every clip, or undefined when none of it is. */
const intersect = (box: Box, ...clips: ReadonlyArray<Box>): Box | undefined => {
  let [x, y] = [box.x, box.y];
  let [right, bottom] = [box.x + box.width, box.y + box.height];
  for (const clip of clips) {
    [x, y] = [Math.max(x, clip.x), Math.max(y, clip.y)];
    right = Math.min(right, clip.x + clip.width);
    bottom = Math.min(bottom, clip.y + clip.height);
  }
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
};

/** What `captureState` saves of each document for CSS selectors in highlights. */
const SELECTOR_STATE = {
  attrsMax: ATTRS_MAX,
  attrValueMax: ATTR_VALUE_MAX,
  nodesMax: NODES_MAX,
} as const;

/** A box around any page, for frames wherever they are (finite, so its edges add up). */
const EVERYWHERE: Box = { x: -1e9, y: -1e9, width: 2e9, height: 2e9 };

/** How long reading the frames of a screenshot may take, all together. */
export const FRAMES_TIMEOUT_MS = 4_000;

/** Below this opacity, with that of what is around it, an element is not seen (as in `captureState`). */
const SEEN_OPACITY = 0.1;

/**
 * A frame visible in the page: its `<iframe>` element described, the frame it is in (an index
 * into the list), and where its document shows, in CSS pixels of the main viewport: `content`
 * whole, `shown` the part inside the view, the frames around it and what clips it. `sx` and `sy`
 * are how much a CSS transform scales it. `cut` is the part not cut away by elements around it or
 * around the frames it is in that clip their overflow (undefined when none does), and `opacity`
 * how transparent it is with them: its elements are seen only through both.
 */
interface VisibleFrame {
  readonly frame: Frame;
  readonly parent: number | undefined;
  readonly element: Omit<
    ShotFrame,
    'box' | 'url' | 'parent' | 'truncated' | 'unread' | 'framesUnread'
  >;
  readonly content: Box;
  readonly shown: Box;
  readonly cut: Box | undefined;
  readonly opacity: number;
  readonly sx: number;
  readonly sy: number;
  /** Inside the scope it was listed for (see `FrameScope`); always without one. */
  readonly inScope: boolean;
}

/**
 * Where frames are looked for: inside an element of the document of frame `root`, which `holds`
 * tells of each of its frames (undefined when it cannot tell). Frames above `root` that lead to
 * it are measured but not counted; frames elsewhere are not looked at at all.
 */
interface FrameScope {
  readonly root: Frame;
  readonly holds: (child: Frame) => Effect.Effect<boolean | undefined>;
}

/*
 * Numbers as page functions give them. Playwright carries NaN and ±Infinity across, and
 * `Schema.Number` lets them through, so these are finite; sizes are not negative and a scale is
 * above 0. What does not fit fails to decode, as any other answer that does not fit.
 */
const PageNumber = Schema.Finite;
const PageSize = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PageScale = Schema.Finite.check(Schema.isGreaterThan(0));
/** A box a page function gives, in CSS pixels: the stored `Box`, held to finite numbers. */
export const PageBox = Schema.Struct({
  x: PageNumber,
  y: PageNumber,
  width: PageSize,
  height: PageSize,
});

/** A trusted input event the main frame's page got, as `observeInput` reports it. */
export const Dispatched = Schema.Struct({
  type: Schema.Literals(INPUT_EVENTS),
  /** When the browser dispatched it to the page, in ms since the epoch. */
  at: PageNumber,
  /** A mouse press's `screenX` and `screenY`: where it pressed on the screen (see `framePoint`). */
  x: Schema.optionalKey(PageNumber),
  y: Schema.optionalKey(PageNumber),
  /** Its `clientX` and `clientY`: the same point in the page's layout viewport. */
  clientX: Schema.optionalKey(PageNumber),
  clientY: Schema.optionalKey(PageNumber),
  /** The visual viewport's `scale` then: screen pixels per layout pixel. */
  scale: Schema.optionalKey(PageNumber),
  /** The window's `screenX` and `screenY` then: where the widget is on the screen. */
  windowX: Schema.optionalKey(PageNumber),
  windowY: Schema.optionalKey(PageNumber),
});
export type Dispatched = typeof Dispatched.Type;
const dispatchedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Dispatched));

/** How far, in CSS pixels, a press may be outside where `framePoint` can place it. */
const FRAME_SLACK_PX = 1;

/** How the page under test is drawn, for placing a press in the video (see `framePoint`). */
export interface Drawn {
  /** Whether the session emulates a phone, whose visual viewport can be scaled and moved. */
  readonly mobile: boolean;
  /**
   * Whether the browser draws the page on a widget at the screen's origin with nothing above it:
   * Chromium's headless shell, which has no windows (see `widgetAtOrigin`).
   */
  readonly atOrigin: boolean;
}

/**
 * Where a mouse press shows in the video, in CSS pixels of `viewport` (the size Playwright set,
 * which the video shows whole); undefined unless that is certain.
 *
 * On a desktop, where nothing but pinch zoom scales the page, the visual viewport is the layout
 * one whenever its `scale` is 1: they are the same size, so it cannot be moved inside it. Then
 * the press is at its `clientX` and `clientY`, the point in the layout viewport, when that is
 * inside the frame. Zoomed (by CDP's `Emulation.setPageScaleFactor`, say), it is not certain.
 *
 * On a phone, not `clientX` and `clientY`: those are in the page's layout viewport, while the
 * video shows the visual viewport, scaled to fill the frame and moved by pinch zoom. A page
 * without a viewport meta tag is laid out 980 wide and shown at 0.41, so a press at `clientX` 250
 * is 25% across the video, not 62%. Measuring the visual viewport (`visualViewport.offsetLeft`,
 * CDP's `Page.getLayoutMetrics`) brings the page's style and layout up to date, which a page can
 * notice (see `observeInput`), so it is not measured. The event's `screenX` and `screenY` are the
 * point on the screen, in CSS pixels: the browser fixed them when it made the event from
 * Playwright's input. They are the point on the frame when the browser draws the page on a widget
 * at the screen's origin with nothing above it (`atOrigin`; the window's own `screenX` and
 * `screenY` are 0 then), and the press is inside the frame.
 *
 * Checked against the layout point: the visual viewport is never left of or above the layout one,
 * so `clientX - x / scale`, its offset, is at least 0, and so is `clientY - y / scale`. A screen
 * point that is not on the widget (a window with the browser's toolbar above the page) fails that
 * when the page is not moved. Device pixels play no part: `screenX` is in CSS pixels at any device
 * scale.
 *
 * Never on a phone in a browser with windows of its own: headed, or Chrome's and Edge's headless
 * mode, which lays its windows out as headed. A window has the browser's toolbars above the page,
 * so `screenY` is that much below the frame's point, and a page whose visual viewport is moved
 * down passes the check all the same (tested: zoomed in twice and moved to 30,100, a press shows
 * 87 px above where `screenY` has it). In Chrome's headless mode the window is also moved (tested
 * on Linux: to 10,10), while a phone's emulation still says 0,0. Nothing on the event tells these apart, so a phone in
 * such a browser records no point.
 */
export const framePoint = (
  dispatched: Dispatched,
  viewport: { readonly width: number; readonly height: number },
  drawn: Drawn,
): Point | undefined => {
  const { x, y, clientX, clientY, scale, windowX, windowY } = dispatched;
  if (clientX === undefined || clientY === undefined || scale === undefined || scale <= 0)
    return undefined;
  const inside = (n: number, size: number) => n >= -FRAME_SLACK_PX && n <= size + FRAME_SLACK_PX;
  const onFrame = (px: number, py: number): Point | undefined =>
    inside(px, viewport.width) && inside(py, viewport.height) ? { x: px, y: py } : undefined;
  if (!drawn.mobile) return scale === 1 ? onFrame(clientX, clientY) : undefined;
  if (
    !drawn.atOrigin ||
    x === undefined ||
    y === undefined ||
    windowX !== 0 ||
    windowY !== 0 ||
    clientX - x / scale < -FRAME_SLACK_PX ||
    clientY - y / scale < -FRAME_SLACK_PX
  )
    return undefined;
  return onFrame(x, y);
};

const BrowserVersion = Schema.Struct({ product: Schema.String });

/**
 * Whether `browser` draws its pages on a widget at the screen's origin with nothing above it:
 * Chromium's headless shell, which Playwright runs headless when no channel is given, and which
 * names itself `HeadlessChrome` in CDP's `Browser.getVersion`. Any other browser has windows:
 * Chrome and Chromium, headed or in their headless mode, name themselves `Chrome`. False when it
 * cannot be told.
 */
export const widgetAtOrigin = (browser: PlaywrightBrowser): Effect.Effect<boolean> =>
  within(
    INPUT_SETUP_TIMEOUT_MS,
    // Boundary: Playwright's CDP session is promises.
    attempt(async () => {
      const cdp = await browser.newBrowserCDPSession();
      try {
        return await cdp.send('Browser.getVersion');
      } finally {
        await cdp.detach().catch(() => undefined);
      }
    }, firstLine),
  ).pipe(
    Effect.map((version) =>
      Option.match(Schema.decodeUnknownOption(BrowserVersion)(version), {
        onNone: () => false,
        onSome: ({ product }) => product.startsWith('HeadlessChrome/'),
      }),
    ),
  );

/**
 * The visual viewport a screenshot's boxes can be placed with (see `VisualViewport`): the one
 * `captureState` measured with the page's own boxes (`seen`), when the page still showed at its
 * scale once every box was measured (`scaleNow`), so the page was not zoomed meanwhile. A
 * full-page screenshot shows the layout itself, where boxes measured from the visual viewport's
 * top left (`boundingBox`'s) are where they are only when it is at the layout's: so only when it
 * shows all of the layout's width and height at once, at a scale of at most 1. Else undefined:
 * where the boxes show cannot be told for sure.
 */
export const visualOf = (
  seen: VisualViewport | undefined,
  scaleNow: number | undefined,
  fullPage: boolean,
): VisualViewport | undefined => {
  if (seen === undefined || scaleNow === undefined || scaleNow !== seen.scale) return undefined;
  if (fullPage && (seen.scale > 1 || seen.x !== 0 || seen.y !== 0)) return undefined;
  return seen;
};

/**
 * How much earlier than the action's start an event may be dispatched and still be the action's:
 * the page's clock and this process's are the same system clock, read in whole milliseconds.
 */
const STAMP_SLACK_MS = 1;

/** The trusted input the page under test got, while an action ran (see `watchInput`). */
export interface InputWatch {
  /**
   * Runs `act` untouched, and gives with its result `dispatched`: what reads the first event of
   * `types` that reached the page while it ran (dispatched no earlier than when it began and no
   * later than when it returned); undefined when none was heard. Read it as late as the step
   * allows, after its pause: the browser reports an event on another channel than the one `act`
   * returns on, so it may come in only after `act` has returned.
   */
  readonly during: <A, E>(
    types: ReadonlySet<Dispatched['type']>,
    act: Effect.Effect<A, E>,
  ) => Effect.Effect<
    { readonly value: A; readonly dispatched: Effect.Effect<Dispatched | undefined> },
    E
  >;
}

/** An `InputWatch` that sees nothing: every action is recorded without a time or a point. */
const unobserved: InputWatch = {
  during: (_types, act) =>
    Effect.map(act, (value) => ({ value, dispatched: Effect.succeed(undefined) })),
};

/**
 * Watches the trusted input events the browser dispatches to `page`'s main frame, from where no
 * page script can see it: `observeInput`, set up by CDP in an isolated world of every document
 * the page loads (and the one it has now), reporting through a binding only that world has. So
 * where and when an action happened is the event the browser actually dispatched for it, not a
 * guess from measuring the page around it. An action takes the first event of its types that
 * came while it ran: only a mouse press or a key going down, which nothing but Playwright's real
 * input makes trusted (see `INPUT_EVENTS`), so whatever the page's own timers do meanwhile cannot
 * be taken for it. Child frames, a document a page rewrites with
 * `document.open` (which removes every listener of its window) and browsers without CDP report
 * nothing, and so do actions there.
 *
 * An event comes in after the action that sent it may have returned: Playwright's input returns
 * when the browser acknowledges it on Playwright's own CDP session, while the binding call comes
 * from the page's renderer on this one, and the two are not ordered (under load the call came in
 * after a click had returned). So an action's watcher stays open, taking only events dispatched
 * while the action ran, until a call this session sends to the renderer afterwards is answered:
 * the renderer answers on the same channel it reports binding calls on, after every report it
 * sent before. That waits on nothing: the step reads its event after its pause, and an event
 * still not in then is not recorded.
 *
 * Setting up never fails the session: without it, every action reports nothing. The CDP session
 * is let go of when the scope closes, before the session's context is.
 */
const watchInput = (page: Page): Effect.Effect<InputWatch, never, Scope.Scope> =>
  Effect.gen(function* () {
    interface Watcher {
      readonly types: ReadonlySet<string>;
      readonly since: number;
      /** When the action returned; until then, any time after `since`. */
      until: number;
      first: Dispatched | undefined;
    }
    const watchers = new Set<Watcher>();
    // Boundary: CDP reports binding calls through an event callback. It only reads and records.
    const heard = (event: { readonly name: string; readonly payload: string }) => {
      if (event.name !== INPUT_BINDING || watchers.size === 0) return;
      const dispatched = Option.getOrUndefined(dispatchedOf(event.payload));
      if (dispatched === undefined) return;
      for (const watcher of watchers)
        if (
          watcher.first === undefined &&
          watcher.types.has(dispatched.type) &&
          dispatched.at >= watcher.since - STAMP_SLACK_MS &&
          dispatched.at <= watcher.until + STAMP_SLACK_MS
        )
          watcher.first = dispatched;
    };
    const scope = yield* Effect.scope;
    /** The session set up, once it is. */
    let watching: CDPSession | undefined;
    yield* Effect.gen(function* () {
      const session = yield* Effect.acquireRelease(
        attempt(() => page.context().newCDPSession(page), firstLine),
        (session) =>
          within(
            INPUT_SETUP_TIMEOUT_MS,
            Effect.sync(() => session.off('Runtime.bindingCalled', heard)).pipe(
              Effect.andThen(attempt(() => session.detach(), firstLine)),
            ),
          ),
      );
      session.on('Runtime.bindingCalled', heard);
      // The binding first, so the world has it from the start. Its calls are reported only
      // with `Runtime.enable`, and this session's scripts run in new documents only with
      // `Page.enable`; Playwright's own session has both on already.
      yield* attempt(() => session.send('Runtime.enable'), firstLine);
      yield* attempt(
        () =>
          session.send('Runtime.addBinding', {
            name: INPUT_BINDING,
            executionContextName: INPUT_WORLD,
          }),
        firstLine,
      );
      yield* attempt(() => session.send('Page.enable'), firstLine);
      yield* attempt(
        () =>
          session.send('Page.addScriptToEvaluateOnNewDocument', {
            source: inputObserverSource,
            worldName: INPUT_WORLD,
            runImmediately: true,
          }),
        firstLine,
      );
      watching = session;
    }).pipe(Effect.timeoutOption(INPUT_SETUP_TIMEOUT_MS), Effect.ignore);
    return {
      during: (types, act) =>
        Effect.gen(function* () {
          const watcher: Watcher = {
            types,
            since: yield* Clock.currentTimeMillis,
            until: Infinity,
            first: undefined,
          };
          const session = watching;
          // Answered once every binding call the renderer sent before it has come in.
          const caughtUp =
            session === undefined
              ? Effect.void
              : within(
                  INPUT_SETUP_TIMEOUT_MS,
                  attempt(() => session.send('Runtime.getIsolateId'), firstLine),
                );
          const value = yield* Effect.acquireUseRelease(
            Effect.sync(() => watchers.add(watcher)),
            () => act,
            () =>
              Effect.gen(function* () {
                watcher.until = yield* Clock.currentTimeMillis;
                yield* caughtUp.pipe(
                  Effect.ensuring(Effect.sync(() => watchers.delete(watcher))),
                  Effect.forkIn(scope),
                );
              }),
          );
          return { value, dispatched: Effect.sync(() => watcher.first) };
        }),
    } satisfies InputWatch;
  });
/** A candidate as `captureState` gives it: its boxes are `PageBox`es. */
const PageCandidate = Schema.Struct({
  ...Candidate.fields,
  box: PageBox,
  content: Schema.optionalKey(PageBox),
});
/** An image fact as `mediaFacts` gives it: its size is finite. */
const PageImageFact = Schema.Struct({ ...ImageFact.fields, width: PageSize, height: PageSize });

/** What `frameElementInfo` gives, decoded as it comes back from the page (see `FrameElementInfo`). */
export const FrameInfo = Schema.Struct({
  ...AncestorNode.fields,
  role: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  ancestors: Schema.Array(AncestorNode),
  moreAncestors: Schema.optionalKey(Schema.Boolean),
  visible: Schema.Boolean,
  opacity: PageSize,
  clip: Schema.optionalKey(PageBox),
  left: PageNumber,
  top: PageNumber,
  width: PageSize,
  height: PageSize,
  offsetWidth: PageSize,
  offsetHeight: PageSize,
});

/**
 * The frames visible in the page, outer ones before those inside them, at most `max`, each
 * shown at least partly inside `view` (CSS pixels of the main viewport) and the frames around
 * it; with how many there were in all. A frame whose element cannot be read, or whose description
 * does not decode, is left out, and counted in `unread`.
 *
 * Boxes are as Playwright's `boundingBox` gives them: from the top left of the visual viewport, in
 * CSS pixels of the page's layout. `origin` is where the visual viewport is in the layout viewport
 * (see `VisualViewport`), which what clips a frame in the page itself is measured from; on a
 * desktop, and on a phone that shows the whole layout, it is at the layout's top left.
 */
const visibleFrames = (
  page: Page,
  view: Box,
  max: number,
  scope?: FrameScope,
  origin: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
) =>
  Effect.gen(function* () {
    const listed: Array<VisibleFrame> = [];
    let found = 0;
    let kept = 0;
    /** The frames above `scope.root`, which lead to it: measured, but not counted or kept. */
    const above = new Set<Frame>();
    for (let up = scope?.root.parentFrame() ?? null; up; up = up.parentFrame()) above.add(up);
    /**
     * Frames whose element could not be read, so whether they show anything is unknown, with the
     * listed frame they are in (undefined for the page itself).
     */
    const unread: Array<{ readonly frame: Frame; readonly parent: number | undefined }> = [];
    /**
     * `path`: `frame` is above the scope, so only the frame that leads to it is looked at; `root`:
     * it holds the scope, so only frames inside the scope's element are; `in`: it is inside.
     */
    const visit = (
      frame: Frame,
      parent: number | undefined,
      clip: Box,
      mode: 'path' | 'root' | 'in',
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (const child of frame.childFrames()) {
          if (mode === 'path' && child !== scope?.root && !above.has(child)) continue;
          if (mode === 'root' && scope !== undefined) {
            const inside = yield* scope.holds(child);
            if (inside === undefined) unread.push({ frame: child, parent });
            if (inside !== true) continue;
          }
          const counts = mode !== 'path';
          const next =
            mode === 'path' ? (child === scope?.root ? 'root' : 'path') : ('in' as const);
          const read = yield* within(
            MEASURE_TIMEOUT_MS,
            attempt(async () => {
              const handle = await child.frameElement();
              try {
                // Decoded here, between the two calls on the handle; one that does not fit throws.
                const info = Schema.decodeUnknownSync(FrameInfo)(
                  await handle.evaluate(frameElementInfo, {
                    attrsMax: ATTRS_MAX,
                    attrValueMax: ATTR_VALUE_MAX,
                    ancestorsMax: FRAME_ANCESTORS_MAX,
                  }),
                );
                return { info, box: info.visible ? await handle.boundingBox() : null };
              } finally {
                await handle.dispose();
              }
            }, firstLine),
          );
          if (read === undefined) {
            unread.push({ frame: child, parent });
            continue;
          }
          if (read.box === null) continue;
          const { info, box } = read;
          const sx = info.offsetWidth > 0 ? box.width / info.offsetWidth : 1;
          const sy = info.offsetHeight > 0 ? box.height / info.offsetHeight : 1;
          const content = {
            x: box.x + info.left * sx,
            y: box.y + info.top * sy,
            width: info.width * sx,
            height: info.height * sy,
          };
          // What clips the `<iframe>` is in its own document's viewport: the one of the frame it
          // is in, which shows at that frame's `content`, scaled as it is.
          const outer = parent === undefined ? undefined : listed[parent];
          const own =
            info.clip === undefined
              ? undefined
              : outer === undefined
                ? { ...info.clip, x: info.clip.x - origin.x, y: info.clip.y - origin.y }
                : {
                    x: outer.content.x + info.clip.x * outer.sx,
                    y: outer.content.y + info.clip.y * outer.sy,
                    width: info.clip.width * outer.sx,
                    height: info.clip.height * outer.sy,
                  };
          const cut =
            own === undefined
              ? outer?.cut
              : outer?.cut === undefined
                ? own
                : (intersect(own, outer.cut) ?? { ...own, width: 0, height: 0 });
          const shown = intersect(content, clip, ...(cut === undefined ? [] : [cut]));
          if (shown === undefined) continue;
          if (counts) {
            found++;
            if (kept >= max) continue;
            kept++;
          }
          const element = {
            tag: info.tag,
            ...(info.role !== undefined ? { role: info.role } : {}),
            ...(info.name !== undefined ? { name: info.name } : {}),
            ...(info.id !== undefined ? { id: info.id } : {}),
            ...(info.classes !== undefined ? { classes: info.classes } : {}),
            ...(info.testId !== undefined ? { testId: info.testId } : {}),
            ...(info.attrs !== undefined ? { attrs: info.attrs } : {}),
            ...(info.cutAttrs !== undefined ? { cutAttrs: info.cutAttrs } : {}),
            ...(info.omittedAttrs !== undefined ? { omittedAttrs: info.omittedAttrs } : {}),
            ...(info.moreAttrs === true ? { moreAttrs: true } : {}),
            ...(info.moreClasses === true ? { moreClasses: true } : {}),
            ...(info.foreign === true ? { foreign: true } : {}),
            ...(info.ancestors.length > 0 ? { ancestors: info.ancestors } : {}),
            ...(info.moreAncestors === true ? { moreAncestors: true } : {}),
          };
          const opacity = (outer?.opacity ?? 1) * info.opacity;
          listed.push({
            frame: child,
            parent,
            element,
            content,
            shown,
            cut,
            opacity,
            sx,
            sy,
            inScope: counts,
          });
          yield* visit(child, listed.length - 1, shown, next);
        }
      });
    const main = page.mainFrame();
    yield* visit(
      main,
      undefined,
      view,
      scope === undefined ? 'in' : scope.root === main ? 'root' : 'path',
    );
    return { listed, found: found, kept, unread };
  });

/** The frames that lead to a listed one, outermost first, each as a person names it. */
const framePath = (listed: ReadonlyArray<VisibleFrame>, index: number) =>
  Effect.gen(function* () {
    const path: Array<{ css: string }> = [];
    for (let at: number | undefined = index; at !== undefined; at = listed[at]!.parent) {
      const frame = listed[at]!.frame;
      const css = yield* attempt(async () => {
        const handle = await frame.frameElement();
        try {
          return Schema.decodeUnknownSync(Schema.String)(await handle.evaluate(frameSelector));
        } finally {
          await handle.dispose();
        }
      }, firstLine);
      path.unshift({ css });
    }
    return path;
  });

/** How often `watchText` looks again, while it waits and while it watches. */
export const WATCH_POLL_MS = 200;
/**
 * The most frames `watchText` reads where it looks; where more show, it cannot be told free of a
 * text. It lists at most `FRAMES_LISTED_MAX` frames of the page to tell which those are.
 */
export const ABSENCE_FRAMES_MAX = 20;
export const FRAMES_LISTED_MAX = 200;
/**
 * A frame that shows less than this many CSS pixels both across and down, where it shows (a 1×1
 * tracking pixel), is read like any other, but when it cannot be read or stays empty, that
 * blocks nothing: it cannot show text a person can read.
 */
export const READABLE_FRAME_PX = 16;
/** How long reading the closed shadow roots of one look may take, all together. */
export const CLOSED_ROOTS_TIMEOUT_MS = 3_000;
/**
 * The longest one look's read of closed shadow roots may take once `watchText` reads them on every
 * look: past it, they cannot be watched as closely as the rest, so the check is blocked.
 */
export const CLOSED_POLL_BUDGET_MS = 1_000;

/** Decodes what a page function or CDP gave with `schema`; what does not decode fails. */
const decodedAs =
  <A, I>(schema: Schema.Codec<A, I, never, never>) =>
  <E>(effect: Effect.Effect<unknown, E>) =>
    effect.pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(
            (error) =>
              new PageActionFailed({
                message: `The page gave an answer that does not fit: ${error.message}`,
              }),
          ),
        ),
      ),
    );

/** How long `watchText` remembers whether an empty document's closed shadow roots show anything. */
export const CLOSED_SHOWS_MS = 1_000;

/** A document an absence check reads: its root, the frames that lead to it, how transparent. */
interface ClosedScope {
  /** Runs a page function on its root element. */
  readonly onRoot: (fn: (el: unknown, arg: unknown) => void, arg: unknown) => Promise<void>;
  readonly path: Frames;
  readonly opacity: number;
  /** The frame it is the document of; undefined for where the check itself looks. */
  readonly frame?: Frame;
}

/** A node as CDP's `DOM.getDocument` gives it, as far as finding shadow roots needs. */
interface CdpNode {
  readonly backendNodeId: number;
  readonly shadowRootType?: string;
  readonly children?: ReadonlyArray<CdpNode>;
  readonly shadowRoots?: ReadonlyArray<CdpNode>;
  readonly contentDocument?: CdpNode;
}
const CdpNode: Schema.Codec<CdpNode> = Schema.Struct({
  backendNodeId: Schema.Number,
  shadowRootType: Schema.optionalKey(Schema.String),
  children: Schema.optionalKey(Schema.Array(Schema.suspend((): Schema.Codec<CdpNode> => CdpNode))),
  shadowRoots: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<CdpNode> => CdpNode)),
  ),
  contentDocument: Schema.optionalKey(Schema.suspend((): Schema.Codec<CdpNode> => CdpNode)),
});

/** CDP's answers, decoded: they are outside input like any other. */
export const CdpDocument = Schema.Struct({ root: CdpNode });
const CdpResolved = Schema.Struct({ object: Schema.Struct({ objectId: Schema.String }) });

/** What `findText` gives, decoded as it comes back from the page. */
const FoundFields = {
  as: Schema.Literals(['text', 'alt', 'label']),
  value: Schema.String,
  near: Schema.optionalKey(Schema.String),
};
const TextSearchResult = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('found'), ...FoundFields }),
  Schema.Struct({ _tag: Schema.Literal('absent') }),
  Schema.Struct({ _tag: Schema.Literal('incomplete'), reason: Schema.String }),
]);

/** What `closedSearchSource` gives for one closed root, with the document it is in. */
const ClosedResult = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('outside') }),
  Schema.Struct({ _tag: Schema.Literal('content'), shows: Schema.Boolean }),
  Schema.Struct({ _tag: Schema.Literal('found'), ...FoundFields, index: Schema.Int }),
  Schema.Struct({ _tag: Schema.Literal('absent'), index: Schema.Int }),
  Schema.Struct({ _tag: Schema.Literal('incomplete'), reason: Schema.String, index: Schema.Int }),
]);
type ClosedResult = typeof ClosedResult.Type;
export const CdpCalled = Schema.Struct({
  result: Schema.Struct({ value: ClosedResult }),
  exceptionDetails: Schema.optionalKey(Schema.Unknown),
});

/** The isolated world `visualScaleNow` and `visualOriginNow` read the visual viewport in. */
const MEASURE_WORLD = 'screw-bugs-measure';
const FrameTreeRead = Schema.Struct({
  frameTree: Schema.Struct({ frame: Schema.Struct({ id: Schema.String }) }),
});
const IsolatedWorldMade = Schema.Struct({ executionContextId: Schema.Int });

/**
 * What `captureState` gives, decoded as it comes back from the page: its candidates and nodes are
 * those of a screenshot's page state, in CSS pixels and without a frame.
 */
export const CapturedState = Schema.Struct({
  scale: PageScale,
  scrollX: PageNumber,
  scrollY: PageNumber,
  candidates: Schema.Array(PageCandidate),
  nodes: Schema.Array(PageNode),
  truncated: Schema.optionalKey(Truncated),
  /** Decoded on its own (`seenOf`): one that does not fit leaves the rest as it is. */
  visual: Schema.optionalKey(Schema.Unknown),
});
/** The visual viewport `captureState` gives, held to finite numbers and a positive scale. */
const seenOf = Schema.decodeUnknownOption(
  Schema.Struct({ scale: PageScale, x: PageNumber, y: PageNumber }),
);
/** What `contentOf` gives. */
export const ContentBox = Schema.UndefinedOr(PageBox);
/** What `nearText` gives. */
export const NearText = Schema.UndefinedOr(Schema.String);

/** What `mediaFacts` gives, decoded as it comes back from the page. */
const MediaFactsResult = Schema.Struct({
  images: Schema.Array(PageImageFact),
  links: Schema.Array(LinkFact),
});

/** The CDP object group closed roots are resolved in, let go of after each read. */
const CDP_GROUP = 'screw-bugs';

/**
 * The CDP sessions of one absence check, one per process a document it reads is in: a frame in a
 * process of its own has one; any other is part of its parent's (Playwright says so), up to the
 * page's. Detached when the check ends.
 */
interface ClosedSessions {
  readonly of: (frame: Frame, main: CDPSession) => Effect.Effect<CDPSession, PageActionFailed>;
  readonly detach: Effect.Effect<void>;
}

const closedSessionsOf = (page: Page): ClosedSessions => {
  const known = new Map<Frame, CDPSession | 'parent'>();
  const of = (frame: Frame, main: CDPSession): Effect.Effect<CDPSession, PageActionFailed> =>
    Effect.gen(function* () {
      const parent = frame.parentFrame();
      if (frame === page.mainFrame() || parent === null) return main;
      let session = known.get(frame);
      if (session === undefined) {
        session = yield* attempt(() => page.context().newCDPSession(frame), firstLine).pipe(
          Effect.map((made): CDPSession | 'parent' => made),
          Effect.catchIf(
            (error) => /part of the parent frame's session/.test(error.message),
            () => Effect.succeed('parent' as const),
          ),
        );
        known.set(frame, session);
      }
      return session === 'parent' ? yield* of(parent, main) : session;
    });
  return {
    of,
    detach: Effect.suspend(() =>
      Effect.forEach([...known.values()], (session) =>
        session === 'parent'
          ? Effect.void
          : attempt(() => session.detach(), firstLine).pipe(Effect.ignore),
      ),
    ).pipe(Effect.asVoid),
  };
};

/** How many closed-root reads this process made: part of the token that marks their documents. */
let closedChecks = 0;

/**
 * Runs on a closed shadow root, through CDP (`this` is the root): when it is inside the document
 * root marked with the same token (across slots and hosts), reads it with `findText`, or without
 * a search, tells with `hasContent` whether it shows anything. The same
 * walker as for open roots, sent as its source, as Playwright sends page functions.
 */
const closedSearchSource = `function (arg) {
  const mark = globalThis[Symbol.for('screw-bugs/absence')];
  if (!mark || mark.token !== arg.token) return { _tag: 'outside' };
  let inside = false;
  for (let n = this; n; n = n.assignedSlot ?? n.parentNode ?? n.host)
    if (n === mark.root) { inside = true; break; }
  if (!inside) return { _tag: 'outside' };
  if (arg.search === undefined)
    return { _tag: 'content', shows: (${hasContent.toString()})(this, { opacity: mark.opacity }) };
  const result = (${findText.toString()})(this, { ...arg.search, opacity: mark.opacity });
  return { ...result, index: mark.index };
}`;

/** How much of one document `findText` reads before it says it could not read it whole. */
export const ABSENCE_BUDGET = { nodesMax: 200_000, labelsMax: 20_000 } as const;

/** One look of `watchText`: see `TextWatch`; `waiting` while there is nothing yet to look at. */
type Survey =
  | Extract<TextWatch, { readonly _tag: 'shown' }>
  /** `quiet`: a frame where it looks may still be filled, so it is watched for the whole wait. */
  | { readonly _tag: 'absent'; readonly quiet: boolean }
  | { readonly _tag: 'incomplete'; readonly reason: string }
  | { readonly _tag: 'waiting'; readonly reason?: string };

/**
 * How long looking for what a step did not find elsewhere may take, all together (see
 * `findElsewhere`), and how long finding the frame the step named may take within it.
 */
export const ELSEWHERE_TIMEOUT_MS = 1_000;
const NAMED_FRAME_MS = 250;

/** Images and links as `PageFacts` holds them: only lists that have something in them. */
const mediaFields = (media: MediaFacts | undefined) => ({
  ...(media !== undefined && media.images.length > 0 ? { images: [...media.images] } : {}),
  ...(media !== undefined && media.links.length > 0
    ? { links: media.links.slice(0, FACT_LINKS_MAX) }
    : {}),
});

/** What `measureOnScreen` answers. */
const MeasuredOnScreen = Schema.Struct({
  shown: Schema.Number,
  problem: Schema.optionalKey(OnScreenProblem),
  by: Schema.optionalKey(Schema.String),
  scrolls: Schema.optionalKey(Schema.Boolean),
  reachable: Schema.optionalKey(Schema.Boolean),
});
type MeasuredOnScreen = typeof MeasuredOnScreen.Type;

/** The little of a file input `upload` reads; this project is built without DOM types. */
interface FileInputElement {
  readonly multiple: boolean;
}

const FILE_INPUT = 'input[type=file]';

const pageOperations = (
  page: Page,
  watch: ReturnType<typeof watchContext>,
  input: InputWatch,
  /** How the page is drawn, for placing a press in the video (see `framePoint`). */
  drawn: Drawn,
  /**
   * What keeps frames off the video (`Recorder.hold`): `capture`, what a screenshot does to the
   * page's rendering; `reveal`, the scrolling before a full-page one.
   */
  holds: { readonly capture: Recorder['hold']; readonly reveal: Recorder['hold'] },
  /** The session's scope, which work that outlasts a step (a reveal's hold) runs in. */
  scope: Scope.Scope,
): BrowserPage => {
  const { settle, refused } = watch;

  /** Finds the first visible match, or fails with a plain "not found". */
  const element = (target: Target, timeout: number) =>
    Effect.gen(function* () {
      const locator = locate(page, target);
      yield* attempt(() => locator.waitFor({ state: 'visible', timeout }), firstLine).pipe(
        Effect.catchIf(
          (error) => isTimeout(error.cause),
          (error) =>
            hiddenWhy(target).pipe(
              Effect.flatMap((hidden) =>
                Effect.fail(
                  hidden === undefined
                    ? new PageActionFailed({
                        message: `No visible element matched ${describeTarget(target)} within ${seconds(timeout)}.`,
                        cause: error.cause,
                        notFound: true,
                      })
                    : // It is there, so it is not somewhere else: no `notFound`.
                      new PageActionFailed({
                        message: `No element matching ${describeTarget(target)} became visible within ${seconds(timeout)}; ${hidden.count === 1 ? 'one is' : `${hidden.count} are`} in the page, but ${hidden.why}.`,
                        cause: error.cause,
                      }),
                ),
              ),
            ),
        ),
      );
      return locator;
    });

  /**
   * See `BrowserPage.hiddenWhy`: read from the first element `target` matches. A role matches
   * hidden elements too here: Playwright leaves them out of roles by default.
   */
  const hiddenWhy = (target: Target) =>
    Effect.gen(function* () {
      const sought = elementOf(target);
      const all =
        sought.role !== undefined && sought.alt === undefined
          ? scopeOf(page, framesOf(target.frame)).getByRole(
              sought.role as Parameters<Page['getByRole']>[0],
              {
                ...(sought.name !== undefined ? { name: sought.name } : {}),
                includeHidden: true,
              },
            )
          : matches(page, target);
      const count =
        (yield* within(
          MEASURE_TIMEOUT_MS,
          attempt(() => all.count(), firstLine),
        )) ?? 0;
      if (count === 0) return undefined;
      const why = yield* within(
        MEASURE_TIMEOUT_MS,
        attempt(
          () =>
            all
              .first()
              .evaluate(hiddenReason, ON_SCREEN.describeMax, { timeout: MEASURE_TIMEOUT_MS }),
          firstLine,
        ).pipe(decodedAs(Schema.UndefinedOr(Schema.String))),
      );
      return why === undefined ? undefined : { count, why };
    });

  /**
   * One look at how `locator`'s element shows (see `measureOnScreen`), within `ms`; undefined if
   * unread.
   */
  const measureOne = (locator: Locator, ms: number) =>
    within(
      ms,
      attempt(() => locator.evaluate(measureOnScreen, ON_SCREEN, { timeout: ms }), firstLine).pipe(
        decodedAs(MeasuredOnScreen),
      ),
    );

  /** What is recorded of a measurement: no problem for what a step may scroll to by itself. */
  const recorded = (seen: MeasuredOnScreen): OnScreen => ({
    shown: Math.round(seen.shown * 100) / 100,
    ...(seen.problem !== undefined ? { problem: seen.problem } : {}),
    ...(seen.by !== undefined ? { by: seen.by } : {}),
    ...(seen.scrolls === true ? { scrolls: true } : {}),
  });

  /** See `BrowserPage.onScreen`. */
  const onScreen = (
    target: Target,
    use: 'check' | 'act',
    wait?: { readonly timeoutMs?: number | undefined },
  ) =>
    Effect.gen(function* () {
      const deadline =
        (yield* Clock.currentTimeMillis) +
        Math.min(wait?.timeoutMs ?? DEFAULT_WAIT_MS, ON_SCREEN.settleMs);
      // The first match gets one whole look (counting, measuring, scrolling to it, measuring
      // again), however short the wait; every call after it fits in what is left before the
      // deadline, so a slow page or many matches never hold the step much past it.
      let first = true;
      const timeLeft = Effect.map(Clock.currentTimeMillis, (now) =>
        first ? MEASURE_TIMEOUT_MS : Math.min(MEASURE_TIMEOUT_MS, deadline - now),
      );
      const visible = matches(page, target).visible();
      let best: MeasuredOnScreen | undefined;
      const done = () => (best === undefined ? undefined : recorded(best));
      for (;;) {
        let ms = yield* timeLeft;
        if (ms <= 0) return done();
        const count =
          (yield* within(
            ms,
            attempt(() => visible.count(), firstLine),
          )) ?? 0;
        // An action takes the first visible match; a check holds when any is visible.
        const measured = Math.min(count, use === 'act' ? 1 : ON_SCREEN.matchesMax);
        for (let i = 0; i < measured; i++) {
          const match = visible.nth(i);
          ms = yield* timeLeft;
          if (ms <= 0) return done();
          let seen = yield* measureOne(match, ms);
          // Only the page's scrolling keeps it away: a person scrolls there, as the step's
          // screenshot does next. Anything around it that clips it stays as it is.
          if (
            seen !== undefined &&
            use === 'check' &&
            seen.problem === 'offscreen' &&
            seen.reachable === true
          ) {
            ms = yield* timeLeft;
            if (ms > 0)
              yield* within(
                ms + 250,
                attempt(() => match.scrollIntoViewIfNeeded({ timeout: ms }), firstLine),
              );
            ms = yield* timeLeft;
            if (ms > 0) seen = (yield* measureOne(match, ms)) ?? seen;
          }
          first = false;
          if (seen === undefined) continue;
          // An action scrolls to its element through the page and anything that scrolls.
          if (
            use === 'act' &&
            ((seen.problem === 'offscreen' && seen.reachable === true) ||
              (seen.problem === 'clipped' && seen.scrolls === true))
          )
            return { shown: Math.round(seen.shown * 100) / 100 } satisfies OnScreen;
          if (seen.problem === undefined) return recorded(seen);
          if (best === undefined || seen.shown > best.shown) best = seen;
        }
        first = false;
        if ((yield* Clock.currentTimeMillis) >= deadline || count === 0) return done();
        yield* Effect.sleep(ON_SCREEN.pollMs);
      }
    });

  /** Gives a navigation the input causes time to start during its step. */
  const thenPause = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.tap(() => Effect.sleep(NAVIGATION_START_MS)));

  /** The viewport's size now, in CSS pixels; undefined when the page has none set. */
  const viewportNow = () => {
    const size = page.viewportSize();
    return size === null ? undefined : { width: size.width, height: size.height };
  };

  /**
   * The events a mouse press and a key reach the page with: only those a page cannot make trusted
   * itself (see `INPUT_EVENTS`). A fill, and files set on an input directly, reach the page as
   * edits, which it can make trusted too (`document.execCommand`), so they are not watched.
   */
  const PRESSED = new Set(['pointerdown', 'mousedown'] as const);
  const KEYED = new Set(['keydown'] as const);

  /**
   * The trace of an action that began at `began`, from the trusted event it reached the page with
   * (`InputWatch.during`): when the browser dispatched it and, for a mouse press (`pointer`),
   * where it shows in the video, in the viewport Playwright set (`framePoint`). Recording never
   * touches the action itself. Nothing when no event of it was seen, and no point unless where it
   * shows is certain: then the step has no time or point rather than a guessed one.
   */
  const traceOf = (
    began: number,
    dispatched: Dispatched | undefined,
    pointer: boolean,
  ): ActionTrace => {
    if (dispatched === undefined) return {};
    const viewport = viewportNow();
    const point =
      pointer && viewport !== undefined ? framePoint(dispatched, viewport, drawn) : undefined;
    return {
      afterMs: Math.max(0, dispatched.at - began),
      ...(point !== undefined ? { point } : {}),
      ...(viewport !== undefined ? { viewport } : {}),
    };
  };

  /**
   * The step's pause (see `thenPause`), then the trace of the action that began at `began`, from
   * the event `InputWatch.during` gave: read once the pause is over, when an event the browser
   * dispatched while the action ran has come in.
   */
  const tracedAfterPause = (
    began: number,
    dispatched: Effect.Effect<Dispatched | undefined>,
    pointer: boolean,
  ) =>
    Effect.sleep(NAVIGATION_START_MS).pipe(
      Effect.andThen(dispatched),
      Effect.map((event) => traceOf(began, event, pointer)),
    );

  /**
   * The trace of an action that sends no input, such as scrolling: when it returned, and the
   * element measured after it, where it acted: `box` as `boundingBox` gives it, shown at the
   * visual viewport's `scale` then (see `visibleFrames`), so where it shows in the viewport.
   * Without the scale, no element: it could be anywhere on a phone.
   */
  const traceAt = (
    began: number,
    acted: number,
    box: Box | undefined,
    scale: number | undefined,
  ): ActionTrace => {
    const viewport = viewportNow();
    return {
      afterMs: acted - began,
      ...(box !== undefined && scale !== undefined
        ? { target: layoutToScreen(box, { scale, x: 0, y: 0 }), scale }
        : {}),
      ...(viewport !== undefined ? { viewport } : {}),
    };
  };

  const fail = (message: string) => Effect.fail(new PageActionFailed({ message }));

  /** The page's own CDP session, made once; null where the browser has no CDP (not Chromium). */
  let pageSession: CDPSession | null | undefined;
  const sessionOfPage = Effect.gen(function* () {
    if (pageSession === undefined)
      pageSession = yield* attempt(() => page.context().newCDPSession(page), firstLine).pipe(
        Effect.orElseSucceed(() => null),
      );
    return pageSession;
  });

  /** A CDP call whose answer is decoded with `schema`; one that does not decode fails. */
  const cdp = <A, I>(
    session: CDPSession,
    method: string,
    params: Record<string, unknown>,
    schema: Schema.Codec<A, I, never, never>,
  ) =>
    attempt(() => session.send(method as never, params as never), firstLine).pipe(
      Effect.flatMap((answer) => Schema.decodeUnknownEffect(schema)(answer)),
      Effect.mapError(
        (error) =>
          new PageActionFailed({
            message: error instanceof PageActionFailed ? error.message : `CDP ${method}: ${error}`,
          }),
      ),
    );

  /**
   * Evaluates `expression` in the main frame's isolated world (see `MEASURE_WORLD`), through the
   * page's own CDP session, decoding its value with `schema`. Undefined without CDP or when it
   * cannot be read.
   */
  let measureWorld: number | undefined;
  const measured = <A, I>(expression: string, schema: Schema.Codec<A, I, never, never>) =>
    Effect.gen(function* () {
      const session = yield* sessionOfPage;
      if (session === null) return undefined;
      const read = (contextId: number) =>
        cdp(
          session,
          'Runtime.evaluate',
          { expression, contextId, returnByValue: true },
          Schema.Struct({ result: Schema.Struct({ value: schema }) }),
        ).pipe(Effect.map((answer) => answer.result.value));
      const world = Effect.gen(function* () {
        const { frameTree } = yield* cdp(session, 'Page.getFrameTree', {}, FrameTreeRead);
        const { executionContextId } = yield* cdp(
          session,
          'Page.createIsolatedWorld',
          { frameId: frameTree.frame.id, worldName: MEASURE_WORLD },
          IsolatedWorldMade,
        );
        measureWorld = executionContextId;
        return executionContextId;
      });
      // The world made earlier is gone once the page loads another document: then a new one.
      return yield* (measureWorld === undefined ? world : Effect.succeed(measureWorld)).pipe(
        Effect.flatMap(read),
        Effect.catch(() => Effect.flatMap(world, read)),
        Effect.timeoutOption(MEASURE_TIMEOUT_MS),
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
    });

  /**
   * The main frame's visual viewport `scale` now (see `VisualViewport`), read from an isolated
   * world of the page that no page script can see. Reading it brings no style or layout up to
   * date (tested: unlike its offsets and size), so a page cannot tell it was read, however often.
   * Undefined without CDP or when it cannot be read.
   */
  const visualScaleNow = measured('visualViewport.scale', PageScale);

  /**
   * Where the main frame's visual viewport is in its layout viewport now (`offsetLeft`,
   * `offsetTop`), read like `visualScaleNow`. Reading the offsets brings style and layout up to
   * date, which a page can notice: only for where they already are (`watchText` reads after
   * measuring the page's own boxes, which does that). Undefined without CDP or when it cannot be
   * read.
   */
  const visualOriginNow = measured(
    '[visualViewport.offsetLeft, visualViewport.offsetTop]',
    Schema.Tuple([PageNumber, PageNumber]),
  ).pipe(Effect.map((read) => (read === undefined ? undefined : { x: read[0], y: read[1] })));

  /**
   * Reads what the closed shadow roots in `docs` show, which no page script can reach: CDP lists
   * every shadow root, closed ones too, and hands each one to the same walker as open ones
   * (`findText`, or `hasContent` without a search), so visibility, opacity, slots and budgets are
   * judged alike. Each document is marked with a token first, so only roots inside where it looks
   * are read. Each document is read through the CDP session of its frame's process (`sessions`):
   * one that cannot be had fails the read. Marks and CDP objects are let go of whatever happens.
   * `no-cdp` without CDP; bounded by `CLOSED_ROOTS_TIMEOUT_MS`.
   */
  const readClosed = (
    docs: ReadonlyArray<ClosedScope>,
    search: Omit<Parameters<typeof findText>[1], 'opacity'> | undefined,
    sessions: ClosedSessions,
  ): Effect.Effect<ReadonlyArray<ClosedResult> | 'no-cdp', PageActionFailed> =>
    Effect.gen(function* () {
      const main = yield* sessionOfPage;
      if (main === null) return 'no-cdp' as const;
      const token = `${yield* Clock.currentTimeMillis}-${++closedChecks}`;
      /**
       * Every document whose marking was started, with the call that marks it: registered before
       * it starts, so a mark still on its way when the read ends is taken off too.
       */
      const marked: Array<{ readonly doc: ClosedScope; readonly marking: Promise<void> }> = [];
      const read = Effect.gen(function* () {
        for (const [index, doc] of docs.entries()) {
          const marking = doc.onRoot(
            (el, mark) => {
              (globalThis as any)[Symbol.for('screw-bugs/absence')] = {
                ...(mark as object),
                root: el,
              };
            },
            { token, index, opacity: doc.opacity },
          );
          marked.push({ doc, marking });
          yield* attempt(() => marking, firstLine);
        }
        // Every process a document where it looks is in, each once.
        const involved = new Set<CDPSession>();
        for (const doc of docs)
          involved.add(yield* sessions.of(doc.frame ?? page.mainFrame(), main));
        const found: Array<ClosedResult> = [];
        for (const session of involved) {
          const each = Effect.gen(function* () {
            const { root } = yield* cdp(
              session,
              'DOM.getDocument',
              { depth: -1, pierce: true },
              CdpDocument,
            );
            const closed: Array<number> = [];
            const walk = (node: CdpNode) => {
              for (const shadow of node.shadowRoots ?? []) {
                if (shadow.shadowRootType === 'closed') closed.push(shadow.backendNodeId);
                walk(shadow);
              }
              for (const child of node.children ?? []) walk(child);
              if (node.contentDocument !== undefined) walk(node.contentDocument);
            };
            walk(root);
            for (const backendNodeId of closed) {
              const { object } = yield* cdp(
                session,
                'DOM.resolveNode',
                { backendNodeId, objectGroup: CDP_GROUP },
                CdpResolved,
              );
              const called = yield* cdp(
                session,
                'Runtime.callFunctionOn',
                {
                  objectId: object.objectId,
                  functionDeclaration: closedSearchSource,
                  arguments: [{ value: { token, ...(search !== undefined ? { search } : {}) } }],
                  returnByValue: true,
                },
                CdpCalled,
              );
              if (called.exceptionDetails !== undefined)
                return yield* Effect.fail(
                  new PageActionFailed({ message: 'reading a closed shadow root threw' }),
                );
              found.push(called.result.value);
            }
          }).pipe(
            // Let go of the roots resolved, whatever happened.
            Effect.ensuring(
              attempt(
                () => session.send('Runtime.releaseObjectGroup', { objectGroup: CDP_GROUP }),
                firstLine,
              ).pipe(Effect.ignore),
            ),
          );
          yield* each;
        }
        return found;
      });
      return yield* read.pipe(
        Effect.timeoutOrElse({
          duration: CLOSED_ROOTS_TIMEOUT_MS,
          orElse: () =>
            Effect.fail(
              new PageActionFailed({ message: 'reading closed shadow roots took too long' }),
            ),
        }),
        // The marks set are taken off again, whatever happened: at once, and again once a
        // marking call still on its way has landed. Only this check's mark is taken off.
        Effect.ensuring(
          Effect.forEach(marked, ({ doc, marking }) => {
            const unmark = () =>
              doc.onRoot((_, own) => {
                const key = Symbol.for('screw-bugs/absence');
                if ((globalThis as any)[key]?.token === own) delete (globalThis as any)[key];
              }, token);
            // Boundary: a Playwright call that outlived its Effect can only be followed by its
            // promise; whatever it comes to, its mark goes.
            void marking.then(unmark, unmark).catch(() => undefined);
            return attempt(unmark, firstLine).pipe(Effect.ignore);
          }),
        ),
      );
    });

  /**
   * What the closed shadow roots in `docs` show (see `readClosed`), as a look of `watchText`:
   * `survey` is undefined when nothing was found and all could be read, and `inScope` says how
   * many closed roots were where it looks, so later looks know whether to read them again.
   */
  const closedRoots = (
    docs: ReadonlyArray<ClosedScope>,
    search: Omit<Parameters<typeof findText>[1], 'opacity'>,
    sessions: ClosedSessions,
  ): Effect.Effect<{ readonly survey: Survey | undefined; readonly inScope: number }> =>
    readClosed(docs, search, sessions).pipe(
      Effect.map((results) => {
        if (results === 'no-cdp') return { survey: undefined, inScope: 0 };
        const inScope = results.filter((r) => r._tag !== 'outside').length;
        for (const result of results) {
          if (result._tag === 'found') {
            const { _tag, index, ...seen } = result;
            const survey: Survey = {
              _tag: 'shown',
              seen: { ...seen, frames: docs[index]?.path ?? [] },
            };
            return { survey, inScope };
          }
          if (result._tag === 'incomplete')
            return {
              survey: {
                _tag: 'incomplete',
                reason: `a closed shadow root where it looks: ${result.reason}`,
              } satisfies Survey,
              inScope,
            };
        }
        return { survey: undefined, inScope };
      }),
      Effect.orElseSucceed(() => ({
        survey: {
          _tag: 'incomplete',
          reason: 'a closed shadow root where it looks could not be read',
        } satisfies Survey,
        inScope: 1,
      })),
    );

  /**
   * Whether a closed shadow root in `doc` shows anything, for a document that otherwise shows
   * nothing; undefined when that could not be read. False without CDP.
   */
  const closedShows = (
    doc: ClosedScope,
    sessions: ClosedSessions,
  ): Effect.Effect<boolean | undefined> =>
    readClosed([doc], undefined, sessions).pipe(
      Effect.map((results) =>
        results === 'no-cdp' ? false : results.some((r) => r._tag === 'content' && r.shows),
      ),
      Effect.orElseSucceed(() => undefined),
    );

  /**
   * Has the page a goto or reload loaded judged by the status it expects, if it expects one
   * (see `Navigation`); fails when it loaded no page of its own whose status could be checked.
   */
  const expectStatus = (response: Response | null, status: number | undefined) =>
    status === undefined || (response !== null && watch.expect(response, status))
      ? Effect.void
      : Effect.fail(
          new PageActionFailed({
            message: 'No new page loaded, so its HTTP status could not be checked.',
          }),
        );

  return {
    // The page starts loading when they are called: that is when they acted.
    goto: (url, wait) => {
      const timeout = wait?.timeoutMs ?? NAVIGATION_TIMEOUT_MS;
      return attempt(
        () => page.goto(url, { timeout, waitUntil: 'load' }),
        (error) =>
          isTimeout(error)
            ? `The page did not load within ${seconds(timeout)}.`
            : `Could not open ${url}: ${firstLine(error)}`,
      ).pipe(
        Effect.flatMap((response) => expectStatus(response, wait?.status)),
        Effect.as<ActionTrace>({ afterMs: 0 }),
      );
    },

    reload: (wait) => {
      const timeout = wait?.timeoutMs ?? NAVIGATION_TIMEOUT_MS;
      return attempt(
        () => page.reload({ timeout, waitUntil: 'load' }),
        (error) =>
          isTimeout(error)
            ? `The page did not reload within ${seconds(timeout)}.`
            : `Could not reload the page: ${firstLine(error)}`,
      ).pipe(
        Effect.flatMap((response) => expectStatus(response, wait?.status)),
        Effect.as<ActionTrace>({ afterMs: 0 }),
      );
    },

    click: (target, wait) =>
      Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis;
        const timeout = wait?.timeoutMs ?? ACTION_TIMEOUT_MS;
        const locator = yield* element(target, timeout);
        const { dispatched } = yield* input.during(
          PRESSED,
          attempt(
            // `noWaitAfter`: return once the click is dispatched rather than wait for a
            // navigation it starts, so a timeout here always means the click did not happen.
            // Page loads are waited for and judged by `settle`.
            () => locator.click({ timeout, noWaitAfter: true }),
            (error) =>
              isTimeout(error)
                ? `The element was found but could not be clicked within ${seconds(timeout)}.`
                : firstLine(error),
          ),
        );
        return yield* tracedAfterPause(began, dispatched, true);
      }),

    hover: (target, wait) =>
      Effect.gen(function* () {
        const timeout = wait?.timeoutMs ?? ACTION_TIMEOUT_MS;
        const locator = yield* element(target, timeout);
        // Not watched: a page can make trusted mouse moves happen itself (see
        // `StepAction.atMs`), so a hover records no time or point.
        yield* attempt(
          () => locator.hover({ timeout }),
          (error) =>
            isTimeout(error)
              ? `The element was found but the mouse could not be moved over it within ${seconds(timeout)}.`
              : firstLine(error),
        );
        // As after a click: a navigation the hover starts (a `mouseenter` handler's) starts while
        // it is still the current step, so its load is judged as the hover's.
        yield* Effect.sleep(NAVIGATION_START_MS);
        return {} satisfies ActionTrace;
      }),

    fill: (target, value, wait) =>
      Effect.gen(function* () {
        const timeout = wait?.timeoutMs ?? ACTION_TIMEOUT_MS;
        const locator = yield* element(target, timeout);
        // Not watched (see `PRESSED`): a fill records no time or point.
        yield* attempt(
          () => locator.fill(value, { timeout }),
          (error) =>
            isTimeout(error)
              ? `The element was found but could not be filled within ${seconds(timeout)}.`
              : `The element could not be filled; it may not be an input. ${firstLine(error)}`,
        );
        return {} satisfies ActionTrace;
      }),

    /*
     * A file input among the matches or inside one, visible or not (styled dropzones hide theirs),
     * gets the files directly. Otherwise the first visible match is clicked while waiting for the
     * file chooser it opens, and the chooser gets them. Whichever comes first within the timeout.
     */
    upload: (target, files, wait) =>
      Effect.gen(function* () {
        const timeout = wait?.timeoutMs ?? ACTION_TIMEOUT_MS;
        const what = describeTarget(target);
        const none = `No file input or file chooser for ${what} within ${seconds(timeout)}.`;
        const tooMany = (where: string) =>
          `${where} takes one file, but ${files.length} were given.`;
        const startedAt = yield* Clock.currentTimeMillis;
        const scope = scopeOf(page, framesOf(target.frame));
        const all = matchesIn(scope, elementOf(target));
        const fileInput = all.and(scope.locator(FILE_INPUT)).or(all.locator(FILE_INPUT)).first();
        const visible = all.visible().first();
        const found = yield* attempt(
          () => fileInput.or(visible).first().waitFor({ state: 'attached', timeout }),
          firstLine,
        ).pipe(untilTimeout);
        if (!found)
          return yield* Effect.fail(new PageActionFailed({ message: none, notFound: true }));
        const remaining = Math.max(
          MEASURE_TIMEOUT_MS,
          timeout - ((yield* Clock.currentTimeMillis) - startedAt),
        );

        if ((yield* attempt(() => fileInput.count(), firstLine)) > 0) {
          const multiple = yield* attempt(
            () =>
              fileInput.evaluate((el) => (el as unknown as FileInputElement).multiple, undefined, {
                timeout: remaining,
              }),
            firstLine,
          ).pipe(decodedAs(Schema.Boolean));
          if (!multiple && files.length > 1)
            return yield* fail(tooMany(`The file input for ${what}`));
          // No mouse: the files are set on the input directly, hidden or not, which the page
          // gets as an edit. Not watched (see `PRESSED`): no time or point.
          yield* attempt(
            () => fileInput.setInputFiles([...files], { timeout: remaining }),
            (error) =>
              `The files could not be set on the file input for ${what}: ${firstLine(error)}`,
          );
          yield* Effect.sleep(NAVIGATION_START_MS);
          return {} satisfies ActionTrace;
        }

        // Both promises are subscribed at once: the chooser may open before the click returns.
        const { value: chooser, dispatched } = yield* input.during(
          PRESSED,
          attempt(
            () =>
              Promise.all([
                page.waitForEvent('filechooser', { timeout: remaining }),
                visible.click({ timeout: remaining, noWaitAfter: true }),
              ]).then(([opened]) => opened),
            (error) => (isTimeout(error) ? none : firstLine(error)),
          ),
        );
        if (!chooser.isMultiple() && files.length > 1)
          return yield* fail(tooMany(`The file chooser that ${what} opens`));
        yield* attempt(
          () => chooser.setFiles([...files], { timeout: remaining }),
          (error) => `The files could not be chosen for ${what}: ${firstLine(error)}`,
        );
        return yield* tracedAfterPause(startedAt, dispatched, true);
      }),

    // The keyboard never waits for navigations.
    press: (key) =>
      Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis;
        const { dispatched } = yield* input.during(
          KEYED,
          attempt(
            () => page.keyboard.press(key),
            (error) => `Could not press ${key}: ${firstLine(error)}`,
          ),
        );
        return yield* tracedAfterPause(began, dispatched, false);
      }),

    linkUrl: (target, wait) => {
      const timeout = wait?.timeoutMs ?? ACTION_TIMEOUT_MS;
      return element(target, timeout).pipe(
        Effect.flatMap((locator) =>
          attempt(
            // Runs in the page. `href` there is already resolved against the page's URL.
            () =>
              locator.evaluate(
                (element): unknown =>
                  (element as unknown as PageElement).closest('a[href], area[href]')?.href,
                undefined,
                { timeout },
              ),
            firstLine,
          ),
        ),
        // Anything but a string (an SVG link's `href` is an object) is no address.
        Effect.map((href) =>
          Option.getOrUndefined(Schema.decodeUnknownOption(Schema.String)(href)),
        ),
      );
    },

    hasText: (text, wait, frames = []) =>
      attempt(
        () =>
          scopeOf(page, frames)
            .getByText(text)
            .visible()
            .first()
            .waitFor({ state: 'visible', timeout: wait?.timeoutMs ?? EXPECT_TIMEOUT_MS }),
        firstLine,
      ).pipe(untilTimeout),

    watchText: (text, { frames, target }, watchMs, wait) => {
      // The CDP sessions of frames in processes of their own, made as needed, detached at the end.
      const sessions = closedSessionsOf(page);
      return Effect.gen(function* () {
        const timeout = wait?.timeoutMs ?? EXPECT_TIMEOUT_MS;
        const deadline = (yield* Clock.currentTimeMillis) + timeout;
        // Where it looks: the target (waited for like a click's), or the root of the frame or page.
        let root: Locator;
        if (target !== undefined) root = yield* element(target, timeout);
        else {
          const [frame] = frames.slice(-1);
          if (frame !== undefined)
            yield* attempt(
              () =>
                matchesIn(scopeOf(page, frames.slice(0, -1)), frame)
                  .visible()
                  .first()
                  .waitFor({ state: 'visible', timeout }),
              (error) =>
                isTimeout(error)
                  ? `No visible frame matched ${describeFrames(frames).replace(/^ in iframe /, '')} within ${seconds(timeout)}.`
                  : firstLine(error),
            );
          root = scopeOf(page, frames).locator(':root');
        }
        const search = { text, max: 60, ...ABSENCE_BUDGET };
        // A read that failed, or did not answer in time.
        const outOfTime = 'could not be read';
        const named = (path: Frames) => describeFrames(path).replace(/^ in /, '');
        /**
         * Whether `outer` holds `inner`, across the edges of shadow roots: an `<iframe>` in a custom
         * element's shadow root is in what the element shows.
         */
        const holds = (outer: ElementHandle, inner: ElementHandle) =>
          outer.evaluate((o, i) => {
            // Up the composed tree, as everywhere: its slot, else its parent, else the host.
            for (
              let n: any = i;
              n;
              n = n.assignedSlot ?? n.parentElement ?? n.parentNode?.host ?? n.host ?? null
            )
              if (n === o) return true;
            return false;
          }, inner);
        /**
         * Whether a closed shadow root shows something in a document that otherwise shows nothing,
         * remembered for `CLOSED_SHOWS_MS` per document: listing them through CDP reads the whole
         * page, which polls must not pay for every time.
         */
        const remembered = new Map<
          string,
          { readonly at: number; readonly shows: boolean | undefined }
        >();
        const showsClosed = (doc: ClosedScope) =>
          Effect.gen(function* () {
            const key = JSON.stringify(doc.path);
            const now = yield* Clock.currentTimeMillis;
            const known = remembered.get(key);
            if (known !== undefined && now - known.at < CLOSED_SHOWS_MS) return known.shows;
            const shows = yield* closedShows(doc, sessions);
            remembered.set(key, { at: now, shows });
            return shows;
          });
        /** One complete look, or why it was not complete, or what is not ready to be looked at. */
        /** Whether closed shadow roots were found where it looks: then every look reads them. */
        let closedSeen = false;
        const survey = (deep: boolean): Effect.Effect<Survey> =>
          Effect.gen(function* () {
            const handle = yield* within(
              MEASURE_TIMEOUT_MS,
              attempt(() => root.elementHandle({ timeout: MEASURE_TIMEOUT_MS }), firstLine),
            );
            if (handle === undefined)
              return { _tag: 'incomplete', reason: `where it looks ${outOfTime}` };
            try {
              const own = yield* within(
                MEASURE_TIMEOUT_MS,
                attempt(() => handle.evaluate(findText, { ...search, opacity: 1 }), firstLine).pipe(
                  decodedAs(TextSearchResult),
                ),
              );
              if (own === undefined)
                return { _tag: 'incomplete', reason: `where it looks ${outOfTime}` };
              if (own._tag === 'found') {
                const { _tag, ...seen } = own;
                return { _tag: 'shown', seen: { ...seen, frames: [] } };
              }
              if (own._tag === 'incomplete')
                return { _tag: 'incomplete', reason: `where it looks, ${own.reason}` };
              const filled = yield* within(
                MEASURE_TIMEOUT_MS,
                attempt(() => handle.evaluate(hasContent, { opacity: 1 }), firstLine).pipe(
                  decodedAs(Schema.Boolean),
                ),
              );
              if (filled === undefined)
                return { _tag: 'incomplete', reason: `where it looks ${outOfTime}` };
              // The frames inside where it looks, as a person sees them: every one must be read.
              const rootFrame = yield* attempt(() => handle.ownerFrame(), firstLine).pipe(
                Effect.orElseSucceed(() => null),
              );
              if (rootFrame === null)
                return { _tag: 'incomplete', reason: `the frames in the page ${outOfTime}` };
              const whereItLooks =
                target === undefined && frames.length === 0 ? 'the page' : 'where it looks';
              // Frame boxes are measured from the visual viewport's top left, and what clips a
              // frame in the page from the layout's: on a phone zoomed in and moved, they differ by
              // where the visual viewport is. Read before and after the frames are measured (both
              // right after their own boxes, so the page's layout is already up to date and the
              // reads change nothing it can notice); when it cannot be read or moved meanwhile,
              // which frames show cannot be told. Without frames it plays no part.
              const framed = page.mainFrame().childFrames().length > 0;
              const origin = framed ? yield* visualOriginNow : { x: 0, y: 0 };
              const unplaced = {
                _tag: 'incomplete',
                reason: `where the frames in ${whereItLooks} show on the screen ${outOfTime}`,
              } as const;
              if (origin === undefined) return unplaced;
              // Only the frames inside where it looks are measured, counted and read.
              const visible = yield* within(
                FRAMES_TIMEOUT_MS,
                visibleFrames(
                  page,
                  EVERYWHERE,
                  FRAMES_LISTED_MAX,
                  {
                    root: rootFrame,
                    holds: (child) =>
                      within(
                        MEASURE_TIMEOUT_MS,
                        attempt(async () => {
                          const el = await child.frameElement();
                          try {
                            // Not a boolean: whether it holds the frame is unknown, so it is unread.
                            return Schema.decodeUnknownSync(Schema.Boolean)(
                              await holds(handle, el),
                            );
                          } finally {
                            await el.dispose();
                          }
                        }, firstLine),
                      ),
                  },
                  origin,
                ),
              );
              if (visible === undefined)
                return { _tag: 'incomplete', reason: `the frames in ${whereItLooks} ${outOfTime}` };
              // A frame whose element could not be read: whether it is there to see is unknown.
              if (visible.unread.length > 0)
                return { _tag: 'incomplete', reason: `a frame in ${whereItLooks} ${outOfTime}` };
              if (visible.found > visible.kept)
                return {
                  _tag: 'incomplete',
                  reason: `${whereItLooks} shows more than ${FRAMES_LISTED_MAX} frames, more than are read`,
                };
              // Frames that came meanwhile were measured without it; it moved, or it went.
              if (framed || page.mainFrame().childFrames().length > 0) {
                const after = framed ? yield* visualOriginNow : undefined;
                if (after === undefined || after.x !== origin.x || after.y !== origin.y)
                  return unplaced;
              }
              const where = visible.listed.flatMap((frame, index) =>
                frame.inScope && frame.opacity >= SEEN_OPACITY ? [index] : [],
              );
              if (where.length > ABSENCE_FRAMES_MAX)
                return {
                  _tag: 'incomplete',
                  reason: `${whereItLooks} shows ${where.length} frames, more than the ${ABSENCE_FRAMES_MAX} that are read`,
                };
              /** The documents read where it looks, for the closed shadow roots in them. */
              const docs: Array<ClosedScope> = [
                {
                  onRoot: (fn, arg) => handle.evaluate(fn, arg),
                  path: [],
                  opacity: 1,
                  // Its own frame's process too, when where it looks is in a frame.
                  frame: rootFrame,
                },
              ];
              let framesFilled = false;
              /** The first frame where it looks that shows nothing yet, though it may. */
              let unready: string | undefined;
              /** A frame that may show it later and need not: watch it for the whole wait. */
              let quiet = false;
              for (const index of where) {
                const frame = visible.listed[index]!;
                // Too small in both directions to read from, such as a tracking pixel: what it
                // shows is read, but one that cannot be read or shows nothing blocks nothing.
                const tiny =
                  frame.shown.width < READABLE_FRAME_PX && frame.shown.height < READABLE_FRAME_PX;
                const path = yield* framePath(visible.listed, index).pipe(
                  Effect.orElseSucceed(() => [{ css: 'iframe' }]),
                );
                const unreadable = (reason: string): Survey | undefined => {
                  if (tiny) {
                    quiet = true;
                    return undefined;
                  }
                  return { _tag: 'incomplete', reason: `the frame ${named(path)}${reason}` };
                };
                const inner = yield* within(
                  MEASURE_TIMEOUT_MS,
                  attempt(
                    () =>
                      frame.frame
                        .locator(':root')
                        .evaluate(
                          findText,
                          { ...search, opacity: frame.opacity },
                          { timeout: MEASURE_TIMEOUT_MS },
                        ),
                    firstLine,
                  ).pipe(decodedAs(TextSearchResult)),
                );
                if (inner === undefined) {
                  const blocks = unreadable(` ${outOfTime}`);
                  if (blocks !== undefined) return blocks;
                  continue;
                }
                if (inner._tag === 'found') {
                  const { _tag, ...seen } = inner;
                  return { _tag: 'shown', seen: { ...seen, frames: path } };
                }
                if (inner._tag === 'incomplete') {
                  const blocks = unreadable(`: ${inner.reason}`);
                  if (blocks !== undefined) return blocks;
                  continue;
                }
                const shows = yield* within(
                  MEASURE_TIMEOUT_MS,
                  attempt(
                    () =>
                      frame.frame
                        .locator(':root')
                        .evaluate(
                          hasContent,
                          { opacity: frame.opacity },
                          { timeout: MEASURE_TIMEOUT_MS },
                        ),
                    firstLine,
                  ).pipe(decodedAs(Schema.Boolean)),
                );
                if (shows === undefined) {
                  const blocks = unreadable(` ${outOfTime}`);
                  if (blocks !== undefined) return blocks;
                  continue;
                }
                const doc: ClosedScope = {
                  onRoot: (fn, arg) => frame.frame.locator(':root').evaluate(fn, arg),
                  path,
                  opacity: frame.opacity,
                  frame: frame.frame,
                };
                docs.push(doc);
                // What it shows may be all in closed shadow roots: asked only when it seems empty.
                if (shows || (yield* showsClosed(doc)) === true) {
                  framesFilled = true;
                  continue;
                }
                // A tiny frame, or a blank one nothing was loaded into (about:blank, such as a
                // widget's placeholder), may be filled later and may stay empty: it is watched for
                // the whole wait, and blocks nothing if it stays empty. Any other frame that shows
                // nothing yet may still be rendering.
                const url = frame.frame.url();
                if (tiny || url === 'about:blank' || url === '') quiet = true;
                else unready ??= `the frame ${named(path)} showed nothing`;
              }
              if (unready !== undefined) return { _tag: 'waiting', reason: unready };
              if (!filled && !framesFilled && (yield* showsClosed(docs[0]!)) !== true)
                return { _tag: 'waiting' };
              // What closed shadow roots show: as the watch starts and ends, and on every look once
              // there are any where it looks, unless that takes too long to repeat.
              if (deep) {
                const started = yield* Clock.currentTimeMillis;
                const closed = yield* closedRoots(docs, search, sessions);
                if (closed.inScope > 0) closedSeen = true;
                if (closed.survey !== undefined) return closed.survey;
                const took = (yield* Clock.currentTimeMillis) - started;
                if (closedSeen && took > CLOSED_POLL_BUDGET_MS)
                  return {
                    _tag: 'incomplete',
                    reason: `reading its closed shadow roots took ${seconds(Math.round(took / 100) * 100)}, too long to watch them`,
                  };
              }
              return { _tag: 'absent', quiet };
            } finally {
              yield* attempt(() => handle.dispose(), firstLine).pipe(Effect.ignore);
            }
          });
        // Absent only once every look for `watchMs` was complete and found nothing; before the
        // page and its frames show something, every text is absent, so that proves nothing.
        let watchedFrom: number | undefined;
        for (;;) {
          let looked = yield* survey(closedSeen);
          if (looked._tag === 'shown') return looked satisfies TextWatch;
          let now = yield* Clock.currentTimeMillis;
          if (looked._tag === 'absent') {
            const starting = watchedFrom === undefined;
            // A frame that may still be filled is watched until the end of the wait.
            const ending =
              watchedFrom !== undefined &&
              now - watchedFrom >= watchMs &&
              (!looked.quiet || now >= deadline);
            // Closed shadow roots are read through CDP as the watch starts and ends; once there
            // are any where it looks, on every look.
            if ((starting || ending) && !closedSeen) {
              looked = yield* survey(true);
              if (looked._tag === 'shown') return looked satisfies TextWatch;
              now = yield* Clock.currentTimeMillis;
            }
            if (looked._tag === 'absent') {
              if (ending) return { _tag: 'absent' } satisfies TextWatch;
              watchedFrom ??= now;
              yield* Effect.sleep(WATCH_POLL_MS);
              continue;
            }
          }
          {
            watchedFrom = undefined;
            if (now >= deadline)
              return looked._tag === 'incomplete'
                ? ({ _tag: 'incomplete', reason: looked.reason } satisfies TextWatch)
                : looked.reason === undefined
                  ? ({ _tag: 'empty' } satisfies TextWatch)
                  : ({
                      _tag: 'incomplete',
                      reason: `${looked.reason} within ${seconds(timeout)}`,
                    } satisfies TextWatch);
          }
          yield* Effect.sleep(WATCH_POLL_MS);
        }
      }).pipe(Effect.ensuring(sessions.detach));
    },

    waitFor: (target, state, wait) => {
      const all = matches(page, target);
      // Each state is whether a match (a visible one for visible and hidden) is there or not.
      const seen = state === 'visible' || state === 'hidden' ? all.visible().first() : all.first();
      return attempt(
        () =>
          seen.waitFor({
            state: state === 'visible' || state === 'attached' ? 'attached' : 'detached',
            timeout: wait?.timeoutMs ?? EXPECT_TIMEOUT_MS,
          }),
        firstLine,
      ).pipe(untilTimeout);
    },

    scroll: (to, wait) => {
      const timeout = wait?.timeoutMs ?? ACTION_TIMEOUT_MS;
      if (to._tag === 'target')
        return Effect.gen(function* () {
          const began = yield* Clock.currentTimeMillis;
          const locator = yield* element(to.target, timeout);
          yield* attempt(
            () => locator.scrollIntoViewIfNeeded({ timeout }),
            (error) =>
              isTimeout(error)
                ? `The element was found but could not be scrolled into view within ${seconds(timeout)}.`
                : firstLine(error),
          );
          const acted = yield* Clock.currentTimeMillis;
          // Where it was scrolled to, measured just after, and the scale it showed at then.
          const box = yield* within(
            MEASURE_TIMEOUT_MS + 250,
            attempt(() => locator.boundingBox({ timeout: MEASURE_TIMEOUT_MS }), firstLine).pipe(
              decodedAs(Schema.NullOr(PageBox)),
            ),
          );
          const scale = box ? yield* visualScaleNow : undefined;
          return traceAt(began, acted, box ?? undefined, scale);
        }).pipe(thenPause);
      return Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis;
        const [frame] = to.frames.slice(-1);
        if (frame !== undefined)
          yield* attempt(
            () =>
              matchesIn(scopeOf(page, to.frames.slice(0, -1)), frame)
                .visible()
                .first()
                .waitFor({ state: 'visible', timeout }),
            (error) =>
              isTimeout(error)
                ? `No visible frame matched ${describeFrames(to.frames).replace(/^ in iframe /, '')} within ${seconds(timeout)}.`
                : firstLine(error),
          );
        yield* attempt(
          () =>
            scopeOf(page, to.frames)
              .locator(':root')
              .evaluate(scrollDocument, to._tag === 'end' ? { to: to.to } : { by: to.by }, {
                timeout,
              }),
          (error) => `Could not scroll: ${firstLine(error)}`,
        ).pipe(decodedAs(PageNumber));
        return traceAt(began, yield* Clock.currentTimeMillis, undefined, undefined);
      }).pipe(thenPause);
    },

    urlIncludes: (includes, wait) =>
      attempt(
        () =>
          page.waitForURL((url) => url.href.includes(includes), {
            timeout: wait?.timeoutMs ?? EXPECT_TIMEOUT_MS,
            waitUntil: 'commit',
          }),
        firstLine,
      ).pipe(untilTimeout),

    url: Effect.sync(() => page.url()),

    settle,

    refused,

    screenshot: (path, { fullPage, target: asked }) =>
      Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis;
        // Nothing is waited for: an element that is not visible now (gone, or a hidden file input
        // an upload set) gets no box, at once.
        const visible =
          asked === undefined
            ? 0
            : ((yield* within(
                MEASURE_TIMEOUT_MS,
                attempt(() => locate(page, asked).count(), firstLine),
              )) ?? 0);
        const target = visible > 0 ? asked : undefined;
        // Playwright scrolls to an element only as it acts on it, after this screenshot; scroll
        // first, so the image shows the element the step acts on. Best effort: it may be gone.
        if (target !== undefined)
          yield* within(
            MEASURE_TIMEOUT_MS + 250,
            attempt(
              () => locate(page, target).scrollIntoViewIfNeeded({ timeout: MEASURE_TIMEOUT_MS }),
              firstLine,
            ),
          );
        // A full-page screenshot does not scroll, so what shows only once scrolled to would be
        // blank in it: scroll through the page first. Best effort, and bounded. Nobody scrolled,
        // so the video holds the page as it was meanwhile, until the page is back there: also
        // past the step's wait, as a page busy in its scroll handlers can keep `revealPage`
        // from scrolling back for longer. So the hold runs in the session's scope, ending when
        // the reveal does or the session ends.
        if (fullPage) {
          const revealed = yield* Deferred.make<void, PageActionFailed>();
          yield* holds
            .reveal(
              attempt(() => page.evaluate(revealPage, REVEAL), firstLine).pipe(
                Effect.exit,
                Effect.flatMap((exit) => Deferred.done(revealed, exit)),
              ),
            )
            .pipe(Effect.forkIn(scope));
          yield* within(REVEAL.budgetMs + 500, Deferred.await(revealed));
        }
        // What the page holds is read right before the image, so the two match.
        const state = yield* within(
          CAPTURE_TIMEOUT_MS,
          attempt(
            () =>
              page.evaluate(captureState, {
                fullPage,
                max: CANDIDATES_MAX,
                textMax: 200,
                urlMax: URL_MAX,
                ...SELECTOR_STATE,
              }),
            firstLine,
          ).pipe(decodedAs(CapturedState)),
        );
        const measured =
          target === undefined
            ? undefined
            : yield* within(
                MEASURE_TIMEOUT_MS + 250,
                attempt(
                  () => locate(page, target).boundingBox({ timeout: MEASURE_TIMEOUT_MS }),
                  firstLine,
                ),
              );
        // When the box was measured, which is what the video shows it at: reading the frames and
        // taking the image after this can take seconds.
        const measuredAfterMs = (yield* Clock.currentTimeMillis) - began;
        // Where its text is inside it, relative to its own box; best effort, as the box is.
        const inside =
          target === undefined || measured === undefined || measured === null
            ? undefined
            : yield* within(
                MEASURE_TIMEOUT_MS + 250,
                attempt(
                  () =>
                    locate(page, target).evaluate(contentOf, undefined, {
                      timeout: MEASURE_TIMEOUT_MS,
                    }),
                  firstLine,
                ).pipe(decodedAs(ContentBox)),
              );
        // The frames on the image, and their elements, read right before it too. A viewport
        // screenshot shows the visual viewport: on a phone, as much of the layout as it shows.
        const viewport = page.viewportSize();
        const seen = Option.getOrUndefined(seenOf(state?.visual));
        const view = {
          x: fullPage ? -(state?.scrollX ?? 0) : 0,
          y: fullPage ? -(state?.scrollY ?? 0) : 0,
          width: fullPage ? Infinity : (viewport?.width ?? Infinity) / (seen?.scale ?? 1),
          height: fullPage ? Infinity : (viewport?.height ?? Infinity) / (seen?.scale ?? 1),
        };
        const framed = yield* within(
          FRAMES_TIMEOUT_MS,
          Effect.gen(function* () {
            const { listed, found, unread } = yield* visibleFrames(
              page,
              view,
              FRAMES_MAX,
              undefined,
              seen,
            );
            let budget = FRAME_CANDIDATES_TOTAL;
            const read = [];
            for (const frame of listed) {
              const max = Math.min(FRAME_CANDIDATES_MAX, budget);
              const answer =
                max <= 0
                  ? undefined
                  : yield* within(
                      MEASURE_TIMEOUT_MS,
                      attempt(
                        () =>
                          frame.frame.evaluate(captureState, {
                            fullPage: false,
                            max,
                            textMax: 200,
                            urlMax: URL_MAX,
                            ...SELECTOR_STATE,
                            opacity: frame.opacity,
                          }),
                        firstLine,
                      ),
                    );
              // What does not decode is dropped, as one that did not answer is, with why.
              const inner =
                answer === undefined
                  ? undefined
                  : Option.getOrUndefined(Schema.decodeUnknownOption(CapturedState)(answer));
              budget -= inner?.candidates.length ?? 0;
              read.push({
                frame,
                inner,
                unread:
                  max <= 0
                    ? 'the frames on this screenshot had too many elements to save them all'
                    : answer === undefined
                      ? 'its document did not answer in time'
                      : inner === undefined
                        ? 'what its document gave could not be read'
                        : undefined,
              });
            }
            // Frames that could not be described, by the document they are in (`-1` the page's):
            // kept as counts, so a highlight that names a frame there is never taken as unique.
            const unreadIn = new Map<number, number>();
            for (const { parent } of unread)
              unreadIn.set(parent ?? -1, (unreadIn.get(parent ?? -1) ?? 0) + 1);
            return { read, found, unreadIn };
          }),
        );
        // The scale the page shows at now, after every box was measured: the same as when the
        // page's own were (`seen`), or the page was zoomed meanwhile and the boxes cannot be placed.
        const scaleNow = seen === undefined ? undefined : yield* visualScaleNow;
        const visual = visualOf(seen, scaleNow, fullPage);
        const bytes = yield* holds.capture(
          attempt(
            () => page.screenshot({ path, fullPage, timeout: SCREENSHOT_TIMEOUT_MS }),
            (error) => `Could not take a screenshot: ${firstLine(error)}`,
          ),
        );
        const { width, height } = pngSize(bytes);
        const scale = state?.scale ?? (viewport ? width / viewport.width : 1);
        const [dx, dy] = fullPage && state ? [state.scrollX, state.scrollY] : [0, 0];
        // Boxes measured in the layout (`captureState`'s) and from the visual viewport's top left
        // (`boundingBox`'s, see `visibleFrames`), as the viewport shows them. A full-page
        // screenshot shows the layout itself; one whose visual viewport is not known, as before.
        const fromLayout = (b: Box): Box =>
          visual === undefined || fullPage ? b : layoutToScreen(b, visual);
        const fromVisual = (b: Box): Box =>
          visual === undefined || fullPage
            ? b
            : layoutToScreen(b, { scale: visual.scale, x: 0, y: 0 });
        const box =
          measured === undefined || measured === null
            ? undefined
            : scaled(fromVisual({ ...measured, x: measured.x + dx, y: measured.y + dy }), scale);
        const content =
          measured === undefined || measured === null || inside === undefined
            ? undefined
            : scaled(
                fromVisual({
                  ...inside,
                  x: measured.x + dx + inside.x,
                  y: measured.y + dy + inside.y,
                }),
                scale,
              );
        // A box off the image would point at nothing; say so instead of drawing it.
        const onImage = box !== undefined && clampBox(box, width, height) !== undefined;
        const own = (state?.candidates ?? []).map((c): Candidate => ({
          ...c,
          box: scaled(fromLayout(c.box), scale),
          ...(c.content !== undefined ? { content: scaled(fromLayout(c.content), scale) } : {}),
        }));
        // Elements of a frame: from its viewport into the image, after the page's own, with
        // `parent` counted among all candidates. One wholly in a part of the frame that an
        // element around it cuts away is not visible, as one cut away in the page is not; one
        // only outside where the frame shows is outside the screenshot (see `resolveHighlight`).
        const frames: Array<ShotFrame> = [];
        const inFrames: Array<Candidate> = [];
        // The elements that hold candidates: the page's, then each frame's, so `up` and `parent`
        // in a frame's are counted after those before them.
        const nodes: Array<PageNode> = [...(state?.nodes ?? [])];
        for (const [index, { frame, inner, unread }] of (framed?.read ?? []).entries()) {
          const { content, shown, cut, sx, sy } = frame;
          const onPage = (b: Box): Box =>
            scaled(
              fromVisual({
                x: content.x + b.x * sx + dx,
                y: content.y + b.y * sy + dy,
                width: b.width * sx,
                height: b.height * sy,
              }),
              scale,
            );
          const offset = own.length + inFrames.length;
          const nodesBefore = nodes.length;
          for (const node of inner?.nodes ?? [])
            nodes.push(
              node.parent === undefined ? node : { ...node, parent: node.parent + nodesBefore },
            );
          frames.push({
            ...frame.element,
            ...(frame.parent !== undefined ? { parent: frame.parent } : {}),
            box: scaled(fromVisual({ ...shown, x: shown.x + dx, y: shown.y + dy }), scale),
            url: frame.frame.url().slice(0, 300),
            ...(inner?.truncated !== undefined ? { truncated: inner.truncated } : {}),
            ...(unread !== undefined ? { unread } : {}),
            ...(framed?.unreadIn.has(index) === true
              ? { framesUnread: framed.unreadIn.get(index)! }
              : {}),
          });
          const cutOnImage =
            cut === undefined
              ? undefined
              : scaled(fromVisual({ ...cut, x: cut.x + dx, y: cut.y + dy }), scale);
          for (const c of inner?.candidates ?? []) {
            const on = onPage(c.box);
            const cutAway = cutOnImage !== undefined && intersect(on, cutOnImage) === undefined;
            inFrames.push({
              ...c,
              box: on,
              ...(c.content !== undefined ? { content: onPage(c.content) } : {}),
              ...(c.parent !== undefined ? { parent: c.parent + offset } : {}),
              ...(c.up !== undefined ? { up: c.up + nodesBefore } : {}),
              ...(cutAway ? { visible: false } : {}),
              frame: index,
            });
          }
        }
        return {
          width,
          height,
          scale,
          url: page.url(),
          target: onImage ? box : undefined,
          ...(onImage && content !== undefined ? { targetContent: content } : {}),
          ...(onImage ? { targetAfterMs: measuredAfterMs } : {}),
          ...(box !== undefined && !onImage
            ? { targetProblem: 'the element was outside this screenshot' }
            : {}),
          candidates: [...own, ...inFrames],
          ...(state?.truncated !== undefined ? { truncated: state.truncated } : {}),
          ...(frames.length > 0 ? { frames } : {}),
          ...(framed !== undefined && framed.found > frames.length
            ? { framesFound: framed.found }
            : {}),
          ...(framed?.unreadIn.has(-1) === true ? { framesUnread: framed.unreadIn.get(-1)! } : {}),
          ...(nodes.length > 0 ? { nodes } : {}),
          ...(visual !== undefined ? { visual } : {}),
        } satisfies ShotCapture;
      }),

    onScreen: (target, use, wait) => onScreen(target, use, wait),

    hiddenWhy,

    findElsewhere: (sought, frames) =>
      within(
        ELSEWHERE_TIMEOUT_MS,
        Effect.gen(function* () {
          /** Whether a document (not the frames in it) shows what was sought now. */
          const holds = (frame: Frame) =>
            attempt(
              () =>
                (sought._tag === 'text'
                  ? frame.getByText(sought.text)
                  : matchesIn(frame, sought.target)
                )
                  .visible()
                  .count(),
              firstLine,
            ).pipe(Effect.map((n) => n > 0));
          // The frame the step named, if it leads to one; there after all, there is nothing to say.
          const [last] = frames.slice(-1);
          const named =
            last === undefined
              ? undefined
              : yield* attempt(async () => {
                  const handle = await matchesIn(scopeOf(page, frames.slice(0, -1)), last)
                    .visible()
                    .first()
                    .elementHandle({ timeout: NAMED_FRAME_MS });
                  try {
                    return (await handle.contentFrame()) ?? undefined;
                  } finally {
                    await handle.dispose();
                  }
                }, firstLine).pipe(Effect.orElseSucceed(() => undefined));
          if (named !== undefined && (yield* holds(named))) return undefined;
          const inPage = frames.length > 0 && (yield* holds(page.mainFrame()));
          // The same frames a screenshot reads, wherever they are in the page; seen ones only.
          const { listed } = yield* visibleFrames(page, EVERYWHERE, FRAMES_MAX);
          const holding: Array<number> = [];
          for (const [index, frame] of listed.entries())
            if (
              frame.frame !== named &&
              frame.opacity >= SEEN_OPACITY &&
              (yield* holds(frame.frame))
            )
              holding.push(index);
          if (!inPage && holding.length === 0) return undefined;
          return {
            inPage,
            frames: yield* Effect.forEach(holding.slice(0, 2), (index) => framePath(listed, index)),
            count: holding.length,
          } satisfies Elsewhere;
        }),
      ),

    facts: ({ target, text }) =>
      Effect.gen(function* () {
        const title = yield* within(
          MEASURE_TIMEOUT_MS,
          attempt(() => page.title(), firstLine),
        );
        const near =
          !text || target === undefined
            ? undefined
            : yield* within(
                MEASURE_TIMEOUT_MS + 250,
                attempt(
                  () =>
                    locate(page, target).evaluate(nearText, FACT_TEXT_MAX, {
                      timeout: MEASURE_TIMEOUT_MS,
                    }),
                  firstLine,
                ).pipe(decodedAs(NearText)),
              );
        const shown =
          near || !text
            ? near
            : yield* within(
                MEASURE_TIMEOUT_MS + 250,
                attempt(
                  () =>
                    page
                      .locator('body')
                      .evaluate(nearText, FACT_TEXT_MAX, { timeout: MEASURE_TIMEOUT_MS }),
                  firstLine,
                ).pipe(decodedAs(NearText)),
              );
        /** The images and links a document shows, as facts; none when it does not answer. */
        const media = (frame: Frame) =>
          within(
            MEASURE_TIMEOUT_MS,
            attempt(
              () =>
                frame.evaluate(mediaFacts, { max: FACT_IMAGES_MAX, textMax: 100, urlMax: URL_MAX }),
              firstLine,
            ).pipe(decodedAs(MediaFactsResult)),
          ).pipe(Effect.map(mediaFields));
        const own = yield* media(page.mainFrame());
        // The start of each visible frame's text, such as a preview the page shows in one.
        const visible = yield* within(
          FRAMES_TIMEOUT_MS,
          // Wherever they are in the page, scrolled into view or not.
          visibleFrames(page, EVERYWHERE, FACT_FRAMES_MAX),
        );
        const frames: Array<NonNullable<PageFacts['frames']>[number]> = [];
        for (const { frame, opacity } of visible?.listed ?? []) {
          // A frame there but too transparent to see has no text to show.
          if (opacity < SEEN_OPACITY) continue;
          const excerpt = yield* within(
            MEASURE_TIMEOUT_MS + 250,
            attempt(
              () =>
                frame
                  .locator('body')
                  .evaluate(nearText, FACT_TEXT_MAX, { timeout: MEASURE_TIMEOUT_MS }),
              firstLine,
            ).pipe(decodedAs(NearText)),
          );
          frames.push({
            url: frame.url().slice(0, 300),
            ...(excerpt ? { text: excerpt } : {}),
            ...(yield* media(frame)),
          });
        }
        return {
          url: page.url().slice(0, 300),
          ...(title?.trim() ? { title: title.trim().slice(0, 120) } : {}),
          ...(shown ? { text: shown } : {}),
          httpErrors: [...watch.httpErrors()],
          ...own,
          ...(frames.length > 0 ? { frames } : {}),
        } satisfies PageFacts;
      }),
  };
};

/** How long a new recorded tab may take to paint its video's first frame. */
export const FIRST_FRAME_TIMEOUT_MS = 2_000;
/** How often the blank tab is repainted until its video has a first frame. */
const REPAINT_EVERY_MS = 50;

/**
 * When a recorded tab's video starts, in epoch ms (`first`, the recorder's first frame);
 * undefined when no frame came in time.
 *
 * The video starts at the first frame the browser sends, not when the tab opens, and every
 * frame sits on the video at its paint time from there. Steps are timed from the video's start,
 * so it has to be known. The blank tab's own paint often comes before the browser starts sending
 * frames; then the first frame was the first page's, after its load, and every step came up on
 * the video early by that long: a field filled on the video while the walkthrough still played
 * the step before. So the blank tab is repainted (white and almost white, by turns) until a frame
 * comes, before any page of the run loads; a repaint that only arrives once a page has loaded
 * leaves it alone. Frame times are the browser's wall clock, the one `Clock` reads in a run.
 */
export const firstFrameAt = (page: Page, first: Effect.Effect<number>) =>
  Effect.gen(function* () {
    for (let turn = 0; ; turn++) {
      const color = turn % 2 === 1 ? '#fff' : '#fefefe';
      yield* attempt(
        () =>
          page.evaluate(
            `location.href === 'about:blank' && (document.documentElement.style.backgroundColor = '${color}')`,
          ),
        firstLine,
      ).pipe(Effect.ignore);
      const frame = yield* first.pipe(Effect.timeoutOption(REPAINT_EVERY_MS));
      if (frame._tag === 'Some') return frame.value;
    }
  }).pipe(
    Effect.timeoutOption(FIRST_FRAME_TIMEOUT_MS),
    Effect.map((first) => (first._tag === 'Some' ? first.value : undefined)),
  );

/** A saved storage state as Playwright takes it; its cookies and origins are Playwright's own. */
const StorageStateShape = Schema.Struct({
  cookies: Schema.Array(Schema.Unknown),
  origins: Schema.Array(Schema.Unknown),
});

/** Where a session's video goes, and how it is recorded (`videoRecording`). */
export interface SessionVideo {
  /** The video, a `.webm`. */
  readonly path: string;
  /**
   * Starts recording a tab into `path` at `size`, from frames up to `window` (`windowFrames`) with
   * the viewport in their top left corner.
   */
  readonly record: (
    page: Page,
    size: FrameSize,
    window?: FrameSize,
  ) => Effect.Effect<Recorder, PlatformError | Error, Scope.Scope>;
}

/**
 * One session: a fresh context (no cookies or storage from other runs) with one tab that every
 * case of the session runs in, recorded as one continuous video. Tabs and windows a case opens
 * are in the same context and are closed before the next case; only the session's own tab is
 * recorded. Closed with its scope; the video is saved then too, so a run that is stopped keeps
 * it.
 *
 * The video is recorded by screw-bugs (`startRecorder`), not Playwright's `recordVideo`, so that
 * a step's screenshot never shows on it (see `recorder.ts`). Recording needs Playwright's ffmpeg:
 * a session with `video` that cannot be recorded fails rather than run without one.
 */
export const newSession = (
  browser: PlaywrightBrowser,
  device: Device,
  video: SessionVideo | undefined,
  /** Whether to watch the input the page gets, for recording actions; for tests to compare. */
  observed = true,
  /** A saved session (an account's storage state, as JSON text) the context starts from. */
  savedSession?: string,
  /** The scale `browser` renders at (see `launchArgs`): its screencast frames, so its videos. */
  renderScale = 1,
  /**
   * Whether `browser` is a running app attached over CDP (`SCREW_BUGS_CDP_URL`, such as an
   * Electron app): the session then runs in the app's own first window, in its own context, at
   * the device's viewport (emulated on that window), and never closes that context or the app's
   * other windows.
   */
  attached = false,
) =>
  Effect.gen(function* () {
    const clock = yield* Effect.clockWith((clock) => Effect.succeed(clock));
    const options = contextOptions(device);
    const failed = (error: unknown) => `Could not open a new browser tab: ${firstLine(error)}`;
    // Read by the caller and checked there; Playwright takes it as an object.
    const storageState =
      savedSession === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(Schema.fromJsonString(StorageStateShape))(
            savedSession,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new PageActionFailed({ message: 'The saved session is not valid.', cause }),
            ),
          );
    /** A context with its tab. Boundary: Playwright promises. */
    const { context, page } = attached
      ? yield* attempt(async () => {
          const context = browser.contexts()[0];
          if (context === undefined) throw new Error('the app has no window to attach to');
          const windows = context.pages();
          // The app's own window: the first that shows a web page, not DevTools or a blank one.
          const page =
            windows.find((window) => /^https?:/.test(window.url())) ??
            windows[0] ??
            (await context.newPage());
          await page.setViewportSize(options.viewport);
          return { context, page };
        }, failed)
      : yield* Effect.acquireRelease(
          attempt(
            () =>
              browser.newContext({
                ...options,
                ...(storageState !== undefined
                  ? {
                      storageState: storageState as Exclude<
                        BrowserContextOptions['storageState'],
                        undefined
                      >,
                    }
                  : {}),
              }),
            failed,
          ),
          // Only reached when opening it went wrong, or once the session closed it already
          // (`close`): a failure to close it again cannot change what the session found.
          (context) => attempt(() => context.close(), firstLine).pipe(Effect.ignore),
        ).pipe(
          Effect.flatMap((context) =>
            attempt(() => context.newPage(), failed).pipe(
              Effect.map((page) => ({ context, page })),
            ),
          ),
        );
    // The screencast sends what the window's contents show, which must hold the whole viewport.
    const window = video === undefined ? undefined : yield* fitWindow(page, options.viewport);
    // Video is not optional: a session that cannot be recorded does not run.
    const recorder =
      video === undefined
        ? undefined
        : yield* video
            .record(
              page,
              videoSize(options.viewport, renderScale),
              windowFrames(window, renderScale),
            )
            .pipe(
              Effect.mapError(
                (error) =>
                  new PageActionFailed({
                    message: `The session could not be recorded as video (run \`npx screw-bugs doctor\` to see what is missing): ${firstLine(error)}`,
                    cause: error,
                  }),
              ),
            );
    const tabOpenedAt = clock.currentTimeMillisUnsafe();
    const videoStartedAt =
      recorder === undefined
        ? tabOpenedAt
        : ((yield* firstFrameAt(page, recorder.firstFrame)) ?? tabOpenedAt);
    // An ffmpeg that cannot write the video ends once it has a frame: nothing runs unrecorded.
    if (recorder !== undefined)
      yield* recorder.ready.pipe(
        Effect.mapError(
          (error) =>
            new PageActionFailed({
              message: `The session could not be recorded as video (run \`npx screw-bugs doctor\` to see what is missing): ${error.message}`,
              cause: error,
            }),
        ),
      );

    // Boundary: Playwright reports crashes and closes through event callbacks.
    let closing = false;
    let crashed: string | undefined;
    page.on('crash', () => {
      crashed ??= 'the page crashed.';
    });
    page.on('close', () => {
      if (!closing) crashed ??= 'its tab closed.';
    });
    browser.on('disconnected', () => {
      if (!closing) crashed ??= 'the browser closed.';
    });

    /** Closes the context, then ends and saves the session's video. */
    const closeAll = yield* Effect.cached(
      Effect.gen(function* () {
        closing = true;
        // An attached app's context is the app's own: it stays open, and the app keeps running.
        if (!attached) yield* attempt(() => context.close(), firstLine).pipe(Effect.ignore);
        return recorder === undefined ? undefined : yield* recorder.finish;
      }),
    );
    // Closing never fails the session: what went wrong is said about the video, which it is for.
    const close = closeAll.pipe(
      Effect.timeoutOption(CLOSE_TIMEOUT_MS),
      Effect.map((problem) => ({
        videoProblem:
          problem._tag === 'Some'
            ? problem.value
            : `The video was not saved within ${seconds(CLOSE_TIMEOUT_MS)}.`,
      })),
    );
    yield* Effect.addFinalizer(() => close);

    const watch = watchContext(context, page, clock);
    // Let go of before the context closes: finalizers run last added first.
    const input = observed ? yield* watchInput(page) : unobserved;
    const drawn: Drawn = {
      mobile: device === 'mobile',
      atOrigin: device === 'mobile' && observed ? yield* widgetAtOrigin(browser) : false,
    };
    return {
      page: pageOperations(
        page,
        watch,
        input,
        drawn,
        {
          // Only a capture in device pixels disturbs the screencast, also in a browser rendering
          // at that scale: one at 1x (a desktop's) sends the page as it is, and holding would only
          // drop frames of what it does meanwhile.
          capture:
            recorder !== undefined && deviceScale(device) > 1 ? recorder.hold : (effect) => effect,
          // The scrolling before a full-page screenshot is screw-bugs', never the page's or a
          // user's: on every device.
          reveal: recorder?.hold ?? ((effect) => effect),
        },
        yield* Effect.scope,
      ),
      beginCase: (options) =>
        Effect.tryPromise(async () => {
          // An attached app's other windows are its own (an Electron app's hidden ones too).
          if (attached) return;
          for (const other of context.pages()) if (other !== page) await other.close();
        }).pipe(
          Effect.timeoutOption(ACTION_TIMEOUT_MS),
          Effect.ignore,
          Effect.andThen(Effect.sync(() => watch.reset(options?.continues === true))),
        ),
      // A recording that stopped ends the session as a crash does: it does not go on unrecorded.
      crashed: Effect.suspend(() =>
        crashed !== undefined || recorder === undefined
          ? Effect.succeed(crashed)
          : recorder.stopped,
      ),
      videoStartedAt,
      close,
    } satisfies BrowserSessionPage;
  });
