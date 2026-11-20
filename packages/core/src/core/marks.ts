import {
  ATTR_VALUE_MAX,
  ATTRS_MAX,
  type Box,
  type Candidate,
  candidateKey,
  type ElementTarget,
  elementOf,
  type Findings,
  type FixEvidence,
  type Highlight,
  framesOf,
  matchText,
  type PageNode,
  type PlacedMark,
  type Region,
  type Shot,
  type ShotFrame,
  type ShotPage,
  type Target,
  type Truncated,
} from '../schema/index.js';
import {
  type CssElement,
  parseSelector,
  type Selector,
  SUPPORTED_CSS,
  selectorKey,
  selectorMatches,
  usesAncestors,
} from './css.js';
import { clipBox } from './labels.js';
import { describeFrames, describeTarget } from './steps.js';

/*
 * Placing the agent's highlights. A highlight names an element the way a step does; it is looked
 * up, in pure code, among the elements saved with its screenshot (`ShotPage`). Only an element
 * that matches unambiguously gets a box; anything else is reported in words. Never a guess.
 */

/** Where a highlight's element is on a screenshot, or why it has no box. */
export type Resolution =
  | {
      readonly _tag: 'found';
      readonly box: Box;
      readonly content?: Box;
      /** Other matches left out as not on the screenshot, in words (see `PlacedMark.ignored`). */
      readonly ignored?: string;
    }
  | { readonly _tag: 'missing'; readonly reason: string }
  | { readonly _tag: 'ambiguous'; readonly reason: string };

const norm = matchText;

/** Anything that may be matched like an element: a candidate, a saved frame or a saved node. */
interface Named {
  readonly tag: string;
  readonly id?: string | undefined;
  readonly classes?: ReadonlyArray<string> | undefined;
  readonly testId?: string | undefined;
  readonly attrs?: Readonly<Record<string, string>> | undefined;
  readonly cutAttrs?: ReadonlyArray<string> | undefined;
  readonly omittedAttrs?: ReadonlyArray<string> | undefined;
  readonly moreAttrs?: boolean | undefined;
  readonly moreClasses?: boolean | undefined;
  readonly foreign?: boolean | undefined;
}

/**
 * An element as `css.ts` matches it, with the element it is in from `parent`, and what of it was
 * not saved whole. Its ID and test ID are saved whole; its `class` attribute is its saved classes.
 */
const cssElement = (
  el: Named,
  parent: () => CssElement | undefined,
  parentCut = false,
): CssElement => ({
  tag: el.tag,
  id: el.id,
  classes: el.classes,
  classesCut: el.moreClasses,
  attributesCut: el.moreAttrs,
  foreign: el.foreign,
  attribute: (name) => {
    if (name === 'id') return el.id === undefined ? undefined : { value: el.id };
    if (name === 'data-testid') return el.testId === undefined ? undefined : { value: el.testId };
    if (name === 'class')
      return el.classes === undefined
        ? el.moreClasses === true
          ? { value: '', cut: true }
          : undefined
        : { value: el.classes.join(' '), cut: el.moreClasses };
    const value = el.attrs?.[name];
    if (value !== undefined) return { value, cut: el.cutAttrs?.includes(name) };
    return el.omittedAttrs?.includes(name) === true ? 'unsaved' : undefined;
  },
  parent,
  parentCut,
});

/** A saved node (`ShotPage.nodes`), with the ones it is in. */
const nodeElement = (nodes: ReadonlyArray<PageNode>, index: number): CssElement | undefined => {
  const node = nodes[index];
  return node === undefined
    ? undefined
    : cssElement(node, () =>
        node.parent === undefined ? undefined : nodeElement(nodes, node.parent),
      );
};

/** A candidate as a selector sees it, with the saved elements it is in. */
const candidateElement = (c: Candidate, page: ShotPage): CssElement =>
  cssElement(
    c,
    () =>
      c.up === undefined || page.nodes === undefined ? undefined : nodeElement(page.nodes, c.up),
    c.upCut === true,
  );

/** An `<iframe>` saved with a screenshot as a selector sees it, with what it is in. */
const frameElement = (frame: ShotFrame): CssElement => {
  const ancestors = frame.ancestors ?? [];
  const at = (depth: number): CssElement | undefined => {
    const node = ancestors[depth];
    return node === undefined
      ? undefined
      : cssElement(
          node,
          () => at(depth + 1),
          depth === ancestors.length - 1 && frame.moreAncestors === true,
        );
  };
  return cssElement(frame, () => at(0), ancestors.length === 0 && frame.moreAncestors === true);
};

/** A target's CSS selector parsed, or why it cannot be checked against `page`, in words. */
const selectorOf = (
  target: ElementTarget,
  page: ShotPage,
  frames: boolean,
): { readonly selector?: Selector; readonly problem?: string } => {
  if (target.css === undefined) return {};
  const parsed = parseSelector(target.css);
  const whose = frames ? "the frame's CSS selector" : 'the CSS selector';
  if (parsed._tag === 'unsupported')
    return {
      problem: `${parsed.reason.replace(/^the CSS selector/, whose)}; highlights take ${SUPPORTED_CSS}, or a role, text, label or alt`,
    };
  const saved = frames
    ? (page.frames ?? []).some((f) => f.ancestors !== undefined)
    : page.nodes !== undefined;
  if (usesAncestors(parsed.selector) && !saved)
    return {
      problem: `${whose} names what the element is in, which this screenshot's page state does not hold (it was saved by an older version); name the element itself`,
    };
  return { selector: parsed.selector };
};

/** Whether `c` matches, and whether exactly (the whole name or text, not just part of it). */
const matchOf = (
  target: ElementTarget,
  c: Candidate | ShotFrame,
  css: Selector | undefined,
  element: () => CssElement,
): 'exact' | 'partial' | 'unsure' | undefined => {
  const by = (have: string | undefined, want: string) => {
    const [h, w] = [norm(have), norm(want)];
    return h === w ? 'exact' : h.includes(w) ? 'partial' : undefined;
  };
  if (target.role !== undefined) {
    if (norm(c.role) !== norm(target.role)) return undefined;
    return target.name === undefined ? 'exact' : by(c.name, target.name);
  }
  if (target.text !== undefined) return 'text' in c ? by(c.text, target.text) : undefined;
  if (target.label !== undefined) return 'label' in c ? by(c.label, target.label) : undefined;
  if (target.alt !== undefined) return 'alt' in c ? by(c.alt, target.alt) : undefined;
  if (css === undefined) return undefined;
  const matches = selectorMatches(css, element());
  return matches === true ? 'exact' : matches === undefined ? 'unsure' : undefined;
};

/** Why a selector is not matched when whether it matches depends on what was not saved whole. */
const notSavedWhole = (whose: string) =>
  `${whose} depends on an attribute value, attribute, class or enclosing element that was not saved whole with the screenshot (values are cut to ${ATTR_VALUE_MAX} characters, at most ${ATTRS_MAX} attributes and 8 classes are kept), so it cannot be told what it matches; name it by role, text, label or alt, or by what was saved whole`;

/**
 * The key (see `candidateKey`) that any element matching `target` exactly has, when there is one
 * that `Truncated.unsaved` counts: for a CSS selector, only one of a single `#id` or test ID.
 */
const exactKey = (target: ElementTarget, css: Selector | undefined): string | undefined => {
  if (target.role !== undefined)
    return target.name === undefined
      ? candidateKey.role(target.role)
      : candidateKey.roleName(target.role, target.name);
  if (target.text !== undefined) return candidateKey.text(target.text);
  if (target.label !== undefined) return candidateKey.label(target.label);
  if (target.alt !== undefined) return candidateKey.alt(target.alt);
  const key = css === undefined ? undefined : selectorKey(css);
  if (key === undefined) return undefined;
  return 'id' in key ? candidateKey.id(key.id) : candidateKey.testId(key.testId);
};

/**
 * Why the one saved element that matches might not be the only element that does, on a page
 * where not every element was saved; undefined when it provably is. Only an exact match can be
 * proven: an unsaved element that matches exactly too has the same key, and is counted. One that
 * matches only partly loses to the exact match, unless it is inside it (the innermost match
 * wins). Inside, its text is part of the match's text, so it matches exactly too; a name need not
 * be, so a saved element with an unsaved one of its role inside (`nested`) is not proven.
 */
const doubt = (
  target: ElementTarget,
  css: Selector | undefined,
  match: { readonly index: number; readonly how: 'exact' | 'partial' },
  truncated: Truncated,
  saved: number,
): string | undefined => {
  if (!truncated.complete)
    return 'this page was too big for all its elements to be looked at, so it cannot be told apart for sure';
  const cut = `only ${saved} of this page's ${truncated.found} elements were saved with the screenshot`;
  const key = exactKey(target, css);
  if (match.how !== 'exact' || key === undefined)
    return `${cut}, so only an exact name, text, label, alt text, #id or test ID can be told apart; name it exactly`;
  const others = truncated.unsaved[key] ?? 0;
  if (others > 0)
    return `${cut}, and ${others} more ${others === 1 ? 'element that was not saved matches' : 'elements that were not saved match'} too; name it more precisely`;
  if (target.role !== undefined && truncated.nested.includes(match.index))
    return `${cut}, and an element inside it that was not saved could match too; name it more precisely`;
  return undefined;
};

const sameBox = (a: Box, b: Box) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The part of `box` on an image of `width` × `height`, or undefined when none of it is. */
export const clampBox = (box: Box, width: number, height: number): Box | undefined => {
  const x0 = Math.max(0, box.x);
  const y0 = Math.max(0, box.y);
  const x1 = Math.min(width, box.x + box.width);
  const y1 = Math.min(height, box.y + box.height);
  const round = (n: number) => Math.round(n * 100) / 100;
  return x1 - x0 > 0 && y1 - y0 > 0
    ? { x: round(x0), y: round(y0), width: round(x1 - x0), height: round(y1 - y0) }
    : undefined;
};

/**
 * The part of an element's `content` (its text and images) inside its `box`, which is already on
 * the image; undefined when it has none there, or none was saved.
 */
export const contentWithin = (content: Box | undefined, box: Box): Box | undefined => {
  if (content === undefined) return undefined;
  const part = clipBox(content, box);
  const round = (n: number) => Math.round(n * 100) / 100;
  return part.width > 0 && part.height > 0
    ? { x: round(part.x), y: round(part.y), width: round(part.width), height: round(part.height) }
    : undefined;
};

/** Why a mark is refused on an element that was in the page but not seen on the screenshot. */
export const NOT_VISIBLE = 'the element was not visible when the screenshot was taken';

/**
 * Matches left out as not on the screenshot, in words: `1 more match outside this screenshot was
 * ignored`. `where` is what they were outside of.
 */
const ignoredText = (outside: number, unseen: number, where: string): string | undefined => {
  const parts = [
    ...(outside > 0
      ? [`${outside} more ${outside === 1 ? 'match' : 'matches'} outside ${where}`]
      : []),
    ...(unseen > 0
      ? [
          outside > 0
            ? `${unseen} that ${unseen === 1 ? 'was' : 'were'} not visible`
            : `${unseen} more ${unseen === 1 ? 'match that was' : 'matches that were'} not visible`,
        ]
      : []),
  ];
  return parts.length === 0
    ? undefined
    : `${parts.join(' and ')} ${outside + unseen === 1 ? 'was' : 'were'} ignored`;
};

/**
 * The part of a screenshot one document shows in: the box on the image where it shows (for a
 * frame, the part of it that shows), and how to say "outside" it.
 */
export interface ShownPart {
  readonly box: Box;
  /** Such as `the part of its frame css "iframe.preview" that shows on this screenshot`. */
  readonly where: string;
}

/**
 * Finds `target` among the elements saved with a screenshot. When several match, an element
 * inside another match wins over that one (text is in every ancestor too), then an exact name or
 * text over a partial one. Then, when some of those left are on the screenshot (on its image, in
 * `part` when given, and visible when it was taken), the others are left out and said so: a copy
 * far below a viewport screenshot or below where its frame shows, or one that is transparent, is
 * not what the agent saw. More than one left, unless they share one box, is ambiguous; an element
 * the page had but did not show gets no mark. The box is cut to `part`.
 */
export const resolveTarget = (
  target: ElementTarget,
  page: ShotPage,
  part?: ShownPart,
): Resolution => {
  const { selector: css, problem } = selectorOf(target, page, false);
  if (problem !== undefined) return { _tag: 'missing', reason: problem };
  const all = page.candidates.flatMap((c, index) => {
    const how = matchOf(target, c, css, () => candidateElement(c, page));
    return how === undefined ? [] : [{ c, index, how }];
  });
  if (all.some((m) => m.how === 'unsure'))
    return { _tag: 'missing', reason: notSavedWhole('the CSS selector') };
  const matched = all.flatMap((m) => (m.how === 'unsure' ? [] : [{ ...m, how: m.how }]));
  if (matched.length === 0)
    return {
      _tag: 'missing',
      reason:
        page.truncated === undefined
          ? 'element not found on this screenshot'
          : `element not found among the ${page.candidates.length} elements saved with this screenshot; the page had more`,
    };
  const indices = new Set(matched.map((m) => m.index));
  /** Matches that hold another match are dropped: the innermost one is the element. */
  const holders = new Set<number>();
  for (const m of matched)
    for (let p = m.c.parent; p !== undefined; p = page.candidates[p]?.parent) {
      if (holders.has(p)) break;
      if (indices.has(p)) holders.add(p);
    }
  let left = matched.filter((m) => !holders.has(m.index));
  if (left.length > 1 && left.some((m) => m.how === 'exact'))
    left = left.filter((m) => m.how === 'exact');
  const where = part?.where ?? 'this screenshot';
  /** The part of an element's box on the image, and where its document shows. */
  const placed = (c: Candidate) =>
    clampBox(part === undefined ? c.box : clipBox(c.box, part.box), page.width, page.height);
  const onImage = (c: Candidate) => placed(c) !== undefined;
  const shown = left.filter((m) => m.c.visible !== false && onImage(m.c));
  let ignored: string | undefined;
  if (shown.length > 0 && shown.length < left.length) {
    const outside = left.filter((m) => !onImage(m.c)).length;
    ignored = ignoredText(outside, left.length - shown.length - outside, where);
    left = shown;
  }
  const [first] = left;
  if (first === undefined || left.some((m) => !sameBox(m.c.box, first.c.box)))
    return {
      _tag: 'ambiguous',
      reason: `${left.length} elements match on this screenshot; name it more precisely`,
    };
  const unsure =
    page.truncated === undefined
      ? undefined
      : doubt(target, css, first, page.truncated, page.candidates.length);
  if (unsure !== undefined) return { _tag: 'ambiguous', reason: unsure };
  const box = placed(first.c);
  if (box === undefined) return { _tag: 'missing', reason: `the element is outside ${where}` };
  if (first.c.visible === false) return { _tag: 'missing', reason: NOT_VISIBLE };
  const content = contentWithin(first.c.content, box);
  return {
    _tag: 'found',
    box,
    ...(content !== undefined ? { content } : {}),
    ...(ignored !== undefined ? { ignored } : {}),
  };
};

/**
 * The page state of one document of a screenshot: the page's own elements (`frame` undefined), or
 * those of one of its frames, with `parent` counted among them and that document's `truncated`.
 * The page's own elements come first in a sidecar, so their indices stay as they are.
 */
const documentOf = (page: ShotPage, frame: number | undefined): ShotPage => {
  const local = new Map<number, number>();
  const kept: Array<Candidate> = [];
  page.candidates.forEach((c, i) => {
    if (c.frame !== frame) return;
    local.set(i, kept.length);
    kept.push(c);
  });
  const candidates = kept.map((candidate): Candidate => {
    const { parent, frame: _frame, ...c } = candidate;
    const at = parent === undefined ? undefined : local.get(parent);
    return at === undefined ? c : { ...c, parent: at };
  });
  const truncated = frame === undefined ? page.truncated : page.frames?.[frame]?.truncated;
  const { truncated: _t, frames: _f, framesFound: _n, framesUnread: _u, ...rest } = page;
  return { ...rest, candidates, ...(truncated !== undefined ? { truncated } : {}) };
};

/**
 * Finds the `<iframe>` `target` names among the frames saved with a screenshot that are in frame
 * `parent` (the page itself when undefined), the way `resolveTarget` finds an element.
 */
const resolveFrame = (
  target: ElementTarget,
  page: ShotPage,
  parent: number | undefined,
): { readonly _tag: 'frame'; readonly index: number } | Exclude<Resolution, { _tag: 'found' }> => {
  const { selector: css, problem } = selectorOf(target, page, true);
  if (problem !== undefined) return { _tag: 'missing', reason: problem };
  const frames = page.frames ?? [];
  const some = page.framesFound !== undefined && page.framesFound > frames.length;
  /** Frames beside these that could not be described: any of them could match too. */
  const unread = (parent === undefined ? page.framesUnread : frames[parent]?.framesUnread) ?? 0;
  const all = frames.flatMap((f, index) => {
    const how = f.parent === parent ? matchOf(target, f, css, () => frameElement(f)) : undefined;
    return how === undefined ? [] : [{ f, index, how }];
  });
  if (all.some((m) => m.how === 'unsure'))
    return { _tag: 'missing', reason: notSavedWhole("the frame's CSS selector") };
  const matched = all.flatMap((m) => (m.how === 'unsure' ? [] : [{ ...m, how: m.how }]));
  if (matched.length === 0)
    return {
      _tag: 'missing',
      reason: some
        ? `frame not found among the ${frames.length} frames saved with this screenshot; the page had more`
        : unread > 0
          ? `frame not found among the frames saved with this screenshot; ${unread} could not be read`
          : 'frame not found on this screenshot',
    };
  const left = matched.some((m) => m.how === 'exact')
    ? matched.filter((m) => m.how === 'exact')
    : matched;
  const [first] = left;
  if (first === undefined || left.length > 1)
    return {
      _tag: 'ambiguous',
      reason: `${left.length} frames match on this screenshot; name the frame more precisely`,
    };
  if (some)
    return {
      _tag: 'ambiguous',
      reason: `only ${frames.length} of this screenshot's ${page.framesFound} frames were saved, so the frame cannot be told apart for sure`,
    };
  if (unread > 0)
    return {
      _tag: 'ambiguous',
      reason: `${unread} other frame${unread === 1 ? '' : 's'} beside it could not be read, so the frame cannot be told apart for sure`,
    };
  if (first.f.unread !== undefined)
    return { _tag: 'missing', reason: `nothing in that frame was saved: ${first.f.unread}` };
  return { _tag: 'frame', index: first.index };
};

/**
 * Finds a highlight's element on a screenshot: in the frames its `frame` names, outermost first,
 * then among that document's elements (`resolveTarget`). An element in a frame gets only the part
 * of its box where the frame shows, and a match outside that part counts as outside the
 * screenshot, as a copy below a viewport screenshot does. The frame's own `truncated` decides
 * whether a match is unique there. One without `frame` is looked for in the page itself only,
 * as a step would; when it is missing there but in a frame, the reason says so.
 */
export const resolveHighlight = (target: Target, page: ShotPage): Resolution => {
  let frame: number | undefined;
  for (const named of framesOf(target.frame)) {
    const found = resolveFrame(named, page, frame);
    if (found._tag !== 'frame') return found;
    frame = found.index;
  }
  const element = elementOf(target);
  const shown = frame === undefined ? undefined : page.frames?.[frame]?.box;
  const resolution = resolveTarget(
    element,
    documentOf(page, frame),
    shown === undefined
      ? undefined
      : {
          box: shown,
          where: `the part of its frame${describeFrames(framesOf(target.frame)).replace(/^ in iframe/, '')} that shows on this screenshot`,
        },
  );
  if (frame === undefined) {
    if (resolution._tag !== 'missing' || page.frames === undefined) return resolution;
    const { selector: css } = selectorOf(element, page, false);
    const inFrame = page.candidates.some(
      (c) =>
        c.frame !== undefined &&
        matchOf(element, c, css, () => candidateElement(c, page)) !== undefined,
    );
    return inFrame
      ? {
          ...resolution,
          reason: `${resolution.reason}; it is inside a frame, so name the frame too, such as "frame": {"css": "iframe"}`,
        }
      : resolution;
  }
  return resolution;
};

/** The part of `box` that `region` (fractions of it) names, clipped to it; none when empty. */
export const partOf = (box: Box, region: Region): Box | undefined => {
  const part = clipBox(
    {
      x: box.x + region.x * box.width,
      y: box.y + region.y * box.height,
      width: region.width * box.width,
      height: region.height * box.height,
    },
    box,
  );
  return part.width > 0 && part.height > 0 ? part : undefined;
};

/**
 * A target as an identity, not as words: its fields in a fixed order, with its frame as a path,
 * so two targets that read the same (a text that quotes a frame, and that text in that frame)
 * stay two.
 */
const targetKey = (target: Target): string => {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .toSorted()
              .map((k) => [k, sorted((value as Record<string, unknown>)[k])]),
          )
        : value;
  return JSON.stringify(sorted({ ...target, frame: framesOf(target.frame) }));
};

const sameRegion = (a: Region | undefined, b: Region | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height);

/**
 * Places every highlight of `findings` on its screenshot, and every mark of its fixes' evidence
 * (on a screenshot of any case). `shots` has every screenshot of the run by ID, with its saved
 * page state when it has one, and why its boxes cannot be placed on the image when they cannot
 * (`unplaced`, see `pageUnplaced`). A screenshot's marks are its case's highlights, in order, then
 * the evidence marks that are not one of them; a highlight that is also evidence (the same
 * element, colour and region) is kept once, with the fixes it shows. So wherever a screenshot is
 * shown, all its marks are. Marks on unknown screenshots are left out: `checkFindings` rejects them
 * before findings are saved.
 */
export const placeMarks = (
  findings: Findings,
  shots: ReadonlyMap<
    string,
    {
      readonly shot: Shot;
      readonly page: ShotPage | undefined;
      readonly unplaced?: string | undefined;
    }
  >,
): Record<string, ReadonlyArray<PlacedMark>> => {
  const named: Record<
    string,
    Array<{ mark: Highlight | FixEvidence; key: string; fixes: Array<number> }>
  > = {};
  const add = (mark: Highlight | FixEvidence, fix: number | undefined) => {
    if (!shots.has(mark.shot)) return;
    const list = (named[mark.shot] ??= []);
    const key = `${mark.mark} ${targetKey(mark.target)}`;
    const same = list.find((m) => m.key === key && sameRegion(m.mark.region, mark.region));
    if (same !== undefined) {
      if (fix !== undefined && !same.fixes.includes(fix)) same.fixes.push(fix);
      if (same.mark.note === undefined && mark.note !== undefined)
        same.mark = { ...same.mark, note: mark.note };
      return;
    }
    list.push({ mark, key, fixes: fix === undefined ? [] : [fix] });
  };
  for (const entry of findings.cases) for (const h of entry.highlights ?? []) add(h, undefined);
  findings.fixes.forEach((fix, i) => {
    for (const e of fix.evidence ?? []) add(e, i);
  });
  const placed: Record<string, ReadonlyArray<PlacedMark>> = {};
  for (const [id, marks] of Object.entries(named)) {
    const found = shots.get(id)!;
    placed[id] = marks.map(({ mark: highlight, fixes }) => {
      const base = {
        mark: highlight.mark,
        target: describeTarget(highlight.target),
        ...(highlight.note !== undefined ? { note: highlight.note } : {}),
        ...(fixes.length > 0 ? { fixes } : {}),
      };
      const resolution: Resolution =
        found.page === undefined
          ? { _tag: 'missing', reason: 'this screenshot has no saved page state to look in' }
          : found.unplaced !== undefined
            ? { _tag: 'missing', reason: found.unplaced }
            : resolveHighlight(highlight.target, found.page);
      if (resolution._tag !== 'found') return { ...base, problem: resolution.reason };
      const part =
        highlight.region === undefined ? undefined : partOf(resolution.box, highlight.region);
      // A region that leaves nothing of its element is said in words, never drawn as the whole.
      if (highlight.region !== undefined && part === undefined)
        return {
          ...base,
          problem: 'its region leaves nothing of the element; give a part inside its box',
        };
      return {
        ...base,
        box: resolution.box,
        ...(resolution.content !== undefined ? { content: resolution.content } : {}),
        ...(resolution.ignored !== undefined ? { ignored: resolution.ignored } : {}),
        ...(part !== undefined ? { part } : {}),
      };
    });
  }
  return placed;
};
