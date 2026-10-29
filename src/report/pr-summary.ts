import type { CaseStatus, ReportBundle } from '../schema/index.js';
import { countsOf, statuses, statusLabel } from './view.js';

const mark: Record<CaseStatus, string> = {
  passed: '✅',
  failed: '❌',
  blocked: '⚠️',
  not_verified: '➖',
};

/**
 * Free text as inert Markdown on one line: no tables broken by `|`, no HTML, links, emphasis or
 * headings from page-derived or user-written text.
 */
const inline = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>|#~!]/g, (ch) => `\\${ch}`)
    .replaceAll('&', '&amp;');

/**
 * A short GitHub-flavored Markdown summary of a run, to paste into (or post on) a pull request:
 * a summary line, the counts, a table of the cases that did not pass, and where the full report
 * is. No images. `reportPath` defaults to the report's place relative to the project root.
 */
export const renderPrSummary = (
  bundle: ReportBundle,
  options: { readonly reportPath?: string } = {},
): string => {
  const { ledger } = bundle;
  const counts = countsOf(ledger.cases);
  const total = ledger.cases.length;
  const ended = ledger.state === 'finished' || ledger.state === 'errored';
  const allPassed = ledger.state === 'finished' && counts.passed === total;
  const headline = !ended
    ? `🕒 screw-bugs: still running, ${counts.passed} of ${total} passed so far`
    : allPassed
      ? `${mark.passed} screw-bugs: ${total === 1 ? 'the case' : `all ${total} cases`} passed`
      : `${mark.failed} screw-bugs: ${counts.passed} of ${total} ${total === 1 ? 'case' : 'cases'} passed`;
  const notPassing = ledger.cases.filter((c) => c.status !== 'passed');
  const reportPath =
    options.reportPath ?? `.screw-bugs/runs/${bundle.jobId}/${bundle.files.html ?? 'report.html'}`;

  return [
    `### ${headline}`,
    '',
    `${inline(bundle.summary.text)}${bundle.summary.derived ? ' _(summarized from case titles)_' : ''}`,
    '',
    statuses.map((s) => `${mark[s]} ${counts[s]} ${statusLabel[s].toLowerCase()}`).join(' · '),
    ...(ledger.error ? ['', `**The run stopped early:** ${inline(ledger.error)}`] : []),
    ...(notPassing.length > 0
      ? [
          '',
          '| Case | Status | Reason |',
          '| --- | --- | --- |',
          ...notPassing.map(
            (c) =>
              `| ${inline(c.title)} | ${mark[c.status]} ${statusLabel[c.status]} | ${
                c.reason ? inline(c.reason) : '—'
              } |`,
          ),
        ]
      : []),
    '',
    `Target: ${inline(bundle.spec.url)} (${bundle.spec.device ?? 'desktop'}) · Job \`${bundle.jobId}\``,
    `Full report with steps and screenshots: \`${reportPath.replaceAll('`', '')}\``,
    '',
  ].join('\n');
};
