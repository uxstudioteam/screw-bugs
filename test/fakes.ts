import { NodeServices } from '@effect/platform-node';
import { DateTime, Effect, FileSystem, Layer, Queue } from 'effect';
import {
  AccountBook,
  Browser,
  type BrowserInfo,
  BrowserNotFound,
  type BrowserPage,
  describeTarget,
  type LoadProblem,
  Notifier,
  PageActionFailed,
  type Refusal,
  refusedScheme,
  RunNotFound,
  Storage,
  withLiveness,
} from '../src/core/index.js';
import { type CaseLedger, type Device, type JobId, type JobRecord } from '../src/schema/index.js';
import { StorageLocal } from '../src/store-local/index.js';

const chrome: BrowserInfo = { kind: 'chrome', version: '141.0.0.0' };

/** What a fake site looks like. Elements are named the way `describeTarget` prints them. */
export interface FakeSite {
  /** HTTP status per absolute URL; 200 when not listed. */
  readonly statuses?: Record<string, number>;
  /** URLs that fail to load at all: goto fails, and a new tab with one cannot be loaded. */
  readonly unreachable?: ReadonlyArray<string>;
  readonly elements?: ReadonlyArray<string>;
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
}

/** A scripted page; `log` records every call so tests can see which steps ran. */
export const fakePage = (site: FakeSite, log: Array<string> = []): BrowserPage => {
  let url = 'about:blank';
  /** The step `settle` last named; loads started since are that step's. */
  let step = 0;
  let loads: Array<LoadProblem> = [];
  let refused: Refusal | undefined;
  const statusOf = (to: string) => site.statuses?.[to] ?? 200;
  /** Records a document load of `to`, as `settle` would judge it. */
  const load = (to: string, inNewTab: boolean, never = false) => {
    if (never) loads.push({ step, inNewTab, _tag: 'Unfinished', timeoutMs: 15_000 });
    else if (site.unreachable?.includes(to))
      loads.push({ step, inNewTab, _tag: 'LoadFailed', error: 'net::ERR_CONNECTION_REFUSED' });
    else if (statusOf(to) >= 400)
      loads.push({ step, inNewTab, _tag: 'HttpError', status: statusOf(to) });
  };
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
        load(to, false);
        return Effect.void;
      }),
    click: (target) =>
      find(target).pipe(
        Effect.map((name) => {
          log.push(`click ${name}`);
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
      ),
    fill: (target) =>
      find(target).pipe(
        Effect.map((name) => {
          log.push(`fill ${name}`);
        }),
      ),
    press: (key) =>
      Effect.sync(() => {
        log.push(`press ${key}`);
      }),
    linkUrl: (target) =>
      find(target).pipe(
        Effect.map((name) => {
          const to = site.links?.[name];
          return to === undefined || site.scripted?.includes(name) ? undefined : to;
        }),
      ),
    hasText: (text) =>
      Effect.sync(() => {
        const to = site.loadsWhileWaiting?.[text];
        if (to !== undefined) load(to, false);
        return site.texts?.includes(text) ?? false;
      }),
    urlIncludes: (includes) => Effect.sync(() => url.includes(includes)),
    url: Effect.sync(() => url),
    settle: (next) =>
      Effect.sync(() => {
        log.push(`settle ${next}`);
        const first = loads.toSorted((a, b) => a.step - b.step)[0];
        loads = [];
        step = next;
        return first;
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
  /** Report files by path. */
  const reports = new Map<string, string>();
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
  });
  return { layer: Layer.succeed(Storage, storage), reads, writes };
});
