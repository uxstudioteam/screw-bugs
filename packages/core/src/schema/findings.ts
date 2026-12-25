import { Schema } from 'effect';
import { ShortLine as Line, Target } from './job.js';

/*
 * The agent's write-up of an ended run: fixed, structured slots that the report lays out. Every
 * text is short and plain. The run's code sets each case's status; the only status the write-up
 * can give is `failed`, through a case's `failed` (see `judgedLedger`), and only where whoever
 * submits them allows it, `passed`: a case the code failed or blocked whose failure came from the
 * test itself (`AgentMayPass` in core). IDs (cases, screenshots, timecodes) are checked against
 * the run by `checkFindings` in core.
 */

/** One line of at most `length` characters, with no line breaks. */
const OneLine = (length: number, description: string) =>
  Line(length, description).check(
    Schema.makeFilter(
      (text) => (/[\r\n]/.test(text) ? 'Use one line, with no line breaks' : undefined),
      { toJsonSchema: () => ({ pattern: '^[^\\r\\n]*$' }) },
    ),
  );

/** A list of at most `max` short lines. */
const Lines = (max: number, length: number, description: string) =>
  Schema.Array(Line(length))
    .check(Schema.isMaxLength(max, { message: `Use at most ${max} items` }))
    .annotate({ description: `${description} At most ${max} items of ${length} characters.` });

export const Severity = Schema.Literals(['high', 'medium', 'low']);
export type Severity = typeof Severity.Type;

/** `red` marks a problem; `green` marks something correct or as expected. */
export const MarkColor = Schema.Literals(['red', 'green']);
export type MarkColor = typeof MarkColor.Type;

/** A share of an element's box, 0 to 1. */
const Fraction = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1),
);

/**
 * A part of the named element, as fractions of its box (x and width of its width, y and height of
 * its height), such as one line of text inside a picture. Code clips it to the element's box; the
 * agent still never gives coordinates on the screenshot.
 */
export const Region = Schema.Struct({
  x: Fraction,
  y: Fraction,
  width: Fraction,
  height: Fraction,
}).annotate({
  description:
    'Only a part of the element, as fractions of its box (0 to 1), such as {"x": 0.4, "y": 0.6, ' +
    '"width": 0.3, "height": 0.2} for text inside a picture. Leave out to mark the whole element.',
});
export type Region = typeof Region.Type;

/**
 * An element to mark on a screenshot, named like a step's target. screw-bugs finds it in the page
 * state saved with that screenshot and draws the box; the agent never gives coordinates.
 */
export const Highlight = Schema.Struct({
  shot: Schema.NonEmptyString.annotate({
    description: 'Screenshot ID of this case from run_status, such as 01-03.',
  }),
  target: Target,
  mark: MarkColor.annotate({ description: 'red = the problem; green = correct or as expected.' }),
  note: Schema.optionalKey(Line(120, 'What the mark shows.')),
  region: Schema.optionalKey(Region),
});
export type Highlight = typeof Highlight.Type;

/** A mark that shows a fix: like a highlight, but on a screenshot of any case of the run. */
export const FixEvidence = Schema.Struct({
  shot: Schema.NonEmptyString.annotate({
    description: 'Screenshot ID of any case of the run from run_status, such as 04-08.',
  }),
  target: Target,
  mark: MarkColor.annotate({ description: 'red = the problem; green = correct or as expected.' }),
  note: Schema.optionalKey(Line(60, 'What this screenshot shows, such as "Preview: …you needed".')),
  region: Schema.optionalKey(Region),
});
export type FixEvidence = typeof FixEvidence.Type;

/** The moment that shows a fix, for what no screenshot shows: an element that jumps, a flash. */
export const FixVideo = Schema.Struct({
  caseId: Schema.NonEmptyString.annotate({ description: 'Case ID from run_status.' }),
  ms: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "A timecode of that case from run_status (ms into the session's video).",
  }),
});
export type FixVideo = typeof FixVideo.Type;

/**
 * One issue of the report. Each says what shows it: `evidence`, `video`, or that the run does not
 * (`notShown`). `checkFindings` refuses one that says none of them, so a report never lists an issue
 * a reader cannot see and is not told why; here they are optional, as findings saved before that
 * have fixes without any.
 */
export const Fix = Schema.Struct({
  title: Line(120, 'What to fix, such as "Sign-in error appears far from the form".'),
  severity: Severity,
  caseIds: Schema.Array(Schema.NonEmptyString)
    .check(
      Schema.isMinLength(1, { message: 'Name at least one case' }),
      Schema.isMaxLength(10, { message: 'Use at most 10 cases' }),
    )
    .annotate({
      description:
        'IDs of the cases that show it, from run_status; with notShown, the cases it is about.',
    }),
  why: Line(240, 'Why it matters to a user.'),
  evidence: Schema.optionalKey(
    Schema.Array(FixEvidence)
      .check(Schema.isMaxLength(4, { message: 'Use at most 4 marks of evidence per fix' }))
      .annotate({
        description:
          'The marks that show it, on screenshots of any case, in the order to compare them ' +
          '(such as the preview, then the page it should match): the report shows them side by ' +
          'side under the fix, each linked to its moment in the video. At most 4. Every fix needs ' +
          'this, else video, else notShown. Look at each screenshot first, and give only ones ' +
          'that show the problem.',
      }),
  ),
  video: Schema.optionalKey(
    FixVideo.annotate({
      description:
        'The moment in the video that shows it, when no screenshot does (something that moves or ' +
        'flashes); may also go beside evidence.',
    }),
  ),
  notShown: Schema.optionalKey(
    OneLine(
      160,
      'Only when nothing in this run shows it, such as something you measured or saw outside its ' +
        'cases: how you saw it, in one line. The report then says "Not shown in this run" with ' +
        'it. Never with evidence or video.',
    ),
  ),
});
export type Fix = typeof Fix.Type;

export const KeyMoment = Schema.Struct({
  ms: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "A timecode of this case from run_status (ms into the session's video).",
  }),
  label: Line(80, 'What happens then.'),
});
export type KeyMoment = typeof KeyMoment.Type;

export const CaseFindings = Schema.Struct({
  id: Schema.NonEmptyString.annotate({ description: 'Case ID from run_status.' }),
  did: Schema.optionalKey(Lines(8, 160, 'What the case did, as a user would say it.')),
  worked: Schema.optionalKey(Lines(8, 160, 'What worked.')),
  didnt: Schema.optionalKey(Lines(8, 160, "What didn't work.")),
  failed: Schema.optionalKey(
    OneLine(
      160,
      'Set when your own evidence (the database, logs, the screenshots, the video) shows the ' +
        'case did not do what its success says, even if every check passed: what is wrong, in ' +
        'one line. The case then counts as failed by your review everywhere results are shown. ' +
        'Leave it out when the case did what it should; minor issues go in didnt.',
    ),
  ),
  passed: Schema.optionalKey(
    OneLine(
      160,
      'Only works when the project allows it (screw-bugs.json review.agentMayPass); otherwise ' +
        'the findings are rejected. Set only for a case the checks failed or blocked when the ' +
        'failure came from the test itself (a wrong target, check or expectation) and the ' +
        "evidence shows the site did what the case's success says: why, in one line. The case " +
        'then counts as passed by your review everywhere results are shown. Never with failed.',
    ),
  ),
  highlights: Schema.optionalKey(
    Schema.Array(Highlight)
      .check(Schema.isMaxLength(6, { message: 'Use at most 6 highlights per case' }))
      .annotate({ description: 'Elements to mark on this case’s screenshots. At most 6.' }),
  ),
  keyMoments: Schema.optionalKey(
    Schema.Array(KeyMoment)
      .check(Schema.isMaxLength(8, { message: 'Use at most 8 key moments per case' }))
      .annotate({ description: 'Moments in the video worth watching. At most 8.' }),
  ),
  observed: Schema.optionalKey(
    Lines(
      5,
      200,
      'Things you noticed that no step checked; the report shows them as observed, not checked.',
    ),
  ),
});
export type CaseFindings = typeof CaseFindings.Type;

/** Something the run did not test, and why: a passing run covers only what its cases did. */
export const NotTested = Schema.Struct({
  what: Line(100, 'An area, flow or claim no case covered, such as "Exporting a portfolio".'),
  why: Line(160, 'Why it was not tested, such as "It needs a paid account".'),
  caseId: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: 'The case that should have covered it but did not finish, when one did.',
    }),
  ),
});
export type NotTested = typeof NotTested.Type;

/** What `submit_findings` and `screw-bugs findings` take, and `findings.json` holds. */
export const Findings = Schema.Struct({
  version: Schema.optionalKey(Schema.Literal(1)),
  headline: Line(
    160,
    'The verdict in one sentence, such as "Sign-in works, but errors are easy to miss."',
  ),
  fixes: Schema.Array(Fix)
    .check(Schema.isMaxLength(10, { message: 'Use at most 10 fixes' }))
    .annotate({ description: 'What to fix, most important first. At most 10; may be empty.' }),
  cases: Schema.Array(CaseFindings)
    .check(Schema.isMaxLength(100, { message: 'Use at most 100 cases' }))
    .annotate({ description: 'Your write-up per case; leave out cases you have nothing on.' }),
  notTested: Schema.optionalKey(
    Schema.Array(NotTested)
      .check(Schema.isMaxLength(8, { message: 'Use at most 8 areas not tested' }))
      .annotate({
        description:
          'What the run did not test, and why, so that passing cases are not read as full ' +
          'coverage. At most 8.',
      }),
  ),
  nextTests: Schema.optionalKey(Lines(8, 200, 'What to test next.')),
});
export type Findings = typeof Findings.Type;
