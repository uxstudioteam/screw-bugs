/*
 * Functions that run inside the page under test, through Playwright's `evaluate`. Playwright sends
 * their source to the page, so each one is self-contained: no imports, no helpers from outside.
 * The project is built without DOM types; the page's globals are reached through `globalThis`.
 */

/** An element as `captureState` returns it: a `Candidate` with its box in CSS pixels. */
export interface CapturedCandidate {
  readonly tag: string;
  readonly role?: string;
  readonly name?: string;
  readonly text?: string;
  readonly label?: string;
  readonly alt?: string;
  readonly src?: string;
  readonly href?: string;
  readonly id?: string;
  readonly classes?: ReadonlyArray<string>;
  readonly testId?: string;
  readonly attrs?: Record<string, string>;
  readonly cutAttrs?: ReadonlyArray<string>;
  readonly omittedAttrs?: ReadonlyArray<string>;
  readonly moreAttrs?: boolean;
  readonly moreClasses?: boolean;
  readonly foreign?: boolean;
  readonly up?: number;
  readonly upCut?: boolean;
  readonly box: { x: number; y: number; width: number; height: number };
  readonly content?: { x: number; y: number; width: number; height: number };
  readonly parent?: number;
  readonly visible?: boolean;
}

/** An element that holds a kept one, as `captureState` saves it: a `PageNode`. */
export interface CapturedNode {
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
  readonly parent?: number;
}

/** What `captureState` found but did not keep; the `Truncated` of the screenshot's page state. */
export interface CapturedTruncation {
  readonly found: number;
  readonly complete: boolean;
  readonly unsaved: Record<string, number>;
  readonly nested: ReadonlyArray<number>;
}

/**
 * The elements a highlight may name, as they are now: interactive elements, headings, labelled
 * fields and elements with a role, test ID or ARIA label first, then blocks of visible text, at
 * most `max`, in page order. Boxes are in CSS pixels: from the top left of the page for a
 * full-page screenshot, of the viewport otherwise. Also the device pixel ratio and scroll offsets.
 * When it found more than it kept, or the page was too big to look at whole, `truncated` says so,
 * with how many elements not kept share each key (as `candidateKeys` makes them) of a kept one.
 * Also the visual viewport (`visual`: its scale and offset in the layout), as `VisualViewport`
 * says, which boxes in the layout show through. Each element's `content` is where its visible text and images are, as in `contentOf`. An
 * element that is there but not seen (see `seen`) is kept with `visible: false`. In a frame,
 * `opacity` is that of its `<iframe>` with what is around it (see `frameElementInfo`), so an
 * element is seen through it. Images get their alternative text and source, links their absolute
 * address, each cut to `urlMax` characters (a `data:` URL to its type). For CSS selectors, each
 * element gets at most `attrsMax` of its attributes (as `Attributes` says which), and the
 * elements that hold kept ones are saved too, at most `nodesMax`, each with the one it is in.
 */
export const captureState = (options: {
  readonly fullPage: boolean;
  readonly max: number;
  readonly textMax: number;
  readonly urlMax: number;
  readonly attrsMax: number;
  readonly attrValueMax: number;
  readonly nodesMax: number;
  readonly opacity?: number;
}) => {
  const g: any = globalThis;
  const doc = g.document;
  const unread = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe']);
  /*
   * Visible text the way it reads: text in separate boxes (blocks, flex and grid items, inline
   * blocks, line breaks) kept apart by a space, as innerText would not for inline blocks. Stops
   * once it has `max` characters. The same walk as in `nearText`; each function must stand alone.
   */
  const textOf = (root: any, max: number): string => {
    const parts: Array<string> = [];
    let length = 0;
    const walk = (node: any, shown: boolean): void => {
      if (length > max) return;
      if (node.nodeType === 3) {
        if (shown) {
          parts.push(node.data);
          length += node.data.length;
        }
        return;
      }
      if (node.nodeType !== 1 || unread.has(node.localName)) return;
      if (node.localName === 'br') {
        parts.push(' ');
        return;
      }
      const style = g.getComputedStyle(node);
      const contents = style.display === 'contents';
      if (!contents && (node.checkVisibility ? !node.checkVisibility() : style.display === 'none'))
        return;
      const apart = style.display !== 'inline' && !contents;
      if (apart) parts.push(' ');
      for (const child of Array.from(node.childNodes as ArrayLike<any>))
        walk(child, style.visibility === 'visible');
      if (apart) parts.push(' ');
    };
    walk(root, true);
    return parts.join('').replace(/\s+/g, ' ').trim();
  };
  const clean = (value: unknown): string | undefined => {
    const flat = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return flat ? flat.slice(0, options.textMax) : undefined;
  };
  const inputRoles: Record<string, string> = {
    checkbox: 'checkbox',
    radio: 'radio',
    button: 'button',
    submit: 'button',
    reset: 'button',
    image: 'button',
    range: 'slider',
    number: 'spinbutton',
    search: 'searchbox',
  };
  const tagRoles: Record<string, string> = {
    button: 'button',
    summary: 'button',
    h1: 'heading',
    h2: 'heading',
    h3: 'heading',
    h4: 'heading',
    h5: 'heading',
    h6: 'heading',
    textarea: 'textbox',
    nav: 'navigation',
    main: 'main',
    dialog: 'dialog',
    li: 'listitem',
    ul: 'list',
    ol: 'list',
    table: 'table',
    form: 'form',
    p: 'paragraph',
  };
  const roleOf = (el: any, tag: string): string | undefined => {
    const explicit = clean(el.getAttribute('role'))?.split(' ')[0];
    if (explicit) return explicit;
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : undefined;
    if (tag === 'input') {
      const type = String(el.getAttribute('type') ?? 'text').toLowerCase();
      return type === 'hidden' ? undefined : (inputRoles[type] ?? 'textbox');
    }
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'img') return el.getAttribute('alt') === '' ? undefined : 'img';
    return tagRoles[tag];
  };
  const byIds = (ids: unknown) =>
    typeof ids === 'string'
      ? clean(
          ids
            .split(/\s+/)
            .map((id) => {
              const el = doc.getElementById(id);
              // A label may be hidden from view and still name the element.
              return el ? textOf(el, options.textMax) || String(el.textContent ?? '') : '';
            })
            .join(' '),
        )
      : undefined;
  const isField = (tag: string) => tag === 'input' || tag === 'textarea' || tag === 'select';
  const labelOf = (el: any, tag: string) =>
    isField(tag)
      ? (clean(
          Array.from(el.labels ?? [])
            .map((label: any) => textOf(label, options.textMax))
            .join(' '),
        ) ??
        byIds(el.getAttribute('aria-labelledby')) ??
        clean(el.getAttribute('aria-label')))
      : undefined;
  const nameOf = (el: any, tag: string, label: string | undefined) =>
    clean(el.getAttribute('aria-label')) ??
    byIds(el.getAttribute('aria-labelledby')) ??
    (isField(tag)
      ? ['submit', 'button', 'reset'].includes(el.type)
        ? clean(el.value)
        : (label ?? clean(el.getAttribute('placeholder')) ?? clean(el.getAttribute('title')))
      : tag === 'img'
        ? clean(el.getAttribute('alt'))
        : (clean(textOf(el, options.textMax)) ?? clean(el.getAttribute('title'))));
  /*
   * An image's alternative text: the `alt` of an `<img>`, `<area>` or image button, else for an
   * element with role img or an `<svg>`, its ARIA label or its `<title>`. The same as in
   * `mediaFacts`; each function must stand alone.
   */
  const altOf = (el: any, tag: string, role: string | undefined): string | undefined => {
    if (tag === 'img' || tag === 'area' || (tag === 'input' && el.type === 'image'))
      return clean(el.getAttribute('alt'));
    if (role !== 'img' && tag !== 'svg') return undefined;
    const title = tag === 'svg' ? el.querySelector(':scope > title') : null;
    return (
      clean(el.getAttribute('aria-label')) ??
      byIds(el.getAttribute('aria-labelledby')) ??
      clean(title?.textContent)
    );
  };
  const shortUrl = (value: unknown): string | undefined => {
    const url = typeof value === 'string' ? value.trim() : '';
    if (!url) return undefined;
    return url.startsWith('data:')
      ? `${url.slice(0, Math.min(url.indexOf(',') + 1 || 40, 60))}…`
      : url.slice(0, options.urlMax);
  };
  const srcOf = (el: any, tag: string) =>
    tag === 'img'
      ? shortUrl(el.currentSrc || el.src)
      : tag === 'input'
        ? shortUrl(el.src)
        : undefined;
  const hrefOf = (el: any, tag: string) =>
    (tag === 'a' || tag === 'area') && el.hasAttribute('href')
      ? shortUrl(String(el.href))
      : undefined;
  /** An `<svg>` is read only when it is an image with a name, such as a logo. */
  const namedSvg = (el: any) =>
    el.getAttribute('role') === 'img' ||
    el.hasAttribute('aria-label') ||
    el.hasAttribute('aria-labelledby');
  /*
   * What a selector may name of an element, as saved (the same as in `frameElementInfo`; each function must stand alone): its classes (at most 8), and its attributes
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
  const ownText = (el: any) =>
    Array.from(el.childNodes as ArrayLike<any>).some(
      (node: any) => node.nodeType === 3 && String(node.textContent).trim() !== '',
    );
  const skip = new Set(['script', 'style', 'noscript', 'template', 'br', 'svg', 'path', 'iframe']);
  const visible = (el: any, rect: any) =>
    rect.width > 0 &&
    rect.height > 0 &&
    (typeof el.checkVisibility === 'function'
      ? el.checkVisibility({ visibilityProperty: true })
      : g.getComputedStyle(el).visibility !== 'hidden');

  /*
   * Where an element's visible text and images are, in CSS pixels of the viewport: the union of
   * its text's and its images' and fields' boxes. A wide element's text may be centred,
   * right-aligned or right-to-left. Undefined when it has none, or too much to look at quickly.
   * The same as `contentOf`; each function must stand alone.
   */
  const replaced = new Set([
    'img',
    'svg',
    'video',
    'canvas',
    'picture',
    'iframe',
    'embed',
    'object',
    'input',
    'select',
    'textarea',
    'meter',
    'progress',
  ]);
  const unseen = new Set(['script', 'style', 'noscript', 'template']);
  const contentOf = (root: any) => {
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    let budget = 200;
    const add = (r: any) => {
      if (r.width <= 0 && r.height <= 0) return;
      [left, top] = [Math.min(left, r.left), Math.min(top, r.top)];
      [right, bottom] = [Math.max(right, r.right), Math.max(bottom, r.bottom)];
    };
    const range = doc.createRange();
    const walk = (node: any): boolean => {
      if (--budget < 0) return false;
      if (node.nodeType === 3) {
        if (String(node.data).trim() === '') return true;
        range.selectNodeContents(node);
        add(range.getBoundingClientRect());
        return true;
      }
      if (node.nodeType !== 1 || unseen.has(node.localName)) return true;
      if (
        node !== root &&
        !node.checkVisibility?.({ visibilityProperty: true }) &&
        g.getComputedStyle(node).display !== 'contents'
      )
        return true;
      if (node !== root && replaced.has(node.localName)) {
        add(node.getBoundingClientRect());
        return true;
      }
      for (const child of Array.from(node.childNodes as ArrayLike<any>))
        if (!walk(child)) return false;
      return true;
    };
    if (!walk(root) || right <= left || bottom <= top) return undefined;
    return { x: left, y: top, width: right - left, height: bottom - top };
  };

  /*
   * Whether an element can be seen, beyond having a size and `visibility: visible` (elements
   * without those are not kept at all): not almost transparent with its ancestors' opacity (as a
   * section that fades in on scroll is until it does), and not cut away whole by an ancestor that
   * clips its overflow. The page itself scrolls, so its root and body do not clip here. A frame's
   * document is seen through its `<iframe>`: through its opacity, too.
   */
  /*
   * The element a node shows inside, as it renders (the composed tree): the slot it is assigned
   * to, else its parent, else the host of the shadow root it is at the top of (or is). The same in every
   * page function here; each must stand alone. Opacity and clipping follow it.
   */
  const composedUp = (node: any): any =>
    node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? node.host ?? null;
  const opacities = new Map<any, number>();
  const opacityOf = (el: any): number => {
    if (!el || el === doc.documentElement) return options.opacity ?? 1;
    const known = opacities.get(el);
    if (known !== undefined) return known;
    const own = Number.parseFloat(g.getComputedStyle(el).opacity);
    const value = (Number.isFinite(own) ? own : 1) * opacityOf(composedUp(el));
    opacities.set(el, value);
    return value;
  };
  const clips = (style: any) =>
    [style.overflowX, style.overflowY].some((o: string) => o !== 'visible');
  const seen = (el: any, rect: any) => {
    if (opacityOf(el) < 0.1) return false;
    for (let up = composedUp(el); up && up !== doc.body; up = composedUp(up)) {
      if (!clips(g.getComputedStyle(up))) continue;
      const r = up.getBoundingClientRect();
      if (
        rect.right <= r.left ||
        rect.left >= r.right ||
        rect.bottom <= r.top ||
        rect.top >= r.bottom
      )
        return false;
    }
    return true;
  };

  // Every element, those in open shadow roots too (after the page's own, root by root).
  const all: Array<any> = [];
  const roots: Array<any> = doc.body ? [doc.body] : [];
  for (let i = 0; i < roots.length; i++)
    for (const el of Array.from(roots[i].querySelectorAll('*') as ArrayLike<any>)) {
      all.push(el);
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }
  const found: Array<{
    el: any;
    tag: string;
    role: string | undefined;
    rect: any;
    first: boolean;
  }> = [];
  // A page with a huge DOM is looked at only as far as this; what is beyond is rarely on screen.
  const scanMax = 8000;
  for (let i = 0; i < Math.min(all.length, scanMax); i++) {
    const el = all[i];
    const tag = String(el.tagName).toLowerCase();
    if (skip.has(tag) && !(tag === 'svg' && namedSvg(el))) continue;
    const role = roleOf(el, tag);
    const first =
      role !== undefined ||
      tag === 'label' ||
      el.hasAttribute('data-testid') ||
      el.hasAttribute('aria-label');
    if (!first && !ownText(el)) continue;
    const rect = el.getBoundingClientRect();
    if (!visible(el, rect)) continue;
    found.push({ el, tag, role, rect, first });
  }
  const firsts = found.filter((f) => f.first).length;
  let blocks = Math.max(0, options.max - firsts);
  let kept = found.filter((f) => f.first || blocks-- > 0);
  if (kept.length > options.max) kept = kept.slice(0, options.max);

  const [dx, dy] = options.fullPage ? [g.scrollX, g.scrollY] : [0, 0];
  const index = new Map<any, number>();
  kept.forEach((f, i) => index.set(f.el, i));
  /** The elements that hold kept ones, outer ones first; each saved once. */
  const nodes: Array<CapturedNode> = [];
  const nodeIndex = new Map<any, number>();
  const nodeOf = (el: any): number | undefined => {
    const chain: Array<any> = [];
    let up = el;
    for (; up && up.nodeType === 1 && !nodeIndex.has(up); up = up.parentElement) chain.push(up);
    let parent = up ? nodeIndex.get(up) : undefined;
    for (const node of chain.reverse()) {
      if (nodes.length >= options.nodesMax) return undefined;
      const testId = node.getAttribute('data-testid');
      nodes.push({
        tag: String(node.tagName).toLowerCase(),
        ...(node.id ? { id: String(node.id) } : {}),
        ...(testId !== null ? { testId: String(testId) } : {}),
        ...savedOf(node),
        ...(parent !== undefined ? { parent } : {}),
      });
      parent = nodes.length - 1;
      nodeIndex.set(node, parent);
    }
    return parent;
  };
  /** What a highlight matches an element by. */
  const describe = (el: any, tag: string, role: string | undefined) => {
    const label = labelOf(el, tag);
    const name = role === undefined ? undefined : nameOf(el, tag, label);
    const text = isField(tag) ? undefined : clean(textOf(el, options.textMax));
    const testId = el.getAttribute('data-testid');
    const alt = altOf(el, tag, role);
    return { label, name, text, alt, testId: testId === null ? undefined : String(testId) };
  };
  // The keys of `candidateKeys` in src/schema; the two must make the same strings.
  const matchText = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const keysOf = (c: {
    role?: string | undefined;
    name?: string | undefined;
    text?: string | undefined;
    label?: string | undefined;
    alt?: string | undefined;
    id?: string | undefined;
    testId?: string | undefined;
  }) => [
    ...(c.role !== undefined ? [JSON.stringify(['role', matchText(c.role)])] : []),
    ...(c.role !== undefined && c.name !== undefined
      ? [JSON.stringify(['role', matchText(c.role), matchText(c.name)])]
      : []),
    ...(c.text !== undefined ? [JSON.stringify(['text', matchText(c.text)])] : []),
    ...(c.label !== undefined ? [JSON.stringify(['label', matchText(c.label)])] : []),
    ...(c.alt !== undefined ? [JSON.stringify(['alt', matchText(c.alt)])] : []),
    ...(c.id !== undefined ? [JSON.stringify(['id', c.id])] : []),
    ...(c.testId !== undefined ? [JSON.stringify(['testId', c.testId])] : []),
  ];
  const candidates = kept.map(({ el, tag, role, rect }) => {
    let parent: number | undefined;
    for (let up = el.parentElement; up && parent === undefined; up = up.parentElement)
      parent = index.get(up);
    const { label, name, text, alt, testId } = describe(el, tag, role);
    const content = contentOf(el);
    const src = srcOf(el, tag);
    const href = hrefOf(el, tag);
    const up = el.parentElement ? nodeOf(el.parentElement) : undefined;
    return {
      tag,
      ...(role !== undefined ? { role } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(alt !== undefined ? { alt } : {}),
      ...(src !== undefined ? { src } : {}),
      ...(href !== undefined ? { href } : {}),
      ...(el.id ? { id: String(el.id) } : {}),
      ...(testId !== undefined ? { testId } : {}),
      ...savedOf(el),
      ...(up !== undefined ? { up } : {}),
      // An element it is in could not be saved, so selectors cannot see all it is in.
      ...(up === undefined && el.parentElement ? { upCut: true } : {}),
      box: { x: rect.left + dx, y: rect.top + dy, width: rect.width, height: rect.height },
      ...(content !== undefined
        ? { content: { ...content, x: content.x + dx, y: content.y + dy } }
        : {}),
      ...(parent !== undefined ? { parent } : {}),
      ...(seen(el, rect) ? {} : { visible: false }),
    } satisfies CapturedCandidate;
  });

  const dropped = found.filter((f) => !index.has(f.el));
  let truncated: CapturedTruncation | undefined;
  if (dropped.length > 0 || all.length > scanMax) {
    const keys = new Set(candidates.flatMap(keysOf));
    const unsaved: Record<string, number> = {};
    const nested = new Set<number>();
    for (const { el, tag, role } of dropped) {
      const id = el.id ? String(el.id) : undefined;
      for (const key of keysOf({ role, id, ...describe(el, tag, role) }))
        if (keys.has(key)) unsaved[key] = (unsaved[key] ?? 0) + 1;
      if (role === undefined) continue;
      for (let up = el.parentElement; up; up = up.parentElement) {
        const at = index.get(up);
        const holder = at === undefined ? undefined : candidates[at];
        if (
          at !== undefined &&
          holder?.role !== undefined &&
          matchText(holder.role) === matchText(role)
        )
          nested.add(at);
      }
    }
    truncated = {
      found: found.length,
      complete: all.length <= scanMax,
      unsaved,
      nested: [...nested].sort((a, b) => a - b),
    };
  }
  /*
   * The visual viewport the boxes above show in: on a phone, what of the layout the screen shows,
   * and at what scale. Read last, in this same call, so it is of the same moment as they are.
   * Measuring it brings style and layout up to date, as measuring the boxes does: the screenshot
   * this is read for does that anyway (the boxes here, the frames' elements, and taking the image
   * itself), so it changes nothing a page could notice that the screenshot does not.
   */
  const view = g.visualViewport;
  return {
    scale: Number(g.devicePixelRatio) || 1,
    scrollX: Number(g.scrollX) || 0,
    scrollY: Number(g.scrollY) || 0,
    candidates,
    nodes,
    ...(truncated !== undefined ? { truncated } : {}),
    ...(view ? { visual: { scale: view.scale, x: view.offsetLeft, y: view.offsetTop } } : {}),
  };
};

/**
 * Scrolls through the whole page, a viewport at a time, and back to where it was, so that what a
 * page shows only once it is scrolled to (sections that fade in, lazy images, counters) is there
 * for a full-page screenshot. At most `steps` viewports, `stepMs` apart; then waits for images
 * still loading while `budgetMs` from the start allows, and gives what came in, once it has
 * scrolled back, `settleMs` to finish (such as a fade-in). Never takes longer than `budgetMs` and a frame or two.
 * Smooth scrolling of the page is turned off meanwhile, so each step lands at once.
 */
export const revealPage = async (options: {
  readonly steps: number;
  readonly stepMs: number;
  readonly settleMs: number;
  readonly budgetMs: number;
}): Promise<void> => {
  const g: any = globalThis;
  const doc = g.document;
  const root = doc.scrollingElement ?? doc.documentElement;
  if (!root) return;
  const start = g.performance.now();
  const left = () => options.budgetMs - (g.performance.now() - start);
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => g.setTimeout(resolve, Math.max(0, Math.min(ms, left()))));
  const frame = () =>
    new Promise<void>((resolve) => {
      g.requestAnimationFrame(() => resolve());
      g.setTimeout(resolve, 50);
    });
  const [x, y] = [g.scrollX, g.scrollY];
  const smooth = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  try {
    const step = Math.max(1, g.innerHeight * 0.85);
    for (
      let i = 1;
      i <= options.steps &&
      left() > options.settleMs &&
      g.scrollY + g.innerHeight < root.scrollHeight - 1;
      i++
    ) {
      g.scrollTo(x, Math.min(i * step, root.scrollHeight));
      await frame();
      await sleep(options.stepMs);
    }
    const images = Array.from(doc.images as ArrayLike<any>);
    while (images.some((img) => !img.complete) && left() > options.settleMs) await sleep(50);
  } finally {
    g.scrollTo(x, y);
    root.style.scrollBehavior = smooth;
  }
  await frame();
  await sleep(options.settleMs);
};

/**
 * Which of `elements` (counting from 0) is the first that is none of `seen`, or -1. Plain loops
 * and `===` only, so nothing the page changed on its prototypes is called.
 */
export const firstUnseen = (elements: ReadonlyArray<unknown>, seen: ReadonlyArray<unknown>) => {
  for (let i = 0; i < elements.length; i++) {
    let old = false;
    for (let j = 0; j < seen.length; j++) if (elements[i] === seen[j]) old = true;
    if (!old) return i;
  }
  return -1;
};

/**
 * The visible text around an element: its own, or that of the nearest of its first few ancestors
 * with enough to read, on one line and cut to `max` characters. Text in separate boxes is kept
 * apart by a space, as in `captureState`. For the start of the page's text, pass `body`.
 */
export const nearText = (element: unknown, max: number): string | undefined => {
  const g: any = globalThis;
  const unread = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe']);
  const textOf = (root: any): string => {
    const parts: Array<string> = [];
    let length = 0;
    const walk = (node: any, shown: boolean): void => {
      if (length > max) return;
      if (node.nodeType === 3) {
        if (shown) {
          parts.push(node.data);
          length += node.data.length;
        }
        return;
      }
      if (node.nodeType !== 1 || unread.has(node.localName)) return;
      if (node.localName === 'br') {
        parts.push(' ');
        return;
      }
      const style = g.getComputedStyle(node);
      const contents = style.display === 'contents';
      if (!contents && (node.checkVisibility ? !node.checkVisibility() : style.display === 'none'))
        return;
      const apart = style.display !== 'inline' && !contents;
      if (apart) parts.push(' ');
      for (const child of Array.from(node.childNodes as ArrayLike<any>))
        walk(child, style.visibility === 'visible');
      if (apart) parts.push(' ');
    };
    walk(root, true);
    return parts.join('').replace(/\s+/g, ' ').trim();
  };
  let node: any = element;
  let text = textOf(node);
  for (let up = 0; up < 4 && node?.parentElement && text.length < 40; up++) {
    node = node.parentElement;
    text = textOf(node);
  }
  return text.slice(0, max) || undefined;
};

/**
 * Where an element's visible text and images are, relative to the top left of its own box, in CSS
 * pixels: the union of its text's and its images' and fields' boxes, as `captureState` saves
 * them. Undefined when it has none, or too much to look at quickly.
 */
export const contentOf = (
  element: unknown,
): { x: number; y: number; width: number; height: number } | undefined => {
  const g: any = globalThis;
  const doc = g.document;
  const root: any = element;
  const unseen = new Set(['script', 'style', 'noscript', 'template']);
  const replaced = new Set([
    'img',
    'svg',
    'video',
    'canvas',
    'picture',
    'iframe',
    'embed',
    'object',
    'input',
    'select',
    'textarea',
    'meter',
    'progress',
  ]);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  let budget = 200;
  const add = (r: any) => {
    if (r.width <= 0 && r.height <= 0) return;
    [left, top] = [Math.min(left, r.left), Math.min(top, r.top)];
    [right, bottom] = [Math.max(right, r.right), Math.max(bottom, r.bottom)];
  };
  const range = doc.createRange();
  const walk = (node: any): boolean => {
    if (--budget < 0) return false;
    if (node.nodeType === 3) {
      if (String(node.data).trim() === '') return true;
      range.selectNodeContents(node);
      add(range.getBoundingClientRect());
      return true;
    }
    if (node.nodeType !== 1 || unseen.has(node.localName)) return true;
    if (
      node !== root &&
      !node.checkVisibility?.({ visibilityProperty: true }) &&
      g.getComputedStyle(node).display !== 'contents'
    )
      return true;
    if (node !== root && replaced.has(node.localName)) {
      add(node.getBoundingClientRect());
      return true;
    }
    for (const child of Array.from(node.childNodes as ArrayLike<any>))
      if (!walk(child)) return false;
    return true;
  };
  if (!walk(root) || right <= left || bottom <= top) return undefined;
  const own = root.getBoundingClientRect();
  return { x: left - own.left, y: top - own.top, width: right - left, height: bottom - top };
};

/** An image or link as `mediaFacts` returns it: an `ImageFact` or a `LinkFact`. */
export interface MediaFacts {
  readonly images: ReadonlyArray<{ alt?: string; src?: string; width: number; height: number }>;
  readonly links: ReadonlyArray<{ text?: string; href: string }>;
}

/**
 * The images and links visible in the document, in page order, at most `max` of each: images with
 * their alternative text (as `captureState` reads it), source and size in CSS pixels, links with
 * their text and absolute address. Texts are cut to `textMax` characters, addresses to `urlMax`
 * (a `data:` URL to its type).
 */
export const mediaFacts = (options: {
  readonly max: number;
  readonly textMax: number;
  readonly urlMax: number;
}): MediaFacts => {
  const g: any = globalThis;
  const doc = g.document;
  const clean = (value: unknown): string | undefined => {
    const flat = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return flat ? flat.slice(0, options.textMax) : undefined;
  };
  const byIds = (ids: unknown) =>
    typeof ids === 'string'
      ? clean(
          ids
            .split(/\s+/)
            .map((id) => String(doc.getElementById(id)?.textContent ?? ''))
            .join(' '),
        )
      : undefined;
  const shortUrl = (value: unknown): string | undefined => {
    const url = typeof value === 'string' ? value.trim() : '';
    if (!url) return undefined;
    return url.startsWith('data:')
      ? `${url.slice(0, Math.min(url.indexOf(',') + 1 || 40, 60))}…`
      : url.slice(0, options.urlMax);
  };
  const shown = (el: any) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      (typeof el.checkVisibility === 'function'
        ? el.checkVisibility({ visibilityProperty: true })
        : g.getComputedStyle(el).visibility !== 'hidden') &&
      rect
    );
  };
  const images: Array<{ alt?: string; src?: string; width: number; height: number }> = [];
  const links: Array<{ text?: string; href: string }> = [];
  // Those in open shadow roots too, after the page's own.
  const wanted = 'img, input[type=image], svg, [role=img], a[href], area[href]';
  const all: Array<any> = [];
  const roots: Array<any> = doc.body ? [doc.body] : [];
  for (let i = 0; i < roots.length; i++)
    for (const el of Array.from(roots[i].querySelectorAll('*') as ArrayLike<any>)) {
      if (el.matches(wanted)) all.push(el);
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }
  for (let i = 0; i < Math.min(all.length, 4000); i++) {
    if (images.length >= options.max && links.length >= options.max) break;
    const el = all[i];
    const tag = String(el.tagName).toLowerCase();
    if ((tag === 'a' || tag === 'area') && links.length < options.max) {
      const rect = shown(el);
      const href = shortUrl(String(el.href));
      if (!rect || href === undefined) continue;
      const text =
        clean(el.getAttribute('aria-label')) ??
        clean(el.innerText) ??
        clean(el.querySelector('img[alt]')?.getAttribute('alt'));
      links.push({ ...(text !== undefined ? { text } : {}), href });
      continue;
    }
    if (tag === 'a' || tag === 'area' || images.length >= options.max) continue;
    const role = el.getAttribute('role');
    if (tag === 'svg' && role !== 'img' && !el.hasAttribute('aria-label')) continue;
    // Decorative images, with an empty alt, are no one's content.
    if (tag === 'img' && el.getAttribute('alt') === '') continue;
    const rect = shown(el);
    if (!rect) continue;
    const title = tag === 'svg' ? el.querySelector(':scope > title') : null;
    const alt =
      tag === 'img' || tag === 'input'
        ? clean(el.getAttribute('alt'))
        : (clean(el.getAttribute('aria-label')) ??
          byIds(el.getAttribute('aria-labelledby')) ??
          clean(title?.textContent));
    const src =
      tag === 'img'
        ? shortUrl(el.currentSrc || el.src)
        : tag === 'input'
          ? shortUrl(el.src)
          : undefined;
    images.push({
      ...(alt !== undefined ? { alt } : {}),
      ...(src !== undefined ? { src } : {}),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  }
  return { images, links };
};

/**
 * Whether `root` (an element, or a document's `<html>`) shows anything yet: visible text, or a
 * visible image, video, canvas or field, itself included, in open shadow roots too. An `<iframe>`
 * does not count: what it shows is its own document's. Seen as `findText` sees, with `opacity`
 * that of the `<iframe>` its document is in. Before it shows something, an absence of text proves
 * nothing.
 */
export const hasContent = (root: unknown, options: { readonly opacity: number }): boolean => {
  const g: any = globalThis;
  const top: any = root;
  const doc = top.ownerDocument;
  /*
   * The element a node shows inside, as it renders (the composed tree): the slot it is assigned
   * to, else its parent, else the host of the shadow root it is at the top of (or is). The same in every
   * page function here; each must stand alone. Opacity and clipping follow it.
   */
  const up = (node: any): any =>
    node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? node.host ?? null;
  const opacities = new Map<any, number>();
  const opacityOf = (el: any): number => {
    if (!el || el === doc.documentElement) return options.opacity;
    const known = opacities.get(el);
    if (known !== undefined) return known;
    const own = Number.parseFloat(g.getComputedStyle(el).opacity);
    const value = (Number.isFinite(own) ? own : 1) * opacityOf(up(el));
    opacities.set(el, value);
    return value;
  };
  const seen = (el: any) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      (typeof el.checkVisibility === 'function'
        ? el.checkVisibility({ visibilityProperty: true })
        : g.getComputedStyle(el).visibility !== 'hidden') &&
      opacityOf(el) >= 0.1
    );
  };
  const media = 'img, svg, video, canvas, picture, input, select, textarea, [role=img]';
  if (top.matches?.(media) && seen(top)) return true;
  // The root and every open shadow root inside it, each read on its own.
  const scopes: Array<any> = [top];
  let checked = 0;
  for (let i = 0; i < scopes.length && checked < 20_000; i++) {
    const scope = scopes[i];
    if (scope.shadowRoot) scopes.push(scope.shadowRoot);
    const walker = doc.createTreeWalker(scope, 5);
    for (let node = walker.nextNode(); node && checked < 20_000; node = walker.nextNode()) {
      checked++;
      if (node.nodeType === 1) {
        if (node.shadowRoot) scopes.push(node.shadowRoot);
        if (node.matches(media) && seen(node)) return true;
      } else if (String(node.data).trim() !== '') {
        // Seen through what it shows in, its slot included.
        const holder = up(node);
        if (holder && seen(holder)) return true;
      }
    }
  }
  return false;
};

/** Where `findText` found its text: as visible text, an image's alt text or an ARIA label. */
export interface FoundText {
  readonly as: 'text' | 'alt' | 'label';
  /** The text, alt text or label that holds it, around it and cut to `max` characters. */
  readonly value: string;
  /** Where it is, as a short selector such as `.clients` or `#about`; missing when nothing says. */
  readonly near?: string;
}

/**
 * What `findText` came to: the text was found, it was not, or the document could not be read
 * whole (it is too big), so that it cannot be said that it is not there.
 */
export type TextSearch =
  | ({ readonly _tag: 'found' } & FoundText)
  | { readonly _tag: 'absent' }
  | { readonly _tag: 'incomplete'; readonly reason: string };

/**
 * Looks for `text` (case-insensitive, whitespace collapsed, as `getByText` matches) in what `root`
 * shows, `root` itself included: its visible text, the alt text of its visible images (and the
 * ARIA label or `<title>` of those with role img, such as an `<svg>` logo), and the ARIA labels of
 * its visible elements. Open shadow roots are read as they render: a host shows its shadow root,
 * a `<slot>` what is assigned to it. Visible as `captureState` judges it: with a size, not hidden,
 * and not almost transparent with what is around it (`opacity` is that of the `<iframe>` the
 * document is in). Text in frames inside it is not looked at here. When the document is bigger
 * than it reads (`nodesMax` nodes of text, `labelsMax` labelled elements), it says so rather than
 * "absent". `root` may be a shadow root itself: a closed one, which only CDP can hand over.
 */
export const findText = (
  root: unknown,
  options: {
    readonly text: string;
    readonly max: number;
    readonly opacity: number;
    readonly nodesMax: number;
    readonly labelsMax: number;
  },
): TextSearch => {
  const g: any = globalThis;
  const top: any = root;
  const doc = top.ownerDocument;
  const norm = (value: unknown) =>
    String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const want = norm(options.text);
  if (want === '') return { _tag: 'absent' };
  const unread = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe']);
  /*
   * The element a node shows inside, as it renders (the composed tree): the slot it is assigned
   * to, else its parent, else the host of the shadow root it is at the top of (or is). The same in every
   * page function here; each must stand alone. Opacity and clipping follow it.
   */
  const up = (node: any): any =>
    node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? node.host ?? null;
  const opacities = new Map<any, number>();
  const opacityOf = (el: any): number => {
    if (!el || el === doc.documentElement) return options.opacity;
    const known = opacities.get(el);
    if (known !== undefined) return known;
    const own = Number.parseFloat(g.getComputedStyle(el).opacity);
    const value = (Number.isFinite(own) ? own : 1) * opacityOf(up(el));
    opacities.set(el, value);
    return value;
  };
  const SEEN = 0.1;
  const visible = (el: any) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      (typeof el.checkVisibility === 'function'
        ? el.checkVisibility({ visibilityProperty: true })
        : g.getComputedStyle(el).visibility !== 'hidden') &&
      opacityOf(el) >= SEEN
    );
  };
  /** The part of `value` around where `want` is in it, at most `max` characters. */
  const around = (value: string) => {
    const flat = value.replace(/\s+/g, ' ').trim();
    if (flat.length <= options.max) return flat;
    const at = Math.max(0, flat.toLowerCase().indexOf(want));
    const start = Math.max(0, Math.min(at - 15, flat.length - options.max + 1));
    const cut = flat.slice(start, start + options.max - 1);
    return `${start > 0 ? '…' : ''}${cut}${start + options.max - 1 < flat.length ? '…' : ''}`;
  };
  /** The nearest element around `el` (itself included) a person would name the place by. */
  const landmarks = new Set([
    'header',
    'footer',
    'nav',
    'main',
    'aside',
    'section',
    'form',
    'dialog',
  ]);
  const ident = /^-?[A-Za-z_][\w-]*$/;
  const nearOf = (el: any): string | undefined => {
    for (let at = el, depth = 0; at && depth < 8; at = up(at), depth++) {
      const tag = String(at.tagName).toLowerCase();
      if (tag === 'body' || tag === 'html') return undefined;
      if (at.id && ident.test(at.id)) return `#${at.id}`;
      const testId = at.getAttribute('data-testid');
      if (testId) return `[data-testid="${String(testId).slice(0, 40)}"]`;
      const name = Array.from(at.classList as ArrayLike<string>).find(
        (c) => ident.test(c) && c.length <= 30,
      );
      if (name !== undefined) return `.${name}`;
      if (landmarks.has(tag)) return tag;
    }
    return undefined;
  };
  /** The nodes an element shows, as it renders: its open shadow root's, a slot's assigned ones. */
  const shownChildren = (node: any): ArrayLike<any> => {
    if (node.shadowRoot) return node.shadowRoot.childNodes;
    if (node.localName === 'slot' && typeof node.assignedNodes === 'function') {
      const assigned = node.assignedNodes({ flatten: true });
      return assigned.length > 0 ? assigned : node.childNodes;
    }
    return node.childNodes;
  };

  // Visible text, read the way it reads (as in `captureState`), each character with its node.
  const chars: Array<string> = [];
  const owners: Array<any> = [];
  const push = (value: string, owner: any) => {
    for (const ch of value) {
      if (/\s/.test(ch)) {
        if (chars.length > 0 && chars[chars.length - 1] !== ' ') {
          chars.push(' ');
          owners.push(owner);
        }
        continue;
      }
      for (const lower of ch.toLowerCase()) {
        chars.push(lower);
        owners.push(owner);
      }
    }
  };
  let budget = options.nodesMax;
  const walk = (node: any, shown: boolean, opacity: number): void => {
    if (--budget < 0) return;
    if (node.nodeType === 3) {
      if (shown && opacity >= SEEN) push(String(node.data), node);
      return;
    }
    // A shadow root handed in itself (a closed one, see `watchText`): what it holds, as its host.
    if (node.nodeType === 11) {
      for (const child of Array.from(node.childNodes as ArrayLike<any>))
        walk(child, shown, opacity);
      return;
    }
    if (node.nodeType !== 1 || unread.has(node.localName)) return;
    if (node.localName === 'br') return push(' ', node);
    const style = g.getComputedStyle(node);
    const contents = style.display === 'contents';
    if (!contents && (node.checkVisibility ? !node.checkVisibility() : style.display === 'none'))
      return;
    const own = Number.parseFloat(style.opacity);
    const through = opacity * (Number.isFinite(own) ? own : 1);
    // Opacity only falls further down: nothing inside is seen either.
    if (through < SEEN) return;
    const apart = style.display !== 'inline' && !contents;
    if (apart) push(' ', node);
    for (const child of Array.from(shownChildren(node)))
      walk(child, style.visibility === 'visible', through);
    if (apart) push(' ', node);
  };
  const start = top.localName === 'html' ? (doc.body ?? top) : top;
  // A shadow root shows as its host does: text right inside it is hidden when the host is.
  const host = start.nodeType === 11 ? start.host : undefined;
  walk(
    start,
    host ? g.getComputedStyle(host).visibility === 'visible' : true,
    opacityOf(up(start)),
  );
  const at = chars.join('').indexOf(want);
  if (at >= 0) {
    const owner = owners[at];
    const first = owner.nodeType === 1 ? owner : up(owner);
    // Up to the element whose own text holds all of it, when it runs across several.
    let holder = first;
    for (let el = first, step = 0; el && step < 6; el = up(el), step++)
      if (norm(el.innerText).includes(want)) {
        holder = el;
        break;
      }
    const text = String(holder?.innerText ?? '');
    const value = around(norm(text).includes(want) ? text : options.text);
    const near = holder ? nearOf(holder) : undefined;
    return { _tag: 'found', as: 'text', value, ...(near !== undefined ? { near } : {}) };
  }
  if (budget < 0)
    return {
      _tag: 'incomplete',
      reason: `it holds more than ${options.nodesMax} elements and text nodes, more than are read`,
    };

  // Alt text and labels, which hold no text of their own; the root's own, and in shadow roots.
  const byIds = (el: any, ids: unknown) => {
    if (typeof ids !== 'string') return '';
    const where = el.getRootNode?.() ?? doc;
    return ids
      .split(/\s+/)
      .map((id) =>
        String(
          // Called on what holds it, so it keeps its receiver: a shadow root, else the document.
          (
            (typeof where.getElementById === 'function' ? where.getElementById(id) : null) ??
            doc.getElementById(id)
          )?.textContent ?? '',
        ),
      )
      .join(' ');
  };
  const selector =
    'img[alt], area[alt], input[type=image][alt], [aria-label], [aria-labelledby], svg';
  const labelled: Array<any> = top.matches?.(selector) ? [top] : [];
  // The root, then every open shadow root found in what was read so far.
  const roots: Array<any> = [top, ...(top.shadowRoot ? [top.shadowRoot] : [])];
  for (let i = 0; i < roots.length; i++) {
    for (const el of Array.from(roots[i].querySelectorAll('*') as ArrayLike<any>)) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (el.matches(selector)) labelled.push(el);
    }
    if (labelled.length > options.labelsMax)
      return {
        _tag: 'incomplete',
        reason: `it holds more than the ${options.labelsMax} images and labelled elements that are read`,
      };
  }
  for (const el of labelled) {
    const tag = String(el.localName);
    const image =
      tag === 'img' ||
      tag === 'area' ||
      tag === 'input' ||
      tag === 'svg' ||
      el.getAttribute('role') === 'img';
    const title = tag === 'svg' ? el.querySelector(':scope > title') : null;
    const value =
      tag === 'img' || tag === 'area' || tag === 'input'
        ? String(el.getAttribute('alt') ?? '')
        : String(el.getAttribute('aria-label') ?? '') ||
          byIds(el, el.getAttribute('aria-labelledby')) ||
          String(title?.textContent ?? '');
    if (!norm(value).includes(want) || !visible(el)) continue;
    const near = nearOf(up(el) ?? el);
    return {
      _tag: 'found',
      as: image ? 'alt' : 'label',
      value: around(value),
      ...(near !== undefined ? { near } : {}),
    };
  }
  return { _tag: 'absent' };
};
