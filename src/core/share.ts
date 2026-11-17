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

/**
 * URLs inside any text: `http:` or `https:` up to whitespace. What ends one in prose (`.`, `,`, a
 * closing bracket or quote) stays outside it, unless the URL ends with a secret's value, which
 * that punctuation could belong to: then the whole match is scrubbed as one URL, so the secret is
 * hidden whole (and the prose loses that punctuation).
 */
const URL_IN_TEXT = /\bhttps?:\/\/\S+/gi;
const URL_END = /[.,;:!?)\]}'"`>]+$/;

/** A string that is a URL and nothing else, scrubbed whole. */
const WHOLE_URL = /^https?:\/\/\S+$/i;

/** `params` with the values of secret-looking names hidden, in place and order; or undefined. */
const hideParams = (params: URLSearchParams): URLSearchParams | undefined => {
  let changed = false;
  const entries = [...params].map(([name, value]): [string, string] => {
    if (!SECRET_PARAM.test(name) || value === HIDDEN) return [name, value];
    changed = true;
    return [name, HIDDEN];
  });
  return changed ? new URLSearchParams(entries) : undefined;
};

/**
 * `url` without what may be a secret: a user name and password, and the values of query and
 * fragment parameters with secret-looking names (`?token=hidden`). Unchanged, byte for byte, when
 * it has none, or does not parse.
 */
export const scrubUrl = (url: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  let changed = false;
  if (parsed.username !== '' || parsed.password !== '') {
    parsed.username = '';
    parsed.password = '';
    changed = true;
  }
  const query = hideParams(new URLSearchParams(parsed.search));
  if (query !== undefined) {
    parsed.search = query.toString();
    changed = true;
  }
  // A fragment of parameters, as OAuth's implicit flow gives tokens (`#access_token=…`).
  if (parsed.hash.includes('=')) {
    const fragment = hideParams(new URLSearchParams(parsed.hash.slice(1)));
    if (fragment !== undefined) {
      parsed.hash = fragment.toString();
      changed = true;
    }
  }
  return changed ? parsed.href : url;
};

/** Whether `url` ends with the value of a secret-looking parameter (of its fragment, else query). */
const endsWithSecret = (url: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const params =
    parsed.hash !== ''
      ? parsed.hash.includes('=')
        ? new URLSearchParams(parsed.hash.slice(1))
        : undefined
      : new URLSearchParams(parsed.search);
  const last = params === undefined ? undefined : [...params.keys()].at(-1);
  return last !== undefined && SECRET_PARAM.test(last);
};

/** `text` with every URL in it scrubbed (`scrubUrl`). */
export const scrubText = (text: string): string =>
  WHOLE_URL.test(text)
    ? scrubUrl(text)
    : text.replace(URL_IN_TEXT, (found) => {
        const end = URL_END.exec(found)?.[0] ?? '';
        const url = found.slice(0, found.length - end.length);
        if (end === '' || !endsWithSecret(url)) return scrubUrl(url) + end;
        return scrubUrl(found);
      });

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

/**
 * The size of the WebP file `bytes`, or undefined unless it is one whole: a RIFF `WEBP` container
 * whose length is the file's, holding a lossy (`VP8 `), lossless (`VP8L`) or extended (`VP8X`)
 * image.
 */
export const webpSize = (bytes: Uint8Array): PixelSize | undefined => {
  if (bytes.length < 30 || !ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WEBP')) return undefined;
  if (u32le(bytes, 4) + 8 !== bytes.length) return undefined;
  const size = (width: number, height: number) =>
    width > 0 && height > 0 ? { width, height } : undefined;
  if (ascii(bytes, 12, 'VP8 ')) {
    // A key frame's start code, then 14 bits each of width and height (2 bits of scale above).
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return size(
      (bytes[26]! | (bytes[27]! << 8)) & 0x3fff,
      (bytes[28]! | (bytes[29]! << 8)) & 0x3fff,
    );
  }
  if (ascii(bytes, 12, 'VP8L')) {
    // A signature byte, then 14 bits each of width - 1 and height - 1.
    if (bytes[20] !== 0x2f) return undefined;
    const bits = u32le(bytes, 21);
    return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (ascii(bytes, 12, 'VP8X')) {
    // 24 bits each of canvas width - 1 and height - 1.
    const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1;
    const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1;
    return size(width, height);
  }
  return undefined;
};
