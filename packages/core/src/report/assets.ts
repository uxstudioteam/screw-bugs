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
  /**
   * Where the Feedback button sends (see `feedback.ts`): by default screw-bugs Cloud
   * (`DEFAULT_FEEDBACK_ORIGIN`), anonymously; `false` leaves the button out, and the page's policy
   * then allows no connection at all. `credentials` sends the page's cookies too, for a page Cloud
   * hosts on a site of its own, so Cloud knows who sent it. `'issues'` (the local pages') makes the
   * button a plain link to the project's GitHub issues (`ISSUES_URL`), opened in a new tab, with no
   * form and no connection either.
   */
  readonly feedback?: FeedbackOptions | 'issues' | false | undefined;
  /**
   * Whether the parts of the page carry which case, step, screenshot, issue or video they are, for
   * the Feedback button to send with what is pointed at (default false). Cloud turns it on for the
   * pages it hosts; a local page carries none.
   */
  readonly metadata?: boolean | undefined;
  /**
   * What a run on screw-bugs Cloud was charged, in US dollars: the report's summary card shows it
   * as a pill (`$0.49`, `<$0.01` under a cent) when it is a finite number above 0. A local run has
   * none.
   */
  readonly costUsd?: number | undefined;
  /**
   * Where Cloud posted the report (its bot's comment on the pull request, or its Slack thread): the
   * summary card's link goes there ("Read the report on GitHub"), in the place of the link to where
   * the request came from. Only an `http:` or `https:` URL counts.
   */
  readonly reply?: ReplyOptions | undefined;
  /**
   * The Cloud app a hosted report belongs to: the report's top bar gets "Sign in", which turns into
   * "My shares" when the reader is signed in there (`<origin>/api/report-viewer`), and the page's
   * policy lets it connect to that origin. Only a `FeedbackOrigin` counts; a local page has none.
   */
  readonly account?: AccountOptions | undefined;
}

/** Where Cloud posted a run's report (see `RenderOptions.reply`). */
export interface ReplyOptions {
  readonly source: 'github' | 'slack';
  readonly url: string;
}

/** The Cloud app of a hosted report (see `RenderOptions.account`). */
export interface AccountOptions {
  /** The app's origin, such as `https://screwbugs.dev` (`FeedbackOrigin`). */
  readonly origin: string;
}

/** Where a page's Feedback button sends, and how (see `RenderOptions.feedback`). */
export interface FeedbackOptions {
  /** A Cloud origin (`FeedbackOrigin`). */
  readonly origin: string;
  readonly credentials?: boolean | undefined;
}

/** Where the Feedback button sends by default: screw-bugs Cloud. */
export const DEFAULT_FEEDBACK_ORIGIN = 'https://screwbugs.dev';

/**
 * A Cloud origin feedback may go to: `https://<host>[:port]`, or `http:` on this machine
 * (localhost, 127.0.0.1, [::1]) for developing Cloud itself; exactly an origin, with nothing in it
 * that could get out of an attribute or the Content Security Policy.
 */
export const FeedbackOrigin = Schema.String.check(
  Schema.makeFilter((text: string) => {
    if (FORBIDDEN.test(text))
      return 'A feedback origin may not hold quotes, ";", ",", spaces or the like';
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return 'A feedback origin must be an absolute URL';
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
      return 'A feedback origin must use https: (http: only on this machine)';
    return (
      url.origin === text ||
      'A feedback origin is only scheme, host and port, such as https://screwbugs.dev'
    );
  }),
);

/** Where a page's Feedback button sends, when it has one. */
export interface Feedback {
  readonly origin: string;
  readonly credentials: boolean;
}

/**
 * The page's Feedback button for `options`, checked again here as `assetsOf` checks its base: a
 * caller that skipped decoding cannot get anything unchecked into the page.
 */
export const feedbackOf = (options: RenderOptions | undefined): Feedback | 'issues' | undefined => {
  const given = options?.feedback;
  if (given === false) return undefined;
  if (given === 'issues') return 'issues';
  const origin = Schema.decodeUnknownSync(FeedbackOrigin)(given?.origin ?? DEFAULT_FEEDBACK_ORIGIN);
  return { origin, credentials: given?.credentials === true };
};

/** What Cloud adds to a report it hosts (`RenderOptions`' `costUsd`, `reply` and `account`). */
export interface CloudExtras {
  /** The run's cost in US dollars, above 0. */
  readonly costUsd: number | undefined;
  readonly reply: ReplyOptions | undefined;
  /** The Cloud app's origin. */
  readonly account: string | undefined;
}

/** What a run on Cloud cost (`RenderOptions.costUsd`): a finite number of US dollars above 0. */
export const CostUsd = Schema.Number.check(
  Schema.makeFilter((n: number) => (Number.isFinite(n) && n > 0) || 'A cost is a number above 0'),
);

/** An absolute `http:` or `https:` URL. */
const WebUrl = Schema.String.check(
  Schema.makeFilter((text: string) => {
    try {
      const { protocol } = new URL(text);
      return protocol === 'https:' || protocol === 'http:' || 'A link must use http: or https:';
    } catch {
      return 'A link must be an absolute URL';
    }
  }),
);

/** Where Cloud posted a run's report (`RenderOptions.reply`). */
export const Reply = Schema.Struct({ source: Schema.Literals(['github', 'slack']), url: WebUrl });

/** The Cloud app of a hosted report (`RenderOptions.account`). */
export const Account = Schema.Struct({ origin: FeedbackOrigin });

/**
 * Cloud's extras for `options`, checked here with their schemas because Cloud passes them as they
 * are (cast, never decoded): a value that is not what it should be is left out, as if not given,
 * rather than put on the page or failing the render. A reply's URL is used as the URL parser
 * writes it.
 */
export const cloudExtrasOf = (options: RenderOptions | undefined): CloudExtras => {
  const cost: unknown = options?.costUsd;
  const reply: unknown = options?.reply;
  const account: unknown = options?.account;
  return {
    costUsd: Schema.is(CostUsd)(cost) ? cost : undefined,
    reply: Schema.is(Reply)(reply)
      ? { source: reply.source, url: new URL(reply.url).href }
      : undefined,
    account: Schema.is(Account)(account) ? account.origin : undefined,
  };
};

/** Where a page's links to the run's files point, and the origin its policy lets them load from. */
export interface Assets {
  /** The URL of a file of the run, from its (already safe) path relative to the run folder. */
  readonly url: (path: string) => string;
  /** The origin files load from, when not the page's own. */
  readonly origin: string | undefined;
  /** Whether the page's parts carry the feedback metadata (`RenderOptions.metadata`). */
  readonly meta: boolean;
}

/** Files by relative path, as the run writes them. */
export const LOCAL_ASSETS: Assets = { url: (path) => path, origin: undefined, meta: false };

/**
 * The page's assets for `options`. The base URL is checked again here, so a caller that skipped
 * decoding it (or cast a string) cannot get anything unchecked into the page: it throws instead.
 */
export const assetsOf = (options: RenderOptions | undefined): Assets => {
  const meta = options?.metadata === true;
  if (options?.assetBaseUrl === undefined) return meta ? { ...LOCAL_ASSETS, meta } : LOCAL_ASSETS;
  const result = normalize(Schema.decodeUnknownSync(AssetBaseUrl)(options.assetBaseUrl));
  // Decoding just checked it, so this only narrows the type.
  if (!('href' in result)) throw new Error(result.error);
  const base = result.href;
  return {
    url: (path) => base + path.split('/').map(encodeURIComponent).join('/'),
    origin: new URL(base).origin,
    meta,
  };
};

/**
 * Both pages' Content Security Policy: nothing by default; images and media from the page's own
 * origin, from disk and (images) data URLs, plus the asset origin when there is one; Google Fonts'
 * stylesheet and fonts; the page's scripts by their hashes (`scriptHash`, one or more separated by
 * spaces); connections only to where the Feedback button sends, when the page has one, and to the
 * Cloud app a hosted report asks whether its reader is signed in to (`accountOrigin`), each once.
 */
export const contentPolicy = (
  scriptHash: string,
  assetOrigin?: string,
  feedbackOrigin?: string,
  accountOrigin?: string,
): string => {
  const extra = assetOrigin === undefined ? '' : ` ${assetOrigin}`;
  const origins = [...new Set([feedbackOrigin, accountOrigin])].filter((o) => o !== undefined);
  const connect = origins.length === 0 ? '' : `connect-src ${origins.join(' ')}; `;
  return (
    `default-src 'none'; img-src 'self' file: data:${extra}; media-src 'self' file:${extra}; ${connect}` +
    "font-src https://fonts.gstatic.com; style-src 'unsafe-inline' https://fonts.googleapis.com; " +
    `script-src ${scriptHash}; base-uri 'none'; form-action 'none'`
  );
};
