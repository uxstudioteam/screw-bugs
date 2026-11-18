import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from '@effect/vitest';
import {
  frameChanged,
  type GrayImage,
  grayPng,
  STILL_LEVEL,
  STILL_MIN_MS,
  STILL_PIXELS,
  stillStretches,
  stillWithin,
} from '../src/core/index.js';

// Boundary: zlib has no Effect service; the PNGs here are built and read as ffmpeg's would be.
const inflate = (data: Uint8Array): Uint8Array => inflateSync(data);

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, body: Uint8Array) => {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  out.set(
    [...type].map((ch) => ch.charCodeAt(0)),
    4,
  );
  out.set(body, 8);
  view.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
  return out;
};

/**
 * A greyscale PNG of `rows`, each row written with `filter` (0 to 4) and its data split over two
 * IDAT chunks; `color` and `depth` can make it another kind of PNG.
 */
const png = (
  rows: ReadonlyArray<ReadonlyArray<number>>,
  filter = 0,
  { color = 0, depth = 8 }: { color?: number; depth?: number } = {},
) => {
  const width = rows[0]!.length;
  const height = rows.length;
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([depth, color, 0, 0, 0], 8);
  const at = (x: number, y: number) => (x < 0 || y < 0 ? 0 : rows[y]![x]!);
  const raw = rows.flatMap((row, y) => [
    filter,
    ...row.map((v, x) => {
      const [a, b, c] = [at(x - 1, y), at(x, y - 1), at(x - 1, y - 1)];
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const predicted = [0, a, b, (a + b) >> 1, paeth][filter]!;
      return (v - predicted + 256) & 0xff;
    }),
  ]);
  const data = deflateSync(Uint8Array.from(raw));
  const half = Math.floor(data.length / 2);
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', data.subarray(0, half)),
    chunk('IDAT', data.subarray(half)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
};

const rows = [
  [10, 200, 30, 255],
  [0, 128, 64, 90],
  [77, 12, 250, 1],
];

const image = (pixels: ReadonlyArray<number>, width = 4): GrayImage => ({
  width,
  height: pixels.length / width,
  pixels: Uint8Array.from(pixels),
});

describe('grayPng', () => {
  it('reads an 8-bit grey PNG written with any row filter', () => {
    for (const filter of [0, 1, 2, 3, 4])
      expect(grayPng(png(rows, filter), inflate)).toEqual(image(rows.flat()));
  });

  it('reads no other kind of PNG, and nothing that is not one', () => {
    expect(grayPng(png(rows, 0, { color: 2 }), inflate)).toBeUndefined();
    expect(grayPng(png(rows, 0, { depth: 16 }), inflate)).toBeUndefined();
    expect(grayPng(png(rows, 5), inflate)).toBeUndefined();
    expect(grayPng(Uint8Array.from([1, 2, 3]), inflate)).toBeUndefined();
    const cut = png(rows);
    expect(grayPng(cut.subarray(0, cut.length - 30), inflate)).toBeUndefined();
  });
});

describe('stillStretches', () => {
  const blank = image(Array.from({ length: 16 }, () => 100));
  /** `blank` with its first `n` pixels moved by `by` grey levels. */
  const moved = (n: number, by: number) =>
    image(Array.from({ length: 16 }, (_, i) => (i < n ? 100 + by : 100)));

  it('counts a frame as changed only past the noise, in enough pixels', () => {
    expect(frameChanged(blank, moved(16, STILL_LEVEL))).toBe(false);
    expect(frameChanged(blank, moved(STILL_PIXELS - 1, 80))).toBe(false);
    expect(frameChanged(blank, moved(STILL_PIXELS, STILL_LEVEL + 1))).toBe(true);
    expect(
      frameChanged(
        blank,
        image(
          Array.from({ length: 8 }, () => 100),
          2,
        ),
      ),
    ).toBe(true);
  });

  it('finds where frames stand still, long enough, to the end of the last frame', () => {
    const changed = moved(16, 50);
    // 250 ms a frame: still 0–1.5 s, a change at frame 7, a short still run, then still from
    // frame 9 to the end (frame 13 ends at 3.5 s).
    const frames = [
      ...Array.from({ length: 7 }, () => blank),
      changed,
      blank,
      ...Array.from({ length: 5 }, () => changed),
    ];
    expect(stillStretches(frames, 250)).toEqual([
      { fromMs: 0, toMs: 1_500 },
      { fromMs: 2_250, toMs: 3_500 },
    ]);
    expect(stillStretches([blank, changed, blank, changed], 250)).toEqual([]);
    expect(stillStretches([], 250)).toEqual([]);
  });

  it('cuts stretches at the end of the video, leaving out what is too short then', () => {
    const stretches = [
      { fromMs: 0, toMs: 4_000 },
      { fromMs: 8_000, toMs: 12_500 },
      { fromMs: 9_500, toMs: 12_000 },
    ];
    expect(stillWithin(stretches, 9_001)).toEqual([
      { fromMs: 0, toMs: 4_000 },
      { fromMs: 8_000, toMs: 9_001 },
    ]);
    expect(stillWithin(stretches, 20_000)).toEqual(stretches);
  });

  it('ends a still stretch at a change too slow to show between two frames, such as a fade', () => {
    // Every frame a little lighter than the one before (never past the noise between two), for
    // 5 s: the picture changes, so no stretch covers the fade.
    const fade = Array.from({ length: 20 }, (_, i) =>
      image(Array.from({ length: 16 }, () => 40 + i * (STILL_LEVEL - 2))),
    );
    for (let i = 1; i < fade.length; i++) expect(frameChanged(fade[i - 1]!, fade[i]!)).toBe(false);
    expect(stillStretches(fade, 250)).toEqual([]);
    expect(STILL_MIN_MS).toBe(1_000);
  });
});
