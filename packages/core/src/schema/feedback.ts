import { Schema } from 'effect';

/*
 * Feedback from a report: the Feedback button in the menu bar of the report and the walkthrough
 * (`packages/core/src/report/feedback.ts`) sends what a person wrote, and the parts of the page they
 * pointed at, to screw-bugs Cloud:
 *
 *   POST <Cloud origin>/api/report-feedback      a `ReportFeedback` as JSON -> 2xx, or an error
 *                                                with `{ "message": "…" }` the page shows
 *
 * From every page, local or hosted, anonymous: a local report (opened from disk, or served by the
 * local report server on 127.0.0.1 or a tailnet address) has no Cloud session. A page Cloud hosts
 * (`RenderOptions.feedback.credentials`) sends its cookies too, so Cloud knows who sent it when they
 * are signed in. Cloud answers CORS for it (a preflight, as the body is JSON; any origin, `null` for
 * a page opened from disk; with credentials only its own reports host), limits it by address, and
 * decodes it with this schema. Nothing is sent until the person presses Send, and only text:
 * their message, and for each thing pointed at its selector, text, label, a short piece of its HTML
 * and where it was, on which of the two pages (a draft follows the person between them). A local
 * page names neither its address nor its job, also where a picked part's HTML or text has them;
 * a hosted page gives its address (which names its share) and, on the parts, which case, step,
 * screenshot, issue or moment of the video they are (`ReportPart`, from the hosted pages'
 * metadata).
 */

/** Where Cloud takes feedback from a report, under its origin. */
export const REPORT_FEEDBACK_PATH = '/api/report-feedback';
/** The longest message. */
export const MAX_REPORT_FEEDBACK_MESSAGE = 5_000;
/** The most things one feedback may point at. */
export const MAX_REPORT_FEEDBACK_TARGETS = 10;

const text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const size = Schema.Number.check(
  Schema.isFinite(),
  Schema.isBetween({ minimum: -1e6, maximum: 1e7 }),
);

/** Which part of the run a thing pointed at on a hosted page belongs to (`RenderOptions.metadata`). */
export const ReportPart = Schema.Struct({
  /** The case's ID. */
  case: Schema.optionalKey(text(200)),
  /** The step's number in its case, as the page numbers it. */
  step: Schema.optionalKey(text(20)),
  /** The screenshot's ID. */
  shot: Schema.optionalKey(text(200)),
  /** The issue's anchor (`issue-2`, `issue-<case ID>`). */
  issue: Schema.optionalKey(text(220)),
  /** On the video: its session, and where it was in seconds when picked. */
  session: Schema.optionalKey(text(20)),
  time: Schema.optionalKey(
    Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 0, maximum: 1e7 })),
  ),
});
export type ReportPart = typeof ReportPart.Type;

/** One thing the person pointed at on the page. */
export const ReportFeedbackTarget = Schema.Struct({
  /** The page it was picked on: a draft follows the person between the report and the walkthrough. */
  page: Schema.Literals(['report', 'walkthrough']),
  /** A CSS selector that found it alone on the page when it was picked. */
  selector: text(1_000).check(Schema.isNonEmpty()),
  /** Its tag name, lower case. */
  tag: text(40).check(Schema.isNonEmpty()),
  /** Its visible text, whitespace collapsed and cut short. */
  text: text(500),
  /** Its accessible name or another label of it (aria-label, title, alt), if any. */
  label: text(300),
  /** Its HTML, cut short. */
  html: text(2_000),
  /** Where it was on the page, in CSS pixels from the page's top left (scroll included). */
  rect: Schema.Struct({ x: size, y: size, width: size, height: size }),
  /** Hosted pages only. */
  part: Schema.optionalKey(ReportPart),
});
export type ReportFeedbackTarget = typeof ReportFeedbackTarget.Type;

/** What the Feedback button of a report sends. */
export const ReportFeedback = Schema.Struct({
  message: Schema.String.check(
    Schema.isMaxLength(MAX_REPORT_FEEDBACK_MESSAGE),
    Schema.makeFilter((value: string) => value.trim() !== '' || 'Write something first.'),
  ),
  page: Schema.Struct({
    kind: Schema.Literals(['report', 'walkthrough']),
    /** Whether a host (Cloud) served it; false for a local report. */
    hosted: Schema.Boolean,
    /** The screw-bugs version that rendered it, when the page says. */
    version: Schema.optionalKey(text(100)),
    /** Hosted pages only: the page's address, without its query or fragment. */
    url: Schema.optionalKey(text(2_000).check(Schema.isPattern(/^https:\/\/[^\s]+$/))),
  }),
  targets: Schema.Array(ReportFeedbackTarget).check(
    Schema.isMaxLength(MAX_REPORT_FEEDBACK_TARGETS),
  ),
  viewport: Schema.Struct({ width: size, height: size }),
  userAgent: text(500),
});
export type ReportFeedback = typeof ReportFeedback.Type;
