/*
 * Functions that run inside the page under test, through Playwright's `evaluate`, for frames and
 * scrolling. Like those in `capture.ts`, each one is self-contained: no imports, no helpers from
 * outside. The project is built without DOM types; the page's globals are reached through
 * `globalThis`.
 */

/** An `<iframe>` element as `frameElementInfo` describes it; offsets and sizes in CSS pixels. */
export interface FrameElementInfo {
  readonly tag: string;
  readonly role?: string;
  readonly name?: string;
  readonly id?: string;
  readonly classes?: ReadonlyArray<string>;
  readonly testId?: string;
  readonly attrs?: Record<string, string>;
  readonly cutAttrs?: ReadonlyArray<string>;
  readonly omittedAttrs?: ReadonlyArray<string>;
  readonly moreAttrs?: boolean;
  readonly moreClasses?: boolean;
  readonly foreign?: boolean;
  /** The elements it is in, innermost first, as `PageNode`s without `parent`. */
  readonly ancestors: ReadonlyArray<{
    readonly tag: string;
    readonly id?: string;
    readonly classes?: ReadonlyArray<string>;
    readonly testId?: string;
    readonly attrs?: Record<string, string>;
    readonly cutAttrs?: ReadonlyArray<string>;
    readonly omittedAttrs?: ReadonlyArray<string>;
    readonly moreAttrs?: boolean;
    readonly moreClasses?: boolean;
    readonly foreign?: boolean;
  }>;
  readonly moreAncestors?: boolean;
  readonly visible: boolean;
  /** Its opacity with that of the elements around it in its document, as `captureState` reads it. */
  readonly opacity: number;
  /**
   * The part of its document's viewport not cut away by the elements around it that clip their
   * overflow, in CSS pixels of that viewport; missing when none of them does. Empty when one cuts
   * it away whole.
   */
  readonly clip?: { x: number; y: number; width: number; height: number };
  /** Where its document starts inside its box (border and padding), and its size there. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Its own layout size, to tell how much a CSS transform scales it on screen. */
  readonly offsetWidth: number;
  readonly offsetHeight: number;
}

/**
 * What a highlight can name an `<iframe>` by (its tag, role, title or ARIA label, ID, classes and
 * test ID, other attributes and the elements it is in, at most `ancestorsMax`), whether it is
 * visible, how transparent and how cut away it is, as `captureState` judges its own elements, and
 * where its document shows inside it.
 */
export const frameElementInfo = (
  element: unknown,
  options: {
    readonly attrsMax: number;
    readonly attrValueMax: number;
    readonly ancestorsMax: number;
  },
): FrameElementInfo => {
  const g: any = globalThis;
  const el: any = element;
  /*
   * What a selector may name of an element, as saved (the same as in `captureState`; each function must stand alone): its classes (at most 8), and its attributes
   * other than its ID, classes and test ID (saved as such), each value cut to `attrValueMax`
   * characters, at most `attrsMax`. Values never saved (`style`, `value`, event handlers…) and
   * those past the limit are named in `omittedAttrs`, and what was cut or left out is said, so
   * a selector that depends on it is never taken as matching or not.
   */
  const unsaved = new Set(['style', 'value', 'srcset', 'sizes', 'd', 'points']);
  const namedApart = new Set(['id', 'class', 'data-testid']);
  const savedOf = (node: any) => {
    const attrs: Record<string, string> = {};
    const cutAttrs: Array<string> = [];
    const omittedAttrs: Array<string> = [];
    let kept = 0;
    let moreAttrs = false;
    for (const attribute of Array.from(node.attributes as ArrayLike<any>)) {
      const name = String(attribute.name).toLowerCase();
      if (namedApart.has(name)) continue;
      const value = String(attribute.value);
      if (unsaved.has(name) || name.startsWith('on') || kept >= options.attrsMax) {
        if (omittedAttrs.length < options.attrsMax) omittedAttrs.push(name);
        else moreAttrs = true;
        continue;
      }
      attrs[name] = value.slice(0, options.attrValueMax);
      if (value.length > options.attrValueMax) cutAttrs.push(name);
      kept++;
    }
    const all = Array.from(node.classList as ArrayLike<string>);
    const classes = all.slice(0, 8);
    return {
      ...(classes.length > 0 ? { classes } : {}),
      ...(all.length > classes.length ? { moreClasses: true } : {}),
      ...(kept > 0 ? { attrs } : {}),
      ...(cutAttrs.length > 0 ? { cutAttrs } : {}),
      ...(omittedAttrs.length > 0 ? { omittedAttrs } : {}),
      ...(moreAttrs ? { moreAttrs: true } : {}),
      ...(node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ? { foreign: true } : {}),
    };
  };
  const describe = (node: any) => {
    const testId = node.getAttribute('data-testid');
    return {
      tag: String(node.tagName).toLowerCase(),
      ...(node.id ? { id: String(node.id) } : {}),
      ...(testId !== null ? { testId: String(testId) } : {}),
      ...savedOf(node),
    };
  };
  const ancestors = [];
  let up = el.parentElement;
  for (; up && ancestors.length < options.ancestorsMax; up = up.parentElement)
    ancestors.push(describe(up));
  const moreAncestors = up !== null && up !== undefined;
  const style = g.getComputedStyle(el);
  const px = (value: unknown) => Number.parseFloat(String(value)) || 0;
  const clean = (value: unknown): string | undefined => {
    const flat = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return flat ? flat.slice(0, 200) : undefined;
  };
  const role = clean(el.getAttribute('role'))?.split(' ')[0];
  const name = clean(el.getAttribute('aria-label')) ?? clean(el.getAttribute('title'));
  const testId = el.getAttribute('data-testid');
  const [padLeft, padTop] = [px(style.paddingLeft), px(style.paddingTop)];
  /*
   * The element a node shows inside, as it renders (the composed tree): the slot it is assigned
   * to, else its parent, else the host of the shadow root it is at the top of (or is). The same in every
   * page function here; each must stand alone. Opacity and clipping follow it.
   */
  const composedUp = (node: any): any =>
    node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? node.host ?? null;
  const doc = el.ownerDocument;
  let opacity = 1;
  for (let up = el; up && up !== doc.documentElement; up = composedUp(up)) {
    const own = Number.parseFloat(g.getComputedStyle(up).opacity);
    opacity *= Number.isFinite(own) ? own : 1;
  }
  // As in `captureState`: the page scrolls, so its root and body do not clip.
  let clip: { x: number; y: number; width: number; height: number } | undefined;
  for (let up = composedUp(el); up && up !== doc.body; up = composedUp(up)) {
    const around = g.getComputedStyle(up);
    if ([around.overflowX, around.overflowY].every((o: string) => o === 'visible')) continue;
    const r = up.getBoundingClientRect();
    const [left, top] = [Math.max(r.left, clip?.x ?? r.left), Math.max(r.top, clip?.y ?? r.top)];
    const right = Math.min(r.right, clip === undefined ? r.right : clip.x + clip.width);
    const bottom = Math.min(r.bottom, clip === undefined ? r.bottom : clip.y + clip.height);
    clip = { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }
  return {
    tag: String(el.tagName).toLowerCase(),
    ...(role !== undefined ? { role } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(el.id ? { id: String(el.id) } : {}),
    ...(testId !== null ? { testId: String(testId) } : {}),
    ...savedOf(el),
    ancestors,
    ...(moreAncestors ? { moreAncestors: true } : {}),
    visible:
      typeof el.checkVisibility === 'function'
        ? el.checkVisibility({ visibilityProperty: true })
        : style.visibility !== 'hidden',
    opacity,
    ...(clip !== undefined ? { clip } : {}),
    left: (Number(el.clientLeft) || 0) + padLeft,
    top: (Number(el.clientTop) || 0) + padTop,
    width: Math.max(0, (Number(el.clientWidth) || 0) - padLeft - px(style.paddingRight)),
    height: Math.max(0, (Number(el.clientHeight) || 0) - padTop - px(style.paddingBottom)),
    offsetWidth: Number(el.offsetWidth) || 0,
    offsetHeight: Number(el.offsetHeight) || 0,
  };
};

/**
 * Scrolls the document `root` (its `<html>` element) is in: to its top or bottom, or by `by` CSS
 * pixels down (negative: up), at once. Returns where it ended up.
 */
export const scrollDocument = (
  root: unknown,
  how: { readonly to?: 'top' | 'bottom'; readonly by?: number },
): number => {
  const doc = (root as any).ownerDocument;
  const win = doc.defaultView;
  const scroller = doc.scrollingElement ?? doc.documentElement;
  if (how.by !== undefined) win.scrollBy({ top: how.by, left: 0, behavior: 'instant' });
  else
    win.scrollTo({
      top: how.to === 'bottom' ? scroller.scrollHeight : 0,
      left: win.scrollX,
      behavior: 'instant',
    });
  return Number(win.scrollY) || 0;
};

/**
 * A short CSS selector that finds `element`, an `<iframe>`, and nothing else in its document, as a
 * person would write it: by its ID, test ID, name, title or ARIA label, else by a class (or a few),
 * else by its `src`, else as the only frame there. Its position among the frames is the last
 * resort (Playwright's `:nth-match`). Values longer than 60 characters are not used.
 */
export const frameSelector = (element: unknown): string => {
  const el: any = element;
  // Its document, or the shadow root it is in: selectors (Playwright's) reach into open ones.
  const doc = el.getRootNode?.() ?? el.ownerDocument;
  const tag = String(el.tagName).toLowerCase();
  const usable = (value: unknown): value is string =>
    typeof value === 'string' && value.trim() !== '' && value.length <= 60;
  const quoted = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const ident = /^-?[A-Za-z_][\w-]*$/;
  const tries: Array<string> = [];
  if (usable(el.id)) tries.push(ident.test(el.id) ? `#${el.id}` : `${tag}[id=${quoted(el.id)}]`);
  for (const attribute of ['data-testid', 'name', 'title', 'aria-label']) {
    const value = el.getAttribute(attribute);
    if (usable(value)) tries.push(`${tag}[${attribute}=${quoted(value)}]`);
  }
  const classes = Array.from(el.classList as ArrayLike<string>).filter(
    (name) => ident.test(name) && name.length <= 30,
  );
  for (const name of classes) tries.push(`${tag}.${name}`);
  if (classes.length > 1) tries.push(`${tag}.${classes.slice(0, 3).join('.')}`);
  const src = el.getAttribute('src');
  if (usable(src)) tries.push(`${tag}[src=${quoted(src)}]`);
  tries.push(tag);
  for (const selector of tries) {
    try {
      const all = doc.querySelectorAll(selector);
      if (all.length === 1 && all[0] === el) return selector;
    } catch {
      // Not a selector this browser takes; try the next.
    }
  }
  const same = Array.from(doc.querySelectorAll(tag) as ArrayLike<unknown>);
  return `:nth-match(${tag}, ${same.indexOf(el) + 1})`;
};
