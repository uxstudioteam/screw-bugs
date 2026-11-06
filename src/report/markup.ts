import type { CaseStatus } from '../schema/index.js';
import { statusLabel, type TextPart } from './view.js';

/*
 * The pieces both HTML pages (the report and the walkthrough) are built from: escaped templates,
 * safe relative links, status icons, the top bar with the theme switch, and the prompt.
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

export const textParts = (parts: ReadonlyArray<TextPart>) =>
  parts.map((part) =>
    part.kind === 'text'
      ? html`${part.text}`
      : part.kind === 'value'
        ? html`<q class="value">${part.text}</q>`
        : html`<code>${part.text}</code>`,
  );

/**
 * The screw-bugs bug on its 15 × 15 pixel grid, as the design's light and dark favicons draw it:
 * a dark bug on lime, or lime on dark where the browser is in dark mode (an SVG favicon follows
 * `prefers-color-scheme`, which is the tab strip's, not the page's theme switch). Inline, so the
 * page stays one file; the CSP allows `data:` images.
 */
const FAVICON_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 15 15'>" +
  '<style>rect{fill:#96F011}path{fill:#1D1D1D}' +
  '@media (prefers-color-scheme:dark){rect{fill:#1D1D1D}path{fill:#96F011}}</style>' +
  "<rect width='15' height='15'/>" +
  "<path d='M5 2h5v2H5zM4 4h7v1H4zM4 5h2v2H4zM1 6h2v2H1zM12 6h2v2h-2zM4 7h7v5H4zM2 8h11v1H2zM4 12h3v2H4zM9 12h2v2H9z'/>" +
  '</svg>';

export const favicon = html`<link
  rel="icon"
  type="image/svg+xml"
  href="${`data:image/svg+xml,${FAVICON_SVG.replaceAll('#', '%23')}`}"
/>`;

export const themeSwitch = html`<div
  class="theme"
  id="theme"
  role="group"
  aria-label="Color theme"
  hidden
>
  <button type="button" data-theme-set="light" aria-pressed="false">Light</button
  ><button type="button" data-theme-set="dark" aria-pressed="false">Dark</button
  ><button type="button" data-theme-set="system" aria-pressed="true">Auto</button>
</div>`;

/** The project's home, from `package.json`'s `repository`. */
export const REPO_URL = 'https://github.com/uxstudioteam/screw-bugs';

/* The glyph in each status's circle: one distinct shape per status. */
const statusGlyphs: Record<CaseStatus, Markup> = {
  passed: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  failed: html`<path d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6" />`,
  blocked: html`<path d="M4.5 8h7" />`,
  not_verified: html`<path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.3M8 11.6v.1" />`,
};

/** A status as an icon: a filled circle with its glyph. Always next to its words, never alone. */
export const statusIcon = (status: CaseStatus) =>
  html`<span class="st s-${status}" aria-hidden="true"
    ><svg viewBox="0 0 16 16">${statusGlyphs[status]}</svg></span
  >`;

/** A status as an icon and its words, such as ✕ Failed. */
export const statusTag = (status: CaseStatus) =>
  html`<span class="tag s-${status}"
    >${statusIcon(status)}<span class="st-label">${statusLabel[status]}</span></span
  >`;

/** screw-bugs' mark: a small pixel bug. */
const logo = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M5 1h2v2H5zM9 1h2v2H9zM4 3h8v2H4zM2 5h2v2H2zM12 5h2v2h-2zM4 5h8v8H4zM1 8h3v2H1zM12 8h3v2h-3zM2 11h2v2H2zM12 11h2v2h-2zM6 13h4v2H6z"
  />
</svg>`;

/**
 * The top row of both pages: the brand, when the run started, and links (the other page, the
 * project's GitHub) with the theme switch.
 */
export const topBar = (when: string, links: ReadonlyArray<Markup>) =>
  html`<header class="top">
    <span class="brand">${logo}<span>screw-bugs</span></span>
    <span class="when">${when}</span>
    <nav class="links" aria-label="Links">
      ${links.map((link) => html`${link}<span class="sep" aria-hidden="true">|</span>`)}
      <a href="${REPO_URL}" rel="noopener noreferrer">GitHub</a>
      ${themeSwitch}
    </nav>
  </header>`;

/**
 * What the user asked, in quotes, clamped to two lines; the page's script offers the rest in place
 * when it does not fit. Nothing when the job recorded no request.
 */
export const promptBlock = (text: string | undefined, extraClass = '') => {
  const asked = text?.trim();
  if (!asked) return '';
  return html`<div class="${`prompt ${extraClass}`.trim()}">
    <p class="prompt-text"><span class="sr">Asked: </span>“${asked}”</p>
    <button type="button" class="prompt-more" aria-expanded="false" hidden>Show full prompt</button>
  </div>`;
};
