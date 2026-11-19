/*
 * CSS selectors, matched in pure code against the elements saved with a screenshot rather than a
 * live page, so that a highlight can name an element with the selector a step used. What can be
 * told from what is saved is supported: tags, `*`, `#id`, `.class`, attribute selectors with every
 * operator and the `i` and `s` flags, `:not()` of those, selector lists, and the descendant and
 * child combinators over the element's saved ancestors. Pseudo-classes that need what is not
 * saved, such as `:nth-child()` or `:hover`, are refused in words, never guessed.
 */

/** An attribute selector, such as `[data-test="preview"]` or `[href*=linkedin i]`. */
export interface AttributeTest {
  readonly name: string;
  /** Undefined for `[name]`: the attribute is there, whatever its value. */
  readonly op?: '=' | '~=' | '|=' | '^=' | '$=' | '*=';
  readonly value?: string;
  /** `i` compares ignoring ASCII case, `s` with it; without one, as HTML says for the attribute. */
  readonly flag?: 'i' | 's';
}

/** One compound selector: everything about one element, such as `iframe.preview[title=Hi]`. */
export interface Compound {
  /** Lower case; undefined for `*` or none. */
  readonly tag?: string;
  readonly ids: ReadonlyArray<string>;
  readonly classes: ReadonlyArray<string>;
  readonly attributes: ReadonlyArray<AttributeTest>;
  readonly not: ReadonlyArray<Compound>;
}

/** A compound and how it relates to the one before it: inside it anywhere, or right inside it. */
export interface Part {
  readonly compound: Compound;
  /** How this part relates to the one before it; undefined for the first. */
  readonly combinator?: 'descendant' | 'child';
}

/** A selector list: an element matches when it matches any of them, judged by its last part. */
export type Selector = ReadonlyArray<ReadonlyArray<Part>>;

/** A selector, or why it cannot be matched against saved page state, in words. */
export type Parsed =
  | { readonly _tag: 'selector'; readonly selector: Selector }
  | { readonly _tag: 'unsupported'; readonly reason: string };

/** What a highlight's CSS can check, besides the element itself and the frame it is in. */
export const SUPPORTED_CSS =
  'tags, #id, .class and [attribute] selectors (=, ~=, |=, ^=, $=, *=, with i), :not(), lists ' +
  'and the descendant and child combinators';

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);
const isNameChar = (ch: string | undefined) =>
  ch !== undefined && (/[\w-]/.test(ch) || ch.charCodeAt(0) >= 0x80);

/** Reads selectors from left to right; every method returns undefined on what it does not take. */
class Reader {
  at = 0;
  constructor(readonly text: string) {}

  get done() {
    return this.at >= this.text.length;
  }
  peek(offset = 0) {
    return this.text[this.at + offset];
  }
  skipSpace() {
    const from = this.at;
    while (isSpace(this.peek())) this.at++;
    return this.at > from;
  }

  /** A CSS escape after its backslash: up to 6 hex digits and one space, or any one character. */
  escape(): string | undefined {
    const hex = /^[0-9a-fA-F]{1,6}/.exec(this.text.slice(this.at))?.[0];
    if (hex !== undefined) {
      this.at += hex.length;
      if (isSpace(this.peek())) this.at++;
      const code = Number.parseInt(hex, 16);
      return code === 0 || code > 0x10ffff ? '�' : String.fromCodePoint(code);
    }
    const ch = this.peek();
    if (ch === undefined) return undefined;
    this.at++;
    return ch;
  }

  ident(): string | undefined {
    let out = '';
    for (;;) {
      const ch = this.peek();
      if (ch === '\\') {
        this.at++;
        const escaped = this.escape();
        if (escaped === undefined) return undefined;
        out += escaped;
      } else if (isNameChar(ch)) {
        out += ch;
        this.at++;
      } else break;
    }
    return out === '' || /^-?\d/.test(out) ? undefined : out;
  }

  quoted(): string | undefined {
    const quote = this.peek();
    if (quote !== '"' && quote !== "'") return undefined;
    this.at++;
    let out = '';
    for (;;) {
      const ch = this.peek();
      if (ch === undefined) return undefined;
      this.at++;
      if (ch === quote) return out;
      if (ch === '\\') {
        const escaped = this.escape();
        if (escaped === undefined) return undefined;
        out += escaped;
      } else out += ch;
    }
  }
}

const unsupported = (reason: string): Parsed => ({ _tag: 'unsupported', reason });

/** The pseudo-class or other text at `reader`, for saying what is not supported. */
const pseudoAt = (reader: Reader): string => {
  const rest = reader.text.slice(reader.at);
  return /^::?[\w-]+(\([^)]*\))?/.exec(rest)?.[0] ?? rest.slice(0, 20);
};

const attributeOf = (reader: Reader): AttributeTest | string => {
  reader.skipSpace();
  const name = reader.ident();
  if (name === undefined) return 'an attribute selector without a name';
  reader.skipSpace();
  if (reader.peek() === ']') {
    reader.at++;
    return { name: name.toLowerCase() };
  }
  const two = `${reader.peek() ?? ''}${reader.peek(1) ?? ''}`;
  if (reader.done) return 'an attribute selector that does not end with ]';
  const op =
    (['~=', '|=', '^=', '$=', '*='] as const).find((o) => o === two) ??
    (reader.peek() === '=' ? '=' : undefined);
  if (op === undefined)
    return `an attribute selector it cannot read, at "${reader.text.slice(reader.at, reader.at + 20)}"`;
  reader.at += op.length;
  reader.skipSpace();
  const value = reader.peek() === '"' || reader.peek() === "'" ? reader.quoted() : reader.ident();
  if (value === undefined) return 'an attribute selector without a value it can read';
  reader.skipSpace();
  const flag = reader.peek()?.toLowerCase();
  if (flag === 'i' || flag === 's') {
    reader.at++;
    reader.skipSpace();
  }
  if (reader.peek() !== ']') return 'an attribute selector that does not end with ]';
  reader.at++;
  return {
    name: name.toLowerCase(),
    op,
    value,
    ...(flag === 'i' || flag === 's' ? { flag } : {}),
  };
};

/** One compound selector; inside `:not()`, `inNot` stops it at `)`. */
const compoundOf = (reader: Reader, inNot = false): Compound | string => {
  let tag: string | undefined;
  const ids: Array<string> = [];
  const classes: Array<string> = [];
  const attributes: Array<AttributeTest> = [];
  const not: Array<Compound> = [];
  let any = false;
  if (reader.peek() === '*') {
    reader.at++;
    any = true;
  } else if (isNameChar(reader.peek()) || reader.peek() === '\\') {
    const name = reader.ident();
    if (name === undefined) return 'a tag name it cannot read';
    tag = name.toLowerCase();
    any = true;
  }
  for (;;) {
    const ch = reader.peek();
    if (ch === '#' || ch === '.') {
      reader.at++;
      const name = reader.ident();
      if (name === undefined)
        return ch === '#' ? 'an #id without a name' : 'a .class without a name';
      (ch === '#' ? ids : classes).push(name);
    } else if (ch === '[') {
      reader.at++;
      const test = attributeOf(reader);
      if (typeof test === 'string') return test;
      attributes.push(test);
    } else if (ch === ':') {
      if (inNot || !reader.text.startsWith(':not(', reader.at)) return `"${pseudoAt(reader)}"`;
      reader.at += ':not('.length;
      for (;;) {
        reader.skipSpace();
        const inner = compoundOf(reader, true);
        if (typeof inner === 'string') return inner;
        not.push(inner);
        reader.skipSpace();
        if (reader.peek() === ',') {
          reader.at++;
          continue;
        }
        if (reader.peek() !== ')') return 'a :not() that does not end with )';
        reader.at++;
        break;
      }
    } else break;
    any = true;
  }
  if (!any) return 'nothing it can read';
  return { ...(tag !== undefined ? { tag } : {}), ids, classes, attributes, not };
};

/**
 * Parses `css` into the selectors `matches` takes, or says in words what of it cannot be matched
 * against saved page state (see `SUPPORTED_CSS`).
 */
export const parseSelector = (css: string): Parsed => {
  const reader = new Reader(css.trim());
  if (reader.done) return unsupported('the CSS selector is empty');
  const list: Array<Array<Part>> = [];
  let parts: Array<Part> = [];
  let combinator: Part['combinator'];
  for (;;) {
    const compound = compoundOf(reader);
    if (typeof compound === 'string')
      return unsupported(
        compound.startsWith('"')
          ? `the CSS selector uses ${compound}, which cannot be checked against the page state saved with the screenshot`
          : `the CSS selector has ${compound}`,
      );
    parts.push({ compound, ...(combinator !== undefined ? { combinator } : {}) });
    const spaced = reader.skipSpace();
    const ch = reader.peek();
    if (ch === undefined) break;
    if (ch === ',') {
      reader.at++;
      reader.skipSpace();
      list.push(parts);
      parts = [];
      combinator = undefined;
      continue;
    }
    if (ch === '>' && reader.peek(1) === '>')
      return unsupported(
        'the CSS selector uses ">>", which chains Playwright selectors and cannot be checked against the page state saved with the screenshot',
      );
    if (ch === '>') {
      reader.at++;
      reader.skipSpace();
      combinator = 'child';
      continue;
    }
    if (ch === '+' || ch === '~')
      return unsupported(
        `the CSS selector uses the "${ch}" combinator, which needs the element's siblings, and those are not saved with the screenshot`,
      );
    if (!spaced)
      return unsupported(`the CSS selector uses "${pseudoAt(reader)}", which it cannot read`);
    combinator = 'descendant';
  }
  list.push(parts);
  return { _tag: 'selector', selector: list };
};

/**
 * An attribute's value as saved: `cut` when only its start was kept, so it is longer than `value`.
 */
export interface AttributeValue {
  readonly value: string;
  readonly cut?: boolean | undefined;
}

/**
 * An element as a selector sees it: its own attributes, and the element it is in. What was not
 * saved whole is said, so a selector that depends on it is not taken as matching or not.
 */
export interface CssElement {
  readonly tag: string;
  readonly id?: string | undefined;
  readonly classes?: ReadonlyArray<string> | undefined;
  /** More classes than `classes` holds. */
  readonly classesCut?: boolean | undefined;
  /**
   * An attribute's value, undefined when it does not have it (as far as was saved), or `unsaved`
   * when it has it but its value was not saved.
   */
  readonly attribute: (name: string) => AttributeValue | 'unsaved' | undefined;
  /** More attributes than were saved, so one `attribute` does not give may still be there. */
  readonly attributesCut?: boolean | undefined;
  /** Not an HTML element (such as an `<svg>`), whose attribute values HTML never folds. */
  readonly foreign?: boolean | undefined;
  /** The element it is in; undefined at the top of its document, or when that was not saved. */
  readonly parent: () => CssElement | undefined;
  /** It is in an element that was not saved, so `parent` stops short of the top. */
  readonly parentCut?: boolean | undefined;
}

/**
 * Whether something holds: true, false, or undefined when it depends on what was not saved (an
 * attribute value cut short, attributes, classes or ancestors left out).
 */
export type Maybe = boolean | undefined;

const and = (values: Iterable<() => Maybe>): Maybe => {
  let sure = true;
  for (const value of values) {
    const v = value();
    if (v === false) return false;
    if (v === undefined) sure = false;
  }
  return sure ? true : undefined;
};

const not = (value: Maybe): Maybe => (value === undefined ? undefined : !value);

/**
 * Attributes whose values HTML compares ignoring ASCII case in selectors, on HTML elements, unless
 * the selector says `s` (HTML's list of case-insensitive attribute values).
 */
export const CASE_INSENSITIVE_ATTRIBUTES: ReadonlySet<string> = new Set([
  'accept',
  'accept-charset',
  'align',
  'alink',
  'axis',
  'bgcolor',
  'charset',
  'checked',
  'clear',
  'codetype',
  'color',
  'compact',
  'declare',
  'defer',
  'dir',
  'direction',
  'disabled',
  'enctype',
  'face',
  'frame',
  'hreflang',
  'http-equiv',
  'lang',
  'language',
  'link',
  'media',
  'method',
  'multiple',
  'nohref',
  'noresize',
  'noshade',
  'nowrap',
  'readonly',
  'rel',
  'rev',
  'rules',
  'scope',
  'scrolling',
  'selected',
  'shape',
  'target',
  'text',
  'type',
  'valign',
  'valuetype',
  'vlink',
]);

/** ASCII letters in lower case, and nothing else changed, as CSS folds case. */
const asciiLower = (text: string) => text.replace(/[A-Z]/g, (ch) => ch.toLowerCase());

/**
 * Whether an attribute value of which only `have` is known (all of it, or with `cut` its start)
 * stands in relation `op` to `want`.
 */
const compare = (
  op: NonNullable<AttributeTest['op']>,
  have: string,
  want: string,
  cut: boolean,
): Maybe => {
  // What is known of a value cut short: its start, and that more follows.
  const starts = (prefix: string): Maybe =>
    have.length >= prefix.length
      ? have.startsWith(prefix)
      : prefix.startsWith(have)
        ? cut
          ? undefined
          : false
        : false;
  switch (op) {
    case '=':
      if (!cut) return have === want;
      return want.length <= have.length ? false : want.startsWith(have) ? undefined : false;
    case '^=':
      return want !== '' && (cut ? starts(want) : have.startsWith(want));
    case '$=':
      return want === '' ? false : cut ? undefined : have.endsWith(want);
    case '*=':
      return want === '' ? false : have.includes(want) ? true : cut ? undefined : false;
    case '~=': {
      if (want === '' || /\s/.test(want)) return false;
      const words = have.split(/\s+/);
      // The last word of a value cut short may go on.
      const whole = cut ? words.slice(0, -1) : words;
      return whole.includes(want) ? true : cut ? undefined : false;
    }
    case '|=': {
      if (!cut) return have === want || have.startsWith(`${want}-`);
      // Longer than `want` and starting with it: only `want-…` can match.
      return want.length < have.length ? have.startsWith(`${want}-`) : starts(`${want}-`);
    }
  }
};

const attributeMatches = (el: CssElement, test: AttributeTest): Maybe => {
  const have = el.attribute(test.name);
  if (have === 'unsaved') return undefined;
  if (have === undefined) return el.attributesCut === true ? undefined : false;
  if (test.op === undefined || test.value === undefined) return true;
  const fold =
    test.flag === 'i' ||
    (test.flag === undefined && el.foreign !== true && CASE_INSENSITIVE_ATTRIBUTES.has(test.name));
  const [h, w] = fold ? [asciiLower(have.value), asciiLower(test.value)] : [have.value, test.value];
  return compare(test.op, h, w, have.cut === true);
};

const compoundMatches = (el: CssElement, compound: Compound): Maybe =>
  and([
    () => compound.tag === undefined || el.tag.toLowerCase() === compound.tag,
    ...compound.ids.map((id) => () => el.id === id),
    ...compound.classes.map(
      (name) => () =>
        (el.classes?.includes(name) ?? false) ? true : el.classesCut === true ? undefined : false,
    ),
    ...compound.attributes.map((test) => () => attributeMatches(el, test)),
    ...compound.not.map((inner) => () => not(compoundMatches(el, inner))),
  ]);

/** Whether `el` matches `parts[0..last]`, with `parts[last]` on `el` itself. */
const partsMatch = (el: CssElement, parts: ReadonlyArray<Part>, last: number): Maybe => {
  const part = parts[last];
  if (part === undefined) return true;
  const own = compoundMatches(el, part.compound);
  if (own === false || last === 0) return own;
  let rest: Maybe = false;
  if (part.combinator === 'child') {
    const up = el.parent();
    rest =
      up !== undefined
        ? partsMatch(up, parts, last - 1)
        : el.parentCut === true
          ? undefined
          : false;
  } else {
    let at: CssElement = el;
    for (let up = el.parent(); up !== undefined; at = up, up = up.parent()) {
      const there = partsMatch(up, parts, last - 1);
      if (there === true) {
        rest = true;
        break;
      }
      if (there === undefined) rest = undefined;
    }
    if (rest === false && at.parentCut === true) rest = undefined;
  }
  return rest === false ? false : own === true && rest === true ? true : undefined;
};

/** Whether `el` matches any selector of the list; undefined when that depends on what was not saved. */
export const selectorMatches = (selector: Selector, el: CssElement): Maybe => {
  let sure = true;
  for (const parts of selector) {
    const v = partsMatch(el, parts, parts.length - 1);
    if (v === true) return true;
    if (v === undefined) sure = false;
  }
  return sure ? false : undefined;
};

/** Whether the selector looks at an element's ancestors at all. */
export const usesAncestors = (selector: Selector): boolean =>
  selector.some((parts) => parts.length > 1);

/**
 * The ID or test ID that every element matching `selector` exactly has, when it is one compound
 * with one: what `Truncated.unsaved` can count.
 */
export const selectorKey = (
  selector: Selector,
): { readonly id: string } | { readonly testId: string } | undefined => {
  const [parts] = selector;
  if (selector.length !== 1 || parts?.length !== 1) return undefined;
  const { compound } = parts[0]!;
  const [id] = compound.ids;
  if (id !== undefined) return { id };
  const test = compound.attributes.find(
    (a) => a.name === 'data-testid' && a.op === '=' && a.flag !== 'i' && a.value !== '',
  );
  return test?.value !== undefined ? { testId: test.value } : undefined;
};
