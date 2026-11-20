import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Deferred, Effect, Fiber, FileSystem, Path, Sink, Stream } from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { TestClock } from 'effect/testing';
import type { Browser as PlaywrightBrowser, Page } from 'playwright-core';
import {
  deviceScale,
  FIRST_FRAME_TIMEOUT_MS,
  FIT_WINDOW_TIMEOUT_MS,
  firstFrameAt,
  fitWindow,
  launchArgs,
  newSession,
  videoSize,
} from '../src/browser-playwright/page.js';
import {
  type FrameSize,
  BACKLOG_FRAMES,
  READY_TIMEOUT_MS,
  ffmpegArgs,
  firstBound,
  fits,
  frameGate,
  framePacer,
  jpegSize,
  LAST_FRAME_MS,
  lastFrameTime,
  matroskaFrame,
  matroskaHeader,
  RecordingFailed,
  rejectedFramesText,
  sizeText,
  startRecorder,
  videoProblemReason,
  videoRecording,
  vint,
} from '../src/browser-playwright/recorder.js';

/** The start of a JPEG of `width` x `height`: its start-of-image and baseline frame header. */
// oxfmt-ignore
const jpeg = (width: number, height: number, tag = 0) =>
  Uint8Array.from([
    // Start of image, then an APP0 segment (holding `tag`) to be skipped.
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, tag, 0x00,
    // The frame header: its length, precision, height, width and one component.
    0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    // End of image.
    0xff, 0xd9,
  ]);

/** A tab with its context, for a browser whose `newContext` gives it. */
const fakeTab = () => {
  const calls: Array<string> = [];
  const page = {
    on: () => page,
    off: () => page,
    evaluate: async () => undefined,
    screencast: { start: async () => ({ dispose: async () => undefined }) },
  };
  const context = {
    newPage: async () => page,
    close: async () => void calls.push('close context'),
    pages: () => [page],
  };
  const browser = {
    newContext: async (options: { readonly recordVideo?: unknown }) => {
      calls.push(
        `new context${options.recordVideo === undefined ? '' : ' recorded by Playwright'}`,
      );
      return context;
    },
    on: () => browser,
  };
  return { browser: browser as unknown as PlaywrightBrowser, page: page as unknown as Page, calls };
};

describe('a session that cannot be recorded', () => {
  it.effect('fails when ffmpeg cannot start, and never runs unrecorded instead', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-novideo-' });
      const { browser, calls } = fakeTab();
      const video = yield* videoRecording({
        dir: path.join(dir, 'video'),
        path: path.join(dir, 'video', 'session-1.webm'),
        ffmpeg: path.join(dir, 'ffmpeg-1013', 'ffmpeg-linux'),
      });
      const error = yield* Effect.scoped(newSession(browser, 'desktop', video)).pipe(Effect.flip);
      expect(error._tag).toBe('PageActionFailed');
      expect(error.message).toContain('could not be recorded as video');
      expect(error.message).toContain('npx screw-bugs doctor');
      // One context, not recorded by Playwright, and closed: no second, unrecorded try.
      expect(calls).toEqual(['new context', 'close context']);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

/** A tab whose CDP sessions answer `send` with `answer`, noting every call in `calls`. */
const cdpTab = (answer: (method: string) => Promise<unknown>) => {
  const calls: Array<string> = [];
  const session = {
    send: (method: string, params?: unknown) => {
      calls.push(`${method}${params === undefined ? '' : ` ${JSON.stringify(params)}`}`);
      return answer(method);
    },
    detach: async () => void calls.push('detach'),
  };
  const page = {
    on: () => page,
    evaluate: async () => undefined,
    context: () => context,
  };
  const context = {
    newPage: async () => page,
    newCDPSession: async () => {
      calls.push('new CDP session');
      return session;
    },
    close: async () => void calls.push('close context'),
    pages: () => [page],
  };
  const browser = { newContext: async () => context, on: () => browser };
  return { browser: browser as unknown as PlaywrightBrowser, page: page as unknown as Page, calls };
};

/**
 * A video whose recorder notes when it was started, then fails (as one with no ffmpeg would), so
 * the session ends there.
 */
const fakeVideo = (calls: Array<string>) => ({
  path: '/v/session-1.webm',
  record: (_page: Page, size: FrameSize, window?: FrameSize) =>
    Effect.sync(() =>
      calls.push(
        `record ${sizeText(size)}${window === undefined ? '' : ` from up to ${sizeText(window)}`}`,
      ),
    ).pipe(
      Effect.andThen(Effect.fail(new RecordingFailed({ reason: 'encoder', message: 'no ffmpeg' }))),
    ),
});

describe("a session's window", () => {
  it.effect(
    'is made to show the whole viewport before recording starts, and its CDP session let go',
    () =>
      Effect.gen(function* () {
        // The window keeps room for a toolbar over its contents (macOS).
        const { browser, calls } = cdpTab(async (method) =>
          method === 'Browser.getWindowForTarget'
            ? { windowId: 7, bounds: { width: 1280, height: 887 } }
            : {},
        );
        yield* Effect.scoped(newSession(browser, 'desktop', fakeVideo(calls), false)).pipe(
          Effect.flip,
        );
        expect(calls).toEqual([
          'new CDP session',
          'Browser.getWindowForTarget',
          'Browser.setContentsSize {"windowId":7,"width":1280,"height":800}',
          'Browser.getWindowForTarget',
          'detach',
          'record 1280×800 from up to 1280×887',
          'close context',
        ]);
      }),
  );

  it.effect(
    'that stays wider than a phone gives its frames up to its size, at the browser’s scale',
    () =>
      Effect.gen(function* () {
        // macOS keeps a window at least 500 wide, wider than the phone's 402.
        let resized = false;
        const { browser, calls } = cdpTab(async (method) => {
          if (method === 'Browser.setContentsSize') resized = true;
          return method === 'Browser.getWindowForTarget'
            ? { windowId: 7, bounds: { width: 500, height: resized ? 768 : 681 } }
            : {};
        });
        yield* Effect.scoped(
          newSession(browser, 'mobile', fakeVideo(calls), false, undefined, 3),
        ).pipe(Effect.flip);
        expect(calls).toContain('record 1206×2042 from up to 1500×2304');
      }),
  );

  it.effect('gives its size as it is when it cannot be resized, and none when it has none', () =>
    Effect.gen(function* () {
      const { page } = cdpTab(async (method) => {
        if (method === 'Browser.setContentsSize') throw new Error('not found');
        return { windowId: 7, bounds: { width: 500, height: 681 } };
      });
      expect(yield* fitWindow(page, { width: 402, height: 681 })).toEqual({
        width: 500,
        height: 681,
      });
      const { page: boundless } = cdpTab(async () => ({ windowId: 7 }));
      expect(yield* fitWindow(boundless, { width: 402, height: 681 })).toBeUndefined();
    }),
  );

  it.effect('the phone’s is its viewport in CSS pixels, not its device pixels', () =>
    Effect.gen(function* () {
      const { page, calls } = cdpTab(async () => ({ windowId: 3 }));
      yield* fitWindow(page, { width: 402, height: 874 });
      expect(calls).toContain('Browser.setContentsSize {"windowId":3,"width":402,"height":874}');
    }),
  );

  it.effect('is left as it is by a browser without the method, and recording still starts', () =>
    Effect.gen(function* () {
      const { browser, calls } = cdpTab(async (method) => {
        if (method === 'Browser.setContentsSize')
          throw new Error(
            "Protocol error (Browser.setContentsSize): 'Browser.setContentsSize' wasn't found",
          );
        return { windowId: 7 };
      });
      const error = yield* Effect.scoped(
        newSession(browser, 'desktop', fakeVideo(calls), false),
      ).pipe(Effect.flip);
      // Fails only for what the recorder said.
      expect(error.message).toContain('no ffmpeg');
      expect(calls).toEqual([
        'new CDP session',
        'Browser.getWindowForTarget',
        'Browser.setContentsSize {"windowId":7,"width":1280,"height":800}',
        'detach',
        'record 1280×800',
        'close context',
      ]);
    }),
  );

  it.effect('is left as it is when it cannot be reached at all (no CDP), or does not answer', () =>
    Effect.gen(function* () {
      const { page } = fakeTab();
      // No `context()` at all: nothing to fit, nothing fails.
      yield* fitWindow(page, { width: 1280, height: 800 });
      const { page: stuck, calls } = cdpTab(() => new Promise(() => undefined));
      const fiber = yield* Effect.forkChild(fitWindow(stuck, { width: 1280, height: 800 }));
      yield* TestClock.adjust(FIT_WINDOW_TIMEOUT_MS);
      yield* Fiber.join(fiber);
      expect(calls).toEqual(['new CDP session', 'Browser.getWindowForTarget', 'detach']);
    }),
  );
});

describe("the video's first frame", () => {
  it.effect('gives up when no frame comes, even while a repaint is stuck', () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      // A tab that never sends a frame, and whose first repaint never answers.
      const page = {
        evaluate: (expression: string) => {
          calls.push(`evaluate ${expression}`);
          return new Promise(() => undefined);
        },
      } as unknown as Page;
      const fiber = yield* Effect.forkChild(firstFrameAt(page, Effect.never));
      yield* TestClock.adjust(FIRST_FRAME_TIMEOUT_MS);
      expect(yield* Fiber.join(fiber)).toBeUndefined();
      // Only one repaint was asked for, and only of a blank tab.
      expect(calls).toEqual([
        "evaluate location.href === 'about:blank' && (document.documentElement.style.backgroundColor = '#fefefe')",
      ]);
    }),
  );
});

describe("the video's resolution", () => {
  it('renders a phone at its device pixels, and a desktop as it is', () => {
    expect(deviceScale('mobile')).toBe(3);
    expect(launchArgs('mobile')).toEqual(['--force-device-scale-factor=3']);
    expect(deviceScale('desktop')).toBe(1);
    expect(launchArgs('desktop')).toEqual([]);
  });

  it('is the viewport at that scale, never scaled, each side rounded down to even', () => {
    expect(videoSize({ width: 402, height: 681 }, 3)).toEqual({ width: 1206, height: 2042 });
    expect(videoSize({ width: 1280, height: 800 }, 1)).toEqual({ width: 1280, height: 800 });
    expect(videoSize({ width: 2560, height: 1441 }, 1)).toEqual({ width: 2560, height: 1440 });
  });
});

describe('reading a frame', () => {
  it('reads a JPEG’s size from its frame header, past other segments', () => {
    expect(jpegSize(jpeg(401, 680))).toEqual({ width: 401, height: 680 });
    expect(jpegSize(jpeg(1206, 2043))).toEqual({ width: 1206, height: 2043 });
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeUndefined();
    expect(jpegSize(Uint8Array.from([0x89, 0x50]))).toBeUndefined();
    expect(jpegSize(jpeg(401, 680).subarray(0, 12))).toBeUndefined();
  });

  it('keeps frames the size of the video, a little smaller, or a pixel larger (an odd row)', () => {
    const video = { width: 402, height: 680 };
    expect(fits({ width: 402, height: 680 }, video)).toBe(true);
    expect(fits({ width: 401, height: 680 }, video)).toBe(true);
    expect(fits({ width: 402, height: 681 }, video)).toBe(true);
    expect(fits({ width: 1206, height: 2043 }, video)).toBe(false);
    expect(fits({ width: 404, height: 680 }, video)).toBe(false);
    expect(fits({ width: 200, height: 340 }, video)).toBe(false);
  });

  it('keeps larger frames from a window larger than the viewport, never larger than the window', () => {
    // A phone at 3x in a window 500×768 (its toolbar's room included): 1500×2304 at most.
    const video = { width: 1206, height: 2042 };
    const window = { width: 1500, height: 2304 };
    expect(fits({ width: 1500, height: 2043 }, video, window)).toBe(true);
    expect(fits({ width: 1206, height: 2043 }, video, window)).toBe(true);
    expect(fits({ width: 1500, height: 2043 }, video)).toBe(false);
    // Still never cut short, nor larger than the window.
    expect(fits({ width: 1500, height: 1782 }, video, window)).toBe(false);
    expect(fits({ width: 1502, height: 2043 }, video, window)).toBe(false);
    // In a browser at 1x, a device-pixel capture's frame is larger than the window.
    expect(
      fits({ width: 1206, height: 2043 }, { width: 402, height: 680 }, { width: 500, height: 768 }),
    ).toBe(false);
    expect(
      fits({ width: 500, height: 681 }, { width: 402, height: 680 }, { width: 500, height: 768 }),
    ).toBe(true);
  });

  it('puts a larger window’s frames on the video, never one larger than the window', () => {
    const gate = frameGate({ width: 402, height: 680 }, { width: 500, height: 768 });
    expect(gate.admit({ width: 500, height: 681 }, 1_000)).toBe(0);
    expect(gate.admit({ width: 1206, height: 2043 }, 1_010)).toBeUndefined();
  });

  it('lets in no frame taller than the first it kept, so a full-page capture’s never shows', () => {
    // macOS counts a toolbar's room in the window's size: 1280×887 for 1280×800 of contents. A
    // full-page screenshot of a page 860 tall sends one frame 1280×860, the page's top in its
    // corner, which the window's size alone would let in.
    const desktop = { width: 1280, height: 800 };
    const toolbar = { width: 1280, height: 887 };
    expect(fits({ width: 1280, height: 860 }, desktop, toolbar)).toBe(true);
    const gate = frameGate(desktop, toolbar);
    expect(gate.admit(desktop, 1_000)).toBe(0);
    expect(gate.admit({ width: 1280, height: 860 }, 1_040)).toBeUndefined();
    expect(gate.admit({ width: 1280, height: 801 }, 1_080)).toBe(80);
    expect(gate.admit(desktop, 1_120)).toBe(120);
    // A phone at 3x in a window 500 wide (Chrome 158 on macOS): its frames are the window's
    // width (1500×2043) at first and the viewport's (1206×2043) after a navigation, and either
    // may come first; both are kept, a full-page capture's taller one never.
    const wideFirst = frameGate({ width: 1206, height: 2042 }, { width: 1500, height: 2304 });
    expect(wideFirst.admit({ width: 1500, height: 2043 }, 1_000)).toBe(0);
    expect(wideFirst.admit({ width: 1206, height: 2043 }, 1_040)).toBe(40);
    expect(wideFirst.admit({ width: 1206, height: 2160 }, 1_080)).toBeUndefined();
    expect(wideFirst.admit({ width: 1500, height: 2043 }, 1_120)).toBe(120);
    const narrowFirst = frameGate({ width: 1206, height: 2042 }, { width: 1500, height: 2304 });
    expect(narrowFirst.admit({ width: 1206, height: 2043 }, 1_000)).toBe(0);
    expect(narrowFirst.admit({ width: 1500, height: 2043 }, 1_040)).toBe(40);
    expect(narrowFirst.admit({ width: 1206, height: 2160 }, 1_080)).toBeUndefined();
    expect(narrowFirst.admit({ width: 1206, height: 2043 }, 1_120)).toBe(120);
    // A first frame a little smaller than the video still lets in frames the video's size.
    const small = frameGate(desktop, toolbar);
    expect(small.admit({ width: 1278, height: 797 }, 1_000)).toBe(0);
    expect(small.admit(desktop, 1_040)).toBe(40);
    expect(small.admit({ width: 1280, height: 860 }, 1_080)).toBeUndefined();
  });

  it('bounds later frames’ height by the first kept one and a pixel, never past the window', () => {
    expect(firstBound({ width: 1206, height: 2043 }, { width: 1500, height: 2304 })).toEqual({
      width: 1500,
      height: 2044,
    });
    expect(firstBound({ width: 1280, height: 800 }, { width: 1280, height: 887 })).toEqual({
      width: 1280,
      height: 801,
    });
    expect(firstBound({ width: 1280, height: 800 }, undefined)).toBeUndefined();
  });
});

describe('which frames go on the video', () => {
  const size = { width: 401, height: 680 };

  it('times frames from the first kept one, and only ever forward, in the order they came', () => {
    const gate = frameGate({ width: 402, height: 680 });
    expect(gate.admit(size, 10_000.4)).toBe(0);
    expect(gate.first()).toBe(10_000.4);
    expect(gate.admit(size, 10_040.4)).toBe(40);
    // Stamped earlier, or in the same ms (as a restarted screencast's first frame may be): it
    // came later, so it shows the page later, a millisecond after the last.
    expect(gate.admit(size, 10_020)).toBe(41);
    expect(gate.admit(size, 10_040.6)).toBe(42);
    expect(gate.admit(size, 10_080)).toBe(80);
    expect(gate.at(11_000.4)).toBe(1_000);
  });

  it('leaves out an oversized or unreadable frame', () => {
    const gate = frameGate({ width: 402, height: 680 });
    expect(gate.admit({ width: 1206, height: 2043 }, 1_000)).toBeUndefined();
    expect(gate.admit(undefined, 1_010)).toBeUndefined();
    // The video starts at the first frame it keeps.
    expect(gate.admit(size, 1_020)).toBe(0);
    expect(gate.first()).toBe(1_020);
  });

  it('leaves out frames painted while a screenshot was taken, even ones that come after it', () => {
    const gate = frameGate({ width: 402, height: 680 });
    expect(gate.admit(size, 1_000)).toBe(0);
    const taken = gate.hold(1_100);
    // Painted during the screenshot, while it is being taken.
    expect(gate.admit(size, 1_150)).toBeUndefined();
    taken(1_230);
    // Painted during it, but only come now (as Chromium sends them).
    expect(gate.admit(size, 1_160)).toBeUndefined();
    expect(gate.admit(size, 1_230)).toBeUndefined();
    // Painted after it, or before it.
    expect(gate.admit(size, 1_240)).toBe(240);
    const next = gate.hold(2_000);
    next(2_100);
    expect(gate.admit(size, 1_990)).toBe(990);
  });

  it('ends the video on its last frame, shown at least a second, as Playwright does', () => {
    expect(lastFrameTime(5_000, 200)).toBe(5_000 + LAST_FRAME_MS);
    expect(lastFrameTime(5_000, 4_000)).toBe(9_000);
  });
});

describe('how often the video gets a frame', () => {
  it('writes a frame at once in a new slot of 40 ms, and only one a slot', () => {
    const pacer = framePacer<string>();
    expect(pacer.add('a', 0)).toEqual([{ frame: 'a', ms: 0 }]);
    expect(pacer.add('b', 50)).toEqual([{ frame: 'b', ms: 50 }]);
    // Two more in that slot: the newest waits for the next one.
    expect(pacer.add('c', 60)).toEqual([]);
    expect(pacer.add('d', 70)).toEqual([]);
    expect(pacer.add('e', 90)).toEqual([]);
    // A frame past that slot: the waiting one goes first, at the start of its slot.
    expect(pacer.add('f', 130)).toEqual([
      { frame: 'e', ms: 90 },
      { frame: 'f', ms: 130 },
    ]);
    expect(pacer.flush()).toEqual([]);
  });

  it('never loses the page’s last state, even when nothing comes after it', () => {
    const pacer = framePacer<string>();
    // The first frame goes at once, so ffmpeg opens the video.
    expect(pacer.add('a', 0)).toEqual([{ frame: 'a', ms: 0 }]);
    expect(pacer.add('b', 10)).toEqual([]);
    expect(pacer.flush()).toEqual([{ frame: 'b', ms: 40 }]);
    expect(pacer.flush()).toEqual([]);
  });

  it('at most 25 frames a second, however fast the page changes', () => {
    const pacer = framePacer<number>();
    const written = Array.from({ length: 600 }, (_, n) => pacer.add(n, n * (1000 / 60))).flat();
    written.push(...pacer.flush());
    expect(written.length).toBeLessThanOrEqual(10 * 25 + 1);
    expect(written.length).toBeGreaterThanOrEqual(10 * 25 - 1);
    expect(written.at(-1)!.frame).toBe(599);
    for (let n = 1; n < written.length; n++)
      expect(written[n]!.ms).toBeGreaterThan(written[n - 1]!.ms);
  });
});

describe('the Matroska stream', () => {
  const bytes = (text: string) => Uint8Array.from(text.match(/../g)!, (b) => parseInt(b, 16));

  it('sizes elements as EBML does', () => {
    expect(vint(0)).toEqual(bytes('80'));
    expect(vint(126)).toEqual(bytes('fe'));
    expect(vint(127)).toEqual(bytes('407f'));
    expect(vint(30_000)).toEqual(bytes('207530'));
  });

  it('starts with an EBML header and an MJPEG track, and puts each frame in a cluster', () => {
    const header = matroskaHeader();
    expect(header.subarray(0, 4)).toEqual(bytes('1a45dfa3'));
    expect(new TextDecoder().decode(header)).toContain('V_MJPEG');
    const frame = jpeg(401, 680);
    const cluster = matroskaFrame(1_234, frame);
    // Cluster, its size, its time (1234 ms), then a key frame block of track 1.
    expect(cluster.subarray(0, 4)).toEqual(bytes('1f43b675'));
    expect(cluster.subarray(5, 9)).toEqual(bytes('e78204d2'));
    expect(cluster.subarray(9, 15)).toEqual(
      bytes(`a3${(0x80 | (frame.length + 4)).toString(16)}81000080`),
    );
    expect(cluster.subarray(15)).toEqual(frame);
    expect(cluster[4]).toBe(0x80 | (cluster.length - 5));
  });

  it('asks ffmpeg for VP9 WebM as Playwright does, but only the frames it is given', () => {
    const args = ffmpegArgs({ width: 402, height: 680 }, '/v/session-1.webm.part').join(' ');
    expect(args).toContain('-f matroska');
    expect(args).toContain('-i pipe:0');
    expect(args).toContain('-fps_mode passthrough');
    expect(args).not.toContain('-r ');
    expect(args).toContain('-crf 30');
    expect(args).toContain('-c:v libvpx-vp9');
    // Cropped first: padding an odd-height 4:2:0 frame greys its last row.
    expect(args).toContain("-vf crop='min(iw,402)':'min(ih,680)':0:0,pad=402:680:0:0:gray");
    expect(args.endsWith('-f webm /v/session-1.webm.part')).toBe(true);
  });
});

/**
 * A tab whose screencast is driven by the test (`send`), and an ffmpeg that keeps what it is
 * given (`written`) and writes its output file when its input ends.
 */
const recorderRig = (
  ffmpeg: {
    /** Screencast starts after the first fail: every one, or only the next. */
    readonly restartsFail?: 'always' | 'once';
    /** Ends at once with this code, reading nothing. */
    readonly failsWith?: number;
    /** Reads nothing until this is done. */
    readonly reads?: Effect.Effect<void>;
    /** Opens its output at once, as a real one does once it has a frame; else only at the end. */
    readonly opens?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-recorder-' });
    let onFrame: ((frame: { data: Uint8Array; timestamp: number }) => void) | undefined;
    /** What the screencast was asked to do, in order. */
    const casts: Array<string> = [];
    let started = false;
    const listeners = new Map<string, Set<() => void>>();
    const page = {
      on: (event: string, listener: () => void) => {
        listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
      },
      off: (event: string, listener: () => void) => {
        listeners.get(event)?.delete(listener);
      },
      isClosed: () => false,
      screencast: {
        // As Playwright's: a start that failed still counts as started, until `stop`.
        stop: async () => {
          casts.push('reset');
          started = false;
        },
        start: async (options: { onFrame: typeof onFrame }) => {
          casts.push('start');
          if (started) throw new Error('Screencast is already started');
          started = true;
          if (
            casts.length > 1 &&
            (ffmpeg.restartsFail === 'always' ||
              (ffmpeg.restartsFail === 'once' && !casts.includes('reset')))
          )
            throw new Error('Protocol error (Page.startScreencast): refused');
          onFrame = options.onFrame;
          return {
            dispose: async () => {
              casts.push('stop');
              started = false;
              if (onFrame === options.onFrame) onFrame = undefined;
            },
          };
        },
      },
    } as unknown as Page;
    const written: Array<Uint8Array> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== 'StandardCommand') return yield* Effect.die('a plain command');
        const input = command.options.stdin as Stream.Stream<Uint8Array>;
        const output = String(command.args.at(-1));
        if (ffmpeg.failsWith !== undefined)
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(ffmpeg.failsWith)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          });
        if (ffmpeg.opens === true) yield* fs.writeFileString(output, '');
        const done = yield* (ffmpeg.reads ?? Effect.void).pipe(
          Effect.andThen(
            Stream.runForEach(input, (chunk) => Effect.sync(() => written.push(chunk))),
          ),
          Effect.andThen(fs.writeFileString(output, 'webm')),
          Effect.orDie,
          Effect.forkScoped,
        );
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Fiber.join(done).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    );
    const file = path.join(dir, 'session-1.webm');
    const recorder = yield* startRecorder(page, {
      ffmpeg: 'ffmpeg',
      file,
      size: { width: 402, height: 680 },
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    /** Frames on the video, as their cluster's time and the JPEG's tag. */
    const frames = () =>
      written
        .filter((chunk) => chunk[0] === 0x1f && chunk[1] === 0x43)
        .map((chunk) => {
          const ms = chunk.subarray(7, 5 + 2 + (chunk[6]! & 0x0f));
          const time = ms.reduce((n, b) => n * 256 + b, 0);
          return [time, chunk[chunk.length - jpeg(1, 1).length + 6]!] as const;
        });
    return {
      recorder,
      /** A frame the screencast sends, when it is started. */
      send: (tag: number, timestamp: number, width = 401, height = 680) =>
        onFrame?.({ data: jpeg(width, height, tag), timestamp }),
      /** The tab tells of `event` (a load). */
      emit: (event: string) => {
        for (const listener of listeners.get(event) ?? []) listener();
      },
      casts,
      listening: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
      frames,
      file,
      fs,
    };
  });

/** Lets the promises the fake screencast settles at once run their callbacks. */
const settled = Effect.forEach(Array.from({ length: 50 }), () => Effect.promise(async () => {}), {
  discard: true,
});

describe('recording a session', () => {
  it.effect(
    'keeps frames a screenshot disturbed off the video, holds the last one and saves it',
    () =>
      Effect.gen(function* () {
        const rig = yield* recorderRig();
        yield* TestClock.setTime(10_000);
        rig.send(1, 10_000);
        expect(yield* rig.recorder.firstFrame).toBe(10_000);
        rig.send(2, 10_040);
        yield* TestClock.setTime(10_100);
        yield* rig.recorder.hold(
          Effect.gen(function* () {
            // A full-size frame and a crisper one, painted while the screenshot is taken.
            rig.send(3, 10_120, 1206, 2043);
            yield* TestClock.setTime(10_200);
          }),
        );
        // Painted during the screenshot, come after it.
        rig.send(4, 10_150);
        rig.send(5, 10_210);
        yield* TestClock.setTime(13_000);
        expect(yield* rig.recorder.finish).toBeUndefined();
        // Only frames painted outside the screenshot, the last again when the session ended
        // (as long after it came as the session went on).
        expect(rig.frames()).toEqual([
          [0, 1],
          [40, 2],
          [210, 5],
          [210 + (13_000 - 10_200), 5],
        ]);
        expect(yield* rig.fs.readFileString(rig.file)).toBe('webm');
        expect(yield* rig.fs.exists(`${rig.file}.part`)).toBe(false);
        // Ended once: asked again, it says the same and writes nothing.
        rig.send(6, 13_100);
        expect(yield* rig.recorder.finish).toBeUndefined();
        expect(rig.frames()).toHaveLength(4);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    'starts the screencast again when the tab loads a document, and stops it with the scope',
    () =>
      Effect.gen(function* () {
        // Chrome's headless mode (158, macOS) may send no frame of a document loaded after the
        // screencast started.
        const rig = yield* Effect.scoped(
          Effect.gen(function* () {
            const rig = yield* recorderRig();
            yield* TestClock.setTime(10_000);
            rig.send(1, 10_000);
            expect(yield* rig.recorder.firstFrame).toBe(10_000);
            rig.emit('domcontentloaded');
            rig.emit('load');
            // Restarts run one after another, each stopping the one before.
            yield* settled;
            expect(rig.casts).toEqual(['start', 'stop', 'start', 'stop', 'start']);
            // The new screencast's frames go on the same video, timed as before; its first is
            // stamped with when it started, which may be before the last frame of the page before.
            rig.send(2, 10_040);
            yield* TestClock.setTime(10_100);
            expect(yield* rig.recorder.finish).toBeUndefined();
            expect(rig.frames().slice(0, 2)).toEqual([
              [0, 1],
              [40, 2],
            ]);
            return rig;
          }),
        );
        // Stopped with the scope, and no longer started again by loads.
        expect(rig.casts).toEqual(['start', 'stop', 'start', 'stop', 'start', 'stop']);
        expect(rig.listening()).toBe(0);
        rig.emit('load');
        yield* settled;
        expect(rig.casts).toHaveLength(6);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    'puts a restarted screencast’s first frame after the last, even stamped before it',
    () =>
      Effect.gen(function* () {
        const rig = yield* recorderRig();
        yield* TestClock.setTime(10_000);
        rig.send(1, 10_000);
        expect(yield* rig.recorder.firstFrame).toBe(10_000);
        // The page before paints once more, then the next one loads; its only frame comes from the
        // restarted screencast, stamped when it started, before that last paint.
        rig.send(2, 10_040);
        rig.emit('load');
        yield* settled;
        rig.send(3, 10_035);
        yield* TestClock.setTime(10_100);
        expect(yield* rig.recorder.finish).toBeUndefined();
        // Kept a millisecond after the last, so in its slot of the video's rate, the next (80).
        expect(rig.frames().slice(0, 3)).toEqual([
          [0, 1],
          [40, 2],
          [80, 3],
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('starts the screencast again after a screenshot, so the page after it comes too', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig();
      yield* TestClock.setTime(10_000);
      rig.send(1, 10_000);
      expect(yield* rig.recorder.firstFrame).toBe(10_000);
      yield* rig.recorder.hold(
        Effect.gen(function* () {
          // A load's only frame, painted while the screenshot is taken: left out.
          rig.send(2, 10_020);
          yield* TestClock.setTime(10_050);
        }),
      );
      yield* settled;
      expect(rig.casts).toEqual(['start', 'stop', 'start']);
      // The restarted screencast sends the page as it is now.
      rig.send(3, 10_060);
      yield* TestClock.setTime(10_100);
      expect(yield* rig.recorder.finish).toBeUndefined();
      expect(rig.frames().slice(0, 2)).toEqual([
        [0, 1],
        [60, 3],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('says the video stopped when the screencast cannot be started again', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig({ restartsFail: 'always' });
      yield* TestClock.setTime(10_000);
      rig.send(1, 10_000);
      expect(yield* rig.recorder.firstFrame).toBe(10_000);
      expect(yield* rig.recorder.stopped).toBeUndefined();
      rig.emit('load');
      yield* settled;
      // Tried twice (stopped after each failure, as Playwright needs to start again), then the
      // session ends as when ffmpeg stops, saying why the first try failed.
      expect(rig.casts).toEqual(['start', 'stop', 'start', 'reset', 'start', 'reset']);
      expect(yield* rig.recorder.stopped).toBe(
        'the video stopped being recorded (the screencast could not be started again: Error: Protocol error (Page.startScreencast): refused).',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('records on when the screencast starts again at the second try', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig({ restartsFail: 'once' });
      yield* TestClock.setTime(10_000);
      rig.send(1, 10_000);
      expect(yield* rig.recorder.firstFrame).toBe(10_000);
      rig.emit('load');
      yield* settled;
      expect(rig.casts).toEqual(['start', 'stop', 'start', 'reset', 'start']);
      expect(yield* rig.recorder.stopped).toBeUndefined();
      rig.send(2, 10_040);
      yield* TestClock.setTime(10_100);
      expect(yield* rig.recorder.finish).toBeUndefined();
      expect(rig.frames().slice(0, 2)).toEqual([
        [0, 1],
        [40, 2],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('says there is no video when the tab never showed a frame', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig();
      expect(yield* rig.recorder.finish).toContain('never showed a frame');
      expect(yield* rig.fs.exists(rig.file)).toBe(false);
      expect(yield* rig.fs.exists(`${rig.file}.part`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('fails to be ready, and says the recording stopped, when ffmpeg ends at once', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig({ failsWith: 1 });
      yield* Effect.yieldNow;
      // A frame that ffmpeg can no longer take is not the video's first.
      rig.send(1, 1_000);
      const error = yield* rig.recorder.ready.pipe(Effect.flip);
      expect(error.message).toBe('ffmpeg ended with code 1.');
      expect(error.reason).toBe('encoder');
      expect(yield* rig.recorder.stopped).toBe(
        'the video stopped being recorded (ffmpeg ended with code 1).',
      );
      expect(yield* rig.recorder.finish).toContain('never showed a frame');
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('drops frames while ffmpeg is too far behind, instead of keeping them all', () =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const rig = yield* recorderRig({ reads: Deferred.await(reading) });
      yield* TestClock.setTime(1_000);
      // The header waits too, so this many frames fit.
      const fit = BACKLOG_FRAMES - 1;
      for (let n = 0; n < fit + 20; n++) rig.send(n % 200, 1_000 + n * 40);
      // The session closes while ffmpeg is still behind: its last frame waits for room.
      const finishing = yield* Effect.forkChild(rig.recorder.finish);
      yield* TestClock.adjust(500);
      yield* Deferred.succeed(reading, undefined);
      yield* TestClock.adjust(100);
      expect(yield* Fiber.join(finishing)).toBeUndefined();
      const frames = rig.frames();
      // Those that fit, then the last of them again; the 20 after were dropped.
      expect(frames).toHaveLength(fit + 1);
      expect(frames.at(-2)).toEqual([(fit - 1) * 40, (fit - 1) % 200]);
      expect(frames.at(-1)![1]).toBe((fit - 1) % 200);
      expect(yield* rig.recorder.stopped).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('says which size of frames came, and which it needs, when none fits the video', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig({ opens: true });
      // A window 87 px shorter than the viewport, as Chrome's headless mode on macOS gave.
      rig.send(1, 1_000, 402, 593);
      rig.send(2, 1_040, 402, 593);
      const waiting = yield* Effect.forkChild(Effect.flip(rig.recorder.ready));
      yield* TestClock.adjust(READY_TIMEOUT_MS);
      const error = yield* Fiber.join(waiting);
      expect(error).toBeInstanceOf(RecordingFailed);
      expect(error.reason).toBe('frames_rejected');
      expect(error.message).toBe(
        'the browser sent 402×593 frames, but the video needs 402×680 (2 frames left out), so ffmpeg got none.',
      );
      expect(rig.frames()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect('says the tab sent nothing when no frame came at all', () =>
    Effect.gen(function* () {
      const rig = yield* recorderRig({ opens: true });
      const waiting = yield* Effect.forkChild(Effect.flip(rig.recorder.ready));
      yield* TestClock.adjust(READY_TIMEOUT_MS);
      const error = yield* Fiber.join(waiting);
      expect(error.reason).toBe('no_frames');
      expect(error.message).toBe('the tab sent no frame within 3 s, so ffmpeg got none.');
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it('names frames it could not read, and tells video problems apart', () => {
    expect(rejectedFramesText(undefined, 1, { width: 2, height: 2 })).toBe(
      'the browser sent 1 frame that could not be read, so ffmpeg got none.',
    );
    expect(videoProblemReason('The tab never showed a frame, so there is no video.')).toBe(
      'no_frames',
    );
    expect(videoProblemReason('The video could not be saved: ffmpeg ended with code 1.')).toBe(
      'encoder',
    );
    expect(videoProblemReason('The video was not saved within 30 s.')).toBe('encoder');
    expect(videoProblemReason('The video could not be saved: EACCES')).toBe('output');
  });

  it.effect('is ready once ffmpeg has opened the video, and fails when it never does', () =>
    Effect.gen(function* () {
      const opened = yield* recorderRig({ opens: true });
      opened.send(1, 1_000);
      yield* opened.recorder.ready;
      const stuck = yield* recorderRig();
      stuck.send(1, 1_000);
      const waiting = yield* Effect.forkChild(Effect.flip(stuck.recorder.ready));
      yield* TestClock.adjust(READY_TIMEOUT_MS);
      expect((yield* Fiber.join(waiting)).message).toBe(
        'ffmpeg did not start writing the video within 3 s.',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
