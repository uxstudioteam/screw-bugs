import { Layer } from 'effect';
import { ReportRenderer } from '../core/index.js';
import {
  type CaseEntry,
  type CaseSpec,
  type CaseStatus,
  isWebUrl,
  type ReportBundle,
  reportRevisionTag,
} from '../schema/index.js';
import {
  type CaseView,
  caseViews,
  countsOf,
  durationOf,
  formatTime,
  type StepState,
  statusLabel,
  statuses,
  stepParts,
  type TextPart,
} from './view.js';

/** Markup that is already safe. Everything else that goes into the page is escaped. */
class Markup {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

type Value = Markup | string | number | boolean | null | undefined | ReadonlyArray<Value>;

const render = (value: Value): string => {
  if (value instanceof Markup) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === undefined || value === null || value === false) return '';
  return escapeHtml(String(value));
};

/** A template whose interpolations are escaped unless they are markup themselves. */
const html = (strings: TemplateStringsArray, ...values: ReadonlyArray<Value>): Markup =>
  new Markup(strings.reduce((out, string, i) => out + render(values[i - 1]) + string));

/**
 * Evidence paths come from the ledger and should look like `evidence/<case>/<file>.png`. Anything else
 * (absolute paths, `..`, URL schemes) is not linked, so a damaged ledger cannot point the page
 * elsewhere.
 */
const safeRelative = (path: string): string | undefined =>
  /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) && !path.split('/').includes('..')
    ? path
    : undefined;

/* One distinct shape per status, so a status never depends on color alone. */
const icons: Record<CaseStatus | 'done' | 'skipped', Markup> = {
  passed: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  failed: html`<path d="M5 5l6 6M11 5l-6 6" />`,
  blocked: html`<path d="M4 8h8" />`,
  not_verified: html`<circle cx="8" cy="8" r="4.5" stroke-dasharray="2 2.2" />`,
  done: html`<path d="M4.5 8.5l2.5 2.5 5-6" />`,
  skipped: html``,
};

const icon = (kind: keyof typeof icons, extraClass = '') =>
  html`<svg class="icon ${extraClass}" viewBox="0 0 16 16" aria-hidden="true">${icons[kind]}</svg>`;

const badge = (status: CaseStatus) =>
  html`<span class="badge s-${status}">${icon(status)}<span>${statusLabel[status]}</span></span>`;

const textParts = (parts: ReadonlyArray<TextPart>) =>
  parts.map((part) =>
    part.kind === 'text'
      ? html`${part.text}`
      : part.kind === 'value'
        ? html`<q class="value">${part.text}</q>`
        : html`<code>${part.text}</code>`,
  );

const stepStateLabel: Record<StepState, string> = {
  done: 'Ran',
  decided: 'Decided the result',
  'not-run': 'Not run',
  unknown: '',
};

const stepRow = (
  view: CaseView,
  step: {
    readonly index: number;
    readonly step: CaseSpec['steps'][number];
    readonly implicit: boolean;
    readonly state: StepState;
  },
) => {
  const marker =
    step.state === 'decided'
      ? icon(view.entry.status)
      : step.state === 'done'
        ? icon('done')
        : icon('skipped');
  return html`<li
    class="step st-${step.state}${step.state === 'decided' ? ` s-${view.entry.status}` : ''}"
    ${step.state === 'decided' ? html` aria-current="step"` : ''}
  >
    <span class="step-n">${step.index}</span>
    <span class="step-mark">${marker}</span>
    <span class="step-text"
      >${textParts(stepParts(step.step))}${
        step.implicit
          ? html` <span class="note">(added: every case starts at the job URL)</span>`
          : ''
      }</span
    >
    ${stepStateLabel[step.state] ? html`<span class="step-state">${stepStateLabel[step.state]}</span>` : ''}
  </li>`;
};

const shotCaption = (view: CaseView, path: string) => {
  const name = view.entry.evidenceNames?.[path];
  if (name !== undefined) return name;
  // Older runs have no names; their file names were `<name>.png` or `<case>-<name>.png`.
  const file = path.split('/').at(-1) ?? path;
  return file
    .replace(new RegExp(`^${view.entry.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-`), '')
    .replace(/\.png$/, '');
};

const screenshot = (view: CaseView, path: string, prominent: boolean) => {
  const href = safeRelative(path);
  const caption = prominent ? 'The page when the case stopped' : shotCaption(view, path);
  if (href === undefined)
    return html`<figure class="shot missing">
      <figcaption>${caption}: ${path} (not shown)</figcaption>
    </figure>`;
  return html`<figure class="shot${prominent ? ' prominent' : ''}">
    <a href="${href}" target="_blank" rel="noopener"
      ><img src="${href}" alt="${`Screenshot: ${caption}`}" loading="lazy"
    /></a>
    <figcaption><span>${caption}</span><span class="file">${href}</span></figcaption>
  </figure>`;
};

const caseSection = (view: CaseView, position: number) => {
  const { entry } = view;
  const open = entry.status !== 'passed';
  const steps = html`<ol class="steps">
    ${view.steps.map((step) => stepRow(view, step))}
  </ol>`;
  return html`<section
    class="case s-${entry.status}"
    id="${`case-${entry.id}`}"
    aria-labelledby="${`case-${entry.id}-title`}"
  >
    <header class="case-head">
      <span class="case-n">${String(position).padStart(2, '0')}</span>
      <h3 id="${`case-${entry.id}-title`}">${entry.title}</h3>
      ${badge(entry.status)}
    </header>
    <p class="case-id">
      <code>${entry.id}</code
      >${view.spec ? '' : html` · <span class="note">no steps recorded for this case</span>`}
    </p>
    ${entry.reason ? html`<p class="reason">${entry.reason}</p>` : ''}
    ${view.failureShot ? screenshot(view, view.failureShot, true) : ''}
    ${
      view.steps.length === 0
        ? ''
        : open
          ? html`<h4 class="label">Steps</h4>
              ${steps}`
          : html`<details class="steps-toggle">
              <summary>
                ${view.steps.length} ${view.steps.length === 1 ? 'step' : 'steps'}, all ran
              </summary>
              ${steps}
            </details>`
    }
    ${
      view.otherShots.length > 0
        ? html`<h4 class="label">Screenshots</h4>
            <div class="shots">${view.otherShots.map((p) => screenshot(view, p, false))}</div>`
        : ''
    }
  </section>`;
};

const overview = (bundle: ReportBundle, views: ReadonlyArray<CaseView>) => {
  const counts = countsOf(bundle.ledger.cases);
  const total = bundle.ledger.cases.length;
  const bar = statuses
    .filter((s) => counts[s] > 0)
    .map((s) => html`<span class="seg s-${s}" style="${`flex-grow:${counts[s]}`}"></span>`);
  return html`<section class="overview" aria-labelledby="results-title">
    <h2 id="results-title" class="label">Results</h2>
    <div class="tiles">
      ${statuses.map(
        (s) =>
          html`<div class="tile s-${s}${counts[s] === 0 ? ' zero' : ''}">
            <span class="tile-count">${counts[s]}</span>
            <span class="tile-label">${icon(s)}${statusLabel[s]}</span>
          </div>`,
      )}
    </div>
    ${total > 0 ? html`<div class="bar" aria-hidden="true">${bar}</div>` : ''}
    <ol class="index">
      ${views.map(
        (view, i) =>
          html`<li class="s-${view.entry.status}">
            <a href="${`#case-${view.entry.id}`}"
              ><span class="case-n">${String(i + 1).padStart(2, '0')}</span
              ><span class="index-title">${view.entry.title}</span>${badge(view.entry.status)}</a
            >
          </li>`,
      )}
    </ol>
  </section>`;
};

const verdict = (bundle: ReportBundle): string => {
  const { cases, state } = bundle.ledger;
  const passed = cases.filter((c: CaseEntry) => c.status === 'passed').length;
  if (state !== 'finished' && state !== 'errored')
    return `In progress: ${passed} of ${cases.length} passed so far`;
  if (state === 'finished' && passed === cases.length)
    return cases.length === 1 ? 'The case passed' : `All ${cases.length} cases passed`;
  return `${passed} of ${cases.length} ${cases.length === 1 ? 'case' : 'cases'} passed`;
};

const metaItem = (term: string, value: Value) =>
  html`<div>
    <dt>${term}</dt>
    <dd>${value}</dd>
  </div>`;

/**
 * A self-contained HTML report: inline CSS, no scripts, fonts or network. Screenshots are linked
 * by paths relative to the run folder, so the page works from disk and after the folder is
 * zipped or moved. Every piece of text from the job or the page is escaped.
 */
export const renderHtmlReport = (
  bundle: ReportBundle,
  options: { readonly revision?: string | undefined } = {},
): string => {
  const { spec, ledger, summary } = bundle;
  const views = caseViews(bundle);
  const allPassed = ledger.state === 'finished' && ledger.cases.every((c) => c.status === 'passed');
  const instructions = spec.instructions?.trim();
  const duration = durationOf(bundle.startedAt, bundle.finishedAt);
  const revisionTag =
    options.revision !== undefined && /^[0-9a-f]+$/.test(options.revision)
      ? new Markup(reportRevisionTag(options.revision))
      : '';
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        ${revisionTag}
        <meta
          http-equiv="Content-Security-Policy"
          content="default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'"
        />
        <title>${`${verdict(bundle)} · screw-bugs report ${bundle.jobId}`}</title>
        <style>
          ${new Markup(styles)}
        </style>
      </head>
      <body>
        <div class="page">
          <header class="masthead">
            <span class="brand">screw-bugs <span class="brand-sub">QA report</span></span>
            <span class="job"><code>${bundle.jobId}</code></span>
          </header>

          <section class="intro">
            <p
              class="verdict ${allPassed ? 'good' : ledger.state === 'finished' || ledger.state === 'errored' ? 'bad' : ''}"
            >
              ${verdict(bundle)}
            </p>
            <h1 class="summary">${summary.text}</h1>
            ${summary.derived ? html`<p class="derived">Summarized from case titles</p>` : ''}
            ${
              instructions
                ? html`<blockquote class="asked">
                    <p class="label">Asked</p>
                    <p class="asked-text">${instructions}</p>
                  </blockquote>`
                : ''
            }
          </section>

          <dl class="meta">
            ${metaItem('Target', isWebUrl(spec.url) ? html`<a href="${spec.url}" rel="noopener noreferrer">${spec.url}</a>` : spec.url)}
            ${metaItem('Job state', html`<span class="state state-${ledger.state}">${ledger.state.replaceAll('_', ' ')}</span>`)}
            ${metaItem('Started', html`<time datetime="${bundle.startedAt}">${formatTime(bundle.startedAt)}</time>`)}
            ${metaItem(
              'Finished',
              bundle.finishedAt
                ? html`<time datetime="${bundle.finishedAt}"
                    >${formatTime(bundle.finishedAt)}</time
                  >`
                : html`<span class="note">not yet</span>`,
            )}
            ${metaItem('Duration', duration ?? html`<span class="note">n/a</span>`)}
            ${metaItem('Device', bundle.device.label)}
          </dl>

          ${
            ledger.error
              ? html`<div class="alert" role="note">
                  <strong>The run stopped early.</strong> ${ledger.error}
                </div>`
              : ''
          }
          ${overview(bundle, views)}

          <section class="cases" aria-labelledby="cases-title">
            <h2 id="cases-title" class="label">Cases</h2>
            ${views.map((view, i) => caseSection(view, i + 1))}
          </section>

          <footer class="foot">
            <p>
              Statuses come from the steps above, run in a real browser; no AI judged them. Raw
              data: <a href="${bundle.files.ledger}">${bundle.files.ledger}</a> ·
              <a href="job.json">job.json</a>
            </p>
          </footer>
        </div>
      </body>
    </html> `;
  return page.value;
};

/** The report module's renderer, for the engine to write `report.html` at the end of a run. */
export const ReportRendererHtml = Layer.succeed(ReportRenderer, { html: renderHtmlReport });

const styles = /* css */ `
:root {
  --bg: #f6f5f1; --paper: #fffefb; --ink: #1c1b18; --ink-2: #57544d; --ink-3: #8b877d;
  --rule: #e4e1d8; --rule-2: #d3cfc3; --accent: #2b4bdb;
  --passed: #1d7a45; --passed-bg: #e6f3ea;
  --failed: #c0322b; --failed-bg: #fbe9e6;
  --blocked: #9a5b00; --blocked-bg: #fbf0dc;
  --not_verified: #6b6a66; --not_verified-bg: #ecebe6;
  --serif: ui-serif, "Iowan Old Style", "Charter", "Palatino Linotype", Georgia, serif;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #141412; --paper: #1c1c19; --ink: #ecebe6; --ink-2: #b2afa6; --ink-3: #7f7c74;
    --rule: #2c2b27; --rule-2: #3a3934; --accent: #8fa6ff;
    --passed: #5fcf8a; --passed-bg: #16291d;
    --failed: #ff7a6e; --failed-bg: #331a17;
    --blocked: #f0b44c; --blocked-bg: #30250f;
    --not_verified: #a3a199; --not_verified-bg: #262622;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html { background: var(--bg); }
body { margin: 0; color: var(--ink); font: 15px/1.55 var(--sans); -webkit-font-smoothing: antialiased; }
.page { max-width: 920px; margin: 0 auto; padding: 32px 28px 64px; }
a { color: var(--accent); text-underline-offset: 2px; }
code { font: 0.86em var(--mono); }
q.value { quotes: "\\201C" "\\201D"; font-weight: 600; }
.note { color: var(--ink-3); }
.label { margin: 0 0 10px; font: 600 11px/1.4 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }

.masthead { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding-bottom: 14px; border-bottom: 1px solid var(--ink); }
.brand { font-weight: 700; letter-spacing: -0.01em; }
.brand-sub { font-weight: 400; color: var(--ink-3); margin-left: 6px; }
.job code { color: var(--ink-2); }

.intro { padding: 44px 0 28px; }
.verdict { margin: 0 0 14px; font-weight: 600; font-size: 13px; letter-spacing: 0.02em; color: var(--ink-2); }
.verdict.good { color: var(--passed); }
.verdict.bad { color: var(--failed); }
.summary { margin: 0; font: 400 clamp(26px, 4vw, 36px)/1.2 var(--serif); letter-spacing: -0.012em; text-wrap: balance; overflow-wrap: anywhere; }
.derived { margin: 10px 0 0; font-size: 12.5px; color: var(--ink-3); font-style: italic; }
.asked { margin: 28px 0 0; padding: 2px 0 2px 18px; border-left: 2px solid var(--rule-2); }
.asked .label { margin-bottom: 4px; }
.asked-text { margin: 0; color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }

.meta { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0; border-top: 1px solid var(--rule); border-left: 1px solid var(--rule); }
.meta div { padding: 12px 14px; border-right: 1px solid var(--rule); border-bottom: 1px solid var(--rule); min-width: 0; }
.meta dt { font: 600 11px/1.4 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }
.meta dd { margin: 3px 0 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.meta div:first-child { grid-column: span 3; }
.state { text-transform: capitalize; }
.state-errored { color: var(--failed); font-weight: 600; }
.state-finished { font-weight: 600; }

.alert { margin: 24px 0 0; padding: 12px 16px; border: 1px solid var(--failed); border-left-width: 4px; background: var(--failed-bg); border-radius: 4px; overflow-wrap: anywhere; }

.overview { margin-top: 44px; }
.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.tile { padding: 14px 16px 12px; background: var(--paper); border: 1px solid var(--rule); border-top: 3px solid var(--c); border-radius: 4px; }
.tile.zero { border-top-color: var(--rule-2); }
.tile.zero .tile-count { color: var(--ink-3); }
.tile-count { display: block; font: 400 34px/1 var(--serif); font-variant-numeric: tabular-nums; }
.tile-label { display: flex; align-items: center; gap: 6px; margin-top: 8px; font-size: 13px; color: var(--ink-2); }
.tile .icon { color: var(--c); }
.tile.zero .icon { color: var(--ink-3); }
.bar { display: flex; gap: 2px; height: 6px; margin: 14px 0 0; border-radius: 3px; overflow: hidden; }
.seg { background: var(--c); min-width: 6px; }
.seg.s-not_verified { background: repeating-linear-gradient(135deg, var(--c) 0 2px, transparent 2px 5px); }
.index { list-style: none; margin: 18px 0 0; padding: 0; border-top: 1px solid var(--rule); }
.index li { border-bottom: 1px solid var(--rule); }
.index a { display: flex; align-items: center; gap: 12px; padding: 9px 2px; color: inherit; text-decoration: none; }
.index a:hover .index-title { text-decoration: underline; text-underline-offset: 3px; }
.index-title { flex: 1; min-width: 0; overflow-wrap: anywhere; }

.s-passed { --c: var(--passed); --c-bg: var(--passed-bg); }
.s-failed { --c: var(--failed); --c-bg: var(--failed-bg); }
.s-blocked { --c: var(--blocked); --c-bg: var(--blocked-bg); }
.s-not_verified { --c: var(--not_verified); --c-bg: var(--not_verified-bg); }

.icon { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.badge { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px 2px 6px; border-radius: 999px; font-size: 12.5px; font-weight: 600; white-space: nowrap; color: var(--c); background: var(--c-bg); border: 1px solid color-mix(in srgb, var(--c) 35%, transparent); }
.badge .icon { width: 14px; height: 14px; }
.s-not_verified.badge { border-style: dashed; }

.case-n { font: 500 12px var(--mono); color: var(--ink-3); font-variant-numeric: tabular-nums; }

.cases { margin-top: 52px; }
.case { position: relative; margin: 0 0 18px; padding: 22px 24px 24px; background: var(--paper); border: 1px solid var(--rule); border-radius: 6px; }
.case::before { content: ""; position: absolute; left: -1px; top: -1px; bottom: -1px; width: 4px; border-radius: 6px 0 0 6px; background: var(--c); }
.case.s-not_verified::before { background: repeating-linear-gradient(180deg, var(--c) 0 6px, transparent 6px 10px); }
.case-head { display: flex; align-items: baseline; gap: 12px; }
.case-head h3 { flex: 1; min-width: 0; margin: 0; font: 600 18px/1.35 var(--sans); letter-spacing: -0.01em; overflow-wrap: anywhere; }
.case-head .badge { align-self: center; }
.case-id { margin: 4px 0 0 32px; font-size: 12.5px; color: var(--ink-3); }
.reason { margin: 16px 0 0; padding: 12px 14px; background: var(--c-bg); border-radius: 4px; overflow-wrap: anywhere; white-space: pre-wrap; }
.case .label { margin-top: 22px; }

.steps { list-style: none; margin: 0; padding: 0; border: 1px solid var(--rule); border-radius: 4px; overflow: hidden; }
.step { display: grid; grid-template-columns: 26px 18px minmax(0, 1fr) auto; align-items: baseline; gap: 10px; padding: 8px 12px; border-top: 1px solid var(--rule); }
.step:first-child { border-top: 0; }
.step-n { font: 500 12px var(--mono); color: var(--ink-3); text-align: right; font-variant-numeric: tabular-nums; }
.step-mark { align-self: start; display: flex; padding-top: 3px; color: var(--passed); }
.step-mark .icon { width: 14px; height: 14px; }
.step-text { overflow-wrap: anywhere; }
.step-text code { padding: 1px 5px; border-radius: 3px; background: var(--bg); }
.step-state { font-size: 12px; color: var(--ink-3); white-space: nowrap; }
.step.st-not-run .step-text, .step.st-not-run .step-n { color: var(--ink-3); }
.step.st-not-run .step-mark { color: var(--ink-3); }
.step.st-decided { background: var(--c-bg); box-shadow: inset 3px 0 0 var(--c); }
.step.st-decided .step-mark, .step.st-decided .step-state { color: var(--c); font-weight: 600; }
.steps-toggle { margin-top: 18px; }
.steps-toggle summary { cursor: pointer; color: var(--ink-2); font-size: 13.5px; margin-bottom: 10px; }

.shot { margin: 0; }
.shot a { display: block; border: 1px solid var(--rule-2); border-radius: 4px; overflow: hidden; background: var(--bg); }
.shot img { display: block; width: 100%; height: auto; }
.shot figcaption { display: flex; justify-content: space-between; gap: 12px; margin-top: 6px; font-size: 12.5px; color: var(--ink-2); }
.shot .file { font: 11.5px var(--mono); color: var(--ink-3); overflow-wrap: anywhere; text-align: right; }
.shot.prominent { margin-top: 16px; }
.shot.prominent a { border: 1px solid var(--c); box-shadow: 0 0 0 3px var(--c-bg); max-height: 480px; }
.shot.missing figcaption { color: var(--ink-3); }
.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 14px; }
.shots .shot a { aspect-ratio: 16 / 10; }
.shots .shot img { height: 100%; object-fit: cover; object-position: top left; }

.foot { margin-top: 48px; padding-top: 14px; border-top: 1px solid var(--rule); font-size: 12.5px; color: var(--ink-3); }

@media (max-width: 640px) {
  .page { padding: 20px 16px 48px; }
  .meta { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .meta div:first-child { grid-column: span 2; }
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .case { padding: 18px 16px 20px; }
  .case-id { margin-left: 0; }
  .step { grid-template-columns: 22px 16px minmax(0, 1fr); }
  .step-state { grid-column: 3; }
}
@media print {
  html { background: #fff; }
  .case { break-inside: avoid; }
  .steps-toggle:not([open]) > *:not(summary) { display: block; }
}
`;
