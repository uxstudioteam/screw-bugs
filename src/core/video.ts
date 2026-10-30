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
