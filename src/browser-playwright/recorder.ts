import { type Cause, Clock, Data, Deferred, Effect, Exit, FileSystem, Queue, Stream } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import type { Page } from 'playwright-core';
import type { VideoFrame } from '../core/index.js';

/**
 * A session's video, recorded by screw-bugs itself rather than by Playwright's `recordVideo`:
 * the tab's screencast frames (JPEG, from `page.screencast`) go to Playwright's ffmpeg as
 * Matroska on its stdin, which writes VP9 WebM at a constant frame rate, as Playwright's own
 * recorder does (same container, encoder settings, frame times and last frame).
 *
 * Two frames are left out, so the video only ever shows the page as it renders on its own:
 *
 * - A frame that does not fit the video's size (`fits`). Chromium sends frames at the browser's
 *   own scale whatever size is asked for, except around a device-pixel capture on an emulated
 *   phone in a browser at 1x, where one may come at full device size (3x); Playwright's recorder
 *   crops it into the video, which shows the page's top left corner magnified for one frame.
 * - A frame painted while a screenshot is taken (`hold`). Every device-pixel capture (the step
 *   screenshots) changes how the page renders for a moment: on a phone, text comes out crisper
 *   and darker, then pale again, a flicker at every step. Such a frame is painted during the
 *   capture and often only arrives after it, so frames are judged by when they were painted.
 *
 * The video then holds the last frame it kept, as for any frame the browser does not send.
 */

/**
 * The most frames a second the video has (Playwright's recorder's rate). Unlike Playwright's, it
 * has only the frames the page changed in (the screencast sends one only then), so a still page
 * costs next to nothing to encode and store (`framePacer`).
 */
export const VIDEO_FPS = 25;
/**
 * How much smaller than the video a frame may be (Chromium rounds the screencast's size). One a
 * pixel larger is the page's odd last row or column, which the video leaves out (`videoSize`).
 */
export const FRAME_SLACK = 4;
/** How long the video shows its last frame at least, after it came (as in Playwright). */
export const LAST_FRAME_MS = 1_000;
/** How long ffmpeg gets to end after it was asked to stop, before it is killed. */
const FFMPEG_KILL_AFTER = '2 seconds';
/**
 * How many frames may wait for ffmpeg (seconds of video at `VIDEO_FPS`, some MB of JPEG). While
 * it is that far behind, new frames are dropped and the video holds the last one it has.
 */
export const BACKLOG_FRAMES = 10 * VIDEO_FPS;
/** How long ffmpeg may take, after the first frame, to open the video it writes. */
export const READY_TIMEOUT_MS = 3_000;
/** How often whether it has is looked at. */
const READY_POLL = '50 millis';

export interface FrameSize {
  readonly width: number;
  readonly height: number;
}

/** `1280×800`. */
export const sizeText = (size: FrameSize): string => `${size.width}×${size.height}`;

/**
 * Why a session's video could not be recorded, by what went wrong, so `doctor` can tell them
 * apart: the browser's frames were all left out for their size (`frames_rejected`), the tab sent
 * none (`no_frames`), ffmpeg could not start or encode (`encoder`), or the video could not be
 * written or read back (`output`).
 */
export class RecordingFailed extends Data.TaggedError('RecordingFailed')<{
  readonly reason: 'frames_rejected' | 'no_frames' | 'encoder' | 'output';
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * What the recorder says when every frame the browser sent was left out for its size: the last
 * such size, against the video's. A window smaller than the viewport (a headless window on
 * macOS whose contents lost the toolbar's height) sends frames cut short.
 */
export const rejectedFramesText = (
  observed: FrameSize | undefined,
  count: number,
  video: FrameSize,
): string =>
  observed === undefined
    ? `the browser sent ${count} frame${count === 1 ? '' : 's'} that could not be read, so ffmpeg got none.`
    : `the browser sent ${sizeText(observed)} frames, but the video needs ${sizeText(video)} ` +
      `(${count} frame${count === 1 ? '' : 's'} left out), so ffmpeg got none.`;

/** A JPEG's size, from its first start-of-frame segment; undefined when it has none. */
export const jpegSize = (bytes: Uint8Array): FrameSize | undefined => {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const u16 = (at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Markers without a length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    // Start of frame (baseline, progressive and the rest), not DHT, JPG or DAC.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return at + 8 < bytes.length ? { height: u16(at + 5), width: u16(at + 7) } : undefined;
    // Start of scan or end of image: no frame header came first.
    if (marker === 0xda || marker === 0xd9) return undefined;
    at += 2 + u16(at + 2);
  }
  return undefined;
};

/**
 * Whether a frame of `frame`'s size shows the page whole in a video of `video`'s: the video's
 * size, a little smaller or a pixel larger; or, from a window wider or taller than the viewport
 * (`window`, see `windowFrames`), up to the window's size, the viewport in its top left corner,
 * which the video crops. A frame larger than the window (a device-pixel capture's, in a browser at
 * 1x) is never one.
 */
export const fits = (frame: FrameSize, video: FrameSize, window?: FrameSize): boolean =>
  frame.width <= Math.max(video.width + 1, window?.width ?? 0) &&
  frame.height <= Math.max(video.height + 1, window?.height ?? 0) &&
  frame.width >= video.width - FRAME_SLACK &&
  frame.height >= video.height - FRAME_SLACK;

/**
 * The most a window of `window`'s size lets in once a frame of `first`'s size was kept: as tall as
 * that frame and a pixel, no more than the window, and as wide as the window. The window's height
 * can count room its contents do not have (macOS keeps a toolbar's: 1280×887 for 1280×800 of
 * contents), and a full-page screenshot makes the screencast send one frame the size of the page,
 * whose top left corner is the page's, not the viewport's: within the window's size, the video
 * would show it cropped, and keep showing it until the page paints again. The first kept frame is
 * as tall as the window's contents: the session waits for it (`Recorder.ready`) before any step,
 * and frames from before the window was fit are shorter than the video, never kept. Its width is
 * not bounded the same way: a phone's frames in a window wider than it (Chrome 158 on macOS) are
 * the window's width at first and the viewport's after a navigation, and either may come first.
 */
export const firstBound = (first: FrameSize, window: FrameSize | undefined) =>
  window === undefined
    ? undefined
    : { width: window.width, height: Math.min(window.height, first.height + 1) };

/**
 * Which frames go on the video, and where: a frame's time on the video is its paint time (epoch
 * ms) after the first kept frame's, so the video starts at its first frame, as Playwright's does.
 * `window` is as for `fits` until a frame is kept; from then on the frames it lets in are at most
 * as tall as that first frame and a pixel (`firstBound`).
 */
export const frameGate = (video: FrameSize, window?: FrameSize) => {
  let bound = window;
  /** Screenshots being taken (`end` undefined) or taken, by when, in epoch ms. */
  let holds: Array<{ readonly start: number; end: number | undefined }> = [];
  let first: number | undefined;
  let lastMs: number | undefined;
  const held = (timestamp: number) =>
    holds.some((h) => timestamp >= h.start && (h.end === undefined || timestamp <= h.end));
  return {
    /** A screenshot starts being taken `at`; call the result when it was taken. */
    hold: (at: number) => {
      const window = { start: at, end: undefined as number | undefined };
      holds.push(window);
      return (end: number) => {
        window.end = Math.max(end, at);
      };
    },
    /**
     * The frame's time on the video in ms when it is kept, else undefined: when it does not fit
     * (`size` undefined is a frame that could not be read) or was painted while a screenshot was
     * taken. Frames come in the order the page painted them, but not always stamped so: Chrome
     * stamps the frame a screencast sends when it starts (again, `startRecorder`) with when it
     * started, which can be before the last frame it sent was stamped. A frame stamped at or
     * before the last kept one goes a millisecond after it, so the video's frames only go forward
     * and the latest is always the page's latest state.
     */
    admit: (size: FrameSize | undefined, timestamp: number): number | undefined => {
      if (size === undefined || !fits(size, video, bound) || held(timestamp)) return undefined;
      const painted = Math.round(timestamp - (first ?? timestamp));
      const ms = lastMs !== undefined && painted <= lastMs ? lastMs + 1 : painted;
      if (first === undefined) bound = firstBound(size, bound);
      first ??= timestamp;
      lastMs = ms;
      // A screenshot taken before this frame was painted cannot hold back any later frame.
      holds = holds.filter((h) => h.end === undefined || h.end >= timestamp);
      return ms;
    },
    /** When the first kept frame was painted, in epoch ms. */
    first: () => first,
    /** The time on the video of a frame painted at `timestamp`. */
    at: (timestamp: number) => Math.round(timestamp - (first ?? timestamp)),
  };
};
export type FrameGate = ReturnType<typeof frameGate>;

/**
 * When the video's last frame goes again, to end it: as Playwright does, at least `LAST_FRAME_MS`
 * after it was painted, or as long after as the session went on without a new one.
 */
export const lastFrameTime = (paintedAt: number, sinceItCameMs: number): number =>
  paintedAt + Math.max(sinceItCameMs, LAST_FRAME_MS);

/**
 * At most one frame for each `1000 / VIDEO_FPS` ms of the video, never losing the page's latest
 * state: the first frame in a slot after the last written one is written at once; a later one in
 * that slot waits, replacing the one waiting, and is written at the start of the next slot when a
 * frame comes after that slot, or at the end (`flush`). `ms` (time on the video) only grows.
 */
export const framePacer = <F>() => {
  const slotMs = 1000 / VIDEO_FPS;
  let lastSlot: number | undefined;
  let waiting: { readonly frame: F; readonly ms: number } | undefined;
  /** The waiting frame, at the earliest time in the slot after the last written one. */
  const takeWaiting = () => {
    const next = lastSlot! + 1;
    const out = { frame: waiting!.frame, ms: Math.max(waiting!.ms, Math.ceil(next * slotMs)) };
    lastSlot = next;
    waiting = undefined;
    return out;
  };
  return {
    /** What to write now, in order, for a frame at `ms` on the video. */
    add: (frame: F, ms: number): Array<{ readonly frame: F; readonly ms: number }> => {
      const slot = Math.floor(ms / slotMs);
      const out = waiting !== undefined && slot > lastSlot! + 1 ? [takeWaiting()] : [];
      if (waiting === undefined && (lastSlot === undefined || slot > lastSlot)) {
        out.push({ frame, ms });
        lastSlot = slot;
      } else waiting = { frame, ms };
      return out;
    },
    /** The frame still waiting, if one is, to write before the video ends. */
    flush: () => (waiting === undefined ? [] : [takeWaiting()]),
  };
};

// Matroska (EBML) as Playwright's recorder writes it: one MJPEG track whose frames each come in
// a cluster of their own with its time in ms.
const hex = (text: string) => Uint8Array.from(text.match(/../g)!, (b) => Number.parseInt(b, 16));
const concat = (parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
/** EBML's variable-length size. */
export const vint = (value: number): Uint8Array => {
  let length = 1;
  while (value >= 2 ** (7 * length) - 1) length++;
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  out[0]! |= 1 << (8 - length);
  return out;
};
const uint = (value: number): Uint8Array => {
  const bytes: Array<number> = [];
  for (let v = value; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Uint8Array.from(bytes.length === 0 ? [0] : bytes);
};
const text = (value: string) => new TextEncoder().encode(value);
const element = (id: string, payload: Uint8Array) =>
  concat([hex(id), vint(payload.length), payload]);

/** The stream's start: its EBML header, a segment of unknown size, its info and its track. */
export const matroskaHeader = (): Uint8Array =>
  concat([
    element(
      '1A45DFA3',
      concat([
        element('4286', uint(1)),
        element('42F7', uint(1)),
        element('42F2', uint(4)),
        element('42F3', uint(8)),
        element('4282', text('matroska')),
        element('4287', uint(4)),
        element('4285', uint(2)),
      ]),
    ),
    hex('18538067'),
    Uint8Array.from([1, 255, 255, 255, 255, 255, 255, 255]),
    // Times in ms.
    element(
      '1549A966',
      concat([
        element('2AD7B1', uint(1_000_000)),
        element('4D80', text('screw-bugs')),
        element('5741', text('screw-bugs')),
      ]),
    ),
    element(
      '1654AE6B',
      element(
        'AE',
        concat([
          element('D7', uint(1)),
          element('73C5', uint(1)),
          element('83', uint(1)),
          element('9C', uint(0)),
          element('86', text('V_MJPEG')),
          // Required, but each JPEG gives its own size; 1x1 as Playwright, which found that a
          // larger one can make ffmpeg read a short progressive JPEG as an interlaced field.
          element('E0', concat([element('B0', uint(1)), element('BA', uint(1))])),
        ]),
      ),
    ),
  ]);

/** One frame: a cluster at `ms` holding it as a key frame of track 1. */
export const matroskaFrame = (ms: number, jpeg: Uint8Array): Uint8Array => {
  const block = concat([hex('A3'), vint(4 + jpeg.length), vint(1), Uint8Array.from([0, 0, 0x80])]);
  const timestamp = element('E7', uint(ms));
  return concat([
    hex('1F43B675'),
    vint(timestamp.length + block.length + jpeg.length),
    timestamp,
    block,
    jpeg,
  ]);
};

/** Playwright's ffmpeg arguments for its recorder, writing WebM to `file`. */
export const ffmpegArgs = (size: FrameSize, file: string): ReadonlyArray<string> => {
  const { width: w, height: h } = size;
  const pixelRateScale = Math.max(1, (w * h * VIDEO_FPS) / (800 * 450 * 25));
  const threads = Math.min(8, Math.ceil(pixelRateScale / 4));
  return [
    '-loglevel error -nostdin',
    '-f matroska -fpsprobesize 0 -probesize 32 -analyzeduration 0 -i pipe:0',
    // Each frame at its own time, none repeated: `framePacer` keeps to `VIDEO_FPS` at most.
    '-y -an -fps_mode passthrough',
    // Playwright's settings but the quality: crf 30, not 8, which is near lossless and twice as
    // big, with text that looks the same.
    '-c:v libvpx-vp9 -qmin 0 -qmax 50 -crf 30 -deadline realtime -cpu-used 8 -lag-in-frames 0',
    `-b:v ${Math.round(pixelRateScale * 1000)}k -threads ${threads}`,
    `-tile-columns ${Math.ceil(Math.log2(threads))} -row-mt 1`,
    // A frame a little smaller than the video (see `FRAME_SLACK`) is padded, as Playwright does;
    // one a pixel larger loses its odd row or column first, and one of a window wider or taller
    // than the viewport (`fits`) all but the viewport in its corner. Cropped before padded: `pad` cuts
    // an odd-height 4:2:0 frame (the JPEG's) to even and pads it back, greying its last row.
    `-vf crop='min(iw,${w})':'min(ih,${h})':0:0,pad=${w}:${h}:0:0:gray`,
    '-f webm',
  ]
    .flatMap((options) => options.split(' '))
    .concat(file);
};

export interface Recorder {
  /** When the first frame on the video was painted, in epoch ms; waits for it. */
  readonly firstFrame: Effect.Effect<number>;
  /**
   * Runs `effect` (a screenshot) keeping the frames painted meanwhile off the video, then starts
   * the screencast again, so the page as it is after it comes too.
   */
  readonly hold: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /**
   * Ends the video and saves it at its path: why it could not be, else undefined. Call once the
   * tab is closed, so no frame comes after. Only the first call ends it; later ones say the same.
   */
  readonly finish: Effect.Effect<string | undefined>;
  /**
   * Waits, after the first frame (or once there is none), until ffmpeg has opened the video it
   * writes, for at most `READY_TIMEOUT_MS`; fails when ffmpeg has ended instead, or has not
   * opened it by then (no frame came, or it is stuck).
   */
  readonly ready: Effect.Effect<void, RecordingFailed>;
  /**
   * Why the video stopped being recorded before `finish`: ffmpeg ended early, or the screencast
   * could not be started again on a tab still open.
   */
  readonly stopped: Effect.Effect<string | undefined>;
  /**
   * The frames put on the video from `fromMs` (ms on its clock) on, each with its JPEG's size;
   * earlier ones are forgotten (see `BrowserSessionPage.framesSince`).
   */
  readonly framesSince: (fromMs: number) => Effect.Effect<ReadonlyArray<VideoFrame>>;
}

/** The kind of problem a session's close gave about its video (`finish`, or its timeout). */
export const videoProblemReason = (problem: string): RecordingFailed['reason'] =>
  problem.includes('never showed a frame')
    ? 'no_frames'
    : problem.includes('ffmpeg') || problem.includes('not saved within')
      ? 'encoder'
      : 'output';

const ffmpegEnded = (code: number | string) =>
  typeof code === 'number' ? `ffmpeg ended with code ${code}` : `ffmpeg failed: ${code}`;

/**
 * Records `page`'s video into `file` (a `.webm`) with the ffmpeg at `ffmpeg`, at `size` (see
 * `videoSize`), from frames up to `window` (see `fits`). Written to a file beside it first and
 * moved there by `finish`, so a run whose process dies leaves no half-written video where a
 * video is looked for. Fails when ffmpeg or the screencast cannot start; with the scope, ffmpeg
 * and the screencast are stopped.
 */
export const startRecorder = (
  page: Page,
  options: {
    readonly ffmpeg: string;
    readonly file: string;
    readonly size: FrameSize;
    readonly window?: FrameSize | undefined;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const clock = yield* Effect.clockWith((clock) => Effect.succeed(clock));
    const partial = `${options.file}.part`;
    const gate = frameGate(options.size, options.window);
    // Bounded, so an ffmpeg that stops reading never makes frames pile up in memory.
    const queue = yield* Queue.make<Uint8Array, Cause.Done>({
      capacity: BACKLOG_FRAMES,
      strategy: 'dropping',
    });
    const first = yield* Deferred.make<number>();
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(options.ffmpeg, [...ffmpegArgs(options.size, partial)], {
          stdin: Stream.fromQueue(queue),
          stdout: 'ignore',
          stderr: 'ignore',
          forceKillAfter: FFMPEG_KILL_AFTER,
        }),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new RecordingFailed({
              reason: 'encoder',
              message: `ffmpeg did not start: ${error.message}`,
              cause: error,
            }),
        ),
      );
    // Once ffmpeg has ended, frames are no longer queued for it.
    const exited = yield* Deferred.make<number | string>();
    let endedWith: number | string | undefined;
    yield* handle.exitCode.pipe(
      Effect.map(Number),
      Effect.catch((error) => Effect.succeed(error.message)),
      Effect.tap((code) =>
        Effect.andThen(
          Effect.sync(() => {
            endedWith = code;
          }),
          Deferred.succeed(exited, code),
        ),
      ),
      Effect.andThen(Queue.shutdown(queue)),
      Effect.forkScoped,
    );
    Queue.offerUnsafe(queue, matroskaHeader());

    let ended = false;
    /** Frames left out for their size (or unreadable) before the first kept one, and the last. */
    let rejected: { count: number; size: FrameSize | undefined } = { count: 0, size: undefined };
    let seen = 0;
    const pacer = framePacer<Uint8Array>();
    /** The frames put on the video, as `framesSince` gives them. */
    let written: Array<VideoFrame> = [];
    /** The latest frame on the video (written, or waiting in `pacer`). */
    let last: { readonly jpeg: Uint8Array; readonly paintedAt: number; came: number } | undefined;
    // Boundary: Playwright hands frames to a callback. It only queues them.
    const onFrame = ({
      data,
      timestamp,
    }: {
      readonly data: Uint8Array;
      readonly timestamp: number;
    }) => {
      if (ended) return;
      seen++;
      const size = jpegSize(data);
      if (
        gate.first() === undefined &&
        (size === undefined || !fits(size, options.size, options.window))
      )
        rejected = { count: rejected.count + 1, size };
      const ms = gate.admit(size, timestamp);
      if (ms === undefined) return;
      const now = pacer.add(data, ms);
      // Not on the video when ffmpeg is gone or too far behind.
      for (const frame of now) {
        if (!Queue.offerUnsafe(queue, matroskaFrame(frame.ms, frame.frame))) {
          if (frame.frame === data) return;
          continue;
        }
        written.push({ ms: frame.ms, bytes: frame.frame.length });
      }
      last = { jpeg: data, paintedAt: timestamp, came: clock.currentTimeMillisUnsafe() };
      if (now.length > 0) Deferred.doneUnsafe(first, Exit.succeed(gate.first()!));
    };
    // Boundary: Playwright's screencast is a promise API, and the tab tells of loads by events.
    const cast = () =>
      page.screencast.start({
        // Two pixels more than the video, so the page's odd last row or column comes as it is:
        // the screencast shrinks, resampling, a frame not smaller than the size it is asked for
        // (1206x2043 for 1206x2043, as for 1206x2042; not for 1206x2044). From a window larger
        // than the viewport, as large as the window, so the viewport in its corner is not shrunk.
        size: {
          width: Math.max(options.size.width, options.window?.width ?? 0) + 2,
          height: Math.max(options.size.height, options.window?.height ?? 0) + 2,
        },
        onFrame,
      });
    let casting: Awaited<ReturnType<typeof cast>> | undefined;
    let released = false;
    let restarting: Promise<void> = Promise.resolve();
    /** Why the screencast could not be started again on a tab still open, once it could not. */
    let restartFailed: string | undefined;
    /**
     * Starts the screencast again, after the restarts asked for before; it sends the page as it is
     * then. Chrome's headless mode (158, macOS) may send no frame of a document the tab loads after
     * the screencast started: the video would show the page before it for good.
     */
    const restart = () => {
      restarting = restarting
        .then(async () => {
          if (released) return;
          const previous = casting;
          casting = undefined;
          await previous?.dispose().catch(() => undefined);
          let firstError: unknown;
          for (let attempt = 0; attempt < 2 && !released && casting === undefined; attempt++)
            try {
              casting = await cast();
            } catch (error) {
              firstError ??= error;
              // Playwright counts a start that failed as started: stopped first, it can start again.
              await page.screencast.stop().catch(() => undefined);
              // A tab that closed is told of as such (the session's `crashed`), not as this.
              if (attempt === 1 && !page.isClosed())
                restartFailed ??= String(firstError).split('\n')[0];
            }
        })
        .catch(() => undefined);
    };
    yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          casting = await cast();
          page.on('domcontentloaded', restart);
          page.on('load', restart);
        },
        catch: (error) =>
          new RecordingFailed({
            reason: 'no_frames',
            message: `the screencast did not start: ${String(error).split('\n')[0]}`,
            cause: error,
          }),
      }),
      () =>
        Effect.tryPromise(async () => {
          released = true;
          page.off('domcontentloaded', restart);
          page.off('load', restart);
          await restarting;
          await casting?.dispose();
        }).pipe(Effect.timeoutOption('2 seconds'), Effect.ignore),
    );

    const finish = yield* Effect.cached(
      Effect.gen(function* () {
        ended = true;
        const now = yield* Clock.currentTimeMillis;
        if (last !== undefined) {
          const end = matroskaFrame(
            gate.at(lastFrameTime(last.paintedAt, now - last.came)),
            last.jpeg,
          );
          // The page's last state and the frame that gives the video its length wait for room,
          // unlike the others; the session's close bounds how long (`CLOSE_TIMEOUT_MS`).
          for (const frame of [...pacer.flush().map((f) => matroskaFrame(f.ms, f.frame)), end])
            while (endedWith === undefined && !Queue.offerUnsafe(queue, frame))
              yield* Effect.sleep(READY_POLL);
        }
        yield* Queue.end(queue);
        const code = yield* Deferred.await(exited);
        if (last === undefined) {
          yield* fs.remove(partial).pipe(Effect.ignore);
          return 'The tab never showed a frame, so there is no video.';
        }
        if (code !== 0) {
          yield* fs.remove(partial).pipe(Effect.ignore);
          return `The video could not be saved: ${ffmpegEnded(code)}.`;
        }
        return yield* fs.rename(partial, options.file).pipe(
          Effect.as(undefined),
          Effect.catch((error) => Effect.succeed(`The video could not be saved: ${error.message}`)),
        );
      }),
    );

    return {
      firstFrame: Deferred.await(first),
      // Frames painted while the screenshot is taken are left out; a page that paints nothing
      // after it (a load whose only frame came meanwhile) would leave the frame before it on the
      // video, so the screencast is started again after it, which sends the page as it is.
      hold: (effect) =>
        Effect.acquireUseRelease(
          Clock.currentTimeMillis.pipe(Effect.map(gate.hold)),
          () => effect,
          (release) =>
            Clock.currentTimeMillis.pipe(Effect.map(release), Effect.andThen(Effect.sync(restart))),
        ),
      finish,
      ready: Effect.gen(function* () {
        yield* Effect.raceFirst(Deferred.await(first), Deferred.await(exited)).pipe(
          Effect.timeoutOption(READY_TIMEOUT_MS),
        );
        if (endedWith === undefined && gate.first() === undefined) {
          // Nothing went to ffmpeg: say what came instead, the sizes when frames were left out.
          if (rejected.count > 0)
            return yield* new RecordingFailed({
              reason: 'frames_rejected',
              message: rejectedFramesText(rejected.size, rejected.count, options.size),
            });
          if (seen === 0)
            return yield* new RecordingFailed({
              reason: 'no_frames',
              message: `the tab sent no frame within ${READY_TIMEOUT_MS / 1000} s, so ffmpeg got none.`,
            });
        }
        const opened = yield* Effect.gen(function* () {
          while (endedWith === undefined && !(yield* fs.exists(partial)))
            yield* Effect.sleep(READY_POLL);
        }).pipe(Effect.ignore, Effect.timeoutOption(READY_TIMEOUT_MS));
        if (endedWith !== undefined)
          return yield* new RecordingFailed({
            reason: 'encoder',
            message: `${ffmpegEnded(endedWith)}.`,
          });
        if (opened._tag === 'None')
          return yield* new RecordingFailed({
            reason: 'encoder',
            message: `ffmpeg did not start writing the video within ${READY_TIMEOUT_MS / 1000} s.`,
          });
      }),
      stopped: Effect.sync(() =>
        ended
          ? undefined
          : endedWith !== undefined
            ? `the video stopped being recorded (${ffmpegEnded(endedWith)}).`
            : restartFailed !== undefined
              ? `the video stopped being recorded (the screencast could not be started again: ${restartFailed}).`
              : undefined,
      ),
      framesSince: (fromMs) =>
        Effect.sync(() => {
          written = written.filter((f) => f.ms >= fromMs);
          return written;
        }),
    } satisfies Recorder;
  });

/**
 * How a session with a video at `path` (in the folder `dir`, made when missing) is recorded with
 * the ffmpeg at `ffmpeg`, on the platform this runs on.
 */
export const videoRecording = (video: {
  readonly dir: string;
  readonly path: string;
  readonly ffmpeg: string;
}) =>
  Effect.gen(function* () {
    const platform = yield* Effect.context<
      FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
    >();
    return {
      path: video.path,
      record: (page: Page, size: FrameSize, window?: FrameSize) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory(video.dir, { recursive: true }).pipe(
            Effect.mapError(
              (error) =>
                new RecordingFailed({
                  reason: 'output',
                  message: `the video's folder could not be made: ${error.message}`,
                  cause: error,
                }),
            ),
          );
          return yield* startRecorder(page, {
            ffmpeg: video.ffmpeg,
            file: video.path,
            size,
            window,
          });
        }).pipe(Effect.provideContext(platform)),
    };
  });
