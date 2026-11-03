import type { CaseStatus } from '../schema/index.js';
import { statusLabel, type TextPart } from './view.js';

/*
 * The pieces both HTML pages (the report and the walkthrough) are built from: escaped templates,
 * safe relative links, status icons and badges, and the theme switch.
 */

/** Markup that is already safe. Everything else that goes into the page is escaped. */
export class Markup {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

export const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export type Value = Markup | string | number | boolean | null | undefined | ReadonlyArray<Value>;

export const render = (value: Value): string => {
  if (value instanceof Markup) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === undefined || value === null || value === false) return '';
  return escapeHtml(String(value));
};

/** A template whose interpolations are escaped unless they are markup themselves. */
export const html = (strings: TemplateStringsArray, ...values: ReadonlyArray<Value>): Markup =>
  new Markup(strings.reduce((out, string, i) => out + render(values[i - 1]) + string));

/**
 * Paths from the ledger should look like `evidence/01/02-name.png` or `video/session-1.webm`.
 * Anything else (absolute paths, `..`, URL schemes) is not linked, so a damaged ledger cannot
 * point the page elsewhere.
 */
export const safeRelative = (path: string | undefined): string | undefined =>
  path !== undefined &&
  /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) &&
  !path.split('/').includes('..')
    ? path
    : undefined;

/* One distinct shape per status, so a status never depends on color alone. */
export const icons: Record<CaseStatus | 'done' | 'skipped' | 'pen' | 'chip' | 'play', Markup> = {
  passed: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  failed: html`<path d="M5 5l6 6M11 5l-6 6" />`,
  blocked: html`<path d="M4 8h8" />`,
  not_verified: html`<circle cx="8" cy="8" r="4.5" stroke-dasharray="2 2.2" />`,
  done: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  skipped: html``,
  pen: html`<path d="M3 13l1-3.5 6.5-6.5 2.5 2.5-6.5 6.5zM9.5 4l2.5 2.5" />`,
  chip: html`<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" /><path d="M6 6.5h4M6 9.5h4" />`,
  play: html`<path d="M5 3.5l7.5 4.5-7.5 4.5z" />`,
};

export const icon = (kind: keyof typeof icons, extraClass = '') =>
  html`<svg class="icon ${extraClass}" viewBox="0 0 16 16" aria-hidden="true">${icons[kind]}</svg>`;

export const badge = (status: CaseStatus) =>
  html`<span class="badge s-${status}">${icon(status)}<span>${statusLabel[status]}</span></span>`;

/** Who wrote a part of the page: the agent's write-up, or code that ran the browser. */
export const byAgent = html`<span class="by by-agent">${icon('pen')}Agent's write-up</span>`;
export const byCode = html`<span class="by by-code">${icon('chip')}Decided by code</span>`;

export const textParts = (parts: ReadonlyArray<TextPart>) =>
  parts.map((part) =>
    part.kind === 'text'
      ? html`${part.text}`
      : part.kind === 'value'
        ? html`<q class="value">${part.text}</q>`
        : html`<code>${part.text}</code>`,
  );

export const themeSwitch = html`<div
  class="theme"
  id="theme"
  role="group"
  aria-label="Color theme"
  hidden
>
  <button type="button" data-theme-set="light" aria-pressed="false">Light</button
  ><button type="button" data-theme-set="dark" aria-pressed="false">Dark</button
  ><button type="button" data-theme-set="system" aria-pressed="true">System</button>
</div>`;
