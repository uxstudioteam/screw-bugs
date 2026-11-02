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
  readonly visible: boolean;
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
 * test ID), whether it is visible, and where its document shows inside it.
 */
export const frameElementInfo = (element: unknown): FrameElementInfo => {
  const g: any = globalThis;
  const el: any = element;
  const style = g.getComputedStyle(el);
  const px = (value: unknown) => Number.parseFloat(String(value)) || 0;
  const clean = (value: unknown): string | undefined => {
    const flat = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return flat ? flat.slice(0, 200) : undefined;
  };
  const role = clean(el.getAttribute('role'))?.split(' ')[0];
  const name = clean(el.getAttribute('aria-label')) ?? clean(el.getAttribute('title'));
  const testId = el.getAttribute('data-testid');
  const classes = Array.from(el.classList as ArrayLike<string>).slice(0, 8);
  const [padLeft, padTop] = [px(style.paddingLeft), px(style.paddingTop)];
  return {
    tag: String(el.tagName).toLowerCase(),
    ...(role !== undefined ? { role } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(el.id ? { id: String(el.id) } : {}),
    ...(classes.length > 0 ? { classes } : {}),
    ...(testId !== null ? { testId: String(testId) } : {}),
    visible:
      typeof el.checkVisibility === 'function'
        ? el.checkVisibility({ visibilityProperty: true })
        : style.visibility !== 'hidden',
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
