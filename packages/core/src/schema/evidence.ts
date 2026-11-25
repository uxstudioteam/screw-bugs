import { Schema } from 'effect';
import { CaseStatus } from './status.js';

/*
 * What a run records besides statuses: when each case and step happened in the session's video,
 * the screenshots it took with the boxes of the elements the steps acted on, and a few short facts
 * about the page. Every field the ledger gained for this is optional, so ledgers of older runs
 * still read.
 */

/** A rectangle on a screenshot, in image pixels (CSS pixels times the device pixel ratio). */
export const Box = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type Box = typeof Box.Type;

/**
 * The page's visual viewport when boxes were measured: what of the page's layout a phone's screen
 * (and so a screenshot of the viewport, and the video) shows. `scale` is how many CSS pixels of
 * the viewport Playwright set one CSS pixel of the layout is shown as (0.41 for a page without a
 * viewport meta tag laid out 980 wide on a 402 wide phone, 2 for one zoomed in twice), and `x` and
 * `y` are where its top left is in the layout viewport, in layout CSS pixels (moved by pinch zoom).
 * Boxes saved with it already account for it; on a desktop it is `{ scale: 1, x: 0, y: 0 }`.
 */
export const VisualViewport = Schema.Struct({
  scale: Schema.Number,
  x: Schema.Number,
  y: Schema.Number,
});
export type VisualViewport = typeof VisualViewport.Type;

/**
 * Why a screenshot was taken: `step` at a step that acts on or finds an element (click, fill,
 * expectText), `named` by a screenshot step, `failure` when the case stopped.
 */
export const ShotKind = Schema.Literals(['step', 'named', 'failure']);
export type ShotKind = typeof ShotKind.Type;

/** One screenshot of a case, as the ledger records it. */
export const Shot = Schema.Struct({
  /** Such as `01-03`: case and screenshot number. What agents name a screenshot by. */
  id: Schema.String,
  /** Relative to the run folder, such as `evidence/01/03-step2-click.png`. */
  path: Schema.String,
  /** The name it was saved under: the job's own for `named`, else such as `step2-click`. */
  name: Schema.String,
  kind: ShotKind,
  /** The step it belongs to, numbered as `CaseEntry.step`. */
  step: Schema.Int,
  /** The whole page (`true`), or what was in the viewport. */
  fullPage: Schema.Boolean,
  /** Image size in pixels. */
  width: Schema.Int,
  height: Schema.Int,
  /** Where the element the step acted on was, when it had one and it could be measured. */
  target: Schema.optionalKey(Box),
  /** Where its text and images were inside `target` (see `Candidate.content`), when measured. */
  targetContent: Schema.optionalKey(Box),
  /** Why the element the step acted on has no box here although it was measured, in words. */
  targetProblem: Schema.optionalKey(Schema.String),
  /** The page state saved with it (a {@link ShotPage}), relative to the run folder. */
  page: Schema.optionalKey(Schema.String),
  /** When it was taken, in ms from the start of the session's video. */
  atMs: Schema.optionalKey(Schema.Number),
  /**
   * When `target` was measured, in ms from the start of the session's video: what the video
   * shows the box at, before the image was taken. Missing in older ledgers.
   */
  targetAtMs: Schema.optionalKey(Schema.Number),
  /**
   * The visual viewport `target` and the saved page state were measured in, which their boxes
   * account for (see `VisualViewport`). Missing in older ledgers, whose boxes are in the page's
   * layout: right on a desktop, but possibly scaled or moved on a phone (see `boxesDrawable`); and
   * when it could not be told for sure, with the boxes as older runs measured them.
   */
  visual: Schema.optionalKey(VisualViewport),
});
export type Shot = typeof Shot.Type;

/**
 * What a step did to the page, by its action: `click` (and an `upload` through a file chooser)
 * moved the mouse and pressed it; `hover` moved the mouse over an element without pressing it;
 * `fill` typed into a field; `press` pressed a key; `scroll`, `goto` and `reload` moved or loaded
 * the page.
 */
export const ActionKind = Schema.Literals([
  'click',
  'hover',
  'fill',
  'upload',
  'press',
  'scroll',
  'goto',
  'reload',
]);
export type ActionKind = typeof ActionKind.Type;

/** A point in the viewport, in CSS pixels. */
export const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number });
export type Point = typeof Point.Type;

/**
 * The action a step performed, as it happened, for drawing it over the video: when, and for one
 * that acted on an element, where. Never what was typed: the job's own step says that.
 */
export const StepAction = Schema.Struct({
  kind: ActionKind,
  /**
   * When it happened, in ms from the start of the session's video (as `StepTiming`): for a click
   * or a key, when the browser dispatched its input event to the page (the mouse press, the key
   * going down), not when the page's handlers for it were done. Missing when that event was not
   * seen (see `point`), and always for a fill and for files set on a file input directly: a page
   * can make their edits itself, so an edit is no proof of when they acted. Always missing for a
   * hover too: when the page moves or scrolls under a pointer that stands still, the browser
   * itself sends trusted mouse events (`mouseover`, and in some versions `mousemove`), at a time
   * the page chooses, so none proves when or where a hover moved the mouse.
   */
  atMs: Schema.optionalKey(Schema.Number),
  /**
   * When the action returned, in ms on the video's clock: whatever input it gave had been given by
   * then, so it bounds what came before it (see `withShown`), but it is no time of the input
   * itself. The step's screenshot comes after. Missing in older runs.
   */
  doneMs: Schema.optionalKey(Schema.Number),
  /**
   * Where the mouse pressed, in the viewport as the video shows it (`viewport`, in its CSS pixels):
   * the point of the trusted mouse event the browser dispatched to the page's main frame for it,
   * where it was on the screen, so a page laid out wider than the viewport or zoomed in is
   * accounted for. Only for actions that pressed the mouse, and only when that event was seen
   * (not in a child frame, nor one stopped before it reached its element) and where it showed was
   * certain.
   */
  point: Schema.optionalKey(Point),
  /**
   * The element acted on, in the viewport in CSS pixels: for a scroll, measured after it. Older
   * runs may have one for a click, a fill or a key too.
   */
  target: Schema.optionalKey(Box),
  /**
   * The visual viewport's scale when `target` was measured, which it accounts for: it is where the
   * element showed in the viewport, not where it was in the page's layout. Missing in older runs,
   * whose `target` is in the layout (see `boxesDrawable`).
   */
  scale: Schema.optionalKey(Schema.Number),
  /** The viewport's size in CSS pixels then, which `point` and `target` are measured against. */
  viewport: Schema.optionalKey(Schema.Struct({ width: Schema.Number, height: Schema.Number })),
});
export type StepAction = typeof StepAction.Type;

/** Why an element a step checked or acted on did not show to a person (see `OnScreen`). */
export const OnScreenProblem = Schema.Literals(['clipped', 'covered', 'offscreen', 'transparent']);
export type OnScreenProblem = typeof OnScreenProblem.Type;

/**
 * How the element a step checked or acted on showed on the screen, measured by code as the step
 * ran: for a check (waitFor visible, expectText, expectLink) once it held, for a click before it
 * and for a fill or a hover after it. A measurement only, for whoever writes the case up: it never changes
 * a status.
 */
export const OnScreen = Schema.Struct({
  /** How much of the element's box was on the screen, after clipping, from 0 to 1. */
  shown: Schema.Number,
  /**
   * Why it did not show, when it did not: `clipped` by an element around it, `covered` by one
   * painted over it, `offscreen` (outside the viewport where scrolling the page does not bring it,
   * or outside its frame) or `transparent` (opacity below 0.1 with what holds it).
   */
  problem: Schema.optionalKey(OnScreenProblem),
  /** The element that clips, covers or fades it, in a few words, such as `div[role="menu"]`. */
  by: Schema.optionalKey(Schema.String),
  /** For `clipped`: the element that clips it scrolls there, so scrolling it would show it. */
  scrolls: Schema.optionalKey(Schema.Boolean),
});
export type OnScreen = typeof OnScreen.Type;

/** When one step ran, in ms from the start of the session's video. Numbered as `CaseEntry.step`. */
export const StepTiming = Schema.Struct({
  index: Schema.Int,
  startMs: Schema.Number,
  endMs: Schema.Number,
  /** For an upload step: the files it sent, by name and size in bytes (never their contents). */
  files: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, size: Schema.Number })),
  ),
  /** What it did to the page, when it acted. Missing in older ledgers and for checks. */
  action: Schema.optionalKey(StepAction),
  /** How its element showed on the screen, when it was measured (see `OnScreen`). */
  onScreen: Schema.optionalKey(OnScreen),
  /**
   * For a goto or a reload: when the page it loaded first showed its content on the video, which
   * can be after the step ended (an app that draws its page in the browser paints it after the
   * load event), measured from the video's frames (`shownAt`). Missing in older runs, and when the
   * video showed no blank page before it; the step's end stands for it then.
   */
  shownMs: Schema.optionalKey(Schema.Number),
});
export type StepTiming = typeof StepTiming.Type;

/**
 * An image visible in a page when the case ended: its alternative text (the `alt` of an `<img>`,
 * or the ARIA label of an element with role img, such as an `<svg>` logo), where it comes from
 * (`data:` URLs shortened) and its size on the page in CSS pixels.
 */
export const ImageFact = Schema.Struct({
  alt: Schema.optionalKey(Schema.String),
  src: Schema.optionalKey(Schema.String),
  width: Schema.Number,
  height: Schema.Number,
});
export type ImageFact = typeof ImageFact.Type;

/** A link visible in a page when the case ended: its text and its absolute address. */
export const LinkFact = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  href: Schema.String,
});
export type LinkFact = typeof LinkFact.Type;

/** A response with an HTTP error status that the case's pages got, documents or not. */
export const HttpErrorFact = Schema.Struct({ url: Schema.String, status: Schema.Int });
export type HttpErrorFact = typeof HttpErrorFact.Type;

/**
 * A few short facts about the page when the case ended, for an agent writing it up. One line
 * each and capped; never DOM or logs. Nothing is recorded from a page that went off the web.
 */
export const PageFacts = Schema.Struct({
  url: Schema.String,
  title: Schema.optionalKey(Schema.String),
  /**
   * Visible text near the element of the step that decided the case, or the start of the page's
   * visible text when it had none or it was not found. At most `FACT_TEXT_MAX` characters.
   */
  text: Schema.optionalKey(Schema.String),
  /** At most `HTTP_ERRORS_MAX`, in the order they came. */
  httpErrors: Schema.Array(HttpErrorFact),
  /** Images visible in the page, at most `FACT_IMAGES_MAX`, in page order. */
  images: Schema.optionalKey(Schema.Array(ImageFact)),
  /** Links visible in the page, at most `FACT_LINKS_MAX`, in page order. */
  links: Schema.optionalKey(Schema.Array(LinkFact)),
  /**
   * The start of the visible text of each frame visible in the page (an `<iframe>` preview), at
   * most `FACT_FRAMES_MAX`, in page order, each cut to `FACT_TEXT_MAX` characters; with its
   * images and links, as for the page.
   */
  frames: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        url: Schema.String,
        text: Schema.optionalKey(Schema.String),
        images: Schema.optionalKey(Schema.Array(ImageFact)),
        links: Schema.optionalKey(Schema.Array(LinkFact)),
      }),
    ),
  ),
});
export type PageFacts = typeof PageFacts.Type;

export const FACT_TEXT_MAX = 200;
export const HTTP_ERRORS_MAX = 5;
export const FACT_FRAMES_MAX = 3;
export const FACT_IMAGES_MAX = 12;
export const FACT_LINKS_MAX = 12;
/** Image sources and link addresses are cut to this many characters. */
export const URL_MAX = 300;

/** A stretch of a session's video, in ms on its clock. */
export const StillStretch = Schema.Struct({ fromMs: Schema.Number, toMs: Schema.Number });
export type StillStretch = typeof StillStretch.Type;

/**
 * One test user in one browser, start to end, recorded as one continuous video. A run without a
 * login is one session; jobs have at most one account today, so a run has one session.
 */
export const Session = Schema.Struct({
  /** 1-based. */
  number: Schema.Int,
  /** The account it logged in with, when it did. */
  account: Schema.optionalKey(Schema.String),
  startedAt: Schema.String,
  endedAt: Schema.optionalKey(Schema.String),
  /** How long the session ran, from the start of its video to its end, in ms. */
  durationMs: Schema.optionalKey(Schema.Number),
  /** Relative to the run folder, such as `video/session-1.webm`, once it was saved. */
  video: Schema.optionalKey(Schema.String),
  /** The length the video file itself gives, in ms. */
  videoDurationMs: Schema.optionalKey(Schema.Number),
  /** Why the video is missing or incomplete, in plain language. Never changes a status. */
  videoProblem: Schema.optionalKey(Schema.String),
  /**
   * The stretches of the video in which its picture did not change, in ms on its clock, measured
   * from the saved video once the session ended. Missing when that could not be measured (older
   * runs, no video); empty when nothing stood still.
   */
  still: Schema.optionalKey(Schema.Array(StillStretch)),
});
export type Session = typeof Session.Type;

/**
 * Attributes of an element that a CSS selector may name, such as `data-test`, `title`, `href` or
 * `aria-label`, as they are in the page: at most `ATTRS_MAX`, values cut to `ATTR_VALUE_MAX`
 * characters. Never `id`, `class` or `data-testid` (saved as such), `style`, event handlers or
 * `value`, which may hold what was typed.
 */
export const Attributes = Schema.Record(Schema.String, Schema.String);
export type Attributes = typeof Attributes.Type;

export const ATTRS_MAX = 12;
export const ATTR_VALUE_MAX = 120;

/** What a selector may name about an element besides the element it is in. */
const nodeFields = {
  tag: Schema.String,
  id: Schema.optionalKey(Schema.String),
  classes: Schema.optionalKey(Schema.Array(Schema.String)),
  testId: Schema.optionalKey(Schema.String),
  attrs: Schema.optionalKey(Attributes),
  /** Attributes in `attrs` whose values were cut to `ATTR_VALUE_MAX` characters. */
  cutAttrs: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Attributes it has whose values are not saved (such as `style` or `value`), at most
   * `ATTRS_MAX` names; a selector that names one cannot be checked.
   */
  omittedAttrs: Schema.optionalKey(Schema.Array(Schema.String)),
  /** It had more attributes than `attrs` and `omittedAttrs` name. */
  moreAttrs: Schema.optionalKey(Schema.Boolean),
  /** It had more classes than `classes` holds. */
  moreClasses: Schema.optionalKey(Schema.Boolean),
  /** Not an HTML element, such as an `<svg>`: HTML never folds the case of its attributes. */
  foreign: Schema.optionalKey(Schema.Boolean),
};

/** An element around an `<iframe>`, as `ShotFrame.ancestors` lists them. */
export const AncestorNode = Schema.Struct(nodeFields);
export type AncestorNode = typeof AncestorNode.Type;

/**
 * An element that holds a saved one, for selectors that name what an element is in, such as
 * `.clients img`: its tag, ID, classes, test ID and attributes, and the element it is in.
 */
export const PageNode = Schema.Struct({
  ...nodeFields,
  /** The element it is in, as an index into `ShotPage.nodes`; missing at the top of its document. */
  parent: Schema.optionalKey(Schema.Int),
});
export type PageNode = typeof PageNode.Type;

/** At most this many elements that hold saved ones are saved per document. */
export const NODES_MAX = 800;

/** An element on the page when a screenshot was taken, as a highlight can name it. */
export const Candidate = Schema.Struct({
  tag: Schema.String,
  role: Schema.optionalKey(Schema.String),
  /** Accessible name, as far as the page gives one. */
  name: Schema.optionalKey(Schema.String),
  /** Visible text, cut short. */
  text: Schema.optionalKey(Schema.String),
  /** For form fields: the text of their label. */
  label: Schema.optionalKey(Schema.String),
  /**
   * For images: their alternative text, the `alt` of an `<img>` or the ARIA label of an element
   * with role img, such as an `<svg>` logo. Missing in older sidecars, as are `src` and `href`.
   */
  alt: Schema.optionalKey(Schema.String),
  /** For images: where they come from, cut to `URL_MAX` characters; `data:` URLs shortened. */
  src: Schema.optionalKey(Schema.String),
  /** For links: their absolute address, cut to `URL_MAX` characters. */
  href: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  classes: Schema.optionalKey(Schema.Array(Schema.String)),
  testId: Schema.optionalKey(Schema.String),
  /** Its other attributes a CSS selector may name (see `Attributes`); missing in older sidecars. */
  attrs: Schema.optionalKey(Attributes),
  /** Attributes in `attrs` whose values were cut to `ATTR_VALUE_MAX` characters. */
  cutAttrs: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Attributes it has whose values are not saved (such as `style` or `value`), at most
   * `ATTRS_MAX` names; a selector that names one cannot be checked.
   */
  omittedAttrs: Schema.optionalKey(Schema.Array(Schema.String)),
  /** It had more attributes than `attrs` and `omittedAttrs` name. */
  moreAttrs: Schema.optionalKey(Schema.Boolean),
  /** It had more classes than `classes` holds. */
  moreClasses: Schema.optionalKey(Schema.Boolean),
  /** Not an HTML element, such as an `<svg>`: HTML never folds the case of its attributes. */
  foreign: Schema.optionalKey(Schema.Boolean),

  /**
   * The element it is in, as an index into `ShotPage.nodes`, for selectors that name it. Missing
   * at the top of its document, when there was no room to save it, and in older sidecars.
   */
  up: Schema.optionalKey(Schema.Int),
  /** It is in an element that was not saved, as there was no room (see `NODES_MAX`). */
  upCut: Schema.optionalKey(Schema.Boolean),
  /** On the screenshot, in image pixels. */
  box: Box,
  /**
   * The part of `box` its visible text and images take up, in image pixels: a wide element's text
   * may be centred, right-aligned or right-to-left. Missing when it has none, and in older sidecars.
   */
  content: Schema.optionalKey(Box),
  /** Index of the nearest candidate that contains this one in the page. */
  parent: Schema.optionalKey(Schema.Int),
  /**
   * False when the element was in the page but not visible when the screenshot was taken: almost
   * transparent (such as a section that fades in on scroll), or cut away by an ancestor's
   * overflow. Missing when it was visible, and in older sidecars.
   */
  visible: Schema.optionalKey(Schema.Boolean),
  /**
   * The frame it is in, as an index into `ShotPage.frames`; missing for the page itself. Its box
   * is on the image like any other, and may reach past the part of the frame that shows.
   */
  frame: Schema.optionalKey(Schema.Int),
});
export type Candidate = typeof Candidate.Type;

/**
 * What a page held beyond the candidates saved with its screenshot, when it held more than
 * `CANDIDATES_MAX`: enough to tell whether a highlight that matches one saved element could match
 * one that was not saved too. Keys are made by `candidateKeys`.
 */
export const Truncated = Schema.Struct({
  /** Elements a highlight could name that were found, saved or not. */
  found: Schema.Int,
  /** False when the page was too big to look at whole, so no match can be called unique. */
  complete: Schema.Boolean,
  /**
   * For each key a saved candidate has, how many elements that were not saved have it too. Keys
   * no unsaved element has are left out.
   */
  unsaved: Schema.Record(Schema.String, Schema.Int),
  /** Saved candidates with a role that hold an unsaved element of the same role. */
  nested: Schema.Array(Schema.Int),
});
export type Truncated = typeof Truncated.Type;

/**
 * A frame visible on a screenshot (an `<iframe>` showing a preview): its `<iframe>` element, as a
 * highlight's `frame` names it, and where its document shows on the image. Elements inside it
 * are candidates with this frame's index.
 */
export const ShotFrame = Schema.Struct({
  /** The `<iframe>` element, matched like a candidate. */
  tag: Schema.String,
  role: Schema.optionalKey(Schema.String),
  /** Its `title` or ARIA label. */
  name: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  classes: Schema.optionalKey(Schema.Array(Schema.String)),
  testId: Schema.optionalKey(Schema.String),
  /** Its other attributes, as a candidate's (see `Attributes`); missing in older sidecars. */
  attrs: Schema.optionalKey(Attributes),
  /** Attributes in `attrs` whose values were cut to `ATTR_VALUE_MAX` characters. */
  cutAttrs: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Attributes it has whose values are not saved (such as `style` or `value`), at most
   * `ATTRS_MAX` names; a selector that names one cannot be checked.
   */
  omittedAttrs: Schema.optionalKey(Schema.Array(Schema.String)),
  /** It had more attributes than `attrs` and `omittedAttrs` name. */
  moreAttrs: Schema.optionalKey(Schema.Boolean),
  /** It had more classes than `classes` holds. */
  moreClasses: Schema.optionalKey(Schema.Boolean),
  /** Not an HTML element, such as an `<svg>`: HTML never folds the case of its attributes. */
  foreign: Schema.optionalKey(Schema.Boolean),

  /**
   * The elements it is in, in the document it is in, innermost first (at most `FRAME_ANCESTORS_MAX`),
   * for selectors such as `.preview-pane iframe`. Missing in older sidecars.
   */
  ancestors: Schema.optionalKey(Schema.Array(AncestorNode)),
  /** It is in more elements than `ancestors` holds. */
  moreAncestors: Schema.optionalKey(Schema.Boolean),
  /** The frame it is in, as an index into `ShotPage.frames`; missing for the page itself. */
  parent: Schema.optionalKey(Schema.Int),
  /**
   * The part of its document that shows on the image, in image pixels: inside the `<iframe>`'s
   * border and padding, and inside the frame it is in and the image.
   */
  box: Box,
  url: Schema.String,
  /**
   * Set when not every element of its document was saved (see `Truncated`); `nested` counts
   * among this frame's own candidates, in the order they are saved.
   */
  truncated: Schema.optionalKey(Truncated),
  /** Why none of its elements were saved, such as a frame that did not answer in time. */
  unread: Schema.optionalKey(Schema.String),
  /**
   * How many frames in its document could not be described (see `ShotPage.framesUnread`).
   * Missing when none, and in older sidecars.
   */
  framesUnread: Schema.optionalKey(Schema.Int),
});
export type ShotFrame = typeof ShotFrame.Type;

/** At most this many frames are saved per screenshot, and this many elements of each one. */
export const FRAMES_MAX = 8;
export const FRAME_CANDIDATES_MAX = 150;
/** At most this many elements of all frames together, on top of the page's own. */
export const FRAME_CANDIDATES_TOTAL = 400;
/** At most this many elements around an `<iframe>` are saved with it. */
export const FRAME_ANCESTORS_MAX = 12;

/**
 * The page state saved next to a screenshot (`<shot>.json`): the elements a highlight may name,
 * so it can be placed after the browser is gone.
 */
export const ShotPage = Schema.Struct({
  version: Schema.Literal(1),
  url: Schema.String,
  /** Image size in pixels, and image pixels per CSS pixel. */
  width: Schema.Int,
  height: Schema.Int,
  scale: Schema.Number,
  /** The page's own elements first, then those of each frame. */
  candidates: Schema.Array(Candidate),
  /** Set when not every element was saved; sidecars from before it was recorded lack it. */
  truncated: Schema.optionalKey(Truncated),
  /** Frames visible on the image, at most `FRAMES_MAX`, outer ones before those inside them. */
  frames: Schema.optionalKey(Schema.Array(ShotFrame)),
  /** How many frames were visible, when more than `frames` holds. */
  framesFound: Schema.optionalKey(Schema.Int),
  /**
   * How many frames in the page itself could not be described, so whether they showed or what
   * they are is unknown: a frame a highlight names cannot be told apart from them. Frames inside
   * a frame are counted in that frame's `framesUnread`. Missing when none, and in older sidecars.
   */
  framesUnread: Schema.optionalKey(Schema.Int),
  /**
   * The elements that hold candidates, of the page and then of each frame, which candidates'
   * `up` point into. Missing in older sidecars.
   */
  nodes: Schema.optionalKey(Schema.Array(PageNode)),
  /**
   * The visual viewport the boxes were measured in, which they account for (see `Shot.visual`).
   * Missing in older sidecars, and when it could not be told for sure.
   */
  visual: Schema.optionalKey(VisualViewport),
});
export type ShotPage = typeof ShotPage.Type;

/**
 * The exact-match keys of a candidate, as `Truncated.unsaved` counts them: its role, its role
 * with its name, its text, its label, its alt text (each whitespace-collapsed and lower case, as highlights
 * match them), its ID and its test ID. `captureState` makes the same keys inside the page.
 */
export const candidateKey = {
  role: (role: string) => JSON.stringify(['role', matchText(role)]),
  roleName: (role: string, name: string) =>
    JSON.stringify(['role', matchText(role), matchText(name)]),
  text: (text: string) => JSON.stringify(['text', matchText(text)]),
  label: (label: string) => JSON.stringify(['label', matchText(label)]),
  alt: (alt: string) => JSON.stringify(['alt', matchText(alt)]),
  id: (id: string) => JSON.stringify(['id', id]),
  testId: (testId: string) => JSON.stringify(['testId', testId]),
} as const;

/** Text the way highlights compare it: whitespace collapsed, trimmed, lower case. */
export const matchText = (text: string | undefined) =>
  (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Every key of `candidateKey` that `c` has. */
export const candidateKeys = (c: Candidate): ReadonlyArray<string> => [
  ...(c.role !== undefined ? [candidateKey.role(c.role)] : []),
  ...(c.role !== undefined && c.name !== undefined ? [candidateKey.roleName(c.role, c.name)] : []),
  ...(c.text !== undefined ? [candidateKey.text(c.text)] : []),
  ...(c.label !== undefined ? [candidateKey.label(c.label)] : []),
  ...(c.alt !== undefined ? [candidateKey.alt(c.alt)] : []),
  ...(c.id !== undefined ? [candidateKey.id(c.id)] : []),
  ...(c.testId !== undefined ? [candidateKey.testId(c.testId)] : []),
];

/** At most this many candidates are saved per screenshot. */
export const CANDIDATES_MAX = 400;

/** A step of a case as the evidence pack gives it. */
export const EvidenceStep = Schema.Struct({
  index: Schema.Int,
  /** Such as `click button "Sign in"`. */
  text: Schema.String,
  state: Schema.Literals(['ran', 'decided', 'not-run']),
  startMs: Schema.optionalKey(Schema.Number),
  endMs: Schema.optionalKey(Schema.Number),
  /** For an upload step: the names of the files it sends. */
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * How its element showed on the screen, measured as it ran (see `OnScreen`); every check of
   * an element or text that held has one, so each can be compared with its screenshot.
   */
  onScreen: Schema.optionalKey(OnScreen),
  /** The ID of the screenshot taken for this step, when there is one (see `EvidenceCase.shots`). */
  shot: Schema.optionalKey(Schema.String),
});
export type EvidenceStep = typeof EvidenceStep.Type;

/** What an agent needs to write up one case, and the IDs its findings may refer to. */
export const EvidenceCase = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: CaseStatus,
  step: Schema.optionalKey(Schema.Int),
  reason: Schema.optionalKey(Schema.String),
  /** What the job said success looks like. */
  success: Schema.optionalKey(Schema.String),
  /** The case before it, on whose page it started (`CaseSpec.continue`). */
  continuedFrom: Schema.optionalKey(Schema.String),
  session: Schema.optionalKey(Schema.Int),
  startMs: Schema.optionalKey(Schema.Number),
  endMs: Schema.optionalKey(Schema.Number),
  steps: Schema.Array(EvidenceStep),
  /** The only timecodes key moments may use for this case, in ms, ascending. */
  timecodes: Schema.Array(Schema.Number),
  shots: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      kind: ShotKind,
      step: Schema.Int,
      path: Schema.String,
      /**
       * The page state saved with it (a `ShotPage`): every element a highlight may name, with
       * images' alt text and source and links' addresses.
       */
      page: Schema.optionalKey(Schema.String),
    }),
  ),
  facts: Schema.optionalKey(PageFacts),
});
export type EvidenceCase = typeof EvidenceCase.Type;

/** `evidence.json`: the full evidence pack of an ended run. `run_status` replies with a digest. */
export const EvidencePack = Schema.Struct({
  version: Schema.Literal(1),
  jobId: Schema.String,
  state: Schema.String,
  /** The note every report carries: cases ran in order, in one browser session. */
  sessionNote: Schema.String,
  videos: Schema.Array(
    Schema.Struct({
      session: Schema.Int,
      path: Schema.optionalKey(Schema.String),
      durationMs: Schema.optionalKey(Schema.Number),
      problem: Schema.optionalKey(Schema.String),
    }),
  ),
  cases: Schema.Array(EvidenceCase),
});
export type EvidencePack = typeof EvidencePack.Type;
