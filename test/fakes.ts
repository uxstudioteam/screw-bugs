import { NodeServices } from '@effect/platform-node';
import { DateTime, Effect, FileSystem, Layer, Queue } from 'effect';
import {
  AccountBook,
  Browser,
  type BrowserInfo,
  BrowserNotFound,
  type BrowserPage,
  describeTarget,
  type Navigation,
  Notifier,
  PageActionFailed,
  type Refusal,
  refusedScheme,
  RunNotFound,
  Storage,
  withLiveness,
} from '../src/core/index.js';
import {
  type CaseLedger,
  type Device,
  type JobId,
  type JobRecord,
  reportRevisionTag,
} from '../src/schema/index.js';
import { StorageLocal } from '../src/store-local/index.js';

const chrome: BrowserInfo = { kind: 'chrome', version: '141.0.0.0' };

/** What a fake site looks like. Elements are named the way `describeTarget` prints them. */
export interface FakeSite {
  /** HTTP status per absolute URL; 200 when not listed. */
  readonly statuses?: Record<string, number>;
  /** URLs that fail to load at all. */
  readonly unreachable?: ReadonlyArray<string>;
  readonly elements?: ReadonlyArray<string>;
  readonly texts?: ReadonlyArray<string>;
  /** Where clicking an element takes the page; a URL with a hash stays on the same document. */
  readonly links?: Record<string, string>;
  /** Elements in `links` that go there by script (a button), not as a link with an href. */
  readonly scripted?: ReadonlyArray<string>;
  /**
   * Elements in `links` whose page is still loading when the click returns: it settles later
   * with the URL's status, or never.
   */
  readonly slow?: ReadonlyArray<string>;
  readonly never?: ReadonlyArray<string>;
  /** Elements that open a URL in a new tab, which loads with that URL's status. */
  readonly popups?: Record<string, string>;
  /** Elements that point a frame in the page at a URL. */
  readonly frames?: Record<string, string>;
}

/** A scripted page; `log` records every call so tests can see which steps ran. */
export const fakePage = (site: FakeSite, log: Array<string> = []): BrowserPage => {
  let url = 'about:blank';
  let loading: string | undefined;
  let refused: Refusal | undefined;
  const statusOf = (to: string) => site.statuses?.[to] ?? 200;
  const find = (
    target: Parameters<BrowserPage['click']>[0],
  ): Effect.Effect<string, PageActionFailed> => {
    const name = describeTarget(target);
    return site.elements?.includes(name)
      ? Effect.succeed(name)
      : Effect.fail(new PageActionFailed({ message: `No visible element matched ${name}.` }));
  };
  return {
    goto: (to) =>
      Effect.suspend(() => {
        log.push(`goto ${to}`);
        if (site.unreachable?.includes(to))
          return Effect.fail(new PageActionFailed({ message: `Could not open ${to}.` }));
        url = to;
        return Effect.succeed({ status: site.statuses?.[to] ?? 200 });
      }),
    click: (target) =>
      find(target).pipe(
        Effect.map((name): Navigation => {
          log.push(`click ${name}`);
          const popup = site.popups?.[name];
          if (popup !== undefined) {
            const scheme = refusedScheme(popup);
            if (scheme !== undefined) refused ??= { scheme, where: 'window' };
            return statusOf(popup) >= 400
              ? { status: undefined, popupStatus: statusOf(popup) }
              : { status: undefined };
          }
          const frame = site.frames?.[name];
          if (frame !== undefined) {
            const scheme = refusedScheme(frame);
            if (scheme !== undefined) refused ??= { scheme, where: 'frame' };
            return { status: undefined };
          }
          const to = site.links?.[name];
          if (to === undefined) return { status: undefined };
          url = to;
          if (site.slow?.includes(name) || site.never?.includes(name)) {
            loading = name;
            return { status: undefined, loading: 'page' };
          }
          // A link within the page (only the hash changes) loads no new document.
          return { status: to.includes('#') ? undefined : statusOf(to) };
        }),
      ),
    fill: (target) =>
      find(target).pipe(
        Effect.map((name) => {
          log.push(`fill ${name}`);
          return { status: undefined };
        }),
      ),
    press: (key) =>
      Effect.sync(() => {
        log.push(`press ${key}`);
        return { status: undefined };
      }),
    linkUrl: (target) =>
      find(target).pipe(
        Effect.map((name) => {
          const to = site.links?.[name];
          return to === undefined || site.scripted?.includes(name) ? undefined : to;
        }),
      ),
    hasText: (text) => Effect.succeed(site.texts?.includes(text) ?? false),
    urlIncludes: (includes) => Effect.sync(() => url.includes(includes)),
    url: Effect.sync(() => url),
    settle: Effect.suspend(() => {
      const name = loading;
      loading = undefined;
      log.push(`settle ${name ?? ''}`.trim());
      if (name !== undefined && site.never?.includes(name))
        return Effect.fail(
          new PageActionFailed({ message: 'The page it opened did not finish loading in time.' }),
        );
      return Effect.succeed({ status: name === undefined ? undefined : statusOf(url) });
    }),
    refused: Effect.sync(() => refused),
    screenshot: (path) => Effect.sync(() => void log.push(`screenshot ${path}`)),
  };
};

export const fakeDeviceLabel = (device: Device) =>
  device === 'mobile' ? 'Fake phone' : 'Fake desktop';

export const browserWith = (site: FakeSite, log: Array<string> = []) =>
  Layer.succeed(Browser, {
    detect: Effect.succeed(chrome),
    open: () =>
      Effect.succeed({ info: chrome, newPage: () => Effect.succeed(fakePage(site, log)) }),
    deviceLabel: fakeDeviceLabel,
  });

/** The first page opens; every later one never does, so the run stays busy until interrupted. */
export const browserHangingAfterFirstPage = (site: FakeSite) => {
  let pages = 0;
  return Layer.succeed(Browser, {
    detect: Effect.succeed(chrome),
    open: () =>
      Effect.succeed({
        info: chrome,
        newPage: () => (++pages === 1 ? Effect.succeed(fakePage(site)) : Effect.never),
      }),
    deviceLabel: fakeDeviceLabel,
  });
};

export const BrowserFound = browserWith({});

export const BrowserMissing = Layer.succeed(Browser, {
  detect: Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
  open: () => Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
  deviceLabel: fakeDeviceLabel,
});

export const AccountBookEmpty = Layer.succeed(AccountBook, { list: Effect.succeed([]) });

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
  const reports = new Map<JobId, string>();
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
        reports.set(jobId, html);
        return `/memory/${jobId}/report.html`;
      }),
    hasReport: (jobId) => Effect.sync(() => reports.has(jobId)),
    removeReport: (jobId, options) =>
      Effect.sync(() => {
        const html = reports.get(jobId);
        if (options?.revision === undefined || html?.includes(reportRevisionTag(options.revision)))
          reports.delete(jobId);
      }),
    runDir: (jobId) => `/memory/${jobId}`,
    reportPath: (jobId) => `/memory/${jobId}/report.html`,
    evidencePath: (jobId, fileName) => `/memory/${jobId}/evidence/${fileName}`,
  });
  return { layer: Layer.succeed(Storage, storage), reads, writes };
});
