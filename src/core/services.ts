import { Context, type Effect, type Scope } from 'effect';
import type {
  CaseLedger,
  Device,
  JobId,
  JobRecord,
  JobSpec,
  JobState,
  ReportBundle,
  Target,
} from '../schema/index.js';
import type {
  BrowserNotFound,
  NotImplemented,
  PageActionFailed,
  RunNotFound,
  StorageFailed,
} from './errors.js';

export type BrowserKind = 'chrome' | 'msedge' | 'playwright-chromium';

export interface BrowserInfo {
  readonly kind: BrowserKind;
  readonly version: string;
}

/**
 * The main-frame document an operation loaded. `status` is the HTTP status of the final document
 * (after redirects); undefined when the operation loaded no new document, such as a click that
 * changed nothing, or only the URL's hash.
 */
export interface Navigation {
  readonly status: number | undefined;
  /**
   * The HTTP error status (400 or above) of a page the operation opened in a new tab or window.
   * Later steps still act on the case's own page.
   */
  readonly popupStatus?: number;
  /**
   * Set when a document the operation started loading had no response yet when it returned:
   * in the case's page, or in a new tab or window. `BrowserPage.settle` waits for it.
   */
  readonly loading?: 'page' | 'window';
}

/** Where a case's browser went that screw-bugs must not capture, such as a `data:` frame. */
export interface Refusal {
  /** Such as `data:`. */
  readonly scheme: string;
  /** The case's page, a frame inside a page, or a page the case opened in a new tab or window. */
  readonly where: 'page' | 'frame' | 'window';
}

/**
 * One tab in its own browser context, so cases share no cookies or storage. The adapter owns
 * the timeouts; every operation gives up after a few seconds rather than hanging.
 */
export interface BrowserPage {
  /** Resolves with the HTTP status of the main document, when there is one. */
  readonly goto: (url: string) => Effect.Effect<Navigation, PageActionFailed>;
  /**
   * click, fill and press resolve with the document the action navigated the main frame to, if
   * it did, and the status of any page it opened in a new tab or window; a navigation it started
   * is given a few seconds to get its response before it is reported as still `loading`.
   */
  readonly click: (target: Target) => Effect.Effect<Navigation, PageActionFailed>;
  readonly fill: (target: Target, value: string) => Effect.Effect<Navigation, PageActionFailed>;
  readonly press: (key: string) => Effect.Effect<Navigation, PageActionFailed>;
  /**
   * The absolute URL the element links to, when it is (or is inside) a link with an `href`, so
   * a click can be refused before it goes anywhere. Waits for the element like `click` does.
   */
  readonly linkUrl: (target: Target) => Effect.Effect<string | undefined, PageActionFailed>;
  /** Waits briefly for the text to be visible. False means it never was. */
  readonly hasText: (text: string) => Effect.Effect<boolean, PageActionFailed>;
  /** Waits briefly for the URL to contain `includes`. */
  readonly urlIncludes: (includes: string) => Effect.Effect<boolean, PageActionFailed>;
  readonly url: Effect.Effect<string>;
  /**
   * After an operation that left a document `loading`: waits for it, up to the page-load timeout
   * in all, and resolves with what was loaded. Fails when it did not finish loading in time.
   */
  readonly settle: Effect.Effect<Navigation, PageActionFailed>;
  /**
   * The first navigation of the case to a URL that is not http or https, in any frame of any of
   * its pages (popups included); undefined while there was none. From then on nothing of the
   * case's pages may be captured.
   */
  readonly refused: Effect.Effect<Refusal | undefined>;
  /** Saves a full-page PNG at `path`, an absolute file path. */
  readonly screenshot: (path: string) => Effect.Effect<void, PageActionFailed>;
}

/** An open browser. Closed when its scope closes. */
export interface BrowserSession {
  readonly info: BrowserInfo;
  /** A fresh page in a fresh context, closed when its scope closes. */
  readonly newPage: (options: {
    readonly device: Device;
  }) => Effect.Effect<BrowserPage, PageActionFailed, Scope.Scope>;
}

/** Finds and launches a browser. Headless unless `headed` is set (used for logins). */
export class Browser extends Context.Service<
  Browser,
  {
    readonly detect: Effect.Effect<BrowserInfo, BrowserNotFound>;
    readonly open: (options: {
      readonly headed: boolean;
    }) => Effect.Effect<BrowserSession, BrowserNotFound, Scope.Scope>;
    /** What `device` emulates, for people reading a run: "Desktop", "iPhone 17 (Chromium)". */
    readonly deviceLabel: (device: Device) => string;
  }
>()('screw-bugs/Browser') {}

/** A run as listed by `screw-bugs runs`. */
export interface RunSummary {
  readonly job: JobRecord;
  /** Undefined when the ledger is missing or unreadable. */
  readonly ledger: CaseLedger | undefined;
}

/**
 * Runs, ledgers and evidence. Paths it returns are absolute. Everything is read back from
 * storage, so a run started by one process can be checked from another.
 */
export class Storage extends Context.Service<
  Storage,
  {
    readonly createRun: (spec: JobSpec) => Effect.Effect<JobId, StorageFailed>;
    readonly readJob: (jobId: JobId) => Effect.Effect<JobRecord, RunNotFound | StorageFailed>;
    readonly readLedger: (jobId: JobId) => Effect.Effect<CaseLedger, RunNotFound | StorageFailed>;
    readonly writeLedger: (ledger: CaseLedger) => Effect.Effect<void, StorageFailed>;
    /** Most recent first. */
    readonly listRuns: (limit: number) => Effect.Effect<ReadonlyArray<RunSummary>, StorageFailed>;
    /** Writes `report.html` into the run folder and returns its path. */
    readonly writeReport: (jobId: JobId, html: string) => Effect.Effect<string, StorageFailed>;
    readonly hasReport: (jobId: JobId) => Effect.Effect<boolean>;
    /**
     * Removes `report.html`, if there is one. With `revision`, only when it is that revision (see
     * `reportRevisionTag`): a report written since, such as the run's final one, is left alone,
     * however the two writers interleave.
     */
    readonly removeReport: (
      jobId: JobId,
      options?: { readonly revision?: string },
    ) => Effect.Effect<void, StorageFailed>;
    readonly runDir: (jobId: JobId) => string;
    /** Absolute path of the run's `report.html`, whether or not it has been written. */
    readonly reportPath: (jobId: JobId) => string;
    /**
     * Absolute path of an evidence file, such as `01/02-after-login.png`; the ledger records it as
     * `evidence/<fileName>`. Missing folders on the way are created by whoever writes the file.
     */
    readonly evidencePath: (jobId: JobId, fileName: string) => string;
  }
>()('screw-bugs/Storage') {}

/**
 * Turns a run into its HTML report. Pure: the `report` module provides it, and the engine writes
 * what it returns through `Storage`.
 */
export class ReportRenderer extends Context.Service<
  ReportRenderer,
  {
    /** With `revision`, the page is marked with `reportRevisionTag(revision)`. */
    readonly html: (
      bundle: ReportBundle,
      options?: { readonly revision?: string | undefined },
    ) => string;
  }
>()('screw-bugs/ReportRenderer') {}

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
