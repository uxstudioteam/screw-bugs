import { Schema } from 'effect';

/*
 * screw-bugs Cloud's upload protocol, as the local report server speaks it (the Share button).
 * The Cloud repo's `docs/upload-protocol.md` is the reference: a person clicks Share in a report
 * the local server served; the server sends the browser to Cloud's `/share/new` with a loopback
 * `callback` and a random `state`; Cloud signs the person in, asks them to confirm, and sends the
 * browser back to the callback with the `state` and a one-time upload `ticket`; the server then
 * uploads with the ticket as a bearer token:
 *
 *   1. POST /api/shares                     the scrubbed bundle and its files -> `CreatedShare`
 *   2. PUT  <upload url>                    each file's bytes
 *   3. POST <complete url>                  -> `CompletedShare`
 *
 * and sends the browser to `resultUrl`, the share's page on Cloud.
 */

/** The `state` the server makes per share: 16-128 of `A-Za-z0-9_-` (ours: 64 hex digits). */
export const ShareState = Schema.String.check(
  Schema.makeFilter((text: string) =>
    /^[A-Za-z0-9_-]{16,128}$/.test(text) ? undefined : 'Must be 16-128 of A-Za-z0-9_-',
  ),
);

/** A one-time upload ticket: 43 characters of base64url (32 random bytes). */
export const ShareTicket = Schema.String.check(
  Schema.makeFilter((text: string) =>
    /^[A-Za-z0-9_-]{43}$/.test(text) ? undefined : 'Must be 43 characters of base64url',
  ),
);

/** What Cloud's callback brings back to the local server, in its query. */
export const ShareCallback = Schema.Struct({
  state: ShareState,
  ticket: ShareTicket,
  api: Schema.String,
});
export type ShareCallback = typeof ShareCallback.Type;

/** Cloud's reply to the start of an upload: where each file goes, and where to complete. */
export const CreatedShare = Schema.Struct({
  slug: Schema.String,
  /** Where to PUT each file, in the order they were given. */
  uploads: Schema.Array(Schema.Struct({ path: Schema.String, url: Schema.String })),
  completeUrl: Schema.String,
  expiresAt: Schema.String,
});
export type CreatedShare = typeof CreatedShare.Type;

/**
 * Cloud's reply once every file is stored: the link to give out, and the share's own page.
 * `permanent` when the link does not expire (an admin's, or on the Cloud plan), whatever
 * `expiresAt` says.
 */
export const CompletedShare = Schema.Struct({
  slug: Schema.String,
  url: Schema.String,
  resultUrl: Schema.String,
  expiresAt: Schema.String,
  permanent: Schema.optionalKey(Schema.Boolean),
});
export type CompletedShare = typeof CompletedShare.Type;

/** Every error reply of Cloud: a stable code and one sentence for people. */
export const ShareErrorReply = Schema.Struct({ error: Schema.String, message: Schema.String });
export type ShareErrorReply = typeof ShareErrorReply.Type;

/*
 * The hand-off for a report opened from another device (`http://pop-os:<port>`, over a tailnet),
 * where Cloud cannot send the browser back to a loopback callback. Much as `stripe login` does: the
 * local server asks Cloud for a share request with the SHA-256 of a secret it keeps
 * (`POST /api/share-requests`), shows the person the request's pairing code and sends them to
 * `confirmUrl`, which shows the same code; they compare the two by eye and approve there.
 * Meanwhile the server claims the request with the secret
 * (`POST /api/share-requests/<id>/claim`) every `interval` seconds until Cloud gives the ticket,
 * then uploads as above. Only the server that holds the secret can claim the ticket. What keeps a
 * link someone else made from getting a ticket into the person's account is the person: they
 * approve only a share they started themselves, whose code their own report shows.
 */

/** Cloud's reply to a new share request. */
export const ShareRequestCreated = Schema.Struct({
  id: ShareTicket,
  /** The pairing code the report shows, for the person to compare with Cloud's, such as `K7QM-4MDX`. */
  code: Schema.String.check(
    Schema.makeFilter((text: string) =>
      /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(text) ? undefined : 'Must look like ABCD-EFGH',
    ),
  ),
  confirmUrl: Schema.String,
  /** Seconds to wait between claims. */
  interval: Schema.Number,
  expiresAt: Schema.String,
});
export type ShareRequestCreated = typeof ShareRequestCreated.Type;

/** Cloud's reply to a claim once the person confirmed: the ticket, and where to upload. */
export const ShareClaimed = Schema.Struct({ ticket: ShareTicket, api: Schema.String });
export type ShareClaimed = typeof ShareClaimed.Type;
