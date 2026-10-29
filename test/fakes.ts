import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer } from 'effect';
import {
  AccountBook,
  Browser,
  type BrowserInfo,
  BrowserNotFound,
  type BrowserPage,
  describeTarget,
  Notifier,
  PageActionFailed,
} from '../src/core/index.js';
import type { Device } from '../src/schema/index.js';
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
}

/** A scripted page; `log` records every call so tests can see which steps ran. */
export const fakePage = (site: FakeSite, log: Array<string> = []): BrowserPage => {
  let url = 'about:blank';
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
        Effect.map((name) => {
          log.push(`click ${name}`);
          const to = site.links?.[name];
          if (to === undefined) return { status: undefined };
          url = to;
          // A link within the page (only the hash changes) loads no new document.
          return { status: to.includes('#') ? undefined : (site.statuses?.[to] ?? 200) };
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
