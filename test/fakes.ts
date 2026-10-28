import { Effect, Layer } from 'effect';
import {
  AccountBook,
  Browser,
  type BrowserInfo,
  BrowserNotFound,
  Notifier,
} from '../src/core/index.js';

const chrome: BrowserInfo = { kind: 'chrome', version: '141.0.0.0' };

export const BrowserFound = Layer.succeed(Browser, {
  detect: Effect.succeed(chrome),
  open: () => Effect.succeed({ info: chrome }),
});

export const BrowserMissing = Layer.succeed(Browser, {
  detect: Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
  open: () => Effect.fail(new BrowserNotFound({ tried: ['chrome'] })),
});

export const AccountBookEmpty = Layer.succeed(AccountBook, { list: Effect.succeed([]) });

export const NotifierSilent = Layer.succeed(Notifier, { notify: () => Effect.void });
