import { Context, type Effect, type Scope } from 'effect';
import type {
  AccountEntry,
  Box,
  Candidate,
  CaseLedger,
  Device,
  ElementTarget,
  JobId,
  JobRecord,
  JobSpec,
  JobState,
  OnScreen,
  PageFacts,
  PageNode,
  Point,
  ReportBundle,
  SavedSession,
  ShotFrame,
  SignInInput,
  StillStretch,
  Target,
  Truncated,
  VisualViewport,
  WaitState,
} from '../schema/index.js';
import type { BrowserNotFound, PageActionFailed, RunNotFound, StorageFailed } from './errors.js';

export type BrowserKind = 'chrome' | 'msedge' | 'playwright-chromium' | 'cdp';

export interface BrowserInfo {
  readonly kind: BrowserKind;
  /** Playwright's browser type, such as `chromium`. */
  readonly type: string;
  /** The channel it was launched with, such as `chrome`; undefined for Playwright's own build. */
  readonly channel: string | undefined;
  readonly version: string;
}

/**
 * A main-frame document load, in the case's page or in a tab or window the case opened, that did
 * not work out. `step` is the index (as given to `BrowserPage.settle`) of the step during which it
 * started.
 */
export type LoadProblem = {
  readonly step: number;
  readonly inNewTab: boolean;
} & (
  | { readonly _tag: 'HttpError'; readonly status: number }
  /** A goto's or reload's own page, whose step expected `expected` (see `Navigation`). */
  | { readonly _tag: 'UnexpectedStatus'; readonly status: number; readonly expected: number }
  | { readonly _tag: 'LoadFailed'; readonly error: string }
  | { readonly _tag: 'Unfinished'; readonly timeoutMs: number }
);

/** Where a case's browser went that screw-bugs must not capture, such as a `data:` frame. */
export interface Refusal {
  /** Such as `data:`. */
  readonly scheme: string;
  /** The case's page, a frame inside a page, or a page the case opened in a new tab or window. */
  readonly where: 'page' | 'frame' | 'window';
}

/** What a screenshot captured besides the image: its size and the page state for highlights. */
export interface ShotCapture {
  /** Image size in pixels, and image pixels per CSS pixel. */
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly url: string;
  /**
   * The box of the `target` asked for, when it could be measured and at least part of it is on the
   * image; never a guess.
   */
  readonly target: Box | undefined;
  /** Where the text and images of `target` are inside it (see `Candidate.content`), when measured. */
  readonly targetContent?: Box | undefined;
  /**
   * How long after the screenshot was asked for `target` was measured, in ms, when it has a box:
   * the moment the box is true of, which can be seconds before the image is taken.
   */
  readonly targetAfterMs?: number | undefined;
  /** Why `target` has no box although it was measured, such as it being off the image. */
  readonly targetProblem?: string | undefined;
  /**
   * The visual viewport `target` and the boxes below were measured in, which they account for (see
   * `Shot.visual`); undefined when that could not be told for sure, with boxes as older runs had.
   */
  readonly visual?: VisualViewport | undefined;
  /** Elements on the page a highlight may name (see `ShotPage`), at most `CANDIDATES_MAX`. */
  readonly candidates: ReadonlyArray<Candidate>;
  /** Set when the page held more elements than `candidates` (see `Truncated`). */
  readonly truncated?: Truncated | undefined;
  /** Frames visible on the image (see `ShotPage.frames`); their elements are in `candidates`. */
  readonly frames?: ReadonlyArray<ShotFrame> | undefined;
  /** How many frames were visible, when more than `frames` holds. */
  readonly framesFound?: number | undefined;
  /** How many frames in the page itself could not be described (see `ShotPage.framesUnread`). */
  readonly framesUnread?: number | undefined;
  /** The elements that hold candidates (see `ShotPage.nodes`). */
  readonly nodes?: ReadonlyArray<PageNode> | undefined;
}

/** The frames something is in, outermost first (see `framesOf`); empty for the page itself. */
export type Frames = ReadonlyArray<ElementTarget>;

/** What a scroll step scrolls: an element into view, or the page or a frame to an end or by pixels. */
export type ScrollTo =
  | { readonly _tag: 'target'; readonly target: Target }
  | { readonly _tag: 'end'; readonly to: 'top' | 'bottom'; readonly frames: Frames }
  | { readonly _tag: 'by'; readonly by: number; readonly frames: Frames };

/** What a step looked for and did not find: a text, or an element. */
export type Sought =
  | { readonly _tag: 'text'; readonly text: string }
  | { readonly _tag: 'element'; readonly target: ElementTarget };

/**
 * Where something a step did not find is after all, outside where the step looked
 * (see `BrowserPage.findElsewhere`).
 */
export interface Elsewhere {
  /** In the page itself, outside every frame. Only looked for when the step named a frame. */
  readonly inPage: boolean;
  /**
   * Up to 2 of the visible frames it is in, each as the frames that lead to it, outermost first,
   * found the way a person would name them (see `frameSelector`).
   */
  readonly frames: ReadonlyArray<Frames>;
  /** How many of the visible frames looked in hold it. */
  readonly count: number;
}

/** Where text that should not show did (see `BrowserPage.watchText`). */
export interface TextSeen {
  /** How it showed: as visible text, as the alt text of an image, or as an ARIA label. */
  readonly as: 'text' | 'alt' | 'label';
  /** The text, alt text or label that holds it, around it and cut short. */
  readonly value: string;
  /** Where in its document, as a short selector such as `.clients`; undefined when nothing says. */
  readonly near?: string | undefined;
  /**
   * The frames it is in, outermost first, found the way a person would name them (see
   * `frameSelector`); empty for where the step looked itself.
   */
  readonly frames: Frames;
}

/** What `BrowserPage.watchText` saw. */
export type TextWatch =
  | { readonly _tag: 'absent' }
  | { readonly _tag: 'shown'; readonly seen: TextSeen }
  /** Nothing showed where it looked within the wait, so its absence would prove nothing. */
  | { readonly _tag: 'empty' }
  /** Not all of where it had to look could be read, such as a frame that did not answer. */
  | { readonly _tag: 'incomplete'; readonly reason: string };

/**
 * Where `BrowserPage.watchText` looks: in `target`, or else the document `frames` lead to (the
 * page itself when empty); the frames visible inside it too.
 */
export interface TextScope {
  readonly frames: Frames;
  readonly target?: Target | undefined;
}

/**
 * When and where an action of `BrowserPage` happened, for drawing it over the video
 * (`StepAction`). Times are relative, so the caller puts them on the video's clock.
 */
export interface ActionTrace {
  /**
   * How long after the operation was called it acted, in ms: when the browser dispatched the
   * click or the key to the page, or the load started. Missing when that was not seen, for a
   * fill or files set on a file input directly (a page can make their edits itself), and for a
   * hover (see `StepAction.atMs`).
   */
  readonly afterMs?: number | undefined;
  /**
   * Where the mouse pressed, in the viewport in CSS pixels, as the video shows it (not in the
   * page's layout, which a phone may show scaled or zoomed), when it did and that is certain.
   */
  readonly point?: Point | undefined;
  /**
   * The element acted on, in the viewport in CSS pixels, where it showed (not in the page's layout,
   * which a phone may show scaled or zoomed), when it could be measured and that is certain.
   */
  readonly target?: Box | undefined;
  /** The visual viewport's scale `target` was measured at, which it accounts for. */
  readonly scale?: number | undefined;
  /** The viewport's size in CSS pixels, which `point` and `target` are measured against. */
  readonly viewport?: { readonly width: number; readonly height: number } | undefined;
}

/** How long an operation may wait; without one, the adapter's default for it. */
export interface Wait {
  readonly timeoutMs?: number | undefined;
}

/**
 * How a goto or reload waits, and the HTTP status its own page (the document it loads, after
 * redirects; not a later load, nor one in a new tab) must answer with, when the step gives one.
 * `settle` then judges that page by it alone: that status is fine, any other fails
 * (`UnexpectedStatus`). A goto or reload that loads no document of its own while one is expected
 * (a goto to the same page with only another hash) fails with `PageActionFailed`: there is no
 * status to check.
 */
export interface Navigation extends Wait {
  readonly status?: number | undefined;
}

/**
 * A file an upload step sends, as checked before the run started: `path` as the job gives it,
 * `absolute` where it really is (links resolved), and its size in bytes.
 */
export interface UploadSource {
  readonly path: string;
  readonly absolute: string;
  readonly size: number;
}

/**
 * The tab a session's cases run in, one after another. The adapter owns the default timeouts
 * (`DEFAULT_WAIT_MS`, `DEFAULT_LOAD_MS`); a step's `timeoutMs` replaces them. Every operation gives
 * up rather than hanging.
 */
export interface BrowserPage {
  /**
   * goto, reload, click, hover, fill, upload and press fail only when the action itself could not be
   * performed. What the documents they load come to is judged by `settle`. Each says when it
   * acted and, for an element, where (see `ActionTrace`).
   */
  readonly goto: (url: string, wait?: Navigation) => Effect.Effect<ActionTrace, PageActionFailed>;
  readonly reload: (wait?: Navigation) => Effect.Effect<ActionTrace, PageActionFailed>;
  readonly click: (target: Target, wait?: Wait) => Effect.Effect<ActionTrace, PageActionFailed>;
  /**
   * Moves the mouse over `target` (waiting for it like `click` does, and scrolling it into view),
   * so the page's own hover styles and handlers run; the mouse stays there until the next action
   * moves it. Records no time or point (see `StepAction.atMs`).
   */
  readonly hover: (target: Target, wait?: Wait) => Effect.Effect<ActionTrace, PageActionFailed>;
  readonly fill: (
    target: Target,
    value: string,
    wait?: Wait,
  ) => Effect.Effect<ActionTrace, PageActionFailed>;
  /**
   * Sets `files` (absolute paths) on the file input `target` matches, hidden or not, or else
   * clicks `target` and sets them on the file chooser that opens. Fails when there is neither,
   * or when a single-file input or chooser is given more than one file.
   */
  readonly upload: (
    target: Target,
    files: ReadonlyArray<string>,
    wait?: Wait,
  ) => Effect.Effect<ActionTrace, PageActionFailed>;
  readonly press: (key: string) => Effect.Effect<ActionTrace, PageActionFailed>;
  /**
   * The absolute URL the element links to, when it is (or is inside) a link with an `href`, so
   * a click can be refused before it goes anywhere. Waits for the element like `click` does.
   */
  readonly linkUrl: (
    target: Target,
    wait?: Wait,
  ) => Effect.Effect<string | undefined, PageActionFailed>;
  /** Waits for the text to be visible, in the page or in `frames`. False means it never was. */
  readonly hasText: (
    text: string,
    wait?: Wait,
    frames?: Frames,
  ) => Effect.Effect<boolean, PageActionFailed>;
  /**
   * Waits until where `scope` says shows anything at all (any visible text or image, waiting for
   * `target` or the frame like `click` does), and every frame inside it does too, then watches it
   * for `watchMs` for `text`, as visible text, image alt text or an ARIA label. `absent` only
   * when every look in that time read all of it; `incomplete` when, by the end of the wait, not
   * all of it could be read; `empty` when nothing showed within the wait.
   */
  readonly watchText: (
    text: string,
    scope: TextScope,
    watchMs: number,
    wait?: Wait,
  ) => Effect.Effect<TextWatch, PageActionFailed>;
  /**
   * Waits until `target` reaches `state` (see `WaitState`). False means it did not in time; a
   * failure means it could not be looked for.
   */
  readonly waitFor: (
    target: Target,
    state: WaitState,
    wait?: Wait,
  ) => Effect.Effect<boolean, PageActionFailed>;
  /**
   * How `target` shows on the screen now (see `OnScreen`), for the step's record; never changes
   * what the step decided. For a `check` (a step that held: waitFor visible, expectText,
   * expectLink), the best of its visible matches, scrolling the page to one that only the page's
   * scrolling keeps off the screen, as a person would. For an `act` (a click, hover or fill), the match
   * the action takes, as it is: the action scrolls to it, through anything that scrolls. While it
   * does not show, it is measured again for a few seconds (at most `wait`'s timeout, after one
   * whole look at the first match), for what is still moving into place. Undefined when nothing matches visibly or it could not be measured. Never fails.
   */
  readonly onScreen: (
    target: Target,
    use: 'check' | 'act',
    wait?: Wait,
  ) => Effect.Effect<OnScreen | undefined>;
  /**
   * Why the elements `target` matches are in the page but none is visible, such as `display:
   * none on div.menu`, for a step that did not see it; with how many are there. Undefined when
   * none is in the page or nothing says why. Never fails.
   */
  readonly hiddenWhy: (
    target: Target,
  ) => Effect.Effect<{ readonly count: number; readonly why: string } | undefined>;
  /**
   * Scrolls an element into view (waiting for it like `click`), or the page or a frame (waiting
   * for the frame) to its top or bottom or by some pixels down.
   */
  readonly scroll: (to: ScrollTo, wait?: Wait) => Effect.Effect<ActionTrace, PageActionFailed>;
  /** Waits for the URL to contain `includes`. */
  readonly urlIncludes: (includes: string, wait?: Wait) => Effect.Effect<boolean, PageActionFailed>;
  readonly url: Effect.Effect<string>;
  /**
   * Called before step `next` runs, and before the case is judged. Waits until no main-frame
   * document of any of the case's pages is loading (each for the time it was given from when it
   * started), then judges every one that started since the last call, and from now on counts
   * new ones as step `next`'s, giving each `loadTimeoutMs` (see `loadTimeoutOf`). Resolves with
   * the problem of the earliest step, if any.
   */
  readonly settle: (next: number, loadTimeoutMs: number) => Effect.Effect<LoadProblem | undefined>;
  /**
   * The first navigation of the case to a URL that is not http or https, in any frame of any of
   * its pages (popups included); undefined while there was none. From then on nothing of the
   * case's pages may be captured.
   */
  readonly refused: Effect.Effect<Refusal | undefined>;
  /**
   * Looks for `sought`, which a step did not find in `frames` (the page itself when empty), in the
   * page itself and in the visible frames, as they are now, without waiting. Bounded in time and in
   * how many frames it reads; undefined when it is nowhere else, or when that could not be told.
   * Never fails.
   */
  readonly findElsewhere: (sought: Sought, frames: Frames) => Effect.Effect<Elsewhere | undefined>;
  /**
   * Saves a PNG at `path`, an absolute file path: the whole page, or what is in the viewport. With
   * `target`, that element is scrolled into view first when it can be, and its box is measured,
   * without waiting for it.
   */
  readonly screenshot: (
    path: string,
    options: { readonly fullPage: boolean; readonly target?: Target | undefined },
  ) => Effect.Effect<ShotCapture, PageActionFailed>;
  /**
   * Short facts about the page now (see `PageFacts`); with `text`, the visible text near
   * `target`, or the start of the page's when there is none or it is not found. Never fails.
   */
  readonly facts: (options: {
    readonly target: Target | undefined;
    readonly text: boolean;
  }) => Effect.Effect<PageFacts>;
}

/**
 * One test user in one browser, start to end: one context and one tab, recorded as one
 * continuous video. Cases share its cookies and storage. Closed when its scope closes.
 */
export interface BrowserSessionPage {
  readonly page: BrowserPage;
  /**
   * Called before each case: closes tabs and windows the last case opened and starts watching
   * page loads afresh, so nothing of the last case is judged against this one. With `continues`,
   * the case goes on from the page the last case left (`CaseSpec.continue`): a way off the web
   * that case took is not forgotten, since its page may still show it.
   */
  readonly beginCase: (options?: { readonly continues?: boolean }) => Effect.Effect<void>;
  /** Why the browser stopped working (it crashed or closed), once it has. */
  readonly crashed: Effect.Effect<string | undefined>;
  /** When the video started, in epoch ms from `Clock`. */
  readonly videoStartedAt: number;
  /**
   * Closes the session and saves its video at the path it was opened with. Resolves with why
   * there is no video, when recording was not possible. Safe to call more than once.
   */
  readonly close: Effect.Effect<{ readonly videoProblem: string | undefined }>;
}

/** An open browser. Closed when its scope closes. */
export interface BrowserSession {
  readonly info: BrowserInfo;
  /**
   * A session in a fresh context. With `video`, it is recorded: the recorder works in `dir` (an
   * absolute folder path), and the video is saved at `path` (an absolute file path inside it).
   */
  readonly newSession: (options: {
    readonly device: Device;
    readonly video: { readonly dir: string; readonly path: string } | undefined;
    /** A saved session (an account's storage state, as JSON text) the context starts from. */
    readonly session?: string | undefined;
  }) => Effect.Effect<BrowserSessionPage, PageActionFailed, Scope.Scope>;
}

/** A screenshot to draw boxes on, for copies people can paste where no overlay is possible. */
export interface AnnotateJob {
  /** Absolute paths of the screenshot and the copy to write. */
  readonly image: string;
  readonly out: string;
  /** Image size in pixels. */
  readonly width: number;
  readonly height: number;
  readonly marks: ReadonlyArray<{
    readonly box: Box;
    readonly color: 'red' | 'green';
    /** Short text drawn by the box, such as its number. */
    readonly label: string;
  }>;
  /** Boxes of the page's other elements, which labels keep off where they can. */
  readonly obstacles?: ReadonlyArray<Box>;
}

/**
 * Whether browser sessions can be recorded as video. Every run is recorded, so without it no run
 * starts: `problem` says what is missing and `command` gets it.
 */
export type VideoSupport =
  | { readonly ok: true }
  | { readonly ok: false; readonly problem: string; readonly command: string };

/**
 * A short test recording through the path a run's sessions take (`Browser.checkRecording`), for
 * `doctor`. A failure says what went wrong: every frame the browser sent was left out for its
 * size (`frames_rejected`), the tab sent none (`no_frames`), ffmpeg could not start or encode
 * (`encoder`), the video could not be saved or read back (`output`), or no browser session could
 * be opened (`browser`).
 */
export type RecordingCheck =
  | { readonly ok: true; readonly detail: string }
  | {
      readonly ok: false;
      readonly reason: 'frames_rejected' | 'no_frames' | 'encoder' | 'output' | 'browser';
      readonly problem: string;
    };

/** Finds and launches a browser. Headless unless `headed` is set (used for logins). */
export class Browser extends Context.Service<
  Browser,
  {
    readonly detect: Effect.Effect<BrowserInfo, BrowserNotFound>;
    /** Whether sessions can be recorded; looked up without downloading or launching anything. */
    readonly videoSupport: Effect.Effect<VideoSupport>;
    /**
     * Records a blank page for a moment on a desktop, then on a phone, each in a session opened
     * as a run's are, saves the videos in a temporary folder (removed after) and reads them back.
     * Launches a browser for each.
     */
    readonly checkRecording: Effect.Effect<RecordingCheck>;
    /**
     * Where the saved video at `file` (an absolute path) stands still (see `stillStretches`);
     * undefined when that could not be measured. Reads the video only.
     */
    readonly stillVideo: (file: string) => Effect.Effect<ReadonlyArray<StillStretch> | undefined>;
    readonly open: (options: {
      readonly headed: boolean;
      /**
       * The device its sessions are on (desktop when left out): the browser renders at its scale,
       * so their videos have its resolution.
       */
      readonly device?: Device | undefined;
    }) => Effect.Effect<BrowserSession, BrowserNotFound, Scope.Scope>;
    /** What `device` emulates, for people reading a run: "Desktop", "iPhone 17 (Chromium)". */
    readonly deviceLabel: (device: Device) => string;
    /**
     * Draws the boxes onto copies of screenshots, in a browser of its own that opens nothing but
     * them. Resolves with the copies it wrote; one that fails is left out.
     */
    readonly annotate: (
      jobs: ReadonlyArray<AnnotateJob>,
    ) => Effect.Effect<ReadonlyArray<string>, BrowserNotFound>;
    /**
     * A browser for a person to sign in with from the live view (see `SignInBrowser`), open at
     * `url` in a fresh context. Closed with the scope.
     */
    readonly signIn: (
      url: string,
    ) => Effect.Effect<SignInBrowser, BrowserNotFound | PageActionFailed, Scope.Scope>;
  }
>()('screw-bugs/Browser') {}

/** A frame of the live view: what the active tab shows, as a JPEG. */
export interface SignInFrame {
  /** Counts up with every frame, so a viewer can ask for the next one. */
  readonly seq: number;
  /** The JPEG, base64-encoded, as the browser sent it. */
  readonly jpeg: string;
  /** The viewport the frame shows, in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /**
   * What the JPEG shows, in CSS pixels: the browser window's contents, with the viewport in their
   * top left corner. Larger than the viewport where the window is (macOS keeps a headless one at
   * least 500 wide), so a viewer shows only that corner.
   */
  readonly contents: { readonly width: number; readonly height: number };
  /** The address of the tab it shows. */
  readonly url: string;
}

/** How the app names itself where the sign-in opened, for the live view to show the person. */
export interface SignInSite {
  /** Its page's title, on one line; undefined when it had none or the page was another site's. */
  readonly title: string | undefined;
  /** Addresses of its icons on the app's own origin, best first, for the live view to fetch. */
  readonly icons: ReadonlyArray<string>;
}

/**
 * A headless browser a person drives from a web page (the live view) to sign in to an account:
 * frames of the active tab out; their mouse, wheel, keys and text in. Popups are followed: the
 * newest open tab is the active one. Nothing typed is recorded or kept.
 */
export interface SignInBrowser {
  /** The app's title and icon, read once when the first page loaded. */
  readonly site: SignInSite;
  /**
   * The newest frame if it is newer than `after`, else the next one, waiting up to `waitMs`;
   * undefined when none came (the page sends a frame only when something changed).
   */
  readonly frame: (after: number, waitMs: number) => Effect.Effect<SignInFrame | undefined>;
  /**
   * Plays one input into the active tab; false when it could not be played (Playwright failed or
   * it took too long), so the person is told before saving.
   */
  readonly input: (input: SignInInput) => Effect.Effect<boolean>;
  /**
   * The session as Playwright's storage state (JSON text), with only the cookies the browser sends
   * to `origin` (see `sentTo`) and that origin's storage, so another site's sign-in (such as
   * GitHub's) is not kept.
   */
  readonly save: (origin: string) => Effect.Effect<string, PageActionFailed>;
}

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
    /**
     * Writes the run's own `report.html` and returns its path, then deletes a leftover
     * `report-interrupted.html`. Only the run itself, or `screw-bugs report` once the run has
     * ended, writes it.
     */
    readonly writeReport: (jobId: JobId, html: string) => Effect.Effect<string, StorageFailed>;
    /**
     * Writes `report-interrupted.html`, the report of a run whose process is gone, and returns
     * its path. It never touches `report.html`.
     */
    readonly writeInterruptedReport: (
      jobId: JobId,
      html: string,
    ) => Effect.Effect<string, StorageFailed>;
    /**
     * The run's report to show: `report.html` when it exists, otherwise
     * `report-interrupted.html` when that does, otherwise undefined.
     */
    readonly findReport: (jobId: JobId) => Effect.Effect<string | undefined>;
    readonly runDir: (jobId: JobId) => string;
    /**
     * Absolute path of an evidence file, such as `01/02-after-login.png`; the ledger records it as
     * `evidence/<fileName>`. Missing folders on the way are created by whoever writes the file.
     */
    readonly evidencePath: (jobId: JobId, fileName: string) => string;
    /** Absolute path of a file in the run folder, such as `video/session-1.webm`. */
    readonly filePath: (jobId: JobId, relative: string) => string;
    /**
     * Writes a text file in the run folder (`evidence.json`, `findings.json`, a screenshot's page
     * state), creating folders on the way; atomically, like the ledger.
     */
    readonly writeFile: (
      jobId: JobId,
      relative: string,
      text: string,
    ) => Effect.Effect<void, StorageFailed>;
    /** A text file in the run folder; undefined when it does not exist. */
    readonly readFile: (
      jobId: JobId,
      relative: string,
    ) => Effect.Effect<string | undefined, StorageFailed>;
    /** The size and first `headBytes` bytes of a file in the run folder, if it exists. */
    readonly probe: (
      jobId: JobId,
      relative: string,
      headBytes: number,
    ) => Effect.Effect<{ readonly size: number; readonly head: Uint8Array } | undefined>;
  }
>()('screw-bugs/Storage') {}

/**
 * What `live.html` (`runFiles.live`) shows: the job and its ledger as just written. Once the run
 * has ended (the ledger says so), `report` and `walkthrough` name the pages written with its
 * report, relative to the run folder, when they were.
 */
export interface LivePage {
  readonly spec: JobSpec;
  readonly ledger: CaseLedger;
  readonly report?: string | undefined;
  readonly walkthrough?: string | undefined;
}

/**
 * Turns a run into its HTML report. Pure: the `report` module provides it, and the engine writes
 * what it returns through `Storage`.
 */
export class ReportRenderer extends Context.Service<
  ReportRenderer,
  {
    readonly html: (bundle: ReportBundle) => string;
    /** The run's walkthrough (`runFiles.walkthrough`): its video and every step as a script. */
    readonly walkthrough: (bundle: ReportBundle) => string;
    /** The page a person watches the run on while it goes (`runFiles.live`). */
    readonly live: (page: LivePage) => string;
  }
>()('screw-bugs/ReportRenderer') {}

/** A saved account and where its session is. */
export interface SavedAccount {
  readonly entry: AccountEntry;
  /** Absolute path of its session (Playwright's storage state), which runs start from. */
  readonly sessionPath: string;
  /** What the session file says about itself; undefined when it is missing or unreadable. */
  readonly session: SavedSession | undefined;
  /**
   * The session file's whole text as it was read with `session`, which a run starts from: the
   * file itself may be replaced (another sign-in) or removed meanwhile.
   */
  readonly sessionText: string | undefined;
}

/**
 * The project's test accounts: `accounts.json` (labels, what each user is, where and when it was
 * signed in; never a secret) and one session file each, readable by the user alone.
 */
export class AccountBook extends Context.Service<
  AccountBook,
  {
    /** Absolute path of `accounts.json`, which agents read to pick an account. */
    readonly file: string;
    readonly list: Effect.Effect<ReadonlyArray<AccountEntry>, StorageFailed>;
    readonly find: (label: string) => Effect.Effect<SavedAccount | undefined, StorageFailed>;
    /** Saves a session (storage state as JSON text) for `entry`, replacing any for its label. */
    readonly save: (entry: AccountEntry, session: string) => Effect.Effect<void, StorageFailed>;
    /** Removes an account and its session; false when there was none. */
    readonly remove: (label: string) => Effect.Effect<boolean, StorageFailed>;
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
