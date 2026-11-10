/*
 * Functions that run inside the page under test, through Playwright's `evaluate`, like those in
 * `capture.ts`: each is self-contained (no imports, no helpers from outside), and the page's
 * globals are reached through `globalThis`, since the project is built without DOM types.
 */

/** How `measureOnScreen` found an element, before `page.ts` decides what to record. */
export interface Measured {
  /** How much of its box shows on the screen, after clipping, from 0 to 1. */
  readonly shown: number;
  readonly problem?: 'clipped' | 'covered' | 'offscreen' | 'transparent';
  /** The element that clips, covers or fades it, described in a few words. */
  readonly by?: string;
  /** For `clipped`: whether what clips it scrolls on that axis (overflow auto or scroll). */
  readonly scrolls?: boolean;
  /**
   * For `offscreen`: nothing in its document clips it, only the page (or its frame's document)
   * is scrolled away from it, so scrolling the page brings it in.
   */
  readonly reachable?: boolean;
}

/**
 * Whether an element shows to a person looking at the screen, beyond what Playwright's `visible`
 * means (a box with a size, and not `visibility: hidden`):
 *
 * - How much of it is on the screen after every ancestor that clips it, the frames it is in and
 *   the viewport, as IntersectionObserver measures it (what Playwright's `toBeInViewport` uses).
 *   Less than `minPx` in either direction (or all of it, when it is smaller) is not on screen.
 *   Then why: the first ancestor that cuts it off (an ancestor clips only an element whose
 *   containing block is inside it, so a `position: fixed` element escapes every ancestor but one
 *   that holds fixed elements, such as one with `transform`, `filter` or `backdrop-filter`), or
 *   that it is outside the viewport.
 * - Not faded out: its opacity with its ancestors' below `minOpacity`.
 * - Not covered: at some point of a grid over the part on screen, `elementFromPoint` finds it, an
 *   element inside it, or an element around it (an inline element's box has gaps, and an element
 *   with `pointer-events: none` lets points through to what holds it). Another element there
 *   covers it only when it paints over it: a background at least `coverAlpha` opaque (with the
 *   opacity of what holds it), a background image, `backdrop-filter`, or an image, video, canvas,
 *   frame or form field. A transparent layer that only catches clicks, or a dim backdrop, does not.
 *
 * Elements are described by tag, role, `data-slot`, test ID and ARIA label; by their ID only
 * without the first three (libraries generate IDs that change every run), and by a few classes
 * only without any of those.
 * Reads only; changes nothing in the page.
 */
export const measureOnScreen = async (
  element: unknown,
  options: {
    readonly minPx: number;
    readonly minOpacity: number;
    readonly coverAlpha: number;
    readonly observeMs: number;
    readonly describeMax: number;
  },
): Promise<Measured> => {
  const g: any = globalThis;
  const el: any = element;
  const doc = el.ownerDocument;
  const win = doc.defaultView ?? g;
  const style = (n: any) => win.getComputedStyle(n);
  /*
   * The element a node shows inside, as it renders (the composed tree): the slot it is assigned
   * to, else its parent, else the host of the shadow root it is at the top of (or is). The same in
   * every page function here; each must stand alone.
   */
  const up = (node: any): any =>
    node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? node.host ?? null;
  const holds = (outer: any, inner: any) => {
    for (let n = inner; n; n = up(n)) if (n === outer) return true;
    return false;
  };
  const describe = (n: any): string => {
    const tag = String(n.localName ?? 'element');
    const attr = (name: string) => {
      const value = n.getAttribute?.(name);
      return typeof value === 'string' && value.trim() !== ''
        ? `[${name}="${value.trim().slice(0, 40)}"]`
        : '';
    };
    const named = attr('role') + attr('data-slot') + attr('data-testid');
    // An ID only when nothing steadier names it: libraries generate IDs that change every run.
    const id =
      named === '' && typeof n.id === 'string' && n.id !== '' ? `#${n.id.slice(0, 40)}` : '';
    let text = tag + id + named + attr('aria-label');
    if (text === tag) {
      const classes = Array.from((n.classList ?? []) as ArrayLike<string>)
        .filter((c) => c.length <= 30)
        .slice(0, 2);
      text += classes.map((c) => `.${c}`).join('');
    }
    return text.length > options.describeMax ? `${text.slice(0, options.describeMax - 1)}…` : text;
  };

  type Rect = { left: number; top: number; right: number; bottom: number };
  const box: Rect = el.getBoundingClientRect();
  const width = (r: Rect) => Math.max(0, r.right - r.left);
  const height = (r: Rect) => Math.max(0, r.bottom - r.top);
  const area = (r: Rect) => width(r) * height(r);
  const needX = Math.min(options.minPx, width(box));
  const needY = Math.min(options.minPx, height(box));
  const enough = (r: Rect) => width(r) >= needX && height(r) >= needY && area(r) > 0;
  const cut = (r: Rect, c: Rect, x: boolean, y: boolean): Rect => ({
    left: x ? Math.max(r.left, c.left) : r.left,
    right: x ? Math.min(r.right, c.right) : r.right,
    top: y ? Math.max(r.top, c.top) : r.top,
    bottom: y ? Math.min(r.bottom, c.bottom) : r.bottom,
  });

  // The part on the screen, from IntersectionObserver: through every clip and frame, in the
  // viewport of the element's own document. Without an answer in time, from the walk below.
  const observed: Rect | undefined = await new Promise((resolve) => {
    if (typeof win.IntersectionObserver !== 'function') return resolve(undefined);
    let observer: any;
    const timer = win.setTimeout(() => {
      observer?.disconnect();
      resolve(undefined);
    }, options.observeMs);
    observer = new win.IntersectionObserver((entries: Array<any>) => {
      observer.disconnect();
      win.clearTimeout(timer);
      const entry = entries[entries.length - 1];
      resolve(entry ? entry.intersectionRect : undefined);
    });
    observer.observe(el);
  });

  /*
   * Why it is not on screen: the first ancestor whose clip leaves too little of it, following its
   * containing blocks (an ancestor clips only what it holds as a containing block); else that it
   * lies outside the viewport. The page's root and body clip only as the viewport does.
   */
  const explain = (): Measured => {
    let rect: Rect = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    let position = style(el).position;
    for (let a = up(el); a && a !== doc.documentElement && a !== doc.body; a = up(a)) {
      if (a.nodeType !== 1) continue;
      const s = style(a);
      const holdsFixed =
        s.transform !== 'none' ||
        s.perspective !== 'none' ||
        s.filter !== 'none' ||
        (s.backdropFilter !== undefined && s.backdropFilter !== 'none') ||
        /paint|layout|strict|content/.test(s.contain ?? '') ||
        /transform|perspective|filter/.test(s.willChange ?? '') ||
        (s.containerType !== undefined && s.containerType !== 'normal');
      const contains =
        position === 'fixed'
          ? holdsFixed
          : position === 'absolute'
            ? s.position !== 'static' || holdsFixed
            : true;
      if (!contains) continue;
      position = s.position;
      if (s.display === 'inline' || s.display === 'contents') continue;
      const paint = /paint|strict|content/.test(s.contain ?? '');
      const x = paint || s.overflowX !== 'visible';
      const y = paint || s.overflowY !== 'visible';
      if (!x && !y) continue;
      const r = a.getBoundingClientRect();
      const left = r.left + a.clientLeft;
      const top = r.top + a.clientTop;
      const clip = { left, top, right: left + a.clientWidth, bottom: top + a.clientHeight };
      const next = cut(rect, clip, x, y);
      if (!enough(next)) {
        const alongX = width(next) < needX;
        const overflow = alongX ? s.overflowX : s.overflowY;
        return {
          shown: 0,
          problem: 'clipped',
          by: describe(a),
          ...(overflow === 'auto' || overflow === 'scroll' ? { scrolls: true } : {}),
        };
      }
      rect = next;
    }
    const viewport = {
      left: 0,
      top: 0,
      right: doc.documentElement.clientWidth,
      bottom: doc.documentElement.clientHeight,
    };
    if (!enough(cut(rect, viewport, true, true)))
      // A fixed element stays where it is however the page scrolls.
      return position === 'fixed'
        ? { shown: 0, problem: 'offscreen' }
        : { shown: 0, problem: 'offscreen', reachable: true };
    const own = style(el);
    if ((own.clipPath ?? 'none') !== 'none' || (own.clip ?? 'auto') !== 'auto')
      return { shown: 0, problem: 'clipped', by: `${describe(el)} itself (clip)` };
    // In its own document it shows; what cuts it off is around the frame it is in.
    return win !== win.top
      ? { shown: 0, problem: 'offscreen', by: 'its frame' }
      : { shown: 0, problem: 'clipped' };
  };

  const onScreen = observed ?? undefined;
  if (onScreen === undefined || !enough(onScreen)) {
    const why = explain();
    return { ...why, shown: onScreen && area(box) > 0 ? area(onScreen) / area(box) : 0 };
  }
  const shown = area(box) > 0 ? Math.min(1, area(onScreen) / area(box)) : 0;

  // Faded out with what holds it, and the frames it is in (those this page may read: a frame
  // from another origin hides its element).
  const outerFrame = (n: any): any => {
    try {
      return n.ownerDocument?.defaultView?.frameElement ?? null;
    } catch {
      return null;
    }
  };
  let opacity = 1;
  let faintest: any;
  let faintestOwn = 1;
  for (let n = el; n && n.nodeType === 1; n = up(n) ?? outerFrame(n)) {
    const own = Number.parseFloat(n.ownerDocument.defaultView.getComputedStyle(n).opacity);
    if (Number.isFinite(own)) {
      opacity *= own;
      if (own < faintestOwn) [faintest, faintestOwn] = [n, own];
    }
  }
  if (opacity < options.minOpacity)
    return {
      shown,
      problem: 'transparent',
      ...(faintest !== undefined ? { by: faintest === el ? 'itself' : describe(faintest) } : {}),
    };

  // Covered: an element that paints over every point of a grid on the part on screen.
  const alphaOf = (color: string): number => {
    if (color === 'transparent') return 0;
    const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
    if (slash) return Number(slash[1]) / (slash[2] === '%' ? 100 : 1);
    const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/.exec(color);
    return rgba ? Number(rgba[1]) : 1;
  };
  const replaced = new Set([
    'img',
    'video',
    'canvas',
    'iframe',
    'embed',
    'object',
    'svg',
    'input',
    'textarea',
    'select',
  ]);
  /**
   * The outermost element from `hit` up to what holds both that paints over the point `x`, `y`:
   * an element paints only inside its own box, whatever its children overflow onto.
   */
  const painter = (hit: any, x: number, y: number): any => {
    const chain: Array<any> = [];
    for (let n = hit; n && n.nodeType === 1 && !holds(n, el); n = up(n)) chain.push(n);
    let found: any;
    let opacityAbove = 1;
    for (let i = chain.length - 1; i >= 0; i--) {
      const n = chain[i];
      const s = style(n);
      const own = Number.parseFloat(s.opacity);
      opacityAbove *= Number.isFinite(own) ? own : 1;
      if (opacityAbove < options.minOpacity) break;
      const solid = opacityAbove >= options.coverAlpha;
      const r = n.getBoundingClientRect();
      if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
      if (
        (s.backdropFilter !== undefined && s.backdropFilter !== 'none') ||
        alphaOf(s.backgroundColor) * opacityAbove >= options.coverAlpha ||
        (solid && s.backgroundImage !== 'none') ||
        (solid && replaced.has(n.localName))
      ) {
        found = n;
        break;
      }
    }
    return found;
  };
  const root = typeof el.getRootNode === 'function' ? el.getRootNode() : doc;
  const at = typeof root.elementFromPoint === 'function' ? root : doc;
  let cover: any;
  for (const fy of [0.5, 1 / 6, 5 / 6])
    for (const fx of [0.5, 1 / 6, 5 / 6]) {
      const x = onScreen.left + width(onScreen) * fx;
      const y = onScreen.top + height(onScreen) * fy;
      const hit = at.elementFromPoint(x, y);
      if (!hit || holds(el, hit) || holds(hit, el)) return { shown };
      const over = painter(hit, x, y);
      if (over === undefined) return { shown };
      cover ??= over;
    }
  return { shown, problem: 'covered', by: describe(cover) };
};

/**
 * Why an element Playwright does not count as visible is so: `display: none` on it or on an
 * element around it, `content-visibility: hidden` around it, `visibility: hidden`, or no size.
 * Undefined when none of those says it.
 */
export const hiddenReason = (element: unknown, describeMax: number): string | undefined => {
  const g: any = globalThis;
  const el: any = element;
  const win = el.ownerDocument?.defaultView ?? g;
  const up = (node: any): any =>
    node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? node.host ?? null;
  const describe = (n: any): string => {
    const tag = String(n.localName ?? 'element');
    const attr = (name: string) => {
      const value = n.getAttribute?.(name);
      return typeof value === 'string' && value.trim() !== ''
        ? `[${name}="${value.trim().slice(0, 40)}"]`
        : '';
    };
    const named = attr('role') + attr('data-slot') + attr('data-testid');
    // An ID only when nothing steadier names it: libraries generate IDs that change every run.
    const id =
      named === '' && typeof n.id === 'string' && n.id !== '' ? `#${n.id.slice(0, 40)}` : '';
    let text = tag + id + named + attr('aria-label');
    if (text === tag) {
      const classes = Array.from((n.classList ?? []) as ArrayLike<string>)
        .filter((c) => c.length <= 30)
        .slice(0, 2);
      text += classes.map((c) => `.${c}`).join('');
    }
    return text.length > describeMax ? `${text.slice(0, describeMax - 1)}…` : text;
  };
  for (let n = el; n && n.nodeType === 1; n = up(n)) {
    const s = win.getComputedStyle(n);
    if (s.display === 'none') return `display: none on ${n === el ? 'it' : describe(n)}`;
    if (n !== el && s.contentVisibility === 'hidden')
      return `content-visibility: hidden on ${describe(n)}`;
  }
  const own = win.getComputedStyle(el);
  if (own.visibility === 'hidden' || own.visibility === 'collapse')
    return `visibility: ${own.visibility}`;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0)
    return `it has no size (${Math.round(rect.width)}×${Math.round(rect.height)} px)`;
  return undefined;
};
