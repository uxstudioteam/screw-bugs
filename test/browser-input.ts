import { expect } from '@effect/vitest';
import { Effect } from 'effect';
import { type Browser as Chromium, chromium } from 'playwright-core';
import { findFfmpeg } from '../src/browser-playwright/launch.js';
import { launchArgs, newSession, widgetAtOrigin } from '../src/browser-playwright/page.js';
import { videoRecording } from '../src/browser-playwright/recorder.js';
import { type ActionTrace, type PageActionFailed } from '../src/core/index.js';
import { type Device, type Point } from '../src/schema/index.js';
import { fixtureUrl, pages } from './browser-fixture.js';

// Helpers for the tests of how input is recorded: sessions on served pages, and checks that
// recording changed nothing the page could notice.

/** Each page an action test opens is served at its own path, so it is a real document load. */
let actPages = 0;
export const servedPage = (html: string) => {
  const path = `/acted-${++actPages}`;
  pages[path] = `<!doctype html><title>Acted</title>${html}`;
  return `${fixtureUrl()}${path.slice(1)}`;
};
/**
 * Everything the page could notice, as its own code sees it. `got`: each event a capture
 * listener on window saw (input, focus, scrolling, selection, transitions and animations, page
 * errors), as `[type, clientX, clientY, when, target, detail]`. `seen`: what its observers gave
 * (mutations, resizes, intersections) and what it logged as an error, each in its own order.
 */
export const GOT = `<script>(() => {
  const got = (window.got = []);
  const seen = (window.seen = { mutation: [], resize: [], intersection: [], console: [] });
  const name = (n) => n === window ? 'window' : n === document ? 'document'
    : n && n.nodeType === 1 ? n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') : n ? n.nodeName : null;
  const detail = (e) => e.key ?? e.inputType ?? e.propertyName ?? e.animationName ?? (e.message || null);
  for (const type of [
    'pointerover', 'pointerenter', 'pointermove', 'pointerdown', 'pointerup', 'pointerout',
    'pointerleave', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'mouseover',
    'mouseenter', 'mousemove', 'mousedown', 'mouseup', 'mouseout', 'mouseleave', 'click',
    'dblclick', 'auxclick', 'contextmenu', 'wheel', 'dragstart', 'keydown', 'keypress', 'keyup',
    'beforeinput', 'input', 'change', 'select', 'submit', 'compositionstart', 'compositionend',
    'focus', 'blur', 'focusin', 'focusout', 'scroll', 'scrollend', 'resize', 'selectionchange',
    'transitionrun', 'transitionstart', 'transitionend', 'transitioncancel', 'animationstart',
    'animationiteration', 'animationend', 'animationcancel', 'error', 'unhandledrejection',
  ])
    addEventListener(type, (e) => got.push([type, e.clientX ?? null, e.clientY ?? null, Date.now(), name(e.target), detail(e)]), true);
  const error = console.error;
  console.error = (...args) => { seen.console.push(args.map(String).join(' ')); return error.apply(console, args) };
  new MutationObserver((records) => { for (const r of records) seen.mutation.push([r.type, name(r.target), r.attributeName, r.addedNodes.length, r.removedNodes.length]) })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const resize = new ResizeObserver((entries) => { for (const e of entries) seen.resize.push([name(e.target), Math.round(e.contentRect.width), Math.round(e.contentRect.height)]) });
  const intersection = new IntersectionObserver((entries) => { for (const e of entries) seen.intersection.push([name(e.target), e.isIntersecting]) });
  for (const e of document.querySelectorAll('*')) { resize.observe(e); intersection.observe(e) }
})()</script>`;

/** A session's video at `path` in `dir`, recorded with Playwright's ffmpeg (which must be there). */
export const recording = (dir: string, path: string) =>
  findFfmpeg.pipe(Effect.flatMap((ffmpeg) => videoRecording({ dir, path, ffmpeg: ffmpeg.path! })));

/**
 * A real browser for sessions on `device`, launched as runs launch theirs (`launchArgs`): the
 * installed Chrome, else Playwright's own. Boundary: Playwright promises.
 */
export const launchedFor = (device: Device) =>
  Effect.acquireRelease(
    Effect.tryPromise(() => {
      const args = [...launchArgs(device)];
      return chromium.launch({ channel: 'chrome', args }).catch(() => chromium.launch({ args }));
    }),
    (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
  );

/** A real browser for desktop sessions (see `launchedFor`). */
export const launched = launchedFor('desktop');

/**
 * A real video of a 320 x 200 page whose text changes every frame, about `ms` long, in `dir`:
 * its path. Boundary: Playwright's API is promises.
 */
export const recorded = (browser: Chromium, dir: string, ms: number) =>
  Effect.tryPromise(async () => {
    const context = await browser.newContext({
      recordVideo: { dir, size: { width: 320, height: 200 } },
      viewport: { width: 320, height: 200 },
    });
    const page = await context.newPage();
    await page.setContent(
      `<p id="t">Fixture</p><script>(function tick() {` +
        `t.textContent = 'Fixture ' + Math.round(performance.now()); requestAnimationFrame(tick) })()</script>`,
    );
    await page.waitForTimeout(ms);
    await context.close();
    return page.video()!.path();
  });

/**
 * A session on a real browser, on a served page made of `html`, with Playwright's own handle on
 * it to read what the page got. Without `observed`, the input it gets is not watched.
 *
 * With `settled`, the page gets no pointer events but the ones its steps cause. Chromium's
 * headless shell hovers the screen's origin, (0, 0), on the first page a tab loads, a moment
 * after it loads: always a `pointerover` and `mouseover` on the root, mostly a `pointermove`
 * and `mousemove` too, and sometimes neither, by how its tasks fall (more often in the first
 * tab of a browser just started). So the tab first loads an empty page and waits until that is
 * hovered; the page itself then gets none of it, as in Chrome, which never hovers there (and
 * would never answer the wait). Boundary: Playwright's API is promises.
 */
export const sessionOn = (
  html: string,
  observed = true,
  given?: Chromium,
  device: 'desktop' | 'mobile' = 'desktop',
  settled = false,
) =>
  Effect.gen(function* () {
    const browser = given ?? (yield* launched);
    const session = yield* newSession(browser, device, undefined, observed);
    const pw = browser.contexts().at(-1)!.pages()[0]!;
    if (settled && (yield* widgetAtOrigin(browser))) {
      yield* session.page.goto(servedPage(''));
      yield* Effect.tryPromise(() =>
        pw.waitForFunction(`document.documentElement.matches(':hover')`),
      );
    }
    yield* session.page.goto(servedPage(html));
    const read = <A>(expression: string) => Effect.tryPromise(() => pw.evaluate<A>(expression));
    return { session, read, pw, viewport: pw.viewportSize()! };
  });
export type On = Effect.Success<ReturnType<typeof sessionOn>>;

/** A step's outcome: what the action gave, or the message it failed with. */
export const outcome = (act: Effect.Effect<ActionTrace, PageActionFailed>) =>
  act.pipe(
    Effect.map((trace): { trace: ActionTrace; error: string | undefined } => ({
      trace,
      error: undefined,
    })),
    Effect.catchTag('PageActionFailed', (e) =>
      Effect.succeed({ trace: {} as ActionTrace, error: e.message }),
    ),
  );

/**
 * Where the page's selection and focus ended up: the selection's ends (each node as a path of
 * child indexes from the document) and type, the focused element, and every field's value and
 * selection.
 */
export const SELECTION = `(() => {
  const path = (n) => { const at = []; for (; n && n.parentNode; n = n.parentNode) at.unshift([...n.parentNode.childNodes].indexOf(n)); return n === document ? at.join('/') : null };
  const s = getSelection();
  return {
    anchor: [path(s.anchorNode), s.anchorOffset],
    focus: [path(s.focusNode), s.focusOffset],
    type: s.type,
    text: s.toString(),
    active: path(document.activeElement),
    fields: [...document.querySelectorAll('input, textarea')].map((e) => {
      let range = null;
      try { range = [e.selectionStart, e.selectionEnd, e.selectionDirection] } catch {}
      return [path(e), e.value, range];
    }),
  };
})()`;

/**
 * Runs `act` on a page made of `html` with the input watched, then again without, and checks
 * that the page got the same events at the same points, ended up with the same selection and
 * focus, and the step came out the same, so that recording changed nothing. Gives what it gave
 * with the input watched.
 */
export const unchanged = <A extends { readonly error: string | undefined }>(
  html: string,
  act: (on: On) => Effect.Effect<A, unknown>,
) =>
  Effect.gen(function* () {
    const browser = yield* launched;
    const runs = [];
    for (const observed of [true, false]) {
      const on = yield* sessionOn(html + GOT, observed, browser, 'desktop', true);
      const result = yield* act(on);
      const got = yield* on.read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
      const seen = yield* on.read<Record<string, ReadonlyArray<unknown>>>('seen');
      const selection = yield* on.read<unknown>(SELECTION);
      runs.push({ result, got, seen, selection, on });
    }
    const [watched, plain] = runs as [(typeof runs)[0], (typeof runs)[0]];
    expect(watched.result.error).toEqual(plain.result.error);
    // Every event, in order, on the same element at the same point; when is the page's own
    // business. Every observer record and logged error, the same. Scrolling's events are compared
    // apart, in their own order: the browser sends them in the animation frame after the scroll,
    // which falls before or after the input that follows it by timing alone (seen in CI: a click
    // on a button just scrolled to got its scroll events first in one run, last in the other).
    const selection = 'selectionchange';
    const scrolling = (type: unknown) => type === 'scroll' || type === 'scrollend';
    const shape = ([type, x, y, , ...rest]: ReadonlyArray<unknown>) => [type, x, y, ...rest];
    const events = (got: ReadonlyArray<ReadonlyArray<unknown>>) =>
      got.filter((e) => e[0] !== selection && !scrolling(e[0])).map(shape);
    const scrolls = (got: ReadonlyArray<ReadonlyArray<unknown>>) =>
      got.filter((e) => scrolling(e[0])).map(shape);
    expect(events(watched.got)).toEqual(events(plain.got));
    expect(scrolls(watched.got)).toEqual(scrolls(plain.got));
    expect(watched.seen).toEqual(plain.seen);
    // The selection and focus they ended with, exactly.
    expect(watched.selection).toEqual(plain.selection);
    // Which elements got a `selectionchange`, but not how many or when: the browser queues it
    // and merges those that come before it is sent, so their count varies between two runs
    // that are both unwatched (a fill gives its field two or three, by how its tasks fall).
    // What a page does with them is checked by what it shows (see the test of a page that
    // follows its selection, which waits for each step's to be sent so that its count is fixed).
    const selected = (got: ReadonlyArray<ReadonlyArray<unknown>>) =>
      [...new Set(got.filter((e) => e[0] === selection).map((e) => e[4]))].sort();
    expect(selected(watched.got)).toEqual(selected(plain.got));
    return { ...watched.result, got: watched.got, on: watched.on, plain: plain.on };
  });

/** The first event of `type` the page got: where and, in ms since the epoch, when. */
export const first = (got: ReadonlyArray<ReadonlyArray<unknown>>, type: string) => {
  const event = got.find((e) => e[0] === type)!;
  return { x: event[1] as number, y: event[2] as number, at: event[3] as number };
};
/** Within 2 px of where the page got its press. */
export const expectPressedAt = (point: Point | undefined, at: { x: number; y: number }) => {
  expect(point).toBeDefined();
  expect(Math.abs(point!.x - at.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(point!.y - at.y)).toBeLessThanOrEqual(2);
};
