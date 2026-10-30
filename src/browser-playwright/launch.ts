import { Effect, FileSystem, Layer, Path, Schema } from 'effect';
import { chromium, type Browser as PlaywrightBrowser } from 'playwright-core';
import type { Device } from '../schema/index.js';
import { Browser, BrowserNotFound, type BrowserKind } from '../core/index.js';
import { annotateAll } from './annotate.js';
import { deviceLabel, newSession } from './page.js';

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

/** The first browser that launches, closed with the scope. */
const launchAny = (headed: boolean) =>
  Effect.gen(function* () {
    const errors: Array<unknown> = [];
    for (const candidate of candidates) {
      const result = yield* Effect.result(
        Effect.acquireRelease(launch(candidate, headed), (browser) =>
          Effect.promise(() => browser.close()),
        ),
      );
      if (result._tag === 'Success') return { candidate, browser: result.success };
      errors.push(result.failure);
    }
    return yield* new BrowserNotFound({
      tried: candidates.map((c) => c.kind),
      cause: errors,
    });
  });

const open = (options: { readonly headed: boolean }) =>
  launchAny(options.headed).pipe(
    Effect.map(({ candidate, browser }: { candidate: Candidate; browser: PlaywrightBrowser }) => ({
      info: { kind: candidate.kind, version: browser.version() },
      newSession: (session: {
        readonly device: Device;
        readonly video: { readonly dir: string; readonly path: string } | undefined;
      }) => newSession(browser, session.device, session.video),
    })),
  );

/** Launches the installed Chrome, else Edge, else Playwright's downloaded Chromium. */
export const BrowserPlaywright = Layer.succeed(Browser, {
  detect: Effect.scoped(open({ headed: false })).pipe(Effect.map((session) => session.info)),
  open,
  deviceLabel,
  annotate: (jobs) =>
    Effect.scoped(
      launchAny(false).pipe(Effect.flatMap(({ browser }) => annotateAll(browser, jobs))),
    ),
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
