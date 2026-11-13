import { NodeServices } from '@effect/platform-node';
import { Clock, DateTime, Effect, FileSystem, Layer, Queue } from 'effect';
import {
  AccountBook,
  Browser,
  type BrowserInfo,
  BrowserNotFound,
  type ActionTrace,
  type BrowserPage,
  type BrowserSessionPage,
  describeFrames,
  describeTarget,
  type Elsewhere,
  type LoadProblem,
  Notifier,
  PageActionFailed,
  type Refusal,
  refusedScheme,
  type TextSeen,
  type TextWatch,
  RunNotFound,
  Storage,
  withLiveness,
} from '../src/core/index.js';
import {
  type Candidate,
  type CaseLedger,
  type Device,
  type JobId,
  type JobRecord,
  type OnScreen,
} from '../src/schema/index.js';
import { StorageLocal } from '../src/store-local/index.js';

const chrome: BrowserInfo = {
  kind: 'chrome',
  type: 'chromium',
  channel: 'chrome',
  version: '141.0.0.0',
};

/** What a fake site looks like. Elements are named the way `describeTarget` prints them. */
export interface FakeSite {
  /** HTTP status per absolute URL; 200 when not listed. */
  readonly statuses?: Record<string, number>;
  /** URLs that fail to load at all: goto fails, and a new tab with one cannot be loaded. */
  readonly unreachable?: ReadonlyArray<string>;
  readonly elements?: ReadonlyArray<string>;
  /**
   * Texts on the page; one inside a frame is followed by where, as `describeFrames` puts it, such
   * as `Hi in iframe css "iframe.preview"`.
   */
  readonly texts?: ReadonlyArray<string>;

  /** Where clicking an element takes the page; a URL with a hash stays on the same document. */
  readonly links?: Record<string, string>;
  /** Elements in `links` that go there by script (a button), not as a link with an href. */
  readonly scripted?: ReadonlyArray<string>;
  /** Elements in `links` whose page never finishes loading. */
  readonly never?: ReadonlyArray<string>;
  /** Texts whose wait sees the page load a URL on its own, by the page's own script. */
  readonly loadsWhileWaiting?: Record<string, string>;
  /** Elements that open a URL in a new tab, which loads with that URL's status. */
  readonly popups?: Record<string, string>;
  /** Elements that point a frame in the page at a URL. */
  readonly frames?: Record<string, string>;
  /**
   * Where else a text or element a step did not find is, by what was sought (`text "Hi"` or an
   * element as `describeTarget` prints it without its frame).
   */
  readonly elsewhere?: Record<string, Elsewhere>;
  /** How elements and texts show on the screen, by `describeTarget`; others are not measured. */
  readonly onScreen?: Record<string, OnScreen>;
  /** Elements in the page that never show, by `describeTarget`, and why. */
  readonly hidden?: Record<string, { readonly count: number; readonly why: string }>;
  /** Elements whose click crashes the browser. */
  readonly crashes?: ReadonlyArray<string>;
  /** What every screenshot saves as its page state. */
  readonly candidates?: ReadonlyArray<Candidate>;
  /** The visual viewport every screenshot's boxes were measured in; none, as older runs had. */
  readonly visual?: { readonly scale: number; readonly x: number; readonly y: number };
  /** Elements that take uploads, and whether they take more than one file. */
  readonly uploads?: Record<string, { readonly multiple: boolean }>;
  /** The HTTP status a reload gets; the page's own status when not set. */
  readonly reloadStatus?: number;
  /** Where texts that `expectNoText` looks for show other than as `texts`, such as an image's alt. */
  readonly seen?: Record<string, TextSeen>;
  /** A page that shows nothing at all. */
  readonly blank?: boolean;
  /** Why not all of the page could be looked at, when it could not. */
  readonly unreadable?: string;
  /**
   * How many copies of each text in `texts` (keyed the same way) show at first. Without it, copies
   * cannot be counted, so expectText takes any copy, as when counting fails.
   */
  readonly copies?: Record<string, number>;
  /** Texts an action adds a copy of, by the action as the log prints it (`press Enter`). */
  readonly adds?: Record<string, ReadonlyArray<string>>;
  /** Texts whose new copy goes away again right after the first look that sees it. */
  readonly fleeting?: ReadonlyArray<string>;
}

/** Where a fake screenshot says a step's element is. */
export const FAKE_TARGET_BOX = { x: 10, y: 20, width: 100, height: 30 };

/** Where and when a fake action says it happened: the element's center, 5 ms after the call. */
export const FAKE_VIEWPORT = { width: 1280, height: 800 };
export const fakeTrace = (pointer: boolean): ActionTrace => ({
  afterMs: 5,
  target: FAKE_TARGET_BOX,
  ...(pointer ? { point: { x: 60, y: 35 } } : {}),
  viewport: FAKE_VIEWPORT,
});
const loaded: ActionTrace = { afterMs: 0 };

/** A fake page with a way to start a new case on it, as a session does. */
export type FakePage = BrowserPage & {
  readonly reset: (keepRefused?: boolean) => void;
  readonly crashed: () => string | undefined;
};

/** A scripted page; `log` records every call so tests can see which steps ran. */
export const fakePage = (site: FakeSite, log: Array<string> = []): FakePage => {
  let url = 'about:blank';
  let crashed: string | undefined;
  /** The step `settle` last named; loads started since are that step's. */
  let step = 0;
  let loads: Array<LoadProblem> = [];
  let refused: Refusal | undefined;
  const statusOf = (to: string) => site.statuses?.[to] ?? 200;
  /** How many copies of each text show now, and which document shows them. */
  const copies = new Map(Object.entries(site.copies ?? {}));
  let documents = 0;
  /** Adds the copies `site.adds` says the action logged as `done` makes. */
  const adds = (done: string) => {
    for (const text of site.adds?.[done] ?? []) copies.set(text, (copies.get(text) ?? 0) + 1);
  };
  /** Records a document load of `to`, as `settle` would judge it. */
  const load = (to: string, inNewTab: boolean, never = false) => {
    if (!inNewTab) documents++;
    if (never) loads.push({ step, inNewTab, _tag: 'Unfinished', timeoutMs: 15_000 });
    else if (site.unreachable?.includes(to))
      loads.push({ step, inNewTab, _tag: 'LoadFailed', error: 'net::ERR_CONNECTION_REFUSED' });
    else if (statusOf(to) >= 400)
      loads.push({ step, inNewTab, _tag: 'HttpError', status: statusOf(to) });
  };
  /** ` (timeout 120000)` when a step gave its own timeout, so tests can see it passed through. */
  const waited = (wait: { readonly timeoutMs?: number | undefined } | undefined) =>
    wait?.timeoutMs === undefined ? '' : ` (timeout ${wait.timeoutMs})`;
  const find = (
    target: Parameters<BrowserPage['click']>[0],
  ): Effect.Effect<string, PageActionFailed> => {
    const name = describeTarget(target);
    return site.elements?.includes(name)
      ? Effect.succeed(name)
      : Effect.fail(
          new PageActionFailed({ message: `No visible element matched ${name}.`, notFound: true }),
        );
  };
  return {
    goto: (to, wait) =>
      Effect.suspend(() => {
        log.push(`goto ${to}${waited(wait)}`);
        if (site.unreachable?.includes(to))
          return Effect.fail(new PageActionFailed({ message: `Could not open ${to}.` }));
        url = to;
        load(to, false);
        return Effect.succeed(loaded);
      }),
    reload: (wait) =>
      Effect.sync(() => {
        log.push(`reload${waited(wait)}`);
        const status = site.reloadStatus ?? statusOf(url);
        if (status >= 400) loads.push({ step, inNewTab: false, _tag: 'HttpError', status });
        return loaded;
      }),
    click: (target, wait) =>
      find(target).pipe(
        Effect.map((name) => {
          log.push(`click ${name}${waited(wait)}`);
          adds(`click ${name}`);
          if (site.crashes?.includes(name)) crashed = 'the page crashed.';
          const popup = site.popups?.[name];
          if (popup !== undefined) {
            const scheme = refusedScheme(popup);
            if (scheme !== undefined) refused ??= { scheme, where: 'window' };
            return load(popup, true);
          }
          const frame = site.frames?.[name];
          if (frame !== undefined) {
            const scheme = refusedScheme(frame);
            if (scheme !== undefined) refused ??= { scheme, where: 'frame' };
            return;
          }
          const to = site.links?.[name];
          if (to === undefined) return;
          url = to;
          // A link within the page (only the hash changes) loads no new document.
          if (!to.includes('#')) load(to, false, site.never?.includes(name));
        }),
        Effect.as(fakeTrace(true)),
      ),
    fill: (target, _value, wait) =>
      find(target).pipe(
        Effect.map((name) => {
          log.push(`fill ${name}${waited(wait)}`);
          adds(`fill ${name}`);
          return fakeTrace(false);
        }),
      ),
    upload: (target, files, wait) =>
      Effect.suspend(() => {
        const name = describeTarget(target);
        const input = site.uploads?.[name];
        if (input === undefined)
          return Effect.fail(
            new PageActionFailed({
              message: `No file input or file chooser for ${name} within 5 s.`,
              notFound: true,
            }),
          );
        if (!input.multiple && files.length > 1)
          return Effect.fail(
            new PageActionFailed({
              message: `The file input for ${name} takes one file, but ${files.length} were given.`,
            }),
          );
        log.push(`upload ${name} ${files.join(' ')}${waited(wait)}`);
        return Effect.succeed(fakeTrace(false));
      }),
    press: (key) =>
      Effect.sync(() => {
        log.push(`press ${key}`);
        adds(`press ${key}`);
        return { afterMs: 5 };
      }),
    linkUrl: (target) =>
      find(target).pipe(
        Effect.map((name) => {
          const to = site.links?.[name];
          return to === undefined || site.scripted?.includes(name) ? undefined : to;
        }),
      ),
    hasText: (text, wait, frames = [], after) =>
      Effect.gen(function* () {
        const where = describeFrames(frames);
        if (wait?.timeoutMs !== undefined || where !== '')
          log.push(`hasText ${text}${where}${waited(wait)}`);
        const to = site.loadsWhileWaiting?.[text];
        if (to !== undefined) load(to, false);
        const shown = site.texts?.includes(`${text}${where}`) ?? false;
        return shown && (after === undefined || (yield* after.newCopy) !== undefined);
      }),
    countText: (text, frames = []) =>
      Effect.sync(() => {
        if (site.copies === undefined) return undefined;
        const key = `${text}${describeFrames(frames)}`;
        log.push(`countText ${key}`);
        const counted = documents;
        const shown = site.texts?.includes(key) ?? false;
        const count = shown ? (copies.get(key) ?? 1) : 0;
        return {
          count,
          sameDocument: Effect.sync(() => documents === counted),
          newCopy: Effect.sync(() => {
            const copy = !shown
              ? undefined
              : documents !== counted
                ? 0
                : (copies.get(key) ?? 0) > count
                  ? count
                  : undefined;
            if (copy !== undefined && site.fleeting?.includes(key)) copies.set(key, count);
            return copy;
          }),
          release: Effect.sync(() => {
            log.push(`release ${key}`);
          }),
        };
      }),
    watchText: (text, scope, watchMs, wait) =>
      (scope.target === undefined ? Effect.succeed('') : find(scope.target)).pipe(
        Effect.map((): TextWatch => {
          const where =
            scope.target !== undefined
              ? ` in ${describeTarget(scope.target)}`
              : describeFrames(scope.frames);
          log.push(`watchText ${text}${where} for ${watchMs}${waited(wait)}`);
          if (site.blank === true) return { _tag: 'empty' } as const;
          if (site.unreadable !== undefined)
            return { _tag: 'incomplete', reason: site.unreadable } as const;
          if (site.texts?.includes(`${text}${where}`))
            return { _tag: 'shown', seen: { as: 'text', value: text, frames: [] } } as const;
          const seen = site.seen?.[text];
          return seen === undefined
            ? ({ _tag: 'absent' } as const)
            : ({ _tag: 'shown', seen } as const);
        }),
      ),
    waitFor: (target, state, wait) =>
      Effect.sync(() => {
        const name = describeTarget(target);
        log.push(`waitFor ${name} ${state}${waited(wait)}`);
        // An element in `elements` is there for good; any other never shows up.
        const there = site.elements?.includes(name) ?? false;
        return there === (state === 'visible' || state === 'attached');
      }),
    scroll: (to, wait) =>
      to._tag === 'target'
        ? find(to.target).pipe(
            Effect.map((name) => {
              log.push(`scroll to ${name}${waited(wait)}`);
              return fakeTrace(false);
            }),
          )
        : Effect.sync(() => {
            log.push(
              `scroll ${to._tag === 'end' ? `to ${to.to}` : `by ${to.by}`}${describeFrames(to.frames)}${waited(wait)}`,
            );
            return { afterMs: 5 };
          }),
    urlIncludes: (includes) => Effect.sync(() => url.includes(includes)),
    url: Effect.sync(() => url),
    settle: (next, loadTimeoutMs) =>
      Effect.sync(() => {
        log.push(`settle ${next}${loadTimeoutMs === 15_000 ? '' : ` (load ${loadTimeoutMs})`}`);
        const first = loads.toSorted((a, b) => a.step - b.step)[0];
        loads = [];
        step = next;
        return first;
      }),
    refused: Effect.sync(() => refused),
    onScreen: (target) => Effect.sync(() => site.onScreen?.[describeTarget(target)]),
    hiddenWhy: (target) => Effect.sync(() => site.hidden?.[describeTarget(target)]),
    findElsewhere: (sought, frames) =>
      Effect.sync(() => {
        const what =
          sought._tag === 'text' ? `text "${sought.text}"` : describeTarget(sought.target);
        log.push(`findElsewhere ${what}${describeFrames(frames)}`);
        return site.elsewhere?.[what];
      }),
    screenshot: (path, options) =>
      Effect.sync(() => {
        log.push(
          `screenshot ${path}${options.copy === undefined ? '' : ` (copy ${options.copy})`}`,
        );
        return {
          width: 1280,
          height: options.fullPage ? 2000 : 800,
          scale: 1,
          url,
          target: options.target === undefined ? undefined : FAKE_TARGET_BOX,
          candidates: site.candidates ?? [],
          ...(site.visual !== undefined ? { visual: site.visual } : {}),
        };
      }),
    facts: ({ text }) =>
      Effect.sync(() => ({
        url,
        ...(text ? { text: (site.texts ?? []).join(' ') || 'Fake page' } : {}),
        httpErrors: [],
      })),
    reset: (keepRefused = false) => {
      loads = [];
      step = 0;
      if (!keepRefused) refused = undefined;
    },
    crashed: () => crashed,
  };
};

/**
 * A session on one fake page. A case for which `hangs` says so never starts, so its run stays
 * busy until it is interrupted.
 */
export const fakeSession = (
  page: FakePage,
  log: Array<string> = [],
  options: { readonly hangs?: () => boolean } = {},
): Effect.Effect<BrowserSessionPage> =>
  Effect.gen(function* () {
    const videoStartedAt = yield* Clock.currentTimeMillis;
    return {
      page,
      beginCase: (begin) =>
        Effect.suspend(() => {
          if (options.hangs?.()) return Effect.never;
          log.push(begin?.continues === true ? 'begin case (continues)' : 'begin case');
          page.reset(begin?.continues === true);
          return Effect.void;
        }),
      crashed: Effect.sync(() => page.crashed()),
      videoStartedAt,
      close: Effect.sync(() => {
        log.push('close session');
        return { videoProblem: 'Fake browsers record no video.' };
      }),
    };
  });

export const fakeDeviceLabel = (device: Device) =>
  device === 'mobile' ? 'Fake phone' : 'Fake desktop';

/** Annotating writes nothing in tests; it says it wrote every copy. */
const fakeAnnotate = (log: Array<string>) => (jobs: ReadonlyArray<{ readonly out: string }>) =>
  Effect.sync(() => {
    for (const job of jobs) log.push(`annotate ${job.out}`);
    return jobs.map((job) => job.out);
  });

export const browserWith = (
  site: FakeSite,
  log: Array<string> = [],
  options: {
    readonly annotate?: Browser['Service']['annotate'];
    readonly videoSupport?: Browser['Service']['videoSupport'];
    readonly signIn?: Browser['Service']['signIn'];
  } = {},
) =>
  Layer.succeed(Browser, {
    detect: Effect.succeed(chrome),
    videoSupport: options.videoSupport ?? Effect.succeed({ ok: true } as const),
    open: () =>
      Effect.succeed({
        info: chrome,
        newSession: (options) => {
          if (options.session !== undefined) log.push(`session ${options.session}`);
          return fakeSession(fakePage(site, log), log);
        },
      }),
    deviceLabel: fakeDeviceLabel,
    annotate: options.annotate ?? fakeAnnotate(log),
    signIn: options.signIn ?? (() => Effect.die('No sign-in browser in this test')),
  });

/**
 * The first case runs; no later one starts, in this run or any other, so a run stays busy until
 * it is interrupted.
 */
export const browserHangingAfterFirstPage = (site: FakeSite) => {
  let cases = 0;
  return Layer.succeed(Browser, {
    detect: Effect.succeed(chrome),
    videoSupport: Effect.succeed({ ok: true } as const),
    open: () =>
      Effect.succeed({
        info: chrome,
        newSession: () => fakeSession(fakePage(site), [], { hangs: () => ++cases > 1 }),
      }),
    deviceLabel: fakeDeviceLabel,
    annotate: fakeAnnotate([]),
    signIn: () => Effect.die('No sign-in browser in this test'),
  });
};

export const BrowserFound = browserWith({});

/** A browser that is there, on a machine that cannot record video (no Playwright ffmpeg). */
export const BrowserWithoutVideo = browserWith({}, [], {
  videoSupport: Effect.succeed({
    ok: false,
    problem: "Playwright's ffmpeg is missing (looked for /cache/ffmpeg-1/ffmpeg)",
    command: 'npx -y playwright-core@1.0.0 install ffmpeg',
  }),
});

export const BrowserMissing = Layer.succeed(Browser, {
  detect: Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
  videoSupport: Effect.succeed({ ok: true } as const),
  open: () => Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
  deviceLabel: fakeDeviceLabel,
  annotate: () => Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
  signIn: () => Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
});

export const AccountBookEmpty = Layer.succeed(AccountBook, {
  file: '/p/.screw-bugs/accounts.json',
  list: Effect.succeed([]),
  find: () => Effect.succeed(undefined),
  save: () => Effect.die('No account book in this test'),
  remove: () => Effect.succeed(false),
});

export const NotifierSilent = Layer.succeed(Notifier, { notify: () => Effect.void });

/** A fresh project folder, removed when the test's scope closes. */
export const tempRoot = FileSystem.FileSystem.use((fs) =>
  fs.makeTempDirectoryScoped({ prefix: 'screw-bugs-' }),
);

/** Local storage in `root`, on the real file system. */
export const storageAt = (root: string) =>
  StorageLocal(root).pipe(Layer.provide(NodeServices.layer));

/**
 * Storage in memory, for tests that move a TestClock. Every operation completes without real I/O,
 * so a fiber the clock wakes runs until it sleeps again before `TestClock.adjust` returns; with the
 * file system it could still be waiting on a read, and race the next adjust. `reads` and `writes`
 * get the job ID of every ledger read and write as it completes: barriers a test can wait on.
 */
export const storageInMemory = Effect.gen(function* () {
  const reads = yield* Queue.unbounded<JobId>();
  const writes = yield* Queue.unbounded<JobId>();
  const jobs = new Map<JobId, JobRecord>();
  const ledgers = new Map<JobId, CaseLedger>();
  /** Report files by path. */
  const reports = new Map<string, string>();
  /** Other run files by absolute path. */
  const files = new Map<string, string>();
  let created = 0;
  const found = <A>(jobId: JobId, get: () => A | undefined) =>
    Effect.suspend(() => {
      const value = get();
      return value === undefined ? Effect.fail(new RunNotFound({ jobId })) : Effect.succeed(value);
    });
  const live = (ledger: CaseLedger) =>
    DateTime.now.pipe(Effect.map((now) => withLiveness(ledger, DateTime.toEpochMillis(now))));
  const storage = Storage.of({
    createRun: (spec) =>
      DateTime.now.pipe(
        Effect.map((now) => {
          const jobId = `job-${++created}` as JobId;
          jobs.set(jobId, { jobId, spec, createdAt: DateTime.formatIso(now) });
          return jobId;
        }),
      ),
    readJob: (jobId) => found(jobId, () => jobs.get(jobId)),
    readLedger: (jobId) =>
      found(jobId, () => ledgers.get(jobId)).pipe(
        Effect.flatMap(live),
        Effect.tap(() => Queue.offer(reads, jobId)),
      ),
    writeLedger: (ledger) =>
      Effect.sync(() => void ledgers.set(ledger.jobId, ledger)).pipe(
        Effect.andThen(Queue.offer(writes, ledger.jobId)),
        Effect.asVoid,
      ),
    listRuns: () => Effect.succeed([]),
    writeReport: (jobId, html) =>
      Effect.sync(() => {
        reports.set(`/memory/${jobId}/report.html`, html);
        reports.delete(`/memory/${jobId}/report-interrupted.html`);
        return `/memory/${jobId}/report.html`;
      }),
    writeInterruptedReport: (jobId, html) =>
      Effect.sync(() => {
        reports.set(`/memory/${jobId}/report-interrupted.html`, html);
        return `/memory/${jobId}/report-interrupted.html`;
      }),
    findReport: (jobId) =>
      Effect.sync(() =>
        [`/memory/${jobId}/report.html`, `/memory/${jobId}/report-interrupted.html`].find((file) =>
          reports.has(file),
        ),
      ),
    runDir: (jobId) => `/memory/${jobId}`,
    evidencePath: (jobId, fileName) => `/memory/${jobId}/evidence/${fileName}`,
    filePath: (jobId, relative) => `/memory/${jobId}/${relative}`,
    writeFile: (jobId, relative, text) =>
      Effect.sync(() => void files.set(`/memory/${jobId}/${relative}`, text)),
    readFile: (jobId, relative) => Effect.sync(() => files.get(`/memory/${jobId}/${relative}`)),
    probe: (jobId, relative) =>
      Effect.sync(() => {
        const text = files.get(`/memory/${jobId}/${relative}`);
        return text === undefined ? undefined : { size: text.length, head: new Uint8Array() };
      }),
  });
  return { layer: Layer.succeed(Storage, storage), reads, writes };
});
