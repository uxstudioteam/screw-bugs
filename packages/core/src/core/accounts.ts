import { DateTime, Option } from 'effect';
import type { SavedAccount } from './services.js';
import {
  accountAboutOf,
  type JobAccount,
  type SavedSession,
  type SignInWhy,
} from '../schema/index.js';

/** How recent a session counts as just signed in, so `renew` does not ask for it again. */
export const RENEW_GRACE_MS = 10 * 60_000;

/**
 * Whether the browser sends a cookie of `domain` (as Playwright gives it) to `origin`'s host. A
 * host-only cookie (no leading dot) goes to its own host alone; a domain cookie (`.acme.dev`) to
 * that host and every name under it (RFC 6265 domain matching). Browsers never keep a cookie for
 * a public suffix (`co.uk`, `github.io`), so this never takes in another site that shares one;
 * a sibling's cookie (`api.acme.dev` for `app.acme.dev`), or the parent's own host-only one, is
 * not kept either.
 */
export const sentTo = (origin: string, domain: string): boolean => {
  const host = URL.parse(origin)
    ?.hostname.toLowerCase()
    .replace(/^\[|\]$/g, '');
  const lower = domain.toLowerCase().replace(/\.$/, '');
  const bare = lower.replace(/^\./, '');
  if (host === undefined || bare === '') return false;
  return host === bare || (lower.startsWith('.') && host.endsWith(`.${bare}`));
};

/** The origin of a job URL, such as `http://localhost:3000`; undefined for one that is not a URL. */
export const originOf = (url: string): string | undefined => {
  const parsed = URL.parse(url);
  return parsed === null ? undefined : parsed.origin;
};

/**
 * Whether every cookie of the session has an expiry and it has passed: then the browser would
 * start with none of them, and the session cannot work. A session with no cookies at all may
 * live in storage, so it counts as working.
 */
export const sessionExpired = (session: Pick<SavedSession, 'cookies'>, nowMs: number): boolean =>
  session.cookies.length > 0 &&
  session.cookies.every((c) => c.expires > 0 && c.expires * 1000 <= nowMs);

/**
 * Why a run of a job with `account` at `url` cannot start from its saved session yet (a person has
 * to sign in to it first), or undefined when it can.
 */
export const needsSignIn = (
  account: JobAccount,
  url: string,
  saved: SavedAccount | undefined,
  nowMs: number,
): SignInWhy | undefined => {
  if (saved === undefined || saved.session === undefined) return { _tag: 'none' };
  if (saved.entry.origin !== originOf(url)) return { _tag: 'origin', saved: saved.entry.origin };
  if (sessionExpired(saved.session, nowMs)) return { _tag: 'expired' };
  const savedAt = Option.map(DateTime.make(saved.entry.savedAt), DateTime.toEpochMillis);
  const renew = typeof account !== 'string' && account.renew === true;
  const justSaved = Option.exists(savedAt, (at) => nowMs - at < RENEW_GRACE_MS);
  if (renew && !justSaved) return { _tag: 'renew' };
  return undefined;
};

/** What kind of user the account is: what the job says, else what was saved. */
export const aboutOf = (account: JobAccount, saved: SavedAccount | undefined) =>
  accountAboutOf(account) ?? saved?.entry.about;

/** Why the account needs signing in, as the end of a sentence about it. */
export const describeSignInWhy = (why: SignInWhy): string => {
  switch (why._tag) {
    case 'none':
      return 'has no saved sign-in yet';
    case 'origin':
      return `is signed in on ${why.saved}, not here`;
    case 'expired':
      return 'has a saved sign-in whose cookies have all expired';
    case 'renew':
      return 'was asked to sign in again';
  }
};

/** At most this long, the app's title as the live view shows it. */
export const SITE_TITLE_MAX = 120;

/** A page title on one line, cut to `SITE_TITLE_MAX`; undefined when blank. */
export const siteTitle = (raw: string): string | undefined => {
  const line = raw.replace(/\s+/g, ' ').trim();
  if (line === '') return undefined;
  return line.length > SITE_TITLE_MAX ? `${line.slice(0, SITE_TITLE_MAX - 1)}…` : line;
};

/** At most this many icon addresses are tried, best first. */
export const SITE_ICONS_MAX = 4;

/** The largest icon the live view shows, in bytes. */
export const SITE_ICON_BYTES_MAX = 64 * 1024;

/** Image types an icon is shown as. It goes in an `<img>`, where even an SVG runs no script. */
const SITE_ICON_TYPES = new Set([
  'image/png',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml',
  'image/gif',
  'image/jpeg',
  'image/webp',
]);

/** The image type of an icon from its `Content-Type`, or undefined when it is not one shown. */
export const siteIconType = (contentType: string | undefined): string | undefined => {
  const type = contentType?.split(';')[0]?.trim().toLowerCase();
  return type !== undefined && SITE_ICON_TYPES.has(type) ? type : undefined;
};
