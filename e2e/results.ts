import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CaseEntry } from '../src/schema/index.js';
import { TOOL_PREFIX, toolResultText, type Session, type StreamEvent } from './claude.ts';
import type { Check, RunOnDisk } from './scenarios.ts';

/** A run folder copied into the results folder, so the page keeps working after cleanup. */
export interface CopiedRun extends RunOnDisk {
  /** Path of the copy, relative to the results folder (where index.html is). */
  readonly href: string;
}

export interface ScenarioResult {
  readonly name: string;
  readonly prompt: string;
  readonly projectDir: string;
  readonly session: Session;
  readonly runs: ReadonlyArray<CopiedRun>;
  readonly checks: ReadonlyArray<Check>;
}

export interface ResultsPage {
  readonly startedAt: Date;
  readonly model: string;
  readonly siteUrl: string;
  readonly tarball: string;
  readonly resultsDir: string;
  readonly scenarios: ReadonlyArray<ScenarioResult>;
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const pretty = (value: unknown) => escape(JSON.stringify(value, null, 2) ?? String(value));

const passed = (checks: ReadonlyArray<Check>) => checks.every((check) => check.ok);

const badge = (ok: boolean, label = ok ? 'pass' : 'fail') =>
  `<span class="badge ${ok ? 'ok' : 'bad'}">${label}</span>`;

const seconds = (ms: number | undefined) =>
  ms === undefined ? '?' : `${(ms / 1000).toFixed(1)} s`;

const tokens = (session: Session) => {
  const usage = session.result?.usage;
  if (!usage) return 'not reported';
  const input =
    (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0);
  return `${input.toLocaleString('en')} in (${(usage.cache_read_input_tokens ?? 0).toLocaleString('en')} cached), ${(usage.output_tokens ?? 0).toLocaleString('en')} out`;
};

const cost = (session: Session) => {
  const usd = session.result?.total_cost_usd;
  return usd === undefined ? 'not reported' : `$${usd.toFixed(4)} (API list price)`;
};

/** One stream-json event as HTML; tool replies are shown under their call. */
const renderEvent = (event: StreamEvent): string => {
  if (event.type === 'system' && event.subtype === 'init') {
    const tools = (event.tools ?? []) as ReadonlyArray<string>;
    const servers = (event.mcp_servers ?? []) as ReadonlyArray<{ name: string; status: string }>;
    return `<div class="meta">Session started: model ${escape(String(event.model))}; MCP ${escape(
      servers.map((s) => `${s.name} ${s.status}`).join(', '),
    )}; tools ${escape(tools.join(', ') || 'none')}</div>`;
  }
  const content = event.message?.content;
  if (typeof content !== 'object') return '';
  return content
    .map((block) => {
      switch (block.type) {
        case 'text':
          return block.text.trim()
            ? `<div class="msg ${event.type}"><div class="who">${event.type === 'user' ? 'User' : 'Claude'}</div><div class="text">${escape(block.text)}</div></div>`
            : '';
        case 'thinking':
          return block.thinking.trim()
            ? `<details class="thinking"><summary>Thinking</summary><pre>${escape(block.thinking)}</pre></details>`
            : '';
        case 'tool_use':
          return `<div class="call"><div class="who">→ ${escape(block.name.replace(TOOL_PREFIX, ''))}</div><pre>${pretty(block.input)}</pre></div>`;
        case 'tool_result':
          return `<div class="reply ${block.is_error ? 'error' : ''}"><div class="who">← reply${block.is_error ? ' (error)' : ''}</div><pre>${escape(toolResultText(block))}</pre></div>`;
      }
      return '';
    })
    .join('\n');
};

const renderCase = (run: CopiedRun, entry: CaseEntry) => {
  const shots = entry.evidence
    .filter((file) => /\.(png|jpe?g|webp)$/i.test(file))
    .map((file) => {
      const src = escape(`${run.href}/${file}`);
      return `<a href="${src}"><img src="${src}" alt="${escape(file)}" loading="lazy"></a>`;
    })
    .join('');
  return `<tr>
  <td>${escape(entry.title)}<div class="id">${escape(entry.id)}</div></td>
  <td><span class="status ${entry.status}">${entry.status.replace('_', ' ')}</span></td>
  <td>${escape(entry.reason ?? '')}</td>
  <td>${entry.step ?? ''}</td>
</tr>
${shots ? `<tr class="shots"><td colspan="4">${shots}</td></tr>` : ''}`;
};

/*
 * REPORT.HTML: once screw-bugs renders its own HTML report into the run folder, it is linked
 * here automatically (the file name is the only thing to adjust if it differs).
 */
const REPORT_FILE = 'report.html';

const reportLink = (resultsDir: string, run: CopiedRun) =>
  existsSync(join(resultsDir, run.href, REPORT_FILE))
    ? `<a href="${escape(`${run.href}/${REPORT_FILE}`)}">${REPORT_FILE}</a>`
    : `<span class="muted">${REPORT_FILE}: not rendered yet (the HTML report renderer is coming)</span>`;

const renderRun = (resultsDir: string, run: CopiedRun) => `<div class="run">
  <h4>Run ${escape(run.jobId)} — ${escape(run.ledger?.state ?? 'no ledger.json')}</h4>
  <p class="links">
    <a href="${escape(`${run.href}/ledger.json`)}">ledger.json</a> ·
    <a href="${escape(`${run.href}/job.json`)}">job.json</a> ·
    ${reportLink(resultsDir, run)} ·
    <span class="muted">original: ${escape(run.dir)}</span>
  </p>
  ${run.ledger?.error ? `<p class="error">Error: ${escape(run.ledger.error)}</p>` : ''}
  <table>
    <thead><tr><th>Case</th><th>Status</th><th>Reason</th><th>Failed step</th></tr></thead>
    <tbody>${(run.ledger?.cases ?? []).map((entry) => renderCase(run, entry)).join('\n')}</tbody>
  </table>
</div>`;

const renderScenario = (page: ResultsPage, scenario: ScenarioResult) => {
  const { session } = scenario;
  const resume = session.sessionId
    ? `cd ${scenario.projectDir} && claude --resume ${session.sessionId}`
    : undefined;
  return `<section id="${escape(scenario.name)}">
  <h2>${escape(scenario.name)} ${badge(passed(scenario.checks))}</h2>
  <dl>
    <dt>Prompt</dt><dd class="prompt">${escape(scenario.prompt)}</dd>
    <dt>Session</dt><dd>${escape(session.sessionId ?? 'unknown')}</dd>
    ${resume ? `<dt>Reopen</dt><dd><code class="copy">${escape(resume)}</code></dd>` : ''}
    <dt>Project</dt><dd>${escape(scenario.projectDir)}</dd>
    <dt>Duration</dt><dd>${seconds(session.result?.duration_ms)}, ${session.result?.num_turns ?? '?'} turns</dd>
    <dt>Tokens</dt><dd>${tokens(session)}</dd>
    <dt>Cost</dt><dd>${cost(session)}</dd>
  </dl>
  <h3>Assertions</h3>
  <ul class="checks">${scenario.checks
    .map(
      (check) =>
        `<li>${badge(check.ok)} ${escape(check.name)} <span class="muted">— ${escape(check.detail)}</span></li>`,
    )
    .join('')}</ul>
  <h3>Runs</h3>
  ${scenario.runs.map((run) => renderRun(page.resultsDir, run)).join('\n') || '<p class="muted">No runs were started.</p>'}
  <h3>Final answer</h3>
  <div class="answer">${escape(session.result?.result ?? '(none)')}</div>
  <details class="session">
    <summary>Full session (${session.events.length} events)</summary>
    ${session.events.map(renderEvent).join('\n')}
    ${session.stderr.trim() ? `<h4>stderr</h4><pre>${escape(session.stderr)}</pre>` : ''}
  </details>
</section>`;
};

const style = `
body { font: 15px/1.5 system-ui, sans-serif; max-width: 1100px; margin: 2rem auto; padding: 0 1rem; color: #1d1d1f; }
h1 { margin-bottom: .25rem; } h2 { border-top: 2px solid #ddd; padding-top: 1.5rem; margin-top: 2.5rem; }
.muted, .meta, .id { color: #777; font-size: 13px; }
.badge { font-size: 13px; padding: 2px 8px; border-radius: 10px; color: #fff; vertical-align: middle; }
.badge.ok { background: #1a7f37; } .badge.bad { background: #cf222e; }
dl { display: grid; grid-template-columns: 8rem 1fr; gap: .25rem 1rem; } dt { font-weight: 600; } dd { margin: 0; }
.prompt, .answer, .msg .text { white-space: pre-wrap; }
.answer { background: #f6f8fa; padding: 1rem; border-radius: 6px; }
code.copy { background: #f6f8fa; padding: 2px 6px; user-select: all; }
pre { background: #f6f8fa; padding: .75rem; border-radius: 6px; overflow-x: auto; font-size: 13px; margin: .25rem 0; }
.checks { list-style: none; padding: 0; } .checks li { margin: .25rem 0; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: .4rem .5rem; border-bottom: 1px solid #eee; vertical-align: top; }
.status { font-weight: 600; } .status.passed { color: #1a7f37; } .status.failed { color: #cf222e; } .status.blocked { color: #9a6700; } .status.not_verified { color: #777; }
.shots img { max-height: 220px; max-width: 320px; border: 1px solid #ddd; margin: 0 .5rem .5rem 0; }
.run { margin-bottom: 1.5rem; } .error { color: #cf222e; }
.session > * { margin-left: 1rem; } .session summary { margin-left: 0; cursor: pointer; font-weight: 600; }
.msg, .call, .reply { margin: .75rem 0 .75rem 1rem; } .who { font-weight: 600; font-size: 13px; }
.call .who { color: #0969da; } .reply .who { color: #555; } .reply.error .who { color: #cf222e; }
.thinking { margin-left: 1rem; color: #555; }
`;

/** The whole results page: one HTML file, with screenshots and run files next to it. */
export const renderResults = (page: ResultsPage): string => {
  const ok = page.scenarios.every((s) => passed(s.checks));
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>screw-bugs e2e ${ok ? 'passed' : 'failed'}</title><style>${style}</style></head>
<body>
<h1>screw-bugs e2e ${badge(ok, ok ? 'passed' : 'failed')}</h1>
<p class="muted">Started ${escape(page.startedAt.toISOString())} · model ${escape(page.model)} · fixture site ${escape(page.siteUrl)} (stopped) · package ${escape(page.tarball)}</p>
<ul>${page.scenarios
    .map(
      (s) =>
        `<li><a href="#${escape(s.name)}">${escape(s.name)}</a> ${badge(passed(s.checks))} <span class="muted">${seconds(s.session.result?.duration_ms)}, ${tokens(s.session)}</span></li>`,
    )
    .join('')}</ul>
${page.scenarios.map((s) => renderScenario(page, s)).join('\n')}
</body>
</html>
`;
};
