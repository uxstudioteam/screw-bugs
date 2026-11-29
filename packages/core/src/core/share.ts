import type { ReportBundle, Step } from '../schema/index.js';

/*
 * What a share on screw-bugs Cloud holds (see `src/schema/share.ts` for the protocol): the run's
 * report bundle with secrets taken out, and the screenshots and videos it links to. Cloud takes
 * only image and video files under the run's `evidence/`, `annotated/` and `video/` folders, by the
 * same relative paths the bundle uses; never HTML or JSON. Taking secrets out is the local side's
 * job: Cloud only drops fields its schema does not know.
 */

/** The folders of a run whose files a share may hold. */
export const SHARE_DIRS = ['evidence', 'annotated', 'video'] as const;

/** The file types a share may hold, by extension. */
export const SHARE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'webm',
  'mp4',
]);

const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const MAX_PATH = 200;

/**
 * Whether Cloud takes a file at `path` (relative to the run folder): under one of `SHARE_DIRS`,
 * plain segments only (no `..`, hidden files or escapes), an image or video, at most 200
 * characters. The same rule as Cloud's own.
 */
export const shareable = (path: string): boolean => {
  if (path.length === 0 || path.length > MAX_PATH) return false;
  const segments = path.split('/');
  if (segments.length < 2 || !(SHARE_DIRS as ReadonlyArray<string>).includes(segments[0]!))
    return false;
  if (!segments.every((segment) => SEGMENT.test(segment))) return false;
  const dot = path.lastIndexOf('.');
  return dot > 0 && SHARE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
};

/**
 * The files of the run a share of `bundle` holds: every screenshot, annotated copy and session
 * video the bundle links to that Cloud takes (`shareable`), each once, in a stable order.
 */
export const shareFiles = (bundle: ReportBundle): ReadonlyArray<string> => {
  const paths = new Set<string>();
  for (const entry of bundle.ledger.cases) {
    for (const path of entry.evidence) paths.add(path);
    for (const shot of entry.shots ?? []) paths.add(shot.path);
  }
  for (const session of bundle.ledger.sessions ?? [])
    if (session.video !== undefined) paths.add(session.video);
  for (const path of Object.values(bundle.annotated ?? {})) paths.add(path);
  return [...paths].filter(shareable).sort();
};

/** What a secret is replaced with in a shared bundle. */
export const HIDDEN = 'hidden';

/**
 * A field that takes a secret, by how a step names it (its label, accessible name, text, alt or CSS
 * selector): a password, PIN, one-time or security code, token, key, card number and the like.
 */
const SECRET_FIELD =
  /pass(?:word|code|phrase)?|pwd|secret|token|api[\s_-]?key|private[\s_-]?key|\botp\b|one[\s_-]?time|2fa|mfa|totp|\bpin\b|cvc|cvv|security[\s_-]?code|card[\s_-]?number|cc-?num|\bssn\b|social[\s_-]?security|credential/i;

/**
 * A URL query or fragment parameter whose value may be a secret: tokens, keys, signatures,
 * sessions, codes, passwords and the like.
 */
const SECRET_PARAM =
  /token|secret|pass|pwd|auth|key|sig|session|sess|sid|code|otp|jwt|credential|nonce|ticket|state|cookie/i;

/*
 * Secrets in text are found without finding where URLs start and end, which prose, markdown,
 * JSON and HTML make guesswork: by their parameters and credentials alone, also percent-encoded
 * once (a URL inside another's parameter: `?next=%2Freset%3Ftoken%3D…`). Each scan is one pass.
 */

/** Whether `text` has `token` at `at`, in any case (for `%3F` and the like). */
const hasAt = (text: string, at: number, token: string): boolean =>
  text.length >= at + token.length &&
  (token.length === 1
    ? text[at] === token
    : text.slice(at, at + token.length).toUpperCase() === token);

/**
 * The first of `tokens` (written in upper case) that `text` has at `at`, in any case, or
 * undefined. Only a token whose first character is there is compared.
 */
const tokenAt = (text: string, at: number, tokens: ReadonlyArray<string>): string | undefined => {
  const first = text[at];
  return tokens.find(
    (token) => (token[0] === first || token[0] === first?.toUpperCase()) && hasAt(text, at, token),
  );
};

const WHITESPACE = /\s/;

/** What starts a parameter: `?`, `&` or `#`, also percent-encoded. */
const PARAM_MARKS = ['?', '&', '#', '%3F', '%26', '%23'];

/** What ends a parameter's name, also percent-encoded. */
const EQUALS = ['=', '%3D'];

/** What starts a parameter, and ends its name, written plainly. */
const PLAIN_MARKS = ['?', '&', '#'];
const PLAIN_EQUALS = ['='];

/** What ends a parameter's value written plainly, and percent-encoded too after an encoded `=`. */
const VALUE_ENDS = { plain: ['&', '#'], encoded: ['&', '#', '%26', '%23'] } as const;

/**
 * Whether a parameter's name looks like a secret's, decoded as a URL decodes it: `+` a space,
 * each valid `%XX` its byte, anything else as written (so `to%6Ben%` is `token%`).
 */
const secretName = (name: string): boolean =>
  SECRET_PARAM.test(
    name
      .replace(/\+/g, ' ')
      .replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
  );

/**
 * `text` with the value of every parameter with a secret-looking name hidden: after `?`, `&` or
 * `#` (or `%3F`, `%26`, `%23`) and its name, from its `=` (or `%3D`) up to whitespace or the next
 * `&` or `#` (also `%26` or `%23` after an encoded `=`). The value runs on through punctuation,
 * quotes and brackets, as a secret may hold them: hidden, they go with it (`?token=abc). Then`
 * gives `?token=hidden Then`). Another parameter's value is searched too, as a URL can follow it
 * with no space between (`["/x?lang=en","/y?token=…"]`).
 */
const hideSecretParams = (text: string): string => {
  let scrubbed = '';
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    const mark = tokenAt(text, at, PARAM_MARKS);
    if (mark === undefined) {
      at++;
      continue;
    }
    // The name: up to `=`, or no parameter here at whitespace or another mark. After a plain
    // mark, the name is decoded as a URL decodes it, so only plain `=`, `?`, `&` and `#` end it
    // (`?token%26hint=…` is one name); after an encoded one, encoded ones end it too.
    const plain = mark.length === 1;
    const nameAt = at + mark.length;
    let end = nameAt;
    let equals: string | undefined;
    while (end < text.length) {
      equals = tokenAt(text, end, plain ? PLAIN_EQUALS : EQUALS);
      if (
        equals !== undefined ||
        WHITESPACE.test(text[end]!) ||
        tokenAt(text, end, plain ? PLAIN_MARKS : PARAM_MARKS)
      )
        break;
      end++;
    }
    if (equals === undefined || end === nameAt || !secretName(text.slice(nameAt, end))) {
      // Marks inside this name or its value are looked at too: they may start one of a URL
      // encoded in it.
      at = nameAt;
      continue;
    }
    const valueAt = end + equals.length;
    const ends = equals === '=' ? VALUE_ENDS.plain : VALUE_ENDS.encoded;
    let valueEnd = valueAt;
    while (
      valueEnd < text.length &&
      !WHITESPACE.test(text[valueEnd]!) &&
      tokenAt(text, valueEnd, ends) === undefined
    )
      valueEnd++;
    scrubbed += text.slice(copied, valueAt) + HIDDEN;
    copied = valueEnd;
    at = valueEnd;
  }
  return scrubbed + text.slice(copied);
};

/** What may come right before a URL's `//`: a scheme's `:`, `=`, whitespace, a quote or bracket. */
const BEFORE_AUTHORITY = /[:=\s"'`([{<,]/;

/**
 * What ends a host and its user info: whitespace, `/`, `?`, `#`, and what a URL never holds
 * unencoded (RFC 3986) and JSON, markdown or HTML put around one: double quotes, backticks,
 * `<>`, `[]`, `{}`, `|`, `\` and `^`. So an email address further on
 * (`{"url":"https://a.dev","email":"u@b.dev"}`, `[https://a.dev](mailto:u@b.dev)`) is never
 * taken for credentials, while a password may hold `'`, `(`, `)` or `,`, as a URL's may.
 */
const HOST_END = /[\s/?#"`<>[\]{}|\\^]/;

/** After encoded slashes, `HOST_END` and `/?#` percent-encoded (`%22` for `"`, and so on). */
const ENCODED_HOST_END = [
  '%2F',
  '%3F',
  '%23',
  '%22',
  '%60',
  '%3C',
  '%3E',
  '%5B',
  '%5D',
  '%7B',
  '%7D',
  '%7C',
  '%5C',
  '%5E',
];

/** `http:` or `https:`, as a word, which a browser reads with any slashes after it, or none. */
const WEB_SCHEMES = ['HTTPS:', 'HTTP:'];

/** A slash before a host as written: `/` or `\`, also percent-encoded. */
const SLASHES = ['/', '\\', '%2F', '%5C'];

/** `BEFORE_AUTHORITY` percent-encoded, as in a URL or JSON inside another URL's parameter. */
const ENCODED_BEFORE_AUTHORITY = [
  '%3A',
  '%3D',
  '%20',
  '%22',
  '%27',
  '%60',
  '%28',
  '%5B',
  '%7B',
  '%3C',
  '%2C',
];

/** The slashes from `at` on (`/`, `\`, `%2F`, `%5C`): where they end, how many, any encoded. */
const slashesAt = (text: string, at: number) => {
  let end = at;
  let count = 0;
  let encoded = false;
  for (let slash = tokenAt(text, end, SLASHES); slash; slash = tokenAt(text, end, SLASHES)) {
    end += slash.length;
    count++;
    encoded ||= slash.length > 1;
  }
  return { end, count, encoded };
};

/**
 * Where a host (and the user info before it) starts if a URL's authority starts at `at`, and
 * whether its slashes were percent-encoded (any of them): after two or more slashes (`/`, `\`,
 * `%2F`, `%5C`, mixed as they come) at the start of the text, or after a scheme's `:`, `=`,
 * whitespace, a quote, bracket or comma, written plainly or percent-encoded; or after `http:` or
 * `https:` and any slashes or none, as browsers read `https:/user:pw@host` and
 * `https:////user:pw@host`.
 */
const authorityAt = (
  text: string,
  at: number,
): { readonly at: number; readonly encoded: boolean } | undefined => {
  const scheme = tokenAt(text, at, WEB_SCHEMES);
  const slash = tokenAt(text, at, SLASHES);
  if (scheme === undefined && slash === undefined) return undefined;
  // A URL starts here only at the text's start or after a boundary (`/docs/http:x@y` is a path).
  const after =
    at === 0 ||
    BEFORE_AUTHORITY.test(text[at - 1]!) ||
    (at >= 3 && tokenAt(text, at - 3, ENCODED_BEFORE_AUTHORITY) !== undefined);
  if (!after) return undefined;
  if (scheme !== undefined) {
    const slashes = slashesAt(text, at + scheme.length);
    return { at: slashes.end, encoded: slashes.encoded };
  }
  const slashes = slashesAt(text, at);
  return slashes.count >= 2 ? { at: slashes.end, encoded: slashes.encoded } : undefined;
};

/**
 * `text` without the user name and password of any URL in it (`https://user:pw@host` gives
 * `https://host`, `//user:pw@host` gives `//host`), also with any of it percent-encoded once
 * (`https%3A%2F%2Fuser%3Apw%40host`, `https%3A//…`, `//user%3Apw%40host`). The user info runs
 * from a host's `//` (or `%2F%2F`: at the start, or after a scheme's `:`, `=`, whitespace, a quote,
 * bracket or comma, or `%3A` or `%3D`) to the last `@` (or `%40`) before the host ends
 * (`HOST_END`, and `%2F`, `%3F` or `%23` after encoded slashes), as a URL parser reads it, so a
 * password holding `@` goes whole. A `//` inside a path (`/a//contact@b.dev`) is not a host's.
 */
const hideCredentials = (text: string): string => {
  let scrubbed = '';
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    const hostAt = authorityAt(text, at);
    if (hostAt === undefined) {
      at++;
      continue;
    }
    const encoded = hostAt.encoded;
    let end = hostAt.at;
    let userEnd: number | undefined;
    while (
      end < text.length &&
      !HOST_END.test(text[end]!) &&
      !(encoded && tokenAt(text, end, ENCODED_HOST_END))
    ) {
      if (text[end] === '@') userEnd = end + 1;
      else if (hasAt(text, end, '%40')) userEnd = end + 3;
      end++;
    }
    if (userEnd !== undefined) {
      scrubbed += text.slice(copied, hostAt.at);
      copied = userEnd;
    }
    at = Math.max(end, at + 1);
  }
  return scrubbed + text.slice(copied);
};

/**
 * `text` without what may be a secret in a URL: the value of every query or fragment parameter
 * with a secret-looking name (`?token=hidden`, `&code=hidden`, `#access_token=hidden`) and the
 * user name and password before a host (`https://a.dev/`), wherever they are: in an absolute URL,
 * one relative to the page (`/reset?code=…`, `reset?code=…`, `?token=…`), one percent-encoded
 * inside another, a sentence, JSON or markdown. Nothing else changes, byte for byte; linear in the
 * text's length.
 */
export const scrubText = (text: string): string => hideSecretParams(hideCredentials(text));

/** A URL scrubbed as `scrubText` scrubs text. */
export const scrubUrl = (url: string): string => scrubText(url);

/** Every string in `value` (a JSON value), scrubbed (`scrubText`). */
const scrubStrings = (value: unknown): unknown => {
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map(scrubStrings);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, scrubStrings(inner)]),
    );
  return value;
};

/** Whether `step` types into a field that takes a secret (see `SECRET_FIELD`). */
export const typesSecret = (step: Step): boolean =>
  step.action === 'fill' &&
  Object.values(step.target).some((name) => typeof name === 'string' && SECRET_FIELD.test(name));

/**
 * `bundle` as it may leave the machine: what was typed into a field that takes a secret (a
 * password, a code, a token, see `typesSecret`) is `hidden`, and so are the credentials and
 * secret-looking parameters of every URL in it (`scrubUrl`), wherever they appear (the target, its
 * steps, page addresses, reasons, the write-up). What it cannot know stays: a secret in a URL's
 * path or in free text, or typed into a field named like any other, and whatever the screenshots
 * and video show.
 */
export const scrubBundle = (bundle: ReportBundle): ReportBundle => {
  const cases = bundle.spec.cases?.map((entry) => ({
    ...entry,
    steps: entry.steps.map((step) =>
      typesSecret(step) && step.action === 'fill' ? { ...step, value: HIDDEN } : step,
    ),
  }));
  const typed: ReportBundle =
    cases === undefined ? bundle : { ...bundle, spec: { ...bundle.spec, cases } };
  // Only strings change, so the result keeps the bundle's shape.
  return scrubStrings(typed) as ReportBundle;
};

/*
 * Smaller screenshots for a share: the person's browser re-encodes PNG screenshots as WebP at
 * their own size (see `src/cli/share.ts`), and the share holds the WebP in its place, under the
 * same path with `.webp`. Only screenshots the ledger describes (`shots`) and annotated copies
 * change: older runs without `shots` name their screenshots by `.png` endings the report reads.
 */

/** The screenshots of `bundle` a share may hold as WebP instead: its PNGs, of `shareFiles`. */
export const encodableFiles = (bundle: ReportBundle): ReadonlySet<string> => {
  const paths = new Set<string>();
  for (const entry of bundle.ledger.cases)
    for (const shot of entry.shots ?? []) paths.add(shot.path);
  for (const path of Object.values(bundle.annotated ?? {})) paths.add(path);
  return new Set([...paths].filter((path) => shareable(path) && /\.png$/i.test(path)));
};

/** Where the WebP of the screenshot at `path` goes: the same path, ending `.webp`. */
export const webpPath = (path: string): string => path.replace(/\.png$/i, '.webp');

/**
 * `bundle` with its file paths changed as `renames` says (old path to new), wherever the bundle
 * names them: each case's evidence, their names and shots, and the annotated copies.
 */
export const renameFiles = (
  bundle: ReportBundle,
  renames: ReadonlyMap<string, string>,
): ReportBundle => {
  if (renames.size === 0) return bundle;
  const to = (path: string) => renames.get(path) ?? path;
  return {
    ...bundle,
    ledger: {
      ...bundle.ledger,
      cases: bundle.ledger.cases.map((entry) => ({
        ...entry,
        evidence: entry.evidence.map(to),
        ...(entry.evidenceNames === undefined
          ? {}
          : {
              evidenceNames: Object.fromEntries(
                Object.entries(entry.evidenceNames).map(([path, name]) => [to(path), name]),
              ),
            }),
        ...(entry.shots === undefined
          ? {}
          : { shots: entry.shots.map((shot) => ({ ...shot, path: to(shot.path) })) }),
      })),
    },
    ...(bundle.annotated === undefined
      ? {}
      : {
          annotated: Object.fromEntries(
            Object.entries(bundle.annotated).map(([id, path]) => [id, to(path)]),
          ),
        }),
  };
};

/** An image's size in pixels. */
export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

const u32be = (bytes: Uint8Array, at: number) =>
  ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

const u32le = (bytes: Uint8Array, at: number) =>
  (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;

/**
 * The most pixels a WebP image has on a side. A browser asked to encode a taller screenshot (a
 * long full-page one) gives a cut-down image, so such screenshots are never offered.
 */
export const WEBP_MAX_SIDE = 16383;

/** How many bytes of a PNG `pngSize` reads: the signature and the IHDR chunk's size fields. */
export const PNG_HEADER_BYTES = 24;

/** The size of the PNG whose first bytes are `bytes`, or undefined for anything else. */
export const pngSize = (bytes: Uint8Array): PixelSize | undefined => {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < PNG_HEADER_BYTES || !signature.every((byte, i) => bytes[i] === byte))
    return undefined;
  if (!ascii(bytes, 12, 'IHDR')) return undefined;
  const width = u32be(bytes, 16);
  const height = u32be(bytes, 20);
  return width > 0 && height > 0 ? { width, height } : undefined;
};

/** The size a VP8 (lossy) or VP8L (lossless) image chunk's `data` says, or undefined. */
const imageSize = (kind: string, data: Uint8Array): PixelSize | undefined => {
  if (kind === 'VP8 ') {
    // A frame tag that says key frame, its start code, then 14 bits each of width and height
    // (2 bits of scale above), and image data after them.
    if (data.length <= 10 || (data[0]! & 1) !== 0) return undefined;
    if (data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return undefined;
    const width = (data[6]! | (data[7]! << 8)) & 0x3fff;
    const height = (data[8]! | (data[9]! << 8)) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (kind === 'VP8L') {
    // A signature byte, then 14 bits each of width - 1 and height - 1, and image data after them.
    if (data.length <= 5 || data[0] !== 0x2f) return undefined;
    const bits = u32le(data, 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return undefined;
};

/**
 * The size of the WebP file `bytes`, or undefined unless it is one whole still image: a RIFF
 * `WEBP` container whose length is the file's, made of chunks that fill it exactly (each padded
 * to an even length), holding one lossy (`VP8 `) or lossless (`VP8L`) image with data in it,
 * first or after an extended header (`VP8X`, not animated) whose canvas is the image's size.
 * It does not decode the image, so a file can still be broken inside its image data.
 */
export const webpSize = (bytes: Uint8Array): PixelSize | undefined => {
  if (bytes.length < 20 || !ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WEBP')) return undefined;
  if (u32le(bytes, 4) + 8 !== bytes.length) return undefined;
  const chunks: Array<{ readonly kind: string; readonly data: Uint8Array }> = [];
  let at = 12;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) return undefined;
    const kind = String.fromCharCode(...bytes.subarray(at, at + 4));
    const size = u32le(bytes, at + 4);
    const end = at + 8 + size;
    if (end > bytes.length) return undefined;
    chunks.push({ kind, data: bytes.subarray(at + 8, end) });
    at = end + (size % 2);
  }
  if (at !== bytes.length) return undefined;
  const images = chunks.filter((chunk) => chunk.kind === 'VP8 ' || chunk.kind === 'VP8L');
  if (images.length !== 1) return undefined;
  const image = images[0]!;
  const size = imageSize(image.kind, image.data);
  if (size === undefined) return undefined;
  const first = chunks[0]!;
  if (first === image) return size;
  if (first.kind !== 'VP8X' || first.data.length < 10) return undefined;
  // Not animated (an animation has frames in ANMF chunks, not one image).
  if ((first.data[0]! & 0x02) !== 0) return undefined;
  const width = (first.data[4]! | (first.data[5]! << 8) | (first.data[6]! << 16)) + 1;
  const height = (first.data[7]! | (first.data[8]! << 8) | (first.data[9]! << 16)) + 1;
  return width === size.width && height === size.height ? size : undefined;
};
