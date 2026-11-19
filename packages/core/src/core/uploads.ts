import { UPLOAD_MAX_BYTES } from '../schema/index.js';

/*
 * Upload files are made by the caller, never by screw-bugs. Before a run starts, every file its
 * upload steps give is checked against the disk; what is wrong with one is listed as a file
 * needed (`FileNeeded`), so the caller's agent can create it and start the run again. The content
 * check is by magic bytes, so a text file renamed to `.pdf` is caught, unless the job skips it on
 * purpose for that file (`allowMismatch`), to test how a site handles an invalid file.
 */

/** How many bytes from the start of a file `contentMatches` looks at (text files are checked in it). */
export const UPLOAD_HEAD_BYTES = 1024 * 1024;
/** How many bytes from the end: enough for a ZIP's end record with the longest comment. */
export const UPLOAD_TAIL_BYTES = 65_535 + 22;

/** The start, the end and the size of a file, as `contentMatches` judges it. */
export interface FileSample {
  readonly head: Uint8Array;
  readonly tail: Uint8Array;
  readonly size: number;
}

interface Kind {
  /** As replies name it, such as `PDF` or `PNG image`. */
  readonly name: string;
  readonly matches: (sample: FileSample) => boolean;
}

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, at = 0) =>
  bytes.length >= at + prefix.length && prefix.every((b, i) => bytes[at + i] === b);

const includes = (bytes: Uint8Array, needle: ReadonlyArray<number>) => {
  for (let i = 0; i + needle.length <= bytes.length; i++)
    if (startsWith(bytes, needle, i)) return true;
  return false;
};

/**
 * Valid UTF-8 without NUL bytes, as far as the head goes; a character cut at the end of the head
 * is fine.
 */
const isText = ({ head }: FileSample) => {
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
};

const PDF_START = ascii('%PDF-');
const PDF_END = ascii('%%EOF');
const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_END = ascii('IEND');
const ZIP_START = [0x50, 0x4b, 0x03, 0x04];
const ZIP_END = [0x50, 0x4b, 0x05, 0x06];

/** A ZIP archive (as Office files are): a local file header first, an end record last. */
const isZip = ({ head, tail }: FileSample) =>
  startsWith(head, ZIP_START) && includes(tail, ZIP_END);

const kinds: Readonly<Record<string, Kind>> = {
  pdf: {
    name: 'PDF',
    // Readers accept a PDF whose end marker is within its last kilobyte.
    matches: ({ head, tail }) =>
      startsWith(head, PDF_START) && includes(tail.slice(-1024), PDF_END),
  },
  png: {
    name: 'PNG image',
    matches: ({ head, tail }) => startsWith(head, PNG_START) && includes(tail.slice(-12), PNG_END),
  },
  jpg: { name: 'JPEG image', matches: ({ head }) => startsWith(head, [0xff, 0xd8, 0xff]) },
  jpeg: { name: 'JPEG image', matches: ({ head }) => startsWith(head, [0xff, 0xd8, 0xff]) },
  gif: {
    name: 'GIF image',
    matches: ({ head }) => startsWith(head, ascii('GIF87a')) || startsWith(head, ascii('GIF89a')),
  },
  webp: {
    name: 'WebP image',
    matches: ({ head }) => startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8),
  },
  docx: { name: 'Word document', matches: isZip },
  pptx: { name: 'PowerPoint presentation', matches: isZip },
  xlsx: { name: 'Excel workbook', matches: isZip },
  txt: { name: 'text file', matches: isText },
  csv: { name: 'CSV file', matches: isText },
  json: { name: 'JSON file', matches: isText },
  md: { name: 'Markdown file', matches: isText },
};

const extensionOf = (path: string) => {
  const name = path.split(/[\\/]/).at(-1) ?? path;
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

/** What a file should be, from its extension, such as `PDF`; `.xyz file` or `file` otherwise. */
export const uploadTypeOf = (path: string): string => {
  const extension = extensionOf(path);
  return kinds[extension]?.name ?? (extension ? `.${extension} file` : 'file');
};

/**
 * Whether the content of a file fits its extension. Files of a type not checked (unknown or no
 * extension) always do.
 */
export const contentMatches = (path: string, sample: FileSample): boolean =>
  kinds[extensionOf(path)]?.matches(sample) ?? true;

/** Why a file given for an upload cannot be used. */
export type FileProblem =
  | 'missing'
  | 'not_a_file'
  | 'empty'
  | 'too_big'
  | 'wrong_type'
  | 'outside_project'
  | 'unreadable';

/** A file a job needs before it can run, and why the one on disk (if any) does not do. */
export interface FileNeeded {
  /** As the job gives it, relative to the project. */
  readonly path: string;
  /** What it should be, from its extension (`uploadTypeOf`). */
  readonly type: string;
  readonly about?: string;
  /** The job skips its content check on purpose (see `UploadFile`). */
  readonly allowMismatch?: boolean;
  readonly problem: FileProblem;
  /** `problem` in words, such as `not really a PDF`. */
  readonly reason: string;
}

const MB = 1024 * 1024;
/** Rounded up, so a file just over the limit never reads as exactly the limit. */
const megabytes = (bytes: number) => `${(Math.ceil((bytes / MB) * 10) / 10).toFixed(1)} MB`;

/** `problem` in a few plain words, for a file of type `type`. */
export const fileProblemText = (
  problem: FileProblem,
  details: { readonly type: string; readonly size?: number; readonly error?: string },
): string => {
  switch (problem) {
    case 'missing':
      return 'missing';
    case 'not_a_file':
      return 'a folder, not a file';
    case 'empty':
      return 'empty';
    case 'too_big':
      return `too big (${megabytes(details.size ?? 0)}; at most ${UPLOAD_MAX_BYTES / MB} MB)`;
    case 'wrong_type':
      return `not really a ${details.type}; its content does not match its extension`;
    case 'outside_project':
      return 'outside the project (it links to a file elsewhere)';
    case 'unreadable':
      return `could not be read${details.error ? ` (${details.error})` : ''}`;
  }
};

/** A files-needed reply lists at most this many files. */
export const FILES_LISTED = 10;

/** What the files-needed reply and the report say of a file whose content check is skipped. */
export const MISMATCH_ALLOWED = 'type check skipped on purpose';

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * The reply when upload files are missing or unusable, so nothing started: a sentence with the
 * count, one line per file (path, type, why, and what it should hold, whole: `about` is at most
 * `ABOUT_MAX` characters already), then one sentence telling the caller to create them with
 * synthetic content and start again.
 */
export const formatFilesNeeded = (files: ReadonlyArray<FileNeeded>): string => {
  const lines = files
    .slice(0, FILES_LISTED)
    .map(
      (file) =>
        `- ${file.path} (${file.type}${file.allowMismatch === true ? `, ${MISMATCH_ALLOWED}` : ''}): ${file.reason}` +
        (file.about?.trim() ? `. About: ${oneLine(file.about)}` : ''),
    );
  const more = files.length - FILES_LISTED;
  const one = files.length === 1;
  return [
    `Nothing was started: ${files.length} upload ${one ? 'file is' : 'files are'} missing or unusable.`,
    ...lines,
    ...(more > 0 ? [`- and ${more} more.`] : []),
    `Create ${one ? 'it' : 'them'} at ${one ? 'that path' : 'those paths'} in the project with synthetic test content (no real personal data), then start the run again.`,
  ].join('\n');
};
