import {
  type Box,
  type Candidate,
  candidateKey,
  type Findings,
  matchText,
  type PlacedMark,
  type Shot,
  type ShotPage,
  type Target,
  type Truncated,
} from '../schema/index.js';
import { clipBox } from './labels.js';
import { describeTarget } from './steps.js';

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

/**
 * The CSS selectors highlights support: one compound selector of a tag, `#id`, `.class` and
 * `[data-testid="..."]` parts, such as `button.primary` or `[data-testid="submit"]`. No spaces,
 * combinators or pseudo-classes: they are matched against the attributes saved with the
 * screenshot, not a live page.
 */
export interface SimpleSelector {
  readonly tag?: string;
  readonly id?: string;
  readonly classes: ReadonlyArray<string>;
  readonly testId?: string;
}

const SELECTOR_PART = /^(#[\w-]+|\.[\w-]+|\[data-testid(?:=(?:"([^"]*)"|'([^']*)'|([\w-]+)))?\])/;

export const SUPPORTED_CSS = 'a tag, #id, .class and [data-testid="..."], with no spaces';

/** The selector, or undefined when it is outside the supported subset. */
export const parseSimpleSelector = (css: string): SimpleSelector | undefined => {
  let rest = css.trim();
  const tag = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(rest)?.[0];
  if (tag !== undefined) rest = rest.slice(tag.length);
  let id: string | undefined;
  let testId: string | undefined;
  const classes: Array<string> = [];
  while (rest.length > 0) {
    const match = SELECTOR_PART.exec(rest);
    if (match === null) return undefined;
    const [part] = match;
    if (part.startsWith('#')) {
      if (id !== undefined) return undefined;
      id = part.slice(1);
    } else if (part.startsWith('.')) classes.push(part.slice(1));
    else testId = match[2] ?? match[3] ?? match[4] ?? '';
    rest = rest.slice(part.length);
  }
  if (tag === undefined && id === undefined && testId === undefined && classes.length === 0)
    return undefined;
  return {
    ...(tag !== undefined ? { tag: tag.toLowerCase() } : {}),
    ...(id !== undefined ? { id } : {}),
    classes,
    ...(testId !== undefined ? { testId } : {}),
  };
};

const cssMatches = (selector: SimpleSelector, c: Candidate) =>
  (selector.tag === undefined || c.tag.toLowerCase() === selector.tag) &&
  (selector.id === undefined || c.id === selector.id) &&
  selector.classes.every((name) => c.classes?.includes(name) ?? false) &&
  (selector.testId === undefined ||
    (c.testId !== undefined && (selector.testId === '' || c.testId === selector.testId)));

/** Whether `c` matches, and whether exactly (the whole name or text, not just part of it). */
const matchOf = (
  target: Target,
  c: Candidate,
  css: SimpleSelector | undefined,
): 'exact' | 'partial' | undefined => {
  const by = (have: string | undefined, want: string) => {
    const [h, w] = [norm(have), norm(want)];
    return h === w ? 'exact' : h.includes(w) ? 'partial' : undefined;
  };
  if (target.role !== undefined) {
    if (norm(c.role) !== norm(target.role)) return undefined;
    return target.name === undefined ? 'exact' : by(c.name, target.name);
  }
  if (target.text !== undefined) return by(c.text, target.text);
  if (target.label !== undefined) return by(c.label, target.label);
  return css !== undefined && cssMatches(css, c) ? 'exact' : undefined;
};

/**
 * The key (see `candidateKey`) that any element matching `target` exactly has, when there is one
 * that `Truncated.unsaved` counts: not for a CSS selector of only a tag or classes.
 */
const exactKey = (target: Target, css: SimpleSelector | undefined): string | undefined => {
  if (target.role !== undefined)
    return target.name === undefined
      ? candidateKey.role(target.role)
      : candidateKey.roleName(target.role, target.name);
  if (target.text !== undefined) return candidateKey.text(target.text);
  if (target.label !== undefined) return candidateKey.label(target.label);
  if (css?.id !== undefined) return candidateKey.id(css.id);
  if (css?.testId !== undefined && css.testId !== '') return candidateKey.testId(css.testId);
  return undefined;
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
  target: Target,
  css: SimpleSelector | undefined,
  match: { readonly index: number; readonly how: 'exact' | 'partial' },
  truncated: Truncated,
  saved: number,
): string | undefined => {
  if (!truncated.complete)
    return 'this page was too big for all its elements to be looked at, so it cannot be told apart for sure';
  const cut = `only ${saved} of this page's ${truncated.found} elements were saved with the screenshot`;
  const key = exactKey(target, css);
  if (match.how !== 'exact' || key === undefined)
    return `${cut}, so only an exact name, text, label, #id or test ID can be told apart; name it exactly`;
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

/** Matches left out as not on the screenshot, in words: `1 more match outside ... was ignored`. */
const ignoredText = (outside: number, unseen: number): string | undefined => {
  const parts = [
    ...(outside > 0
      ? [`${outside} more ${outside === 1 ? 'match' : 'matches'} outside this screenshot`]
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
 * Finds `target` among the elements saved with a screenshot. When several match, an element
 * inside another match wins over that one (text is in every ancestor too), then an exact name or
 * text over a partial one. Then, when some of those left are on the screenshot (on its image, and
 * visible when it was taken), the others are left out and said so: a copy far below a viewport
 * screenshot, or one that is transparent, is not what the agent saw. More than one left, unless
 * they share one box, is ambiguous; an element the page had but did not show gets no mark.
 */
export const resolveTarget = (target: Target, page: ShotPage): Resolution => {
  const css = target.css !== undefined ? parseSimpleSelector(target.css) : undefined;
  if (target.css !== undefined && css === undefined)
    return {
      _tag: 'missing',
      reason: `the CSS selector is not one highlights support (${SUPPORTED_CSS})`,
    };
  const matched = page.candidates.flatMap((c, index) => {
    const how = matchOf(target, c, css);
    return how === undefined ? [] : [{ c, index, how }];
  });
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
  const onImage = (c: Candidate) => clampBox(c.box, page.width, page.height) !== undefined;
  const shown = left.filter((m) => m.c.visible !== false && onImage(m.c));
  let ignored: string | undefined;
  if (shown.length > 0 && shown.length < left.length) {
    const outside = left.filter((m) => !onImage(m.c)).length;
    ignored = ignoredText(outside, left.length - shown.length - outside);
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
  const box = clampBox(first.c.box, page.width, page.height);
  if (box === undefined)
    return { _tag: 'missing', reason: 'the element is outside this screenshot' };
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
 * Places every highlight of `findings` on its screenshot. `shots` has every screenshot of the run
 * by ID, with its saved page state when it has one. Highlights on unknown screenshots are left
 * out: `checkFindings` rejects them before findings are saved.
 */
export const placeMarks = (
  findings: Findings,
  shots: ReadonlyMap<string, { readonly shot: Shot; readonly page: ShotPage | undefined }>,
): Record<string, ReadonlyArray<PlacedMark>> => {
  const placed: Record<string, Array<PlacedMark>> = {};
  for (const entry of findings.cases)
    for (const highlight of entry.highlights ?? []) {
      const found = shots.get(highlight.shot);
      if (found === undefined) continue;
      const base = {
        mark: highlight.mark,
        target: describeTarget(highlight.target),
        ...(highlight.note !== undefined ? { note: highlight.note } : {}),
      };
      const resolution: Resolution =
        found.page === undefined
          ? { _tag: 'missing', reason: 'this screenshot has no saved page state to look in' }
          : resolveTarget(highlight.target, found.page);
      (placed[highlight.shot] ??= []).push(
        resolution._tag === 'found'
          ? {
              ...base,
              box: resolution.box,
              ...(resolution.content !== undefined ? { content: resolution.content } : {}),
              ...(resolution.ignored !== undefined ? { ignored: resolution.ignored } : {}),
            }
          : { ...base, problem: resolution.reason },
      );
    }
  return placed;
};
