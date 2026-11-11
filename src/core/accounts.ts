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

/** Whether `host` is an IP address (v4, or v6 in brackets or bare). */
const isIp = (host: string) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':');

/**
 * The site a host belongs to, for keeping a session to the app's own cookies: the host itself for
 * an IP address, `localhost` or a name without dots, else its last two labels (`app.acme.dev` →
 * `acme.dev`). Without a public suffix list, `shop.co.uk` gives `co.uk`, which keeps a little
 * more than the site, never less.
 */
export const siteOf = (host: string): string => {
  const bare = host.toLowerCase().replace(/^\./, '').replace(/\.$/, '');
  if (isIp(bare) || !bare.includes('.')) return bare;
  return bare.split('.').slice(-2).join('.');
};

/** Whether a cookie domain or an origin's host is on the same site as `origin`. */
export const sameSite = (origin: string, hostOrDomain: string): boolean => {
  const host = URL.parse(origin)?.hostname;
  return host !== undefined && siteOf(host) === siteOf(hostOrDomain);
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
export const sessionExpired = (session: SavedSession, nowMs: number): boolean =>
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
