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
 * page is: `{{report}}` (the report's address) and `{{url:<path>}}` (a file of the run, made
 * absolute against the report's address).
 */

/** The report's address, filled in by the page's script. */
export const REPORT_PLACEHOLDER = '{{report}}';

/** A run file's address, made absolute by the page's script. */
export const fileUrl = (path: string) => `{{url:${path}}}`;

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
  /** The address the run tested. */
  readonly where: string;
  /** The cases the issue names, from a scrubbed bundle. */
  readonly cases: ReadonlyArray<CaseView>;
  readonly evidence: ReadonlyArray<CopyEvidence>;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** One issue as Markdown (see the module's comment). */
export const issueMarkdown = (issue: CopyIssue): string => {
  const lines: Array<string> = [`## ${oneLine(issue.title)}`];
  if (issue.why?.trim()) lines.push(oneLine(issue.why));
  lines.push('', `Where: ${issue.where}`);
  for (const view of issue.cases) {
    const steps = view.steps.map((s) => plainStep(s.step)).filter((s) => s !== '');
    if (steps.length === 0) continue;
    lines.push(
      issue.cases.length > 1
        ? `Steps to reproduce (${oneLine(view.entry.title)}):`
        : 'Steps to reproduce:',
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
  const errors = issue.cases.flatMap((v) =>
    v.entry.reason?.trim() ? [`${v.entry.id}: ${oneLine(v.entry.reason)}`] : [],
  );
  if (errors.length > 0) lines.push(`Raw error: ${errors.join('; ')}`);
  const tests = issue.cases.map((v) => v.entry.id);
  lines.push(
    `${tests.length > 0 ? `Test: ${tests.join(', ')} · ` : ''}Report: ${REPORT_PLACEHOLDER}`,
  );
  return scrubText(lines.join('\n'));
};

/** Every issue at once: the report's title and address, then each issue in order. */
export const allIssuesMarkdown = (heading: string, issues: ReadonlyArray<string>): string =>
  scrubText(
    [`# ${oneLine(heading)}`, `Report: ${REPORT_PLACEHOLDER}`, '', issues.join('\n\n')].join('\n'),
  );
