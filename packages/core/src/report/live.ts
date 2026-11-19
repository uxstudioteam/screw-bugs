import type { LivePage } from '../core/index.js';
import { type CaseEntry, progressText, runFiles, summaryOf } from '../schema/index.js';
import { favicon, html, Markup, safeRelative } from './markup.js';
import { dark, light } from './styles.js';
import { countsOf, formatTime, statusLabel } from './view.js';

/*
 * `live.html`: the page a person watches a run on while it goes. Written by the run with every
 * ledger write (see the engine), it reloads itself every `LIVE_REFRESH_S` seconds while the run is
 * going; once the run ended it stops and links the report (and the walkthrough). No script.
 */

/** How often the page reloads itself while the run is going, in seconds. */
export const LIVE_REFRESH_S = 3;

/** No script, nothing from elsewhere: only its own styles and the favicon's data URL. */
export const LIVE_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const liveStyles = /* css */ `
:root { ${light} }
@media (prefers-color-scheme: dark) { :root { ${dark} } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 16px 48px; }
h1 { font-size: 20px; margin: 0 0 4px; }
.sub, .note { color: var(--muted); font-size: 13px; margin: 0; }
.now { margin: 20px 0 8px; padding: 12px 14px; border: 1px solid var(--accent-border);
  background: var(--accent-subtle); border-radius: 8px; font-weight: 600; }
.now.ended { border-color: var(--border); background: var(--panel); }
.now a { color: var(--link); }
.counts { margin: 0 0 16px; color: var(--muted); }
ol { list-style: none; padding: 0; margin: 0 0 16px; border: 1px solid var(--border);
  border-radius: 8px; overflow: hidden; }
li { display: flex; gap: 12px; align-items: baseline; padding: 10px 14px;
  border-top: 1px solid var(--border); background: var(--panel); }
li:first-child { border-top: 0; }
li.current { background: var(--accent-subtle); }
.state { flex: none; width: 112px; font-size: 13px; font-weight: 600; }
.s-failed, .s-blocked { color: var(--fail-text); }
.s-pending, .s-not_verified { color: var(--muted); }
.title { min-width: 0; overflow-wrap: anywhere; }
.title code { font-size: 12px; color: var(--muted); }
.reason { display: block; font-size: 13px; color: var(--muted); }
`;

const isEnded = (page: LivePage) =>
  page.ledger.state === 'finished' || page.ledger.state === 'errored';

/** A case's state as the page shows it: its result, or running, or pending while the run goes. */
const stateOf = (page: LivePage, entry: CaseEntry, index: number) => {
  if (isEnded(page) || entry.status !== 'not_verified' || entry.reason !== undefined)
    return { key: entry.status, label: statusLabel[entry.status] };
  const current = page.ledger.progress?.case;
  if (current === index + 1) {
    const { step, kind } = page.ledger.progress ?? {};
    return {
      key: 'running',
      label: step === undefined ? 'Running' : `Running step ${step}${kind ? ` (${kind})` : ''}`,
    };
  }
  return { key: 'pending', label: 'Pending' };
};

const countsLine = (cases: ReadonlyArray<CaseEntry>) => {
  const counts = countsOf(cases);
  return (
    `${counts.passed} passed, ${counts.failed} failed, ${counts.blocked} blocked, ` +
    `${counts.not_verified} not verified`
  );
};

/** What the run is doing now, or how it ended and where its report is. */
const nowLine = (page: LivePage) => {
  const { ledger } = page;
  if (!isEnded(page)) {
    const where = progressText(ledger);
    return html`<p class="now" role="status">
      ${
        where === undefined
          ? ledger.state === 'queued'
            ? 'Starting the browser…'
            : 'The run is going.'
          : `Running ${where}.`
      }
    </p>`;
  }
  const report = safeRelative(page.report);
  const walkthrough = safeRelative(page.walkthrough);
  const how =
    ledger.state === 'finished' ? 'The run finished.' : `The run stopped: ${ledger.error ?? ''}`;
  const links: Array<Markup> = [
    ...(report ? [html`<a href="${report}">Open the report</a>`] : []),
    ...(walkthrough ? [html`<a href="${walkthrough}">watch it step by step</a>`] : []),
  ];
  return html`<p class="now ended" role="status">
    ${how}
    ${
      links.length === 0
        ? `Its report could not be written; \`screw-bugs report ${ledger.jobId}\` tries again.`
        : html`${links.length === 2 ? html`${links[0]} or ${links[1]}` : links[0]}.`
    }
  </p>`;
};

/** The whole `live.html`. */
export const renderLivePage = (page: LivePage): string => {
  const { ledger, spec } = page;
  const ended = isEnded(page);
  const updated = ledger.heartbeatAt ?? ledger.startedAt;
  const heading = summaryOf(spec).text;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta http-equiv="Content-Security-Policy" content="${LIVE_CSP}" />
        ${ended ? '' : html`<meta http-equiv="refresh" content="${LIVE_REFRESH_S}" />`}
        <title>${ended ? 'Run ended' : 'Running'} · screw-bugs</title>
        ${favicon}
        <style>
          ${new Markup(liveStyles)}
        </style>
      </head>
      <body>
        <main>
          <h1>${spec.title?.trim() ? spec.title : heading}</h1>
          <p class="sub">Job ${ledger.jobId} · ${spec.url}</p>
          ${nowLine(page)}
          <p class="counts">${countsLine(ledger.cases)}</p>
          <ol>
            ${ledger.cases.map((entry, index) => {
              const state = stateOf(page, entry, index);
              return html`<li class="${state.key === 'running' ? 'current' : ''}">
                <span class="${`state s-${state.key}`}">${state.label}</span>
                <span class="title"
                  >${entry.title} <code>${entry.id}</code> ${
                    entry.reason !== undefined
                      ? html`<span class="reason">${entry.reason}</span>`
                      : ''
                  }</span
                >
              </li>`;
            })}
          </ol>
          <p class="note">
            ${updated !== undefined ? `Last updated ${formatTime(updated)}. ` : ''}${
              ended
                ? `This page no longer changes; ${runFiles.html} has the results.`
                : `This page reloads itself every ${LIVE_REFRESH_S} s while the run is going. ` +
                  'If “last updated” stops moving, the run has stopped: its status then gives its report.'
            }
          </p>
        </main>
      </body>
    </html>`.value;
};
