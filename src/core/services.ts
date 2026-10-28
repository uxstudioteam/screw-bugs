import { Context, type Effect, type Scope } from 'effect';
import type { CaseLedger, JobId, JobSpec, JobState } from '../schema/index.js';
import type { BrowserNotFound, NotImplemented, RunNotFound } from './errors.js';

export type BrowserKind = 'chrome' | 'msedge' | 'playwright-chromium';

export interface BrowserInfo {
  readonly kind: BrowserKind;
  readonly version: string;
}

/** An open browser. Closed when its scope closes. */
export interface BrowserSession {
  readonly info: BrowserInfo;
}

/** Finds and launches a browser. Headless unless `headed` is set (used for logins). */
export class Browser extends Context.Service<
  Browser,
  {
    readonly detect: Effect.Effect<BrowserInfo, BrowserNotFound>;
    readonly open: (options: {
      readonly headed: boolean;
    }) => Effect.Effect<BrowserSession, BrowserNotFound, Scope.Scope>;
  }
>()('screw-bugs/Browser') {}

/** Runs, ledgers and evidence. Paths it returns are absolute. */
export class Storage extends Context.Service<
  Storage,
  {
    readonly createRun: (spec: JobSpec) => Effect.Effect<JobId, NotImplemented>;
    readonly readLedger: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | NotImplemented>;
    readonly writeLedger: (ledger: CaseLedger) => Effect.Effect<void, NotImplemented>;
    readonly runDir: (jobId: JobId) => string;
  }
>()('screw-bugs/Storage') {}

/** A saved login. Listings never include secrets. */
export interface AccountSummary {
  readonly label: string;
  readonly origin: string;
}

/** Test accounts the engine can log in with. */
export class AccountBook extends Context.Service<
  AccountBook,
  {
    readonly list: Effect.Effect<ReadonlyArray<AccountSummary>, NotImplemented>;
  }
>()('screw-bugs/AccountBook') {}

export interface JobEvent {
  readonly jobId: JobId;
  readonly state: JobState;
  readonly message: string;
}

/** Tells the outside world about job progress (terminal, MCP client, later screw-bugs Cloud). */
export class Notifier extends Context.Service<
  Notifier,
  {
    readonly notify: (event: JobEvent) => Effect.Effect<void>;
  }
>()('screw-bugs/Notifier') {}
