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
 * Links from one page to the other (the report's "Walkthrough", the walkthrough's "Full report")
 * stay relative: they are pages, not files to load, and a host serves them side by side under its
 * own policy, never from the file origin, which should not serve HTML that runs as a page.
 */

/** A path segment or the base's path: unreserved characters and valid percent escapes only. */
const SEGMENT = '(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+';

/**
 * `https://`, a lowercase host, an optional port, then a path of plain segments ending in `/`: no
 * credentials, query, fragment, quotes, `;`, `,`, spaces or anything else that could end an HTML
 * attribute or a CSP source, or change how a file's path joins onto it.
 */
const SHAPE = new RegExp(`^https://[a-z0-9-]+(?:\\.[a-z0-9-]+)*(?::[0-9]{1,5})?/(?:${SEGMENT}/)*$`);

/** What the URL parser makes of it is exactly it: no `.` segments, default port or other forms. */
const isCanonical = (text: string): boolean => {
  try {
    const url = new URL(text);
    return url.href === text && url.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * An asset base URL, for example `https://media.screwbugs.dev/runs/20261103-101500-ab12/`: an
 * `https:` URL in its canonical form, ending with `/`, with nothing in it that could get out of an
 * attribute or the Content Security Policy.
 */
export const AssetBaseUrl = Schema.String.check(
  Schema.isPattern(SHAPE, {
    message:
      'An asset base URL is https://<host>[:port]/<path>/ with only letters, digits, ".", "_", "~", "-" and percent escapes, ending with "/"',
  }),
  Schema.makeFilter((text: string) =>
    isCanonical(text) ? true : 'An asset base URL must be a canonical https: URL',
  ),
).pipe(Schema.brand('AssetBaseUrl'));
export type AssetBaseUrl = typeof AssetBaseUrl.Type;

/** How a page is rendered. With no options, both pages are exactly as they are written locally. */
export interface RenderOptions {
  /** Load the run's files from here instead of by relative path (see `AssetBaseUrl`). */
  readonly assetBaseUrl?: AssetBaseUrl | undefined;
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
  const base = Schema.decodeUnknownSync(AssetBaseUrl)(options.assetBaseUrl);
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
