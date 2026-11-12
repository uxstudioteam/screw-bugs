import type { CaseStatus, ReportBundle } from '../schema/index.js';
import { BUG_DARK, BUG_GIF_ON_DARK, BUG_GIF_ON_LIGHT, BUG_LIME, bugStill } from './bug.js';
import { iconSvg, type IconName, type IconOptions } from './icons.js';
import { GITHUB_MARK } from './logos.js';
import { formatDate, statusLabel, type TextPart } from './view.js';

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

export const favicon = html`<link
  rel="icon"
  type="image/svg+xml"
  href="${`data:image/svg+xml,${FAVICON_SVG.replaceAll('#', '%23')}`}"
/>`;

/**
 * Geist and Geist Mono from Google Fonts, in exactly the weights the type scale uses (Geist 400,
 * 500 and 700; Geist Mono 400 and 500). Offline, or where Google cannot be reached, the pages use
 * the system fonts after them in `--sans` and `--mono`. The CSPs allow these two hosts only.
 */
const GOOGLE_FONTS_CSS =
  'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;700&family=Geist+Mono:wght@400;500&display=swap';

export const webFonts = html`<link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="${GOOGLE_FONTS_CSS}" />`;

/** A Lucide icon (see `icons.ts`) as markup for the page templates. */
export const icon = (name: IconName, options?: IconOptions) => new Markup(iconSvg(name, options));

const themeButton = (theme: string, name: string, icon: Markup, pressed: boolean) =>
  html`<button
    type="button"
    data-theme-set="${theme}"
    aria-pressed="${String(pressed)}"
    aria-label="${name}"
    title="${name}"
  >
    ${icon}
  </button>`;

/** Light, dark, or the system's: icons with their names; hidden until the page's script runs. */
export const themeSwitch = html`<div
  class="theme"
  id="theme"
  role="group"
  aria-label="Color theme"
  hidden
>
  ${themeButton('light', 'Light theme', icon('sun', { size: 14 }), false)}${themeButton('dark', 'Dark theme', icon('moon', { size: 14 }), false)}${themeButton('system', 'Theme from system', icon('monitor', { size: 14 }), true)}
</div>`;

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

const brandMark = html`${bugMark(BUG_GIF_ON_LIGHT, BUG_DARK, 'light')}${bugMark(BUG_GIF_ON_DARK, BUG_LIME, 'dark')}`;

/** The brand: the bug and the website's name, a link to the website (the sign-in page's). */
export const brandLink = html`<a class="brand" href="${SITE_URL}" rel="noopener noreferrer"
  >${brandMark}<span class="brand-name">screwbugs.dev</span></a
>`;

/**
 * Where a page's Share button starts sharing its run on screw-bugs Cloud: a route of the local
 * report server (`src/cli/share.ts`), by absolute path, so it is the server the page came from.
 */
export const SHARE_START_PATH = '/.screw-bugs/share/start';

/**
 * The Share button: a link to the report server's start of a share. Hidden until the page's script
 * finds it was served by the local report server (`http:` on 127.0.0.1 or localhost): opened from
 * disk or on a host such as screw-bugs Cloud, there is no server to share it.
 */
const shareButton = (jobId: string) =>
  html`<a
    class="share-btn"
    href="${`${SHARE_START_PATH}?run=${encodeURIComponent(jobId)}`}"
    title="Share this report on screw-bugs Cloud: a link anyone can open for 7 days"
    hidden
    >${icon('share', { size: 14, strokeWidth: 2.25 })}<span>Share</span></a
  >`;

/**
 * The top row of both pages: the brand (a link to the website), when the run started, and links (the other page, the
 * project's GitHub) with the Share button (see `shareButton`) and the theme switch. When the run started is in UTC, saying so, until the
 * page's script puts it in the reader's own time (see `PLAYER_JS`).
 */
export const topBar = (startedAt: string, jobId: string, links: ReadonlyArray<Markup>) =>
  html`<header class="top">
    <a class="brand" href="${SITE_URL}" rel="noopener noreferrer"
      >${brandMark}<span class="brand-name">screwbugs.dev</span></a
    >
    <time class="when" datetime="${startedAt}">${formatDate(startedAt)}</time>
    <nav class="links" aria-label="Links">
      ${links.map(
        (link) =>
          html`${link}<span class="sep" data-orientation="vertical" aria-hidden="true"></span>`,
      )}
      <a class="gh" href="${REPO_URL}" rel="noopener noreferrer"
        >${new Markup(GITHUB_MARK)}GitHub</a
      >
      ${shareButton(jobId)} ${themeSwitch}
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
