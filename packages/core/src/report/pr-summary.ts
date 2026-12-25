import {
  type CaseStatus,
  type JudgedCase,
  judgedLedger,
  type ReportBundle,
} from '../schema/index.js';
import {
  checksNote,
  countsOf,
  fixesOf,
  formatTimecode,
  notTestedCount,
  severityLabel,
  statuses,
  statusLabel,
  videoOf,
} from './view.js';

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

/** A path as inline code; backticks cannot occur in run paths, but are dropped to be sure. */
const code = (path: string) => `\`${path.replaceAll('`', '')}\``;

/**
 * A short GitHub-flavored Markdown summary of a run, to paste into (or post on) a pull request:
 * the headline (the agent's, when it wrote one up, else the code's verdict), the counts, what to
 * fix, the cases that did not pass with where their failure is in the video, the video and the
 * screenshots with the agent's highlights drawn in, and where the full report is. Paths are
 * relative to the project root; `reportPath` defaults to the report's.
 */
export const renderPrSummary = (
  bundle: ReportBundle,
  options: { readonly reportPath?: string } = {},
): string => {
  const { findings } = bundle;
  // Statuses as results show them: a case the agent's findings mark failed counts as failed, one
  // they mark passed as passed.
  const ledger = judgedLedger(bundle.ledger, findings);
  const failedByAgent = ledger.cases.filter((c) => c.agentFailed !== undefined).length;
  const passedByAgent = ledger.cases.filter((c) => c.agentPassed !== undefined).length;
  const byAgent = failedByAgent + passedByAgent;
  const agentNote = [
    ...(failedByAgent > 0 ? [`${failedByAgent} marked failed by the agent's review`] : []),
    ...(passedByAgent > 0 ? [`${passedByAgent} passed by the agent's review`] : []),
  ].join(', ');
  const counts = countsOf(ledger.cases);
  const total = ledger.cases.length;
  const ended = ledger.state === 'finished' || ledger.state === 'errored';
  const allPassed = ledger.state === 'finished' && counts.passed === total;
  const mood = !ended ? '🕒' : allPassed ? mark.passed : mark.failed;
  const gaps = notTestedCount(bundle);
  const verdict = !ended
    ? `still running, ${counts.passed} of ${total} passed so far`
    : allPassed && gaps === undefined
      ? `${total === 1 ? 'the case' : `all ${total} cases`} passed`
      : `${counts.passed} of ${total} ${total === 1 ? 'case' : 'cases'} passed${gaps ? ` · ${gaps}` : ''}`;
  const notTested = findings?.notTested ?? [];
  const headline = findings ? inline(findings.headline) : verdict;
  // Cases that did not pass, and those the agent's review passed, so the overrule stays visible.
  const notPassing = ledger.cases.filter(
    (c) => c.status !== 'passed' || c.agentPassed !== undefined,
  );
  const runDir = `.screw-bugs/runs/${bundle.jobId}`;
  const reportPath = options.reportPath ?? `${runDir}/${bundle.files.html ?? 'report.html'}`;
  const sessions = ledger.sessions ?? [];
  const fixes = fixesOf(bundle);
  const annotated = Object.entries(bundle.annotated ?? {});
  const caseOfShot = new Map(
    ledger.cases.flatMap((c) => (c.shots ?? []).map((shot) => [shot.id, c.id])),
  );
  /** Where a case was decided in its session's video. */
  const at = (c: JudgedCase) => {
    const video = videoOf(bundle, c);
    if (video?.path === undefined) return '—';
    const decided = c.steps?.find((s) => s.index === c.step)?.startMs ?? c.startMs;
    return decided === undefined ? '—' : formatTimecode(decided);
  };

  return [
    `### ${mood} screw-bugs: ${headline}`,
    '',
    ...(findings
      ? [
          `**${byAgent > 0 ? 'Code and agent decided' : 'Code decided'}:** ${verdict}${
            byAgent > 0 ? ` (${agentNote})` : ''
          }. _The ${notTested.length > 0 ? 'headline, fixes and what was not tested' : 'headline and fixes'} are the agent's write-up._`,
          '',
        ]
      : []),
    `${inline(bundle.summary.text)}${bundle.summary.derived ? ' _(summarized from case titles)_' : ''}`,
    '',
    statuses.map((s) => `${mark[s]} ${counts[s]} ${statusLabel[s].toLowerCase()}`).join(' · '),
    ...(ledger.error ? ['', `**The run stopped early:** ${inline(ledger.error)}`] : []),
    ...(notTested.length > 0
      ? [
          '',
          "#### Not tested _(agent's write-up)_",
          '',
          ...notTested.map((item) => `- **${inline(item.what)}:** ${inline(item.why)}`),
        ]
      : []),
    ...(fixes.length > 0
      ? [
          '',
          '#### What to fix',
          '',
          ...fixes.map(
            (fix, i) =>
              `${i + 1}. **${severityLabel[fix.severity]}: ${inline(fix.title)}** ${inline(fix.why)} ` +
              `(${fix.caseIds.map((id) => code(id)).join(', ')})` +
              (fix.notShown === undefined
                ? ''
                : ` _Not shown in this run:_ ${inline(fix.notShown)}`),
          ),
        ]
      : []),
    ...(notPassing.length > 0
      ? [
          '',
          '| Case | Status | Reason | Video at |',
          '| --- | --- | --- | --- |',
          ...notPassing.map(
            (c) =>
              `| ${inline(c.title)} | ${mark[c.status]} ${statusLabel[c.status]} | ${
                c.agentFailed !== undefined
                  ? `Agent's verdict: ${inline(c.agentFailed)} (${checksNote(c.checkStatus)})` +
                    (c.reason ? `; ${inline(c.reason)}` : '')
                  : c.agentPassed !== undefined
                    ? `Passed by the agent's review: ${inline(c.agentPassed)} (${checksNote(c.checkStatus)})` +
                      (c.reason ? `; ${inline(c.reason)}` : '')
                    : c.reason
                      ? inline(c.reason)
                      : '—'
              } | ${at(c)} |`,
          ),
        ]
      : []),
    '',
    ...sessions.map((session) =>
      session.video !== undefined && session.videoProblem === undefined
        ? `Video: ${code(`${runDir}/${session.video}`)}`
        : `Video missing or incomplete${session.video ? ` (${code(`${runDir}/${session.video}`)})` : ''}: ${inline(
            session.videoProblem ?? 'the video file was not saved.',
          )}`,
    ),
    ...(sessions.length > 0 ? [''] : []),
    ...(annotated.length > 0
      ? [
          'Screenshots with highlights drawn in:',
          ...annotated.map(
            ([id, path]) =>
              `- ${code(`${runDir}/${path}`)} (case ${code(caseOfShot.get(id) ?? '?')})`,
          ),
          '',
        ]
      : []),
    `Target: ${inline(bundle.spec.url)} (${inline(bundle.device.label)}) · Job \`${bundle.jobId}\``,
    `Full report with video, steps and screenshots: ${code(reportPath)}`,
    '',
  ].join('\n');
};
