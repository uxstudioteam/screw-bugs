import { scrubText } from '../core/index.js';
import type { Step } from '../schema/index.js';
import { type CaseView, formatTimecode, stepParts } from './view.js';

/*
 * What an issue's "Copy for agent" button copies: the issue as Markdown for the reader's coding
 * agent, with the exact facts it needs to reproduce it (the steps, when each screenshot was taken
 * and where it is, the runner's own error, the test and the report). Made from a scrubbed bundle
 * (`scrubBundle`: what was typed into a secret field is hidden) and scrubbed again as text
 * (`scrubText`: secret-looking URL parameters and credentials), so it holds no secret the report's
 * code can tell apart. Two placeholders stay for the page's script, which alone knows where the
 * page is: the report's address, and a file of the run, made absolute against it. They are marked
 * with two characters of Unicode's private use area (`MARK_OPEN`, `MARK_CLOSE`), which are taken
 * out of every text from the run (`clean`), so nothing a page, a job or an agent wrote can be read
 * as one: such text is copied as it is.
 */

/** The marks around a placeholder: U+E000 and U+E001, never in the run's own text (`clean`). */
export const MARK_OPEN = String.fromCharCode(0xe000);
export const MARK_CLOSE = String.fromCharCode(0xe001);

/** The report's address, filled in by the page's script. */
export const REPORT_PLACEHOLDER = `${MARK_OPEN}report${MARK_CLOSE}`;

/** Text from the run, without the placeholders' marks. */
export const clean = (text: string): string =>
  text.split(MARK_OPEN).join('').split(MARK_CLOSE).join('');

/** A run file's address (scrubbed), made absolute by the page's script. */
export const fileUrl = (path: string) => `${MARK_OPEN}url:${scrubText(clean(path))}${MARK_CLOSE}`;

/**
 * `text` with what is outside its placeholders scrubbed (`scrubText`), the placeholders kept as
 * they are: a secret-looking parameter's value never runs on into a mark and takes it away.
 */
const scrubOutside = (text: string): string => {
  const [head = '', ...rest] = text.split(MARK_OPEN);
  return [
    scrubText(head),
    ...rest.map((piece) => {
      const end = piece.indexOf(MARK_CLOSE);
      return end < 0 ? scrubText(piece) : piece.slice(0, end + 1) + scrubText(piece.slice(end + 1));
    }),
  ].join(MARK_OPEN);
};

/** A step as one plain line: values in curly quotes, code in backticks. */
export const plainStep = (step: Step): string =>
  stepParts(step)
    .map((part) =>
      part.kind === 'value'
        ? `“${part.text}”`
        : part.kind === 'code'
          ? `\`${part.text}\``
          : part.text,
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

/** A screenshot an issue shows: when it was taken, what it shows, its case, and its file. */
export interface CopyEvidence {
  readonly atMs: number | undefined;
  readonly caption: string;
  readonly caseTitle: string;
  readonly path: string | undefined;
}

/** The facts of one issue, from the run and the agent's write-up. */
export interface CopyIssue {
  readonly title: string;
  readonly why: string | undefined;
  /** How it was seen, when nothing in the run shows it (a fix's `notShown`). */
  readonly notShown?: string | undefined;
  /** The address the run tested. */
  readonly where: string;
  /** The cases the issue names, from a scrubbed bundle. */
  readonly cases: ReadonlyArray<CaseView>;
  readonly evidence: ReadonlyArray<CopyEvidence>;
  /** Where to look in the video, when no screenshot of it says when. */
  readonly video?:
    | { readonly label: string; readonly atMs: number; readonly caseTitle: string }
    | undefined;
}

const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim();

/** One issue as Markdown (see the module's comment). */
export const issueMarkdown = (issue: CopyIssue): string => {
  const lines: Array<string> = [`## ${oneLine(issue.title)}`];
  if (issue.why?.trim()) lines.push(oneLine(issue.why));
  if (issue.notShown?.trim()) lines.push(`Not shown in this run: ${oneLine(issue.notShown)}`);
  lines.push('', `Where: ${clean(issue.where)}`);
  // The steps of a test that does not show it reproduce nothing.
  const heading = issue.notShown === undefined ? 'Steps to reproduce' : 'Steps of the related test';
  for (const view of issue.cases) {
    const steps = view.steps.map((s) => clean(plainStep(s.step))).filter((s) => s !== '');
    if (steps.length === 0) continue;
    lines.push(
      issue.cases.length > 1 ? `${heading} (${oneLine(view.entry.title)}):` : `${heading}:`,
      ...steps.map((s, i) => `${i + 1}. ${s}`),
    );
  }
  if (issue.evidence.length > 0)
    lines.push(
      'Evidence:',
      ...issue.evidence.map((e) =>
        [
          '-',
          ...(e.atMs !== undefined ? [formatTimecode(e.atMs)] : []),
          `${oneLine(e.caption)} (${oneLine(e.caseTitle)})`,
          ...(e.path !== undefined ? [fileUrl(e.path)] : []),
        ].join(' '),
      ),
    );
  if (issue.video !== undefined)
    lines.push(
      `${issue.video.label}: ${formatTimecode(issue.video.atMs)} (${oneLine(issue.video.caseTitle)})`,
    );
  const errors = issue.cases.flatMap((v) =>
    v.entry.reason?.trim() ? [`${clean(v.entry.id)}: ${oneLine(v.entry.reason)}`] : [],
  );
  if (errors.length > 0) lines.push(`Raw error: ${errors.join('; ')}`);
  const tests = issue.cases.map((v) => clean(v.entry.id));
  lines.push(
    `${tests.length > 0 ? `Test: ${tests.join(', ')} · ` : ''}Report: ${REPORT_PLACEHOLDER}`,
  );
  return scrubOutside(lines.join('\n'));
};

/** Every issue at once: the report's title and address, then each issue in order. */
export const allIssuesMarkdown = (heading: string, issues: ReadonlyArray<string>): string =>
  scrubOutside(
    [`# ${oneLine(heading)}`, `Report: ${REPORT_PLACEHOLDER}`, '', issues.join('\n\n')].join('\n'),
  );
