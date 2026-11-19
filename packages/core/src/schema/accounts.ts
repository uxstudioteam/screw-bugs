import { Schema } from 'effect';

/*
 * Test accounts: sessions a person signed in to once, which runs start from. The agent picks an
 * account by label for what its cases need (`about` says what kind of user it is); a person signs
 * in to it in the live view, where what they type goes to that browser only: never logged, recorded
 * or saved. Only the session is kept.
 */

/** At most this long, the `about` of an account (one line). */
export const ACCOUNT_ABOUT_MAX = 200;

/** A label such as `trial-user`: lower-case letters, digits and dashes, also a file name. */
export const AccountLabel = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/, {
    message: 'Use 1-40 lower-case letters, digits or dashes, starting with a letter or digit',
    // Effect leaves isPattern out of JSON Schema; this puts it in.
    toJsonSchema: () => ({ pattern: '^[a-z0-9][a-z0-9-]{0,39}$' }),
  }),
).annotate({ description: 'Label of a test account, such as trial-user.' });

/** What kind of user an account is, for the agent picking one: one line. */
export const AccountAbout = Schema.String.check(
  Schema.makeFilter(
    (text) =>
      !text.trim()
        ? 'Must not be blank'
        : text.length > ACCOUNT_ABOUT_MAX
          ? `At most ${ACCOUNT_ABOUT_MAX} characters`
          : /[\r\n]/.test(text)
            ? 'Must be one line'
            : undefined,
    {
      // Approximate (looser): JSON Schema's maxLength counts characters, the filter counts
      // UTF-16 code units, where an emoji can count as 2.
      toJsonSchema: () => [
        { maxLength: ACCOUNT_ABOUT_MAX, pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$' },
        true,
      ],
    },
  ),
).annotate({
  description: 'What kind of user this is, such as "On a 14-day trial, no card on file".',
});

/** A job's account: its label, or the label with what it is and whether to sign in again. */
export const JobAccount = Schema.Union([
  AccountLabel,
  Schema.Struct({
    label: AccountLabel,
    about: Schema.optionalKey(AccountAbout),
    renew: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          'Ask the user to sign in to it again (its saved session no longer works), unless that ' +
          'happened in the last 10 minutes.',
      }),
    ),
  }),
]);
export type JobAccount = typeof JobAccount.Type;

/** The label of a job's account. */
export const accountLabel = (account: JobAccount): string =>
  typeof account === 'string' ? account : account.label;

/** The `about` a job gave its account, if any. */
export const accountAboutOf = (account: JobAccount): string | undefined =>
  typeof account === 'string' ? undefined : account.about;

/** One saved account in `accounts.json`. Never a secret: the session is a file of its own. */
export const AccountEntry = Schema.Struct({
  label: AccountLabel,
  about: Schema.optionalKey(Schema.String),
  /** The origin it was signed in on, such as `http://localhost:3000`; runs elsewhere sign in again. */
  origin: Schema.String,
  /** When the session was saved, as an ISO time. */
  savedAt: Schema.String,
});
export type AccountEntry = typeof AccountEntry.Type;

/** `.screw-bugs/accounts.json`: the saved accounts, for agents to pick from. */
export const AccountsFile = Schema.Struct({
  version: Schema.Literal(1),
  accounts: Schema.Array(AccountEntry),
});
export type AccountsFile = typeof AccountsFile.Type;

/**
 * The parts of a saved session (Playwright's storage state) read to tell whether it may still
 * work. Everything else in the file is only for the browser.
 */
export const SavedSession = Schema.Struct({
  /**
   * Where and when this session was signed in, written in the same file (one atomic rename) so a
   * run never pairs a session with another one's origin; `accounts.json` only lists it.
   */
  account: Schema.Struct({ label: Schema.String, origin: Schema.String, savedAt: Schema.String }),
  cookies: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      domain: Schema.String,
      /** Seconds since the epoch; -1 for a cookie that lasts as long as the browser. */
      expires: Schema.Number,
    }),
  ),
  origins: Schema.Array(Schema.Struct({ origin: Schema.String })),
});
export type SavedSession = typeof SavedSession.Type;

/** Why a job's account needs a person to sign in before it can run. */
export type SignInWhy =
  | { readonly _tag: 'none' }
  | { readonly _tag: 'origin'; readonly saved: string }
  | { readonly _tag: 'expired' }
  | { readonly _tag: 'renew' };

/** One input the live view sends for the person signing in, in viewport CSS pixels. */
const Coordinate = Schema.Number.check(Schema.isBetween({ minimum: -10_000, maximum: 10_000 }));
const Modifiers = Schema.Array(Schema.Literals(['Alt', 'Control', 'Meta', 'Shift'])).check(
  Schema.isMaxLength(4),
);

export const SignInInput = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('mouse'),
    kind: Schema.Literals(['move', 'down', 'up']),
    x: Coordinate,
    y: Coordinate,
    button: Schema.optionalKey(Schema.Literals(['left', 'middle', 'right'])),
    clickCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
  }),
  Schema.Struct({
    type: Schema.Literal('wheel'),
    x: Coordinate,
    y: Coordinate,
    dx: Coordinate,
    dy: Coordinate,
  }),
  Schema.Struct({
    type: Schema.Literal('key'),
    /** A `KeyboardEvent.key`, such as `Enter`, `ArrowLeft` or `a`. */
    key: Schema.String.check(Schema.isPattern(/^(?:[A-Za-z0-9]{1,20}|[^\s]|\s)$/u)),
    modifiers: Schema.optionalKey(Modifiers),
  }),
  Schema.Struct({
    type: Schema.Literal('text'),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
  }),
  Schema.Struct({
    type: Schema.Literal('nav'),
    kind: Schema.Literals(['back', 'forward', 'reload']),
  }),
  Schema.Struct({
    type: Schema.Literal('viewport'),
    width: Schema.Int,
    height: Schema.Int,
  }),
]);
export type SignInInput = typeof SignInInput.Type;

/** What the live view posts: a few inputs at a time. */
export const SignInInputs = Schema.Array(SignInInput).check(Schema.isMaxLength(100));
