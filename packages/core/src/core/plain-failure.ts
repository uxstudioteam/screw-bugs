import { type ElementTarget, framesOf, type Step, type Target } from '../schema/index.js';
import { plainStep, reasonHeads, ROLE_WORDS } from './steps.js';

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

/**
 * The last compound selector of a css selector's first alternative, such as
 * `button[aria-label="Save"]` of `nav > button[aria-label="Save"], .x`: the element it matches.
 */
const lastCompound = (css: string): string => {
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  let end = css.length;
  for (let i = 0; i < css.length; i++) {
    const c = css.charAt(i);
    if (quote !== undefined) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (depth === 0 && c === ',') {
      end = i;
      break;
    } else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~')) start = i + 1;
  }
  return css.slice(start, end).trim();
};

const unescape = (value: string) => value.replace(/\\(.)/g, '$1');

/**
 * A css target in plain words, from what its last compound selector says: its name (an
 * `aria-label`, `title`, text and the like) and what kind of element it is, such as
 * `the "docktest/dock-demo" button`; undefined when it names neither.
 */
const plainCss = (css: string): string | undefined => {
  const compound = lastCompound(css);
  const attributes = new Map<string, string>();
  for (const m of compound.matchAll(
    /\[\s*([\w-]+)\s*[~|^$*]?=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\]\s]+))\s*[is]?\s*\]/g,
  ))
    if (!attributes.has(m[1]!)) attributes.set(m[1]!, unescape(m[2] ?? m[3] ?? m[4] ?? ''));
  const text =
    /:(?:has-text|text-is|text)\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*\)/.exec(
      compound,
    );
  const name =
    NAME_ATTRIBUTES.map((a) => attributes.get(a)).find((v) => v !== undefined && v.trim() !== '') ??
    (text === null ? undefined : unescape(text[1] ?? text[2] ?? ''));
  const tag = /^[a-zA-Z][\w-]*/.exec(compound)?.[0].toLowerCase();
  const role = attributes.get('role');
  const type = attributes.get('type')?.toLowerCase();
  const word =
    role !== undefined
      ? (ROLE_WORDS[role] ?? role)
      : tag === 'input' && type !== undefined
        ? (INPUT_WORDS[type] ?? 'field')
        : tag === undefined
          ? undefined
          : TAG_WORDS[tag];
  if (name !== undefined && name.trim() !== '') return `the "${name.trim()}" ${word ?? 'element'}`;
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
  if (!URL.canParse(url, jobUrl) || !URL.canParse(jobUrl)) return url;
  const at = new URL(url, jobUrl);
  return at.origin === new URL(jobUrl).origin ? `${at.pathname}${at.search}${at.hash}` : at.href;
};

/** How long the step waited, as its message says, such as ` (waited 10 s)`; else empty. */
const waited = (message: string): string => {
  const m = /\b(?:within|after) (\d+(?:\.\d+)?) s\b/.exec(message);
  return m === null ? '' : ` (waited ${m[1]} s)`;
};

/** Whether a message says the step's element was not there or never showed. */
const notFound = (message: string): boolean =>
  /No (?:visible )?element match|Not found within|became visible within|Not visible within|No file input or file chooser|appeared in the page within/.test(
    message,
  );

/** Whether a message says an element is in the page but hidden (see `hiddenWhy`). */
const hiddenInPage = (message: string): boolean => /\bin the page, but\b/.test(message);

/** What went wrong with a page load, said of the page, such as `answered with an error (HTTP 500)`. */
const loadPhrase = (message: string): string | undefined => {
  const unexpected = /returned HTTP (\d+), not the expected (\d+)/.exec(message);
  if (unexpected !== null)
    return `answered HTTP ${unexpected[1]}, but the test expected HTTP ${unexpected[2]}`;
  const error = /returned HTTP (\d+)/.exec(message);
  if (error !== null) return `answered with an error (HTTP ${error[1]})`;
  if (/could not be loaded/.test(message)) return 'could not be loaded';
  const slow = /did not finish loading within (\d+(?:\.\d+)?) s/.exec(message);
  if (slow !== null) return `did not finish loading within ${slow[1]} s`;
  return undefined;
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
 * Why a case that did not pass stopped, in one short sentence a person who never read its steps
 * understands, such as `The "docktest/dock-demo" button never showed up (waited 10 s).` or `The
 * address should include "/dock-demo", but the page was at /new.`: no css selectors, only the
 * names elements have for a person. Made from the step that decided it (`steps[at]`, as
 * `withStartPage` lists them), the reason the run gave (`CaseEntry.reason`), the job's URL and
 * the page's address when the case ended. Undefined when there is no such step; the reason then
 * says it best. The reason itself stays as it is, for whoever needs its detail.
 */
export const plainFailure = (input: {
  readonly steps: ReadonlyArray<Step>;
  readonly at: number;
  readonly reason: string;
  readonly jobUrl: string;
  readonly pageUrl?: string | undefined;
}): string | undefined => {
  const step = input.steps[input.at];
  if (step === undefined) return undefined;
  const head = reasonHeads(input.steps, input.at).find((h) => input.reason.startsWith(`${h}: `));
  const message = head === undefined ? input.reason : input.reason.slice(head.length + 2);
  const short = (url: string) => shortUrl(url, input.jobUrl);
  const load = loadPhrase(message);
  if (load !== undefined && /^(?:The page|A page load)/.test(message)) {
    const tab = /in a new tab or window/.test(message) ? ' in a new tab' : '';
    if (step.action === 'goto' && !message.startsWith('The page it opened'))
      return `The page ${short(step.url)} ${load}.`;
    if (step.action === 'reload' && !message.startsWith('The page it opened'))
      return `The page ${load} when it was reloaded.`;
    return message.startsWith('A page load')
      ? `While ${lower(plainStep(step))}, a page that loaded${tab} ${load}.`
      : `After ${lower(plainStep(step))}, the page it opened${tab} ${load}.`;
  }
  switch (step.action) {
    case 'goto':
      return `Couldn't open the page ${short(step.url)}.`;
    case 'reload':
      return "Couldn't reload the page.";
    case 'click':
    case 'hover':
    case 'fill':
    case 'upload':
    case 'scroll': {
      const verb = ACTION_VERBS[step.action]!;
      if (step.target === undefined) return "Couldn't scroll the page.";
      const el = plainTarget(step.target);
      if (hiddenInPage(message))
        return `${capital(el)} is on the page but hidden${waited(message)}.`;
      if (notFound(message)) return `Couldn't find ${el} to ${verb}${waited(message)}.`;
      return `Couldn't ${verb} ${el}.`;
    }
    case 'press':
      return `Couldn't press ${step.key}.`;
    case 'expectText': {
      const where = framesOf(step.frame).length > 0 ? 'in the embedded frame' : 'on the page';
      return /did not appear/.test(message)
        ? `The text "${step.text}" did not appear ${where}${waited(message)}.`
        : `Couldn't check for the text "${step.text}".`;
    }
    case 'expectNoText': {
      if (message.startsWith('"') && / is (?:in|on) /.test(message))
        return `"${step.text}" was shown ${step.target !== undefined ? `in ${plainTarget(step.target)}` : framesOf(step.frame).length > 0 ? 'in the embedded frame' : 'on the page'}, but it should not be.`;
      if (step.target !== undefined && notFound(message))
        return `Couldn't find ${plainTarget(step.target)} to check${waited(message)}.`;
      return `Couldn't check that "${step.text}" is not shown.`;
    }
    case 'waitFor': {
      const el = capital(plainTarget(step.target));
      const time = waited(message);
      switch (step.state ?? 'visible') {
        case 'visible':
          if (hiddenInPage(message)) return `${el} is on the page but stayed hidden${time}.`;
          return /became visible within/.test(message)
            ? `${el} never showed up${time}.`
            : `Couldn't wait for ${lower(el)} to show.`;
        case 'attached':
          return /appeared in the page within/.test(message)
            ? `${el} never appeared on the page${time}.`
            : `Couldn't wait for ${lower(el)} to appear.`;
        case 'hidden':
          return /still visible after/.test(message)
            ? `${el} was still showing${time}.`
            : `Couldn't wait for ${lower(el)} to hide.`;
        case 'detached':
          return /still in the page after/.test(message)
            ? `${el} was still on the page${time}.`
            : `Couldn't wait for ${lower(el)} to go away.`;
      }
      return undefined;
    }
    case 'expectUrl': {
      const actual =
        /The URL was (\S+), which does not contain/.exec(message)?.[1] ?? input.pageUrl;
      return actual === undefined
        ? `The address should include "${step.includes}", but it did not.`
        : `The address should include "${step.includes}", but the page was at ${short(actual)}.`;
    }
    case 'expectLink': {
      const el = plainTarget(step.target);
      if (/is not a link/.test(message)) return `${capital(el)} is not a link.`;
      const exact = /The link goes to (\S+), not (\S+)\.$/.exec(message);
      if (exact !== null)
        return `${capital(el)} goes to ${short(exact[1]!)}, not ${short(exact[2]!)}.`;
      const contains = /The link goes to (\S+), which does not contain/.exec(message);
      if (contains !== null)
        return `${capital(el)} goes to ${short(contains[1]!)}, which does not include "${step.href}".`;
      if (notFound(message)) return `Couldn't find ${el}${waited(message)}.`;
      return `Couldn't check where ${el} links to.`;
    }
    case 'screenshot':
      return `Couldn't take the screenshot "${step.name}".`;
  }
};
