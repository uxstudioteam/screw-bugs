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
  SITE_ICON_BYTES_MAX,
  siteIconType,
  siteTitle,
  type SignInBrowser,
  type SignInFrame,
  type SignInSite,
} from '../core/index.js';
import type { SignInInput } from '../schema/index.js';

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

/** How long reading the app's title and icon may take in all; the view opens without them after. */
export const SIGN_IN_SITE_TIMEOUT_MS = 5_000;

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

/**
 * How the app at `origin` names itself (see `SignInSite`), from `page` once loaded: its title, and
 * the first icon its `<link rel="icon">` tags (or `/favicon.ico`) give that is a shown image type
 * of at most `SITE_ICON_BYTES_MAX`. Only from a page on `origin`: one that went on to another
 * site (such as GitHub's sign-in) gives no title, and only the app's `/favicon.ico` is tried.
 */
const readSite = (context: BrowserContext, page: Page, origin: string) =>
  Effect.gen(function* () {
    const onSite = URL.parse(page.url())?.origin === origin;
    const title = onSite
      ? siteTitle(yield* attempt(() => page.title()).pipe(Effect.orElseSucceed(() => '')))
      : undefined;
    const links = onSite
      ? yield* attempt(async () => {
          const hrefs: Array<string> = [];
          for (const link of await page.locator('link[rel~="icon" i][href]').all())
            hrefs.push((await link.getAttribute('href')) ?? '');
          return hrefs;
        }).pipe(Effect.orElseSucceed((): Array<string> => []))
      : [];
    const candidates = [...links, '/favicon.ico']
      .map((href) => URL.parse(href, page.url())?.href)
      .filter((href) => href !== undefined && /^https?:/.test(href))
      .slice(0, 4);
    let icon: string | undefined;
    for (const href of candidates) {
      icon = yield* attempt(async () => {
        const response = await context.request.get(href!, { maxRedirects: 3 });
        const type = siteIconType(response.headers()['content-type']);
        if (!response.ok() || type === undefined) return undefined;
        const body = await response.body();
        if (body.length === 0 || body.length > SITE_ICON_BYTES_MAX) return undefined;
        return `data:${type};base64,${body.toString('base64')}`;
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (icon !== undefined) break;
    }
    return { title, icon } satisfies SignInSite;
  }).pipe(
    Effect.timeoutOption(Duration.millis(SIGN_IN_SITE_TIMEOUT_MS)),
    Effect.map((site) =>
      Option.getOrElse(site, (): SignInSite => ({ title: undefined, icon: undefined })),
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
    const stream = async (page: Page) => {
      const before = cast;
      cast = undefined;
      await before?.detach().catch(() => undefined);
      if (page.isClosed() || page !== active) return;
      const session = await page.context().newCDPSession(page);
      cast = session;
      session.on('Page.screencastFrame', (frame: ScreencastFrame) => {
        session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
        if (cast !== session) return;
        latest = {
          seq: ++seq,
          jpeg: frame.data,
          width: Math.round(frame.metadata.deviceWidth),
          height: Math.round(frame.metadata.deviceHeight),
          url: page.url(),
        };
      });
      await session.send('Page.startScreencast', {
        format: 'jpeg',
        quality: FRAME_QUALITY,
        maxWidth: viewport.width,
        maxHeight: viewport.height,
        everyNthFrame: 1,
      });
    };

    /** Makes `page` the one shown and driven. */
    const activate = (page: Page) => {
      active = page;
      stream(page).catch(() => undefined);
    };

    context.on('page', (page) => {
      open.push(page);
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

    yield* attempt(() => stream(first));
    // A page that is slow or fails to load still opens: the person sees what it shows.
    yield* attempt(() => first.goto(url, { timeout: SIGN_IN_LOAD_TIMEOUT_MS })).pipe(Effect.ignore);
    const site = yield* readSite(context, first, URL.parse(url)?.origin ?? url);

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
