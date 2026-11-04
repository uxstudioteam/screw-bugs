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

/** The input events the observer reports: a mouse press, and a key or an edit of a field. */
export const INPUT_EVENTS = [
  'pointerdown',
  'mousedown',
  'click',
  'keydown',
  'beforeinput',
  'input',
] as const;

interface InputEvent {
  readonly type: string;
  readonly isTrusted: boolean;
  readonly target: unknown;
  readonly clientX?: unknown;
  readonly clientY?: unknown;
}
type Listener = (event: InputEvent) => void;
interface Target {
  readonly addEventListener: (type: string, listener: Listener, capture: boolean) => void;
  readonly removeEventListener: (type: string, listener: Listener, capture: boolean) => void;
  readonly getBoundingClientRect?: () => { x: number; y: number; width: number; height: number };
}
interface World extends Target {
  readonly top: unknown;
  readonly innerWidth: number;
  readonly innerHeight: number;
  [binding: string]: unknown;
}

/**
 * Reports, through the binding named `binding`, each trusted input event of `types` that reached
 * its target in the main frame. Child frames are skipped: their events never reach this window.
 *
 * It listens on `window` in the capture phase, where an event arrives first, and there only arms
 * a one-time listener on the event's target; the event is reported from there. An event stopped
 * on the way (by Playwright itself, when something covers what it would click as it presses; or
 * by the page's own capture listeners) never reached the page's element and is not reported. The
 * point, viewport size and time are read at `window`, the target's box when the event reaches
 * it. Everything is caught: nothing it does can throw into the page, and the binding answers
 * nothing, so there is no promise to reject.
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
      const viewport = { width: world.innerWidth, height: world.innerHeight };
      const point =
        typeof event.clientX === 'number' && typeof event.clientY === 'number'
          ? { x: event.clientX, y: event.clientY }
          : {};
      const listener: Listener = (reached) => {
        if (reached !== event) return;
        try {
          disarm(event.type);
          const rect =
            typeof node.getBoundingClientRect === 'function'
              ? node.getBoundingClientRect()
              : undefined;
          const box =
            rect === undefined
              ? {}
              : { box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
          report(JSON.stringify({ type: event.type, at, ...point, viewport, ...box }));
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
