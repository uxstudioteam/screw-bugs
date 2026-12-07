import { type ElementTarget, framesOf, type Step, type Target } from '../schema/index.js';
import { describeTarget, plainStep, reasonHeads, ROLE_WORDS } from './steps.js';

/** What an HTML tag is called in plain words, for a css target that names no role. */
const TAG_WORDS: Readonly<Record<string, string>> = {
  a: 'link',
  button: 'button',
  dialog: 'dialog',
  form: 'form',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  iframe: 'frame',
  img: 'image',
  input: 'field',
  label: 'label',
  li: 'item',
  nav: 'menu',
  option: 'option',
  select: 'dropdown',
  svg: 'icon',
  table: 'table',
  textarea: 'field',
  video: 'video',
};

/** What an `<input>` of a type is called, when it is not a field. */
const INPUT_WORDS: Readonly<Record<string, string>> = {
  button: 'button',
  checkbox: 'checkbox',
  file: 'file input',
  radio: 'radio button',
  reset: 'button',
  submit: 'button',
};

/** Attributes that name an element for a person, most telling first. */
const NAME_ATTRIBUTES = ['aria-label', 'title', 'alt', 'placeholder', 'name', 'data-testid'];

/** Playwright's pseudo-classes that match an element by its text, which then names it. */
const TEXT_PSEUDOS = new Set(['has-text', 'text', 'text-is']);

/**
 * The index of the bracket that closes the one opened at `from` (`[` or `(`), past quoted strings
 * and escapes and counting nested ones; the selector's length when it is never closed.
 */
const closing = (css: string, from: number): number => {
  const open = css.charAt(from);
  const close = open === '[' ? ']' : ')';
  let depth = 0;
  let quote: string | undefined;
  for (let i = from; i < css.length; i++) {
    const c = css.charAt(i);
    if (c === '\\') i++;
    else if (quote !== undefined) {
      if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  return css.length;
};

/**
 * The last compound selector of a css selector, such as `button[aria-label="Save"]` of
 * `nav > button[aria-label="Save"]`: the element it matches; empty for a list of selectors.
 * Escaped characters (`.a\+b`) and what is inside brackets are never taken for combinators.
 */
const lastCompound = (css: string): string => {
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css.charAt(i);
    if (c === '\\') i++;
    else if (c === '"' || c === "'") return '';
    else if (c === '[' || c === '(') i = closing(css, i);
    // A list of selectors may match any of them, so no one of them names the element.
    else if (c === ',') return '';
    else if (/\s/.test(c) || c === '>' || c === '+' || c === '~') start = i + 1;
  }
  return css.slice(start).trim();
};

const QUOTED = /^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*$/;
const unescape = (value: string) => value.replace(/\\(.)/g, '$1');

/**
 * What a compound selector says of its element itself: its tag, the attributes it must have
 * exactly (`[name="value"]`, not `^=` or `*=`), and the text a Playwright text pseudo-class gives
 * it. Never what is inside another pseudo-class, such as `:not([aria-label="Cancel"])`, which
 * says what the element is not.
 */
const partsOf = (compound: string) => {
  const tagMatch = /^[a-zA-Z][\w-]*/.exec(compound);
  const tag =
    tagMatch !== null && compound.charAt(tagMatch[0].length) !== '\\'
      ? tagMatch[0].toLowerCase()
      : undefined;
  const attributes = new Map<string, string>();
  let text: string | undefined;
  for (let i = 0; i < compound.length; i++) {
    const c = compound.charAt(i);
    if (c === '\\') i++;
    else if (c === '[') {
      const end = closing(compound, i);
      const block =
        /^\[\s*([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([\w-]+))\s*(?:[iIsS]\s*)?\]$/.exec(
          compound.slice(i, end + 1),
        );
      if (block !== null && !attributes.has(block[1]!))
        attributes.set(block[1]!, unescape(block[2] ?? block[3] ?? block[4] ?? ''));
      i = end;
    } else if (c === ':') {
      const pseudo = /^::?([\w-]+)/.exec(compound.slice(i));
      if (pseudo === null) continue;
      const after = i + pseudo[0].length;
      if (compound.charAt(after) !== '(') {
        i = after - 1;
        continue;
      }
      const end = closing(compound, after);
      const quoted = QUOTED.exec(compound.slice(after + 1, end));
      if (TEXT_PSEUDOS.has(pseudo[1]!) && quoted !== null && text === undefined)
        text = unescape(quoted[1] ?? quoted[2] ?? '');
      i = end;
    }
  }
  return { tag, attributes, text };
};

/**
 * A css target in plain words, from what its last compound selector says of the element: its
 * name (an `aria-label`, `title`, text and the like) and what kind of element it is, such as
 * `the "docktest/dock-demo" button`; undefined when it says neither.
 */
const plainCss = (css: string): string | undefined => {
  // A hex escape (`\53 ave` for `Save`) is not read; such a selector names nothing here.
  if (/\\[0-9a-fA-F]/.test(css)) return undefined;
  // Nor is a comment, whose text is no part of what the selector matches.
  if (css.includes('/*')) return undefined;
  const { tag, attributes, text } = partsOf(lastCompound(css));
  const name = [...NAME_ATTRIBUTES.map((a) => attributes.get(a)), text]
    .map((v) => v?.trim())
    .find((v) => v !== undefined && v !== '');
  const role = attributes.get('role');
  const type = attributes.get('type')?.toLowerCase();
  const word =
    role !== undefined && role !== ''
      ? (ROLE_WORDS[role] ?? role)
      : tag === 'input' && type !== undefined
        ? (INPUT_WORDS[type] ?? 'field')
        : tag === undefined
          ? undefined
          : TAG_WORDS[tag];
  if (name !== undefined) return `the "${name}" ${word ?? 'element'}`;
  return word === undefined ? undefined : `the expected ${word}`;
};

/** An element in plain words, such as `the "Save" button`, never a css selector. */
const plainElement = (target: ElementTarget): string => {
  if (target.role !== undefined) {
    const word = ROLE_WORDS[target.role] ?? target.role;
    return target.name === undefined ? `the expected ${word}` : `the "${target.name}" ${word}`;
  }
  if (target.text !== undefined) return `the text "${target.text}"`;
  if (target.label !== undefined) return `the "${target.label}" field`;
  if (target.alt !== undefined) return `the "${target.alt}" image`;
  return plainCss(target.css ?? '') ?? 'the element the test looked for';
};

/** A target in plain words, saying when it is inside an embedded frame. */
const plainTarget = (target: Target): string =>
  plainElement(target) + (framesOf(target.frame).length > 0 ? ' (in an embedded frame)' : '');

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * An address as short as it can be said: its path (with query and fragment) when it is on the
 * job's site, else the whole address.
 */
const shortUrl = (url: string, jobUrl: string): string => {
  if (!URL.canParse(url) || !URL.canParse(jobUrl)) return url;
  const at = new URL(url);
  return at.origin === new URL(jobUrl).origin ? `${at.pathname}${at.search}${at.hash}` : at.href;
};

/** The end of a message the run ended as it is. */
const ENDED = /^\.$/;
/** The end `withHint` gives a message: where else it is (see `frameHint`). */
const HINTED = /^; it is .+\.$/;
/** The end of a not-found message whose element is in the page but hidden (see `hiddenWhy`). */
const HIDDEN = /^; (?:one is|\d+ are) in the page, but .+\.$/;

/**
 * How long `message` says was waited when it is `prefix`, some seconds, then one of the `ends`
 * the run gives such a message, such as `{ seconds: '10', rest: '.' }`; undefined otherwise.
 */
const waitedFor = (message: string, prefix: string, ends: ReadonlyArray<RegExp>) => {
  if (!message.startsWith(prefix)) return undefined;
  const m = /^(\d+(?:\.\d+)?) s/.exec(message.slice(prefix.length));
  if (m === null) return undefined;
  const rest = message.slice(prefix.length + m[0].length);
  return ends.some((end) => end.test(rest)) ? { seconds: m[1]!, rest } : undefined;
};

/** ` (waited 10 s)`. */
const took = (seconds: string) => ` (waited ${seconds} s)`;

/**
 * Whether `message` says the step's element was not found (as the browser or `withHint`'s short
 * form words it), and if so how long it was waited for and whether one is in the page but hidden.
 */
const missingElement = (message: string, target: Target) => {
  const what = describeTarget(target);
  for (const prefix of [
    `No visible element matched ${what} within `,
    `No element matching ${what} became visible within `,
    `No file input or file chooser for ${what} within `,
    'Not found within ',
    'Not visible within ',
    'No file input or file chooser within ',
  ]) {
    const waited = waitedFor(message, prefix, [ENDED, HINTED, HIDDEN]);
    if (waited !== undefined) return { seconds: waited.seconds, hidden: HIDDEN.test(waited.rest) };
  }
  return undefined;
};

/**
 * What went wrong with a page load (see `loadOutcome`), such as `{ subject: 'The page it opened',
 * what: 'answered with an error (HTTP 500)' }`; undefined for any other message.
 */
const loadProblem = (message: string) => {
  const m =
    /^(The page it opened(?: in a new tab or window)?|The page|A page load(?: in a new tab or window)? that started during this step) (.*)$/.exec(
      message,
    );
  if (m === null) return undefined;
  const said = m[2]!;
  const unexpected = /^returned HTTP (\d+), not the expected (\d+)\.$/.exec(said);
  const error = /^returned HTTP (\d+)\.$/.exec(said);
  const slow = /^did not finish loading within (\d+(?:\.\d+)?) s\.$/.exec(said);
  const what =
    unexpected !== null
      ? `answered HTTP ${unexpected[1]}, but the test expected HTTP ${unexpected[2]}`
      : error !== null
        ? `answered with an error (HTTP ${error[1]})`
        : said.startsWith('could not be loaded: ')
          ? 'could not be loaded'
          : slow !== null
            ? `did not finish loading within ${slow[1]} s`
            : undefined;
  return what === undefined ? undefined : { subject: m[1]!, what };
};

/** What an action that could not be done was meant to do, such as `click`. */
const ACTION_VERBS: Readonly<Partial<Record<Step['action'], string>>> = {
  click: 'click',
  hover: 'hover over',
  fill: 'fill in',
  upload: 'upload the file to',
  scroll: 'scroll to',
};

/**
 * The reason without how it starts (see `reasonHeads`): the step's own message. A head `withHint`
 * cut short (`Looking for "A very…: `) counts too; a reason with no head is the message itself.
 */
const messageOf = (reason: string, heads: ReadonlyArray<string>): string => {
  const whole = heads.find((h) => reason.startsWith(`${h}: `));
  if (whole !== undefined) return reason.slice(whole.length + 2);
  const cut = /^(.*?)…: /.exec(reason);
  return cut !== null && heads.some((h) => h.startsWith(cut[1]!))
    ? reason.slice(cut[0].length)
    : reason;
};

/**
 * Why a case that did not pass stopped, in one short sentence a person who never read its steps
 * understands, such as `The "docktest/dock-demo" button never showed up (waited 10 s).` or `The
 * address should include "/dock-demo", but the page was at /new.`: no css selectors, only the
 * names elements have for a person. Made from the step that decided it (`steps[at]`, as
 * `withStartPage` lists them), the reason the run gave (`CaseEntry.reason`) and the job's URL.
 * It says only what the reason says: every message it rewords is matched in full, as the run
 * words it (`runStep`, `loadOutcome`, the refusals of `runCase`, the browser's not-found
 * messages). Undefined when the reason is worded otherwise (an older run's, say) or there is no
 * such step; the reason itself then says it. The reason stays as it is, for whoever needs its
 * detail.
 */
export const plainFailure = (input: {
  readonly steps: ReadonlyArray<Step>;
  readonly at: number;
  readonly reason: string;
  readonly jobUrl: string;
}): string | undefined => {
  const step = input.steps[input.at];
  if (step === undefined) return undefined;
  const message = messageOf(input.reason, reasonHeads(input.steps, input.at));
  const short = (url: string) => shortUrl(url, input.jobUrl);
  const doing = lower(plainStep(step));

  // A page load that went wrong, judged against the step it started during.
  const load = loadProblem(message);
  if (load !== undefined) {
    if (load.subject === 'The page')
      return step.action === 'goto'
        ? `The page ${short(step.url)} ${load.what}.`
        : `The page ${load.what} when it was reloaded.`;
    const tab = load.subject.includes('new tab') ? ' in a new tab' : '';
    return load.subject.startsWith('A page load')
      ? `While ${doing}, a page that loaded${tab} ${load.what}.`
      : `After ${doing}, the page it opened${tab} ${load.what}.`;
  }
  // The page, a frame or a tab went off the web (see `runCase`'s `end`).
  const offWeb =
    /^(The page|A frame in the page|A new tab or window) went to a (\S+) URL; only http and https pages are tested, so nothing from it was saved\.$/.exec(
      message,
    );
  if (offWeb !== null)
    return `${offWeb[1]} went to a ${offWeb[2]} address, which is not tested (only http and https pages are), so the case stopped at ${doing}.`;

  switch (step.action) {
    case 'goto': {
      const refused = /^Refused to open a (\S+) URL; only http and https pages are tested\.$/.exec(
        message,
      );
      if (refused !== null)
        return `The test asked to open a ${refused[1]} address, which is not tested (only http and https pages are).`;
      if (message === 'No new page loaded, so its HTTP status could not be checked.')
        return `Opening ${short(step.url)} loaded no new page, so its HTTP status could not be checked.`;
      return `Couldn't open the page ${short(step.url)}.`;
    }
    case 'reload':
      return message === 'No new page loaded, so its HTTP status could not be checked.'
        ? 'Reloading loaded no new page, so its HTTP status could not be checked.'
        : "Couldn't reload the page.";
    case 'click':
    case 'hover':
    case 'fill':
    case 'upload':
    case 'scroll': {
      const verb = ACTION_VERBS[step.action]!;
      if (step.target === undefined) return "Couldn't scroll the page.";
      const el = plainTarget(step.target);
      const linked =
        /^It links to a (\S+) URL, so it was not clicked; only http and https pages are tested\.$/.exec(
          message,
        );
      if (linked !== null)
        return `${capital(el)} links to a ${linked[1]} address, so it was not clicked (only http and https pages are tested).`;
      // A file the run did not check is already said plainly.
      if (/^The file .* was not checked before the run, so it was not sent\.$/.test(message))
        return undefined;
      const missing = missingElement(message, step.target);
      if (missing?.hidden === true)
        return `${capital(el)} is on the page but hidden${took(missing.seconds)}.`;
      if (missing !== undefined) return `Couldn't find ${el} to ${verb}${took(missing.seconds)}.`;
      // Every other message on an action step is the browser saying the action failed.
      return `Couldn't ${verb} ${el}.`;
    }
    case 'press':
      return `Couldn't press ${step.key}.`;
    case 'expectText': {
      const waited =
        waitedFor(message, 'The text did not appear within ', [ENDED, HINTED]) ??
        waitedFor(message, 'Not found within ', [HINTED]);
      const where = framesOf(step.frame).length > 0 ? 'in the embedded frame' : 'on the page';
      return waited === undefined
        ? undefined
        : `The text "${step.text}" did not appear ${where}${took(waited.seconds)}.`;
    }
    case 'expectNoText': {
      const where =
        step.target !== undefined
          ? `in ${plainTarget(step.target)}`
          : framesOf(step.frame).length > 0
            ? 'in the embedded frame'
            : 'on the page';
      const said = `"${step.text}" is ${step.target !== undefined ? 'in that element' : framesOf(step.frame).length > 0 ? 'in that frame' : 'on the page'}`;
      if (
        message.startsWith(said) &&
        /^(?:, in iframe .+)? \((?:text|image alt|ARIA label) ".*"(?: in .+)?\)\.$/.test(
          message.slice(said.length),
        )
      )
        return `"${step.text}" was shown ${where}, but it should not be.`;
      if (
        (message.startsWith('Not everything could be looked at (') &&
          message.endsWith(`), so it cannot be told that "${step.text}" is not there.`)) ||
        (message.startsWith('Nothing showed ') &&
          message.endsWith(`, so there was nothing to look for "${step.text}" in.`))
      )
        return `Couldn't check that "${step.text}" is not shown ${where}.`;
      const missing = step.target === undefined ? undefined : missingElement(message, step.target);
      return missing === undefined || step.target === undefined
        ? undefined
        : `Couldn't find ${plainTarget(step.target)} to check${took(missing.seconds)}.`;
    }
    case 'waitFor': {
      const el = capital(plainTarget(step.target));
      const what = describeTarget(step.target);
      switch (step.state ?? 'visible') {
        case 'visible': {
          const missing = missingElement(message, step.target);
          if (missing === undefined) return undefined;
          return missing.hidden
            ? `${el} is on the page but stayed hidden${took(missing.seconds)}.`
            : `${el} never showed up${took(missing.seconds)}.`;
        }
        case 'attached': {
          const waited =
            waitedFor(message, `No element matching ${what} appeared in the page within `, [
              ENDED,
              HINTED,
            ]) ?? waitedFor(message, 'Not in the page within ', [HINTED]);
          return waited === undefined
            ? undefined
            : `${el} never appeared on the page${took(waited.seconds)}.`;
        }
        case 'hidden': {
          const waited = waitedFor(
            message,
            `An element matching ${what} was still visible after `,
            [ENDED],
          );
          return waited === undefined
            ? undefined
            : `${el} was still showing${took(waited.seconds)}.`;
        }
        case 'detached': {
          const waited = waitedFor(
            message,
            `An element matching ${what} was still in the page after `,
            [ENDED],
          );
          return waited === undefined
            ? undefined
            : `${el} was still on the page${took(waited.seconds)}.`;
        }
      }
      return undefined;
    }
    case 'expectUrl': {
      const tail = `, which does not contain "${step.includes}".`;
      return message.startsWith('The URL was ') &&
        message.endsWith(tail) &&
        /^\S+$/.test(message.slice('The URL was '.length, -tail.length))
        ? `The address should include "${step.includes}", but the page was at ${short(message.slice('The URL was '.length, -tail.length))}.`
        : undefined;
    }
    case 'expectLink': {
      const el = plainTarget(step.target);
      if (
        message ===
        `The element matching ${describeTarget(step.target)} is not a link: neither it nor an element around it has an address.`
      )
        return `${capital(el)} is not a link.`;
      const goes = 'The link goes to ';
      const exact = `, not ${step.href}.`;
      const href = (end: string) =>
        message.startsWith(goes) &&
        message.endsWith(end) &&
        /^\S+$/.test(message.slice(goes.length, -end.length));
      if (href(exact))
        return `${capital(el)} goes to ${short(message.slice(goes.length, -exact.length))}, not to ${step.href}.`;
      const contains = `, which does not contain "${step.href}".`;
      if (href(contains))
        return `${capital(el)} goes to ${short(message.slice(goes.length, -contains.length))}, which does not include "${step.href}".`;
      const missing = missingElement(message, step.target);
      return missing === undefined ? undefined : `Couldn't find ${el}${took(missing.seconds)}.`;
    }
    case 'screenshot':
      return `Couldn't take the screenshot "${step.name}".`;
  }
};
