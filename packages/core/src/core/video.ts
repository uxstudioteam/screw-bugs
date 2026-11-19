import type { StillStretch } from '../schema/index.js';

/*
 * Checking a session's video without a video library: the WebM file says how long it is in its
 * header (Segment > Info > Duration), which is read here in pure code and compared with how long
 * the session ran. Video problems are reported in words; they never change a status.
 */

/** How many bytes from the start of a video file `webmDurationMs` needs. */
export const VIDEO_HEAD_BYTES = 64 * 1024;

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const CLUSTER = 0x1f43b675;

/** An EBML variable-length integer at `at`: its value (with or without the length marker). */
const vint = (bytes: Uint8Array, at: number, keepMarker: boolean) => {
  const first = bytes[at];
  if (first === undefined || first === 0) return undefined;
  const length = Math.clz32(first) - 23;
  if (at + length > bytes.length) return undefined;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = bytes[at + i]!;
    value = value * 256 + byte;
    allOnes &&= byte === 0xff;
  }
  return { value, length, unknown: !keepMarker && allOnes };
};

const readUint = (bytes: Uint8Array, at: number, size: number) => {
  let value = 0;
  for (let i = 0; i < size; i++) value = value * 256 + bytes[at + i]!;
  return value;
};

const readFloat = (bytes: Uint8Array, at: number, size: number) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, size);
  return size === 4 ? view.getFloat32(0) : size === 8 ? view.getFloat64(0) : undefined;
};

/**
 * How long a WebM video is, in ms, from the start of its file; undefined when the header does not
 * say (a file cut short before its header was finished, or not WebM at all).
 */
export const webmDurationMs = (bytes: Uint8Array): number | undefined => {
  let at = 0;
  let end = bytes.length;
  let scale = 1_000_000;
  let duration: number | undefined;
  let sawHeader = false;
  while (at < end) {
    const id = vint(bytes, at, true);
    if (id === undefined) return undefined;
    const size = vint(bytes, at + id.length, false);
    if (size === undefined) return undefined;
    const body = at + id.length + size.length;
    if (id.value === EBML) sawHeader = true;
    if (!sawHeader) return undefined;
    if (id.value === SEGMENT || id.value === INFO) {
      // Containers: read on inside them.
      if (!size.unknown) end = Math.min(bytes.length, body + size.value);
      at = body;
      continue;
    }
    if (size.unknown || id.value === CLUSTER) break;
    if (body + size.value > bytes.length) break;
    if (id.value === TIMECODE_SCALE) scale = readUint(bytes, body, size.value);
    if (id.value === DURATION) duration = readFloat(bytes, body, size.value);
    at = body + size.value;
  }
  return duration === undefined || !Number.isFinite(duration) || duration < 0
    ? undefined
    : Math.round((duration * scale) / 1_000_000);
};

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Why a session's video is missing or incomplete, or undefined when it looks whole: it exists,
 * is not empty, and is at least about as long as the session ran (it may be a little longer:
 * the recorder keeps the last frame until the browser closes).
 */
export const videoProblemOf = (
  file: { readonly size: number; readonly durationMs: number | undefined } | undefined,
  sessionMs: number,
): string | undefined => {
  if (file === undefined) return 'The video file was not saved.';
  if (file.size === 0) return 'The video file is empty.';
  if (file.durationMs === undefined)
    return 'The video file does not say how long it is, so it may have been cut short.';
  const slack = Math.max(2_000, sessionMs * 0.1);
  return file.durationMs < sessionMs - slack
    ? `The video is ${seconds(file.durationMs)} long, but the session ran for ${seconds(sessionMs)}.`
    : undefined;
};

/*
 * Where a session's video stands still, for the walkthrough's "Skip inactive". After a session,
 * Playwright's ffmpeg writes the video as small grey PNG frames (`STILL_FPS` a second,
 * `STILL_WIDTH` pixels wide); here, in pure code, they are decoded and compared one after
 * another. Measuring never changes the video, a status or anything a run did.
 */

/** Frames a second the video is sampled at to find where it stands still. */
export const STILL_FPS = 4;
/** How wide, in pixels, each sampled frame is (its height keeps the video's shape). */
export const STILL_WIDTH = 64;
/** A pixel changed when its grey level moved by more than this (the video's own noise stays under it). */
export const STILL_LEVEL = 8;
/** A frame changed when at least this many of its pixels did. */
export const STILL_PIXELS = 3;
/** Still stretches shorter than this are not recorded. */
export const STILL_MIN_MS = 1000;

/** A grey image: one byte a pixel, row by row. */
export interface GrayImage {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/**
 * The pixels of an 8-bit greyscale, non-interlaced PNG (what ffmpeg writes with `-pix_fmt gray`),
 * with `inflate` to undo its zlib compression; undefined for any other PNG or a broken one.
 */
export const grayPng = (
  bytes: Uint8Array,
  inflate: (data: Uint8Array) => Uint8Array,
): GrayImage | undefined => {
  if (bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  let width = 0;
  let height = 0;
  const data: Array<Uint8Array> = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    const type = tag(at + 4);
    const body = at + 8;
    if (body + length > bytes.length) return undefined;
    if (type === 'IHDR') {
      if (length < 13) return undefined;
      width = view.getUint32(body);
      height = view.getUint32(body + 4);
      const [depth, color, , , interlace] = bytes.subarray(body + 8, body + 13);
      if (depth !== 8 || color !== 0 || interlace !== 0) return undefined;
    } else if (type === 'IDAT') data.push(bytes.subarray(body, body + length));
    else if (type === 'IEND') break;
    at = body + length + 4;
  }
  if (width === 0 || height === 0 || data.length === 0) return undefined;
  const joined = new Uint8Array(data.reduce((n, d) => n + d.length, 0));
  data.reduce((offset, d) => (joined.set(d, offset), offset + d.length), 0);
  let raw: Uint8Array;
  try {
    raw = inflate(joined);
  } catch {
    return undefined;
  }
  if (raw.length < height * (width + 1)) return undefined;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (width + 1)];
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const value = raw[y * (width + 1) + 1 + x]!;
      const left = x > 0 ? pixels[row + x - 1]! : 0;
      const up = y > 0 ? pixels[row - width + x]! : 0;
      const corner = x > 0 && y > 0 ? pixels[row - width + x - 1]! : 0;
      const predicted =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? (left + up) >> 1
                : filter === 4
                  ? paeth(left, up, corner)
                  : undefined;
      if (predicted === undefined) return undefined;
      pixels[row + x] = (value + predicted) & 0xff;
    }
  }
  return { width, height, pixels };
};

/** Whether `next` shows something other than `previous`: `STILL_PIXELS` or more moved past `STILL_LEVEL`. */
export const frameChanged = (previous: GrayImage, next: GrayImage): boolean => {
  if (previous.width !== next.width || previous.height !== next.height) return true;
  let changed = 0;
  for (let i = 0; i < next.pixels.length; i++)
    if (Math.abs(next.pixels[i]! - previous.pixels[i]!) > STILL_LEVEL && ++changed >= STILL_PIXELS)
      return true;
  return false;
};

/**
 * The stretches in which frames sampled every `frameMs` (the first at 0) did not change (from one
 * to the next, nor from the first of the stretch), at least
 * `STILL_MIN_MS` long: from the first frame of each still run to its last, and to the end of the
 * last frame for a run that lasts to the end. In time order.
 */
export const stillStretches = (
  frames: ReadonlyArray<GrayImage>,
  frameMs: number,
): ReadonlyArray<StillStretch> => {
  const stretches: Array<StillStretch> = [];
  const add = (from: number, to: number) => {
    if (to - from >= STILL_MIN_MS) stretches.push({ fromMs: from, toMs: to });
  };
  let start = 0;
  // Each frame is compared with the one before and with the first of its still run, so a change
  // too slow to show between two frames (a fade) still ends the run.
  for (let i = 1; i < frames.length; i++)
    if (frameChanged(frames[i - 1]!, frames[i]!) || frameChanged(frames[start]!, frames[i]!)) {
      add(start * frameMs, (i - 1) * frameMs);
      start = i;
    }
  if (frames.length > 0) add(start * frameMs, frames.length * frameMs);
  return stretches;
};

/**
 * `stretches` cut at the end of a video `videoMs` long, leaving out those no longer
 * `STILL_MIN_MS` long. Read back at a constant rate, a video with a frame only where the page
 * changed can run on past its end: ffmpeg shows its last frame as long as the gap before it.
 */
export const stillWithin = (
  stretches: ReadonlyArray<StillStretch>,
  videoMs: number,
): ReadonlyArray<StillStretch> =>
  stretches
    .map((s) => ({ fromMs: s.fromMs, toMs: Math.min(s.toMs, videoMs) }))
    .filter((s) => s.toMs - s.fromMs >= STILL_MIN_MS);
