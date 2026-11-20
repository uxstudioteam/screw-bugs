import { Duration, Effect, Option, Schedule } from 'effect';
import type {
  Browser as PlaywrightBrowser,
  BrowserContext,
  CDPSession,
  Page,
} from 'playwright-core';
import {
  PageActionFailed,
  sentTo,
  SITE_ICONS_MAX,
  siteTitle,
  type SignInBrowser,
  type SignInFrame,
  type SignInSite,
} from '../core/index.js';
import type { SignInInput } from '../schema/index.js';
import { fitWindow } from './page.js';

/** The live view's viewport until the viewer says how much room it has. */
export const SIGN_IN_VIEWPORT = { width: 1280, height: 800 } as const;

/** The viewports a viewer may ask for, in CSS pixels: a phone's up to a large desktop's. */
export const SIGN_IN_VIEWPORT_RANGE = {
  width: { min: 320, max: 1600 },
  height: { min: 400, max: 1200 },
} as const;

/** How long one input may take before it is given up (a page that hangs never holds the view). */
export const SIGN_IN_INPUT_TIMEOUT_MS = 5_000;

/** How long the first page load may take; the view opens on whatever it got by then. */
export const SIGN_IN_LOAD_TIMEOUT_MS = 15_000;

/** How long reading the app's title and icons may take; the view opens without them after. */
export const SIGN_IN_SITE_TIMEOUT_MS = 3_000;

/** How often a request for the next frame looks for one. */
const FRAME_POLL_MS = 40;

/** JPEG quality of the frames: enough to read a form, small enough for a phone on the go. */
const FRAME_QUALITY = 70;

const clamp = (value: number, range: { readonly min: number; readonly max: number }) =>
  Math.min(range.max, Math.max(range.min, Math.round(value)));

const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]!.trim();

/** Boundary: Playwright's API is promises. */
const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => new PageActionFailed({ message: firstLine(error), cause: error }),
  });

interface ScreencastFrame {
  readonly data: string;
  readonly sessionId: number;
  readonly metadata: { readonly deviceWidth: number; readonly deviceHeight: number };
}

/**
 * The storage state of `context` with only what the app at `origin` gets: the cookies the browser
 * sends to its host (`sentTo`) and its own origin's storage. Another site's sign-in page (such as
 * GitHub's, for OAuth) is dropped.
 */
export const stateOfSite = (
  state: Awaited<ReturnType<BrowserContext['storageState']>>,
  origin: string,
) => ({
  cookies: state.cookies.filter((cookie) => sentTo(origin, cookie.domain)),
  origins: state.origins.filter(
    (entry) => URL.parse(entry.origin)?.origin === URL.parse(origin)?.origin,
  ),
});

/** An icon a page declares: its `<link>`'s attributes. */
export interface IconLink {
  readonly rel: string;
  readonly href: string;
  readonly type: string;
  readonly sizes: string;
}

/**
 * Icons best first, for the sharpest one to show: an SVG (it scales), then the largest declared
 * size (`any` counting as large), then `apple-touch-icon` ones (large, but often padded); the
 * page's own order among equals.
 */
export const bestIconsFirst = (links: ReadonlyArray<IconLink>): ReadonlyArray<IconLink> => {
  const rank = (link: IconLink) => {
    const svg = link.type.toLowerCase() === 'image/svg+xml' || /\.svg(?:[?#]|$)/i.test(link.href);
    const sizes = link.sizes.toLowerCase().split(/\s+/);
    const size = Math.max(
      0,
      ...sizes.map((each) => (each === 'any' ? 512 : Number.parseInt(each, 10) || 0)),
    );
    const touch = !/(^|\s)icon(\s|$)/i.test(link.rel);
    return (touch ? 0 : 100_000) + (svg ? 10_000 : 0) + Math.min(size, 1024);
  };
  return links
    .map((link, index) => ({ link, index, rank: rank(link) }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map(({ link }) => link);
};

/**
 * How the app at `origin` names itself (see `SignInSite`), from `page` once loaded: its title, and
 * the addresses of its icons (its `<link rel="icon">` tags, best first by `bestIconsFirst`, then
 * `/favicon.ico`) on `origin` only.
 * A page that went on to another site (such as GitHub's sign-in) gives no title and only the
 * app's `/favicon.ico`. Nothing is fetched here: the live view's server fetches the icon itself,
 * without this browser's cookies.
 */
const readSite = (page: Page, origin: string) =>
  Effect.gen(function* () {
    const onSite = URL.parse(page.url())?.origin === origin;
    const title = onSite
      ? siteTitle(yield* attempt(() => page.title()).pipe(Effect.orElseSucceed(() => '')))
      : undefined;
    const links = onSite
      ? yield* attempt(async () => {
          const found: Array<IconLink> = [];
          const tags = page.locator(
            'link[rel~="icon" i][href], link[rel~="apple-touch-icon" i][href]',
          );
          for (const link of (await tags.all()).slice(0, 20))
            found.push({
              rel: (await link.getAttribute('rel')) ?? '',
              href: (await link.getAttribute('href')) ?? '',
              type: (await link.getAttribute('type')) ?? '',
              sizes: (await link.getAttribute('sizes')) ?? '',
            });
          return found;
        }).pipe(Effect.orElseSucceed((): Array<IconLink> => []))
      : [];
    const icons = [
      ...bestIconsFirst(links).map((link) => URL.parse(link.href, page.url())?.href),
      URL.parse('/favicon.ico', origin)?.href,
    ].filter((href): href is string => href !== undefined && URL.parse(href)?.origin === origin);
    return { title, icons: [...new Set(icons)].slice(0, SITE_ICONS_MAX) } satisfies SignInSite;
  }).pipe(
    Effect.timeoutOption(Duration.millis(SIGN_IN_SITE_TIMEOUT_MS)),
    Effect.map((site) =>
      Option.getOrElse(site, (): SignInSite => ({ title: undefined, icons: [] })),
    ),
  );

/**
 * A browser a person drives from the live view (see `SignInBrowser`): one context of its own at
 * `url`, its active tab streamed as JPEG frames through CDP's screencast (Chromium only), and their
 * input played into that tab with Playwright's mouse and keyboard. Closed with the scope.
 */
export const signInBrowser = (browser: PlaywrightBrowser, url: string) =>
  Effect.gen(function* () {
    const context = yield* Effect.acquireRelease(
      attempt(() => browser.newContext({ viewport: SIGN_IN_VIEWPORT })),
      (context) => attempt(() => context.close()).pipe(Effect.ignore),
    );
    const first = yield* attempt(() => context.newPage());

    // Boundary: Playwright reports frames, new tabs and closed tabs through event callbacks, so
    // this state is plain variables they update.
    let latest: SignInFrame | undefined;
    let seq = 0;
    let viewport: { width: number; height: number } = { ...SIGN_IN_VIEWPORT };
    let active: Page = first;
    let cast: CDPSession | undefined;
    const open: Array<Page> = [first];

    /** Streams `page`'s frames from now on, and stops the tab streamed before. */
    const restream = async (page: Page) => {
      const before = cast;
      cast = undefined;
      await before?.detach().catch(() => undefined);
      if (page.isClosed() || page !== active) return;
      const shown = { ...viewport };
      // The frames show the window's contents, which must hold the whole viewport (see
      // `fitWindow`); where the window stays wider, they show more, the viewport in their corner.
      // Boundary: this runs from Playwright's event callbacks, so as a promise.
      const window = await Effect.runPromise(fitWindow(page, shown));
      if (page.isClosed() || page !== active) return;
      const session = await page.context().newCDPSession(page);
      cast = session;
      session.on('Page.screencastFrame', (frame: ScreencastFrame) => {
        session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
        if (cast !== session) return;
        latest = {
          seq: ++seq,
          jpeg: frame.data,
          ...shown,
          contents: {
            width: Math.round(frame.metadata.deviceWidth),
            height: Math.round(frame.metadata.deviceHeight),
          },
          url: page.url(),
        };
      });
      // As large as the window, so the viewport in its corner is not shrunk.
      await session.send('Page.startScreencast', {
        format: 'jpeg',
        quality: FRAME_QUALITY,
        maxWidth: Math.max(shown.width, window?.width ?? 0),
        maxHeight: Math.max(shown.height, window?.height ?? 0),
        everyNthFrame: 1,
      });
    };
    /** `restream`, one at a time, so two never both stream (one of them never stopped). */
    let streaming: Promise<void> = Promise.resolve();
    const stream = (page: Page) =>
      (streaming = streaming.catch(() => undefined).then(() => restream(page)));

    /**
     * Starts the stream again whenever `page` loads a document: Chrome (158) sends no frame of a
     * new document to a screencast started on the one before, so the live view would keep showing
     * the page it left (the sign-in form, after the app redirects). On its DOM and once it loaded,
     * so a page slow to load still shows as soon as it can.
     */
    const follow = (page: Page) => {
      const again = () => {
        if (page === active) stream(page).catch(() => undefined);
      };
      page.on('domcontentloaded', again);
      page.on('load', again);
    };

    /** Makes `page` the one shown and driven. */
    const activate = (page: Page) => {
      active = page;
      stream(page).catch(() => undefined);
    };

    context.on('page', (page) => {
      open.push(page);
      follow(page);
      page.setViewportSize(viewport).catch(() => undefined);
      page.on('close', () => {
        open.splice(open.indexOf(page), 1);
        const last = open.at(-1);
        if (active === page && last !== undefined) activate(last);
      });
      activate(page);
    });
    first.on('close', () => {
      open.splice(open.indexOf(first), 1);
      const last = open.at(-1);
      if (active === first && last !== undefined) activate(last);
    });

    follow(first);
    yield* attempt(() => stream(first));
    // A page that is slow or fails to load still opens: the person sees what it shows.
    yield* attempt(() => first.goto(url, { timeout: SIGN_IN_LOAD_TIMEOUT_MS })).pipe(Effect.ignore);
    const site = yield* readSite(first, URL.parse(url)?.origin ?? url);

    /**
     * Runs one input against the active tab, giving it up after a while; whether it was played
     * (false when Playwright failed or it timed out, so the live view can say so).
     */
    const play = (run: (page: Page) => Promise<unknown>) =>
      attempt(() => run(active)).pipe(
        Effect.timeout(Duration.millis(SIGN_IN_INPUT_TIMEOUT_MS)),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

    const input = (event: SignInInput): Effect.Effect<boolean> => {
      switch (event.type) {
        case 'mouse':
          return play(async (page) => {
            await page.mouse.move(event.x, event.y);
            const options = {
              ...(event.button !== undefined ? { button: event.button } : {}),
              ...(event.clickCount !== undefined ? { clickCount: event.clickCount } : {}),
            };
            if (event.kind === 'down') await page.mouse.down(options);
            if (event.kind === 'up') await page.mouse.up(options);
          });
        case 'wheel':
          return play(async (page) => {
            await page.mouse.move(event.x, event.y);
            await page.mouse.wheel(event.dx, event.dy);
          });
        case 'key':
          return play((page) =>
            page.keyboard.press([...(event.modifiers ?? []), event.key].join('+')),
          );
        case 'text':
          return play((page) => page.keyboard.insertText(event.text));
        case 'nav':
          return play((page) =>
            event.kind === 'back'
              ? page.goBack({ waitUntil: 'commit' })
              : event.kind === 'forward'
                ? page.goForward({ waitUntil: 'commit' })
                : page.reload({ waitUntil: 'commit' }),
          );
        case 'viewport':
          return Effect.suspend(() => {
            const next = {
              width: clamp(event.width, SIGN_IN_VIEWPORT_RANGE.width),
              height: clamp(event.height, SIGN_IN_VIEWPORT_RANGE.height),
            };
            if (next.width === viewport.width && next.height === viewport.height)
              return Effect.succeed(true);
            viewport = next;
            return Effect.forEach(open, (page) => attempt(() => page.setViewportSize(next)), {
              discard: true,
            }).pipe(
              // The screencast keeps the size it started with; start it again at the new one.
              Effect.andThen(attempt(() => stream(active))),
              Effect.timeout(Duration.millis(SIGN_IN_INPUT_TIMEOUT_MS)),
              // A viewport that could not change loses nothing the person did.
              Effect.ignore,
              Effect.as(true),
            );
          });
      }
    };

    const frame = (after: number, waitMs: number) =>
      Effect.sync(() => (latest !== undefined && latest.seq > after ? latest : undefined)).pipe(
        Effect.repeat({
          until: (found) => found !== undefined,
          schedule: Schedule.spaced(Duration.millis(FRAME_POLL_MS)),
        }),
        Effect.timeoutOption(Duration.millis(waitMs)),
        Effect.map((found) => Option.getOrUndefined(found)),
      );

    const save = (origin: string) =>
      attempt(() => context.storageState({ indexedDB: true })).pipe(
        Effect.map((state) => `${JSON.stringify(stateOfSite(state, origin), null, 2)}\n`),
      );

    return { site, frame, input, save } satisfies SignInBrowser;
  });
