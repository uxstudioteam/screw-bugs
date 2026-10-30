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
  /** The page state saved with it (a {@link ShotPage}), relative to the run folder. */
  page: Schema.optionalKey(Schema.String),
  /** When it was taken, in ms from the start of the session's video. */
  atMs: Schema.optionalKey(Schema.Number),
});
export type Shot = typeof Shot.Type;

/** When one step ran, in ms from the start of the session's video. Numbered as `CaseEntry.step`. */
export const StepTiming = Schema.Struct({
  index: Schema.Int,
  startMs: Schema.Number,
  endMs: Schema.Number,
});
export type StepTiming = typeof StepTiming.Type;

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
});
export type PageFacts = typeof PageFacts.Type;

export const FACT_TEXT_MAX = 200;
export const HTTP_ERRORS_MAX = 5;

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
});
export type Session = typeof Session.Type;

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
  id: Schema.optionalKey(Schema.String),
  classes: Schema.optionalKey(Schema.Array(Schema.String)),
  testId: Schema.optionalKey(Schema.String),
  /** On the screenshot, in image pixels. */
  box: Box,
  /** Index of the nearest candidate that contains this one in the page. */
  parent: Schema.optionalKey(Schema.Int),
});
export type Candidate = typeof Candidate.Type;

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
  candidates: Schema.Array(Candidate),
});
export type ShotPage = typeof ShotPage.Type;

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
