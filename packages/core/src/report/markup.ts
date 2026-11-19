import type { CaseStatus, ReportBundle } from '../schema/index.js';
import { BUG_DARK, BUG_GIF_ON_DARK, BUG_GIF_ON_LIGHT, BUG_LIME, bugStill } from './bug.js';
import { iconSvg, type IconName, type IconOptions } from './icons.js';
import { statusLabel, type TextPart } from './view.js';

/*
 * The pieces both HTML pages (the report and the walkthrough) are built from: escaped templates,
 * safe relative links, status icons, the brand's bug, and the prompt (the top bar: `menu-bar.ts`).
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
 * The report icon, as the design's light and dark favicons draw it: a pixel page with a folded
 * corner, its outline dark, or lime on dark, on nothing. `faviconSvg(style)` colors it: `light`,
 * `dark`, or `system`, which follows `prefers-color-scheme` (the browser's, not the page's theme
 * button). Inline, so the page stays one file; the CSP allows `data:` images. `assets/icon.svg` is
 * the same drawing, as a file for tools that look for a project icon (T3 Code).
 */
const LIME = '#96F011';
const INK = '#1D1D1D';
const ICON_PATH =
  'M94 2H464V57H94zM409 2H464V464H409zM48 48H103V464H48zM103 57H149V103H103zM103 409H149V455H103z' +
  'M363 409H409V455H363zM94 455H418V510H94zM279 57H334V187H279zM279 132H409V187H279z';
const faviconSvg = (style: string) =>
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'>" +
  `<style>${style}</style>` +
  `<path d='${ICON_PATH}'/>` +
  '</svg>';
const LIGHT_STYLE = `path{fill:${INK}}`;
const DARK_STYLE = `path{fill:${LIME}}`;
const iconUrl = (style: string) => `data:image/svg+xml,${faviconSvg(style).replaceAll('#', '%23')}`;
const FAVICON = {
  light: iconUrl(LIGHT_STYLE),
  dark: iconUrl(DARK_STYLE),
  system: iconUrl(`${LIGHT_STYLE}@media (prefers-color-scheme:dark){${DARK_STYLE}}`),
};

/**
 * `<meta name="generator">` with the screw-bugs version that built the page's bundle, so whoever
 * serves or shares the page can tell which version made it without the bundle; nothing when the
 * bundle does not know it.
 */
export const generatorMeta = ({ generator }: ReportBundle) => {
  if (generator === undefined) return '';
  const content = `${generator.name} ${generator.version}`;
  return html`<meta name="generator" content="${content}" />`;
};

/**
 * The pages' favicon: the system's colors at first, and each theme's in `data-*`, which the theme
 * button's script (`THEME_BUTTON_JS`) puts in `href` as the reader switches.
 */
export const favicon = html`<link
  rel="icon"
  type="image/svg+xml"
  href="${FAVICON.system}"
  id="favicon"
  data-light="${FAVICON.light}"
  data-dark="${FAVICON.dark}"
  data-system="${FAVICON.system}"
/>`;

/**
 * Geist and Geist Mono from Google Fonts, in exactly the weights the pages use (Geist 400,
 * 500, 600 for the menu bar (`menu-bar.ts`), and 700; Geist Mono 400 and 500). Offline, or where Google cannot be reached, the pages use
 * the system fonts after them in `--sans` and `--mono`. The CSPs allow these two hosts only.
 */
const GOOGLE_FONTS_CSS =
  'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap';

export const webFonts = html`<link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="${GOOGLE_FONTS_CSS}" />`;

/** A Lucide icon (see `icons.ts`) as markup for the page templates. */
export const icon = (name: IconName, options?: IconOptions) => new Markup(iconSvg(name, options));

/** screw-bugs' website, which the brand links to. */
export const SITE_URL = 'https://screwbugs.dev';

/** The project's home, from `package.json`'s `repository`. */
export const REPO_URL = 'https://github.com/uxstudioteam/screw-bugs';

/*
 * The glyph in each status's circle, one distinct shape per status: Lucide's check, x and minus,
 * and the question mark of its circle-question-mark (the status's own circle stands in for its
 * circle). Bolder than Lucide's usual stroke, as they are small and white on a color.
 */
const statusGlyphs: Record<CaseStatus, Markup> = {
  passed: icon('check', { size: 14, strokeWidth: 3.5 }),
  failed: icon('x', { size: 14, strokeWidth: 3.5 }),
  blocked: icon('minus', { size: 14, strokeWidth: 3.5 }),
  not_verified: icon('circle-question-mark', {
    size: 14,
    strokeWidth: 3.5,
    without: '<circle cx="12" cy="12" r="10"/>',
  }),
};

/** A status as an icon: a filled circle with its glyph. Always next to its words, never alone. */
export const statusIcon = (status: CaseStatus) =>
  html`<span class="st s-${status}" aria-hidden="true">${statusGlyphs[status]}</span>`;

/** A status as an icon and its words, such as ✕ Failed. */
export const statusTag = (status: CaseStatus) =>
  html`<span class="tag s-${status}"
    >${statusIcon(status)}<span class="st-label">${statusLabel[status]}</span></span
  >`;

/**
 * screw-bugs' mark: the idle bug, animated, in the color of the page's theme (one image per theme;
 * the styles show the one that matches, the reader's choice included). Where the reader prefers less
 * motion, the bug at rest instead. Decorative: the brand's name is beside it.
 */
const bugMark = (gif: string, color: string, theme: string) =>
  html`<picture class="${`bug bug-${theme}`}"
    ><source media="(prefers-reduced-motion: reduce)" srcset="${bugStill(color)}" />
    <img src="${gif}" alt=""
  /></picture>`;

/** The bug of each theme (`bugMark`), for the menu bar (`menu-bar.ts`). */
export const brandMark = html`${bugMark(BUG_GIF_ON_LIGHT, BUG_DARK, 'light')}${bugMark(BUG_GIF_ON_DARK, BUG_LIME, 'dark')}`;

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
