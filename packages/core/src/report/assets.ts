import { Schema } from 'effect';

/*
 * Where the pages load the run's files from. Locally (and by default) every file is linked by its
 * path relative to the run folder, so a report works from disk and after the folder is moved. A
 * host that serves the files from another origin (screw-bugs Cloud: pages on one host, the run's
 * files straight from a bucket on another) passes an asset base URL: then every link to a file of
 * the run (screenshots, the videos and their `#t=` timecodes, the raw JSON files) is that URL
 * plus the file's path, and the page's Content Security Policy lets images and media, and nothing
 * else, load from its origin.
 *
 * Links from one page to the other (the report's "Walkthrough", the walkthrough's "Report")
 * stay relative: they are pages, not files to load, and a host serves them side by side under its
 * own policy, never from the file origin, which should not serve HTML that runs as a page.
 */

/** A path segment or the base's path: unreserved characters and valid percent escapes only. */
const SEGMENT = '(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+';

/**
 * What the URL parser must make of a base: `https://`, a lowercase (punycode for an IDN) host, an
 * optional port, then a path of plain segments ending in `/`: no credentials, query, fragment,
 * quotes, `;`, `,`, spaces or anything else that could end an HTML attribute or a CSP source, or
 * change how a file's path joins onto it.
 */
const SHAPE = new RegExp(`^https://[a-z0-9-]+(?:\\.[a-z0-9-]+)*(?::[0-9]{1,5})?/(?:${SEGMENT}/)*$`);

/**
 * Characters a base may not hold before parsing, though the parser would escape or drop them:
 * quotes, `;`, `,`, `<`, `>`, `\`, whitespace and control characters. Asking for them is a mistake
 * (or an attempt to get out of an attribute or the policy), never something to quietly repair.
 */
// oxlint-disable-next-line no-control-regex -- control characters are exactly what is refused
const FORBIDDEN = /["';,<>\\\s\u0000-\u001f\u007f]/;

/** A `.` or `..` segment, also percent-escaped, which the parser would quietly resolve away. */
const DOT_SEGMENT = /\/(?:\.|%2e){1,2}(?:\/|$)/i;

/**
 * The base as the URL parser writes it (lowercase or punycode host, no default port), when it is
 * a safe one; otherwise why not.
 */
const normalize = (text: string): { readonly href: string } | { readonly error: string } => {
  if (FORBIDDEN.test(text) || DOT_SEGMENT.test(text))
    return {
      error:
        'An asset base URL may not hold quotes, ";", ",", "<", ">", "\\", whitespace, control characters or "." segments',
    };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: 'An asset base URL must be an absolute https: URL' };
  }
  if (url.protocol !== 'https:') return { error: 'An asset base URL must use https:' };
  if (!text.endsWith('/')) return { error: 'An asset base URL must end with "/"' };
  if (
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    text.includes('?') ||
    text.includes('#')
  )
    return { error: 'An asset base URL may not hold credentials, a query or a fragment' };
  if (!SHAPE.test(url.href))
    return {
      error:
        'An asset base URL is https://<host>[:port]/<path>/ with only letters, digits, ".", "_", "~", "-" and percent escapes in its path, ending with "/"',
    };
  return { href: url.href };
};

/**
 * An asset base URL, for example `https://media.screwbugs.dev/runs/20261103-101500-ab12/`: an
 * `https:` URL ending with `/`, with nothing in it that could get out of an attribute or the
 * Content Security Policy. An uppercase or international host and an explicit `:443` are fine:
 * the pages use the base as the URL parser normalizes it (`assetsOf`).
 */
export const AssetBaseUrl = Schema.String.check(
  Schema.makeFilter((text: string) => {
    const result = normalize(text);
    return 'href' in result ? true : result.error;
  }),
).pipe(Schema.brand('AssetBaseUrl'));
export type AssetBaseUrl = typeof AssetBaseUrl.Type;

/** How a page is rendered. With no options, both pages are exactly as they are written locally. */
export interface RenderOptions {
  /** Load the run's files from here instead of by relative path (see `AssetBaseUrl`). */
  readonly assetBaseUrl?: AssetBaseUrl | undefined;
  /**
   * Whether the menu bar has the Share button (default true), which puts a run on screw-bugs Cloud
   * through the local report server. A host whose pages are already on Cloud (Cloud itself) passes
   * false, so the pages carry no button and no link to a share route at all.
   */
  readonly share?: boolean | undefined;
}

/** Where a page's links to the run's files point, and the origin its policy lets them load from. */
export interface Assets {
  /** The URL of a file of the run, from its (already safe) path relative to the run folder. */
  readonly url: (path: string) => string;
  /** The origin files load from, when not the page's own. */
  readonly origin: string | undefined;
}

/** Files by relative path, as the run writes them. */
export const LOCAL_ASSETS: Assets = { url: (path) => path, origin: undefined };

/**
 * The page's assets for `options`. The base URL is checked again here, so a caller that skipped
 * decoding it (or cast a string) cannot get anything unchecked into the page: it throws instead.
 */
export const assetsOf = (options: RenderOptions | undefined): Assets => {
  if (options?.assetBaseUrl === undefined) return LOCAL_ASSETS;
  const result = normalize(Schema.decodeUnknownSync(AssetBaseUrl)(options.assetBaseUrl));
  // Decoding just checked it, so this only narrows the type.
  if (!('href' in result)) throw new Error(result.error);
  const base = result.href;
  return {
    url: (path) => base + path.split('/').map(encodeURIComponent).join('/'),
    origin: new URL(base).origin,
  };
};

/**
 * Both pages' Content Security Policy: nothing by default; images and media from the page's own
 * origin, from disk and (images) data URLs, plus the asset origin when there is one; Google Fonts'
 * stylesheet and fonts; the one script by its hash.
 */
export const contentPolicy = (scriptHash: string, assetOrigin?: string): string => {
  const extra = assetOrigin === undefined ? '' : ` ${assetOrigin}`;
  return (
    `default-src 'none'; img-src 'self' file: data:${extra}; media-src 'self' file:${extra}; ` +
    "font-src https://fonts.gstatic.com; style-src 'unsafe-inline' https://fonts.googleapis.com; " +
    `script-src ${scriptHash}; base-uri 'none'; form-action 'none'`
  );
};
