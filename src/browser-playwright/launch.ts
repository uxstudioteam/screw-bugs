import { Effect, FileSystem, Layer, Path, Schema } from 'effect';
import { chromium } from 'playwright-core';
import type { Device } from '../schema/index.js';
import { Browser, BrowserNotFound, type BrowserKind } from '../core/index.js';
import { deviceLabel, newPage } from './page.js';

interface Candidate {
  readonly kind: BrowserKind;
  /** Playwright channel; undefined means the browser Playwright downloaded itself. */
  readonly channel: 'chrome' | 'msedge' | undefined;
}

/** Order matters: prefer what the user already has installed. */
const candidates: ReadonlyArray<Candidate> = [
  { kind: 'chrome', channel: 'chrome' },
  { kind: 'msedge', channel: 'msedge' },
  { kind: 'playwright-chromium', channel: undefined },
];

const LAUNCH_TIMEOUT_MS = 30_000;

/** Boundary: Playwright's launch is a promise; failures are collected into BrowserNotFound. */
const launch = (candidate: Candidate, headed: boolean) =>
  Effect.tryPromise(() =>
    chromium.launch({
      ...(candidate.channel ? { channel: candidate.channel } : {}),
      headless: !headed,
      timeout: LAUNCH_TIMEOUT_MS,
      // The CLI handles SIGINT and SIGTERM (src/cli/signals.ts) and closes the browser with its
      // scope. Playwright's own handlers would close it at once (and exit with 130 on Ctrl+C),
      // racing the run's final report and ledger and the message that says where they are.
      handleSIGINT: false,
      handleSIGTERM: false,
    }),
  );

const open = (options: { readonly headed: boolean }) =>
  Effect.gen(function* () {
    const errors: Array<unknown> = [];
    for (const candidate of candidates) {
      const result = yield* Effect.result(
        Effect.acquireRelease(launch(candidate, options.headed), (browser) =>
          Effect.promise(() => browser.close()),
        ),
      );
      if (result._tag === 'Success') {
        const browser = result.success;
        return {
          info: { kind: candidate.kind, version: browser.version() },
          newPage: (pageOptions: { readonly device: Device }) =>
            newPage(browser, pageOptions.device),
        };
      }
      errors.push(result.failure);
    }
    return yield* new BrowserNotFound({
      tried: candidates.map((c) => c.kind),
      cause: errors,
    });
  });

/** Launches the installed Chrome, else Edge, else Playwright's downloaded Chromium. */
export const BrowserPlaywright = Layer.succeed(Browser, {
  detect: Effect.scoped(open({ headed: false })).pipe(Effect.map((session) => session.info)),
  open,
  deviceLabel,
});

const PlaywrightPackage = Schema.Struct({ version: Schema.String });

/**
 * Downloads the Chromium build that matches the bundled Playwright. Pinned to our version so the
 * browser revision is the one we look for.
 */
export const installBrowserCommand = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(
    new URL(import.meta.resolve('playwright-core/package.json')),
  );
  const text = yield* fs.readFileString(file);
  const { version } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PlaywrightPackage))(
    text,
  );
  return `npx -y playwright-core@${version} install chromium`;
  // Playwright's own package.json is part of the install; failing to read it is a defect.
}).pipe(Effect.orDie);
