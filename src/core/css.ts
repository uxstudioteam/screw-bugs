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
  readonly ignoreCase?: boolean;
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
  let ignoreCase: boolean | undefined;
  const flag = reader.peek()?.toLowerCase();
  if (flag === 'i' || flag === 's') {
    ignoreCase = flag === 'i';
    reader.at++;
    reader.skipSpace();
  }
  if (reader.peek() !== ']') return 'an attribute selector that does not end with ]';
  reader.at++;
  return { name: name.toLowerCase(), op, value, ...(ignoreCase === true ? { ignoreCase } : {}) };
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

/** An element as a selector sees it: its own attributes, and the element it is in. */
export interface CssElement {
  readonly tag: string;
  readonly id?: string | undefined;
  readonly classes?: ReadonlyArray<string> | undefined;
  /** An attribute's value, or undefined when it does not have it. */
  readonly attribute: (name: string) => string | undefined;
  /** The element it is in; undefined at the top of its document, or when that was not saved. */
  readonly parent: () => CssElement | undefined;
}

const attributeMatches = (el: CssElement, test: AttributeTest): boolean => {
  const have = el.attribute(test.name);
  if (have === undefined) return false;
  if (test.op === undefined || test.value === undefined) return true;
  const [h, w] =
    test.ignoreCase === true ? [have.toLowerCase(), test.value.toLowerCase()] : [have, test.value];
  switch (test.op) {
    case '=':
      return h === w;
    case '~=':
      return w !== '' && h.split(/\s+/).includes(w);
    case '|=':
      return h === w || h.startsWith(`${w}-`);
    case '^=':
      return w !== '' && h.startsWith(w);
    case '$=':
      return w !== '' && h.endsWith(w);
    case '*=':
      return w !== '' && h.includes(w);
  }
};

const compoundMatches = (el: CssElement, compound: Compound): boolean =>
  (compound.tag === undefined || el.tag.toLowerCase() === compound.tag) &&
  compound.ids.every((id) => el.id === id) &&
  compound.classes.every((name) => el.classes?.includes(name) ?? false) &&
  compound.attributes.every((test) => attributeMatches(el, test)) &&
  compound.not.every((inner) => !compoundMatches(el, inner));

/** Whether `el` matches `parts[0..last]`, with `parts[last]` on `el` itself. */
const partsMatch = (el: CssElement, parts: ReadonlyArray<Part>, last: number): boolean => {
  const part = parts[last];
  if (part === undefined) return true;
  if (!compoundMatches(el, part.compound)) return false;
  if (last === 0) return true;
  if (part.combinator === 'child') {
    const up = el.parent();
    return up !== undefined && partsMatch(up, parts, last - 1);
  }
  for (let up = el.parent(); up !== undefined; up = up.parent())
    if (partsMatch(up, parts, last - 1)) return true;
  return false;
};

/** Whether `el` matches any selector of the list. */
export const selectorMatches = (selector: Selector, el: CssElement): boolean =>
  selector.some((parts) => partsMatch(el, parts, parts.length - 1));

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
    (a) => a.name === 'data-testid' && a.op === '=' && a.ignoreCase !== true && a.value !== '',
  );
  return test?.value !== undefined ? { testId: test.value } : undefined;
};
