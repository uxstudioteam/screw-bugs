/*
 * Plain browser code: the input observer, run by CDP in an isolated world of the page under test
 * (`watchInput` in page.ts). Its source is sent as a string, so the function is self-contained: no
 * imports, no helpers from outside. The project is built without DOM types; the page's globals
 * are reached through `globalThis`.
 *
 * An isolated world shares the page's DOM but none of its JavaScript: page scripts cannot see
 * the observer's listeners, its globals or the binding it reports through, and cannot replace the
 * `Date`, `performance` or `JSON` it uses. It adds nothing to the DOM and never changes an event.
 */

/** The isolated world the observer runs in, and the name of the binding it reports through. */
export const INPUT_WORLD = 'screw-bugs-input';
export const INPUT_BINDING = '__screwBugsInput';

/**
 * The input events the observer reports: a mouse press and a key going down. Only these, because
 * a page cannot make a trusted one of them itself; in a session only Playwright's real input
 * (CDP `Input.dispatch*`) does. A page's `dispatchEvent` and `element.click()` make untrusted
 * events; activating a button with a key, clicking a label and submitting a form send a trusted
 * `click` but no press before it; `focus()` sends focus events; `document.execCommand` sends
 * trusted `beforeinput` and `input`, and so does setting a file input's files. So `click`,
 * `beforeinput` and `input` could come from the page while an action runs and are not taken: a
 * fill, and files set on an input directly, record no time or point at all.
 */
export const INPUT_EVENTS = ['pointerdown', 'mousedown', 'keydown'] as const;

interface InputEvent {
  readonly type: string;
  readonly isTrusted: boolean;
  readonly target: unknown;
  readonly clientX?: unknown;
  readonly clientY?: unknown;
  readonly screenX?: unknown;
  readonly screenY?: unknown;
}
type Listener = (event: InputEvent) => void;
interface Target {
  readonly addEventListener: (type: string, listener: Listener, capture: boolean) => void;
  readonly removeEventListener: (type: string, listener: Listener, capture: boolean) => void;
}
interface World extends Target {
  readonly top: unknown;
  readonly screenX: unknown;
  readonly screenY: unknown;
  readonly visualViewport: { readonly scale: unknown } | null;
  [binding: string]: unknown;
}

/**
 * Reports, through the binding named `binding`, each trusted input event of `types` that reached
 * its target in the main frame. Child frames are skipped: their events never reach this window.
 *
 * It listens on `window` in the capture phase, where an event arrives first, and there only arms
 * a one-time listener on the event's target; the event is reported from there. An event stopped
 * on the way (by Playwright itself, when something covers what it would click as it presses; or
 * by the page's own capture listeners) never reached the page's element and is not reported.
 *
 * Where it pressed is given as the event's `screenX` and `screenY`: on the widget the page is drawn
 * in, in CSS pixels of the viewport Playwright set, which is what the video shows. `clientX` and
 * `clientY` are in the page's layout viewport instead, which the video shows scaled and moved
 * whenever the visual viewport is: a mobile page without a viewport meta tag laid out 980 wide on
 * a phone, or one zoomed in. Sent along to check the screen point against: `clientX`, `clientY`,
 * the visual viewport's `scale`, and the window's own `screenX` and `screenY` (where Playwright's
 * emulation puts the widget on the screen; see `framePoint` in page.ts).
 *
 * It does nothing a page could notice, not even in timing: it reads only the event's own plain
 * fields (`type`, `isTrusted`, `target`, `clientX`, `clientY`, `screenX`, `screenY`, which the
 * browser fixed when it made the event), the window's `screenX` and `screenY`, the visual
 * viewport's `scale`, and the clock. None of these makes the browser bring its style or layout up
 * to date mid-dispatch, which starts and cancels CSS transitions the page's own listeners set off
 * (tested: the visual viewport's offsets and size, and CDP's `Page.getLayoutMetrics`, all do). So
 * no element boxes, no `offsetX` or `layerX`, no computed style, no `visualViewport.offsetLeft`.
 * It writes nothing to the DOM. Everything is caught: nothing it does can throw into the page, and
 * the binding answers nothing, so there is no promise to reject.
 */
export const observeInput = (binding: string, types: ReadonlyArray<string>): void => {
  const world = globalThis as unknown as World;
  const send = world[binding];
  // Out of sight of the world's own globals too; the function itself is kept.
  delete world[binding];
  if (typeof send !== 'function' || world.top !== globalThis) return;
  const report = send as (payload: string) => void;
  /** The target listener armed for each type, removed when the next event of it comes. */
  const armed = new Map<string, { node: Target; listener: Listener }>();
  const disarm = (type: string) => {
    const was = armed.get(type);
    if (was === undefined) return;
    armed.delete(type);
    was.node.removeEventListener(type, was.listener, true);
  };
  const onWindow: Listener = (event) => {
    try {
      // Only the browser's own events: a page's `dispatchEvent` makes untrusted ones.
      if (!event.isTrusted) return;
      disarm(event.type);
      const node = event.target as Target | null;
      if (node === null || node === (world as Target) || typeof node !== 'object') return;
      if (typeof node.addEventListener !== 'function') return;
      // Now is when the browser dispatched it to the page: this listener was added before any of
      // the page's, so it runs first. Not the event's `timeStamp`, which is when the input was
      // made, possibly long before, while the page was busy. On a clock the page cannot change.
      const at = Date.now();
      const numbers = {
        x: event.screenX,
        y: event.screenY,
        clientX: event.clientX,
        clientY: event.clientY,
        scale: world.visualViewport?.scale,
        windowX: world.screenX,
        windowY: world.screenY,
      };
      const point = Object.values(numbers).every((n) => typeof n === 'number') ? numbers : {};
      const listener: Listener = (reached) => {
        if (reached !== event) return;
        try {
          disarm(event.type);
          report(JSON.stringify({ type: event.type, at, ...point }));
        } catch {
          // Nothing reported.
        }
      };
      node.addEventListener(event.type, listener, true);
      armed.set(event.type, { node, listener });
    } catch {
      // Nothing reported.
    }
  };
  for (const type of types) world.addEventListener(type, onWindow, true);
};

/** The script that sets up `observeInput` in each new document's isolated world. */
export const inputObserverSource = `(${observeInput.toString()})(${JSON.stringify(INPUT_BINDING)}, ${JSON.stringify(INPUT_EVENTS)});`;
