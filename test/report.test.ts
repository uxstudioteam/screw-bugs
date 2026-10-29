import { describe, expect, it } from 'vitest';
import { renderHtmlReport, renderPrSummary } from '../src/report/index.js';
import { durationOf, formatTime } from '../src/report/view.js';
import { type CaseLedger, type JobRecord, reportBundleOf } from '../src/schema/index.js';

const job: JobRecord = {
  jobId: '20261029-104857-3f9a' as never,
  createdAt: '2026-10-29T10:48:57.000Z',
  spec: {
    version: 1,
    url: 'https://a.dev/',
    instructions: 'make sure signup still works after my refactor',
    summary: 'New users can sign up, and a taken email gets a clear error.',
    cases: [
      {
        id: 'signup',
        title: 'Signing up reaches the dashboard',
        steps: [
          { action: 'goto', url: '/signup' },
          { action: 'fill', target: { label: 'Email' }, value: 'new@example.com' },
          { action: 'click', target: { role: 'button', name: 'Sign up' } },
          { action: 'screenshot', name: 'dashboard' },
        ],
      },
      {
        id: 'taken',
        title: 'A taken email gets an error',
        steps: [
          { action: 'fill', target: { label: 'Email' }, value: 'old@example.com' },
          { action: 'press', key: 'Enter' },
          { action: 'expectText', text: 'already registered' },
        ],
      },
      { id: 'later', title: 'Never reached', steps: [{ action: 'press', key: 'Tab' }] },
    ],
  },
};

const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  startedAt: '2026-10-29T10:48:58.000Z',
  finishedAt: '2026-10-29T10:49:10.500Z',
  cases: [
    {
      id: 'signup',
      title: 'Signing up reaches the dashboard',
      status: 'passed',
      evidence: ['evidence/01/01-dashboard.png'],
      evidenceNames: { 'evidence/01/01-dashboard.png': 'Dashboard' },
    },
    {
      id: 'taken',
      title: 'A taken email gets an error',
      status: 'failed',
      reason:
        'Step 3 (expectText "already registered"): The text "already registered" did not appear.',
      step: 3,
      evidence: ['evidence/02/01-step3-failed.png'],
      evidenceNames: { 'evidence/02/01-step3-failed.png': 'step3-failed' },
    },
    { id: 'later', title: 'Never reached', status: 'not_verified', evidence: [] },
  ],
};

const bundle = reportBundleOf(job, ledger);

describe('HTML report', () => {
  const page = renderHtmlReport(bundle);

  it('shows the summary, what was asked, the target and every case with its status', () => {
    expect(page).toMatch(/^<!doctype html>/);
    expect(page).toContain('New users can sign up, and a taken email gets a clear error.');
    expect(page).not.toContain('Summarized from case titles');
    expect(page).toContain('make sure signup still works after my refactor');
    expect(page).toContain('https://a.dev/');
    expect(page).toContain('Desktop');
    expect(page).toContain('12.5 s');
    for (const entry of ledger.cases) {
      const section = page.slice(page.indexOf(`id="case-${entry.id}"`));
      expect(section).toContain(entry.title);
      expect(section.slice(0, section.indexOf('</header>'))).toContain(`badge s-${entry.status}`);
    }
    expect(page).toContain('Passed');
    expect(page).toContain('Failed');
    expect(page).toContain('Not verified');
  });

  it('writes steps as sentences and marks the one that decided the case', () => {
    expect(page).toContain('Click button <q class="value">Sign up</q>');
    expect(page).toContain(
      'Fill the field labelled <q class="value">Email</q> with <q class="value">new@example.com</q>',
    );
    const decided = page.match(
      /<li\s+class="step st-decided s-failed"[^>]*aria-current="step"[^]*?<\/li>/,
    );
    expect(decided?.[0]).toContain('Expect the text <q class="value">already registered</q>');
    // The engine's implicit opening navigation is shown as step 0.
    expect(page).toContain('every case starts at the job URL');
  });

  it('references screenshots by paths relative to the run folder', () => {
    expect(page).toContain('src="evidence/01/01-dashboard.png"');
    expect(page).toContain('src="evidence/02/01-step3-failed.png"');
    expect(page).toMatch(/class="shot prominent"[^]*?evidence\/02\/01-step3-failed\.png/);
    // Captioned with the name the job gave it, not the file name.
    expect(page).toContain('<figcaption><span>Dashboard</span>');
    expect(page).not.toMatch(/(src|href)="(\/|[a-z]+:\/\/(?!a\.dev))/);
  });

  it('still renders the evidence of runs from before evidence was numbered', () => {
    const older = (evidence: Record<string, ReadonlyArray<string>>) =>
      renderHtmlReport(
        reportBundleOf(job, {
          ...ledger,
          cases: ledger.cases.map((c) => {
            const { evidenceNames, ...old } = c;
            return { ...old, evidence: evidenceNames ? (evidence[c.id] ?? []) : c.evidence };
          }),
        }),
      );
    // Case folders named by ID.
    const folders = older({
      signup: ['evidence/signup/dashboard.png'],
      taken: ['evidence/taken/step3-failed.png'],
    });
    expect(folders).toMatch(/class="shot prominent"[^]*?evidence\/taken\/step3-failed\.png/);
    expect(folders).toContain('<figcaption><span>dashboard</span>');
    // Before that, one flat folder.
    const flat = older({
      signup: ['evidence/signup-dashboard.png'],
      taken: ['evidence/taken-step3-failed.png'],
    });
    expect(flat).toMatch(/class="shot prominent"[^]*?evidence\/taken-step3-failed\.png/);
    expect(flat).toContain('<figcaption><span>dashboard</span>');
  });

  it('marks the page with a revision only when asked', () => {
    expect(page).not.toContain('screw-bugs-revision');
    expect(renderHtmlReport(bundle, { revision: '3f9a' })).toContain(
      '<meta name="screw-bugs-revision" content="3f9a" />',
    );
    // Only hex is ever written into the tag.
    expect(renderHtmlReport(bundle, { revision: '"><script>' })).not.toContain('<script>');
  });

  it('renders exactly the same page for the same run', async () => {
    await expect(page).toMatchFileSnapshot('__snapshots__/report.html');
  });

  it('is self-contained: no scripts, external styles or fonts', () => {
    expect(page).not.toContain('<script');
    expect(page).not.toContain('<link');
    expect(page).not.toContain('@import');
    expect(page).not.toContain('url(');
    expect(page).toContain('prefers-color-scheme: dark');
  });

  it('labels a summary derived from the case titles', () => {
    const { summary: _summary, ...spec } = job.spec;
    const derived = renderHtmlReport(reportBundleOf({ ...job, spec }, ledger));
    expect(derived).toContain('Checks: signing up reaches the dashboard;');
    expect(derived).toContain('Summarized from case titles');
  });

  it('escapes every piece of text from the job and the page', () => {
    const evil = '<img src=x onerror=alert(1)>"\'&';
    const hostile = renderHtmlReport(
      reportBundleOf(
        {
          ...job,
          spec: {
            ...job.spec,
            url: 'javascript:alert(1)',
            instructions: evil,
            summary: evil,
            cases: [
              {
                id: 'x',
                title: evil,
                steps: [
                  { action: 'fill', target: { css: evil }, value: evil },
                  { action: 'expectText', text: evil },
                ],
              },
            ],
          },
        },
        {
          ...ledger,
          error: evil,
          cases: [
            {
              id: 'x',
              title: evil,
              status: 'failed',
              reason: evil,
              step: 2,
              evidence: ['evidence/x-step2-failed.png', 'javascript:alert(1)', '../../etc/passwd'],
            },
          ],
        },
      ),
    );
    expect(hostile).not.toContain('<img src=x');
    expect(hostile).not.toContain('onerror=alert(1)>');
    expect(hostile).toContain('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;');
    expect(hostile).not.toMatch(/(href|src)="javascript:/);
    expect(hostile).not.toContain('src="../../etc/passwd"');
    expect(hostile).toContain('src="evidence/x-step2-failed.png"');
  });

  it('shows the emulated device recorded in the ledger, or a generic one without it', () => {
    const iphone = { ...job, spec: { ...job.spec, device: 'mobile' as const } };
    const labelled = reportBundleOf(iphone, { ...ledger, deviceLabel: 'iPhone 17 (Chromium)' });
    expect(labelled.device).toEqual({ kind: 'mobile', label: 'iPhone 17 (Chromium)' });
    expect(renderHtmlReport(labelled)).toContain('iPhone 17 (Chromium)');
    expect(renderPrSummary(labelled)).toContain('(iPhone 17 (Chromium))');
    expect(reportBundleOf(iphone, ledger).device.label).toBe('Mobile');
    expect(bundle.device).toEqual({ kind: 'desktop', label: 'Desktop' });
  });

  it('says when a run stopped early, and when it is still going', () => {
    const errored = renderHtmlReport(
      reportBundleOf(job, { ...ledger, state: 'errored', error: 'No browser could be launched.' }),
    );
    expect(errored).toContain('The run stopped early.');
    expect(errored).toContain('No browser could be launched.');
    const { finishedAt: _f, ...rest } = ledger;
    const running = renderHtmlReport(reportBundleOf(job, { ...rest, state: 'running' }));
    expect(running).toContain('In progress');
  });
});

describe('PR summary', () => {
  it('has a summary line, the counts, the cases that did not pass and the report path', () => {
    expect(renderPrSummary(bundle)).toBe(
      [
        '### ❌ screw-bugs: 1 of 3 cases passed',
        '',
        'New users can sign up, and a taken email gets a clear error.',
        '',
        '✅ 1 passed · ❌ 1 failed · ⚠️ 0 blocked · ➖ 1 not verified',
        '',
        '| Case | Status | Reason |',
        '| --- | --- | --- |',
        '| A taken email gets an error | ❌ Failed | Step 3 (expectText "already registered"): The text "already registered" did not appear. |',
        '| Never reached | ➖ Not verified | — |',
        '',
        'Target: https://a.dev/ (Desktop) · Job `20261029-104857-3f9a`',
        'Full report with steps and screenshots: `.screw-bugs/runs/20261029-104857-3f9a/report.html`',
        '',
      ].join('\n'),
    );
  });

  it('is one line of good news when everything passed, and keeps text inert', () => {
    const passed = renderPrSummary(
      reportBundleOf(
        { ...job, spec: { ...job.spec, summary: 'Pipes | and <b>tags</b>\nstay *flat*' } },
        { ...ledger, cases: [ledger.cases[0]!] },
      ),
    );
    expect(passed).toContain('### ✅ screw-bugs: the case passed');
    expect(passed).toContain('Pipes \\| and \\<b\\>tags\\</b\\> stay \\*flat\\*');
    expect(passed).not.toContain('| Case |');
    expect(passed).not.toContain('![');
  });
});

describe('times in reports', () => {
  it('formats a ledger timestamp in UTC, the same for every reader', () => {
    expect(formatTime('2026-10-29T10:48:57.000Z')).toBe('29 Oct 2026, 10:48:57 UTC');
    expect(formatTime('2026-01-05T03:04:05.678Z')).toBe('5 Jan 2026, 03:04:05 UTC');
    expect(formatTime('2026-12-31T23:59:59+02:00')).toBe('31 Dec 2026, 21:59:59 UTC');
    expect(formatTime('not a time')).toBe('not a time');
  });

  it('gives how long a run took, once it has finished', () => {
    const start = '2026-10-29T10:48:58.000Z';
    expect(durationOf(start, '2026-10-29T10:48:58.850Z')).toBe('850 ms');
    expect(durationOf(start, '2026-10-29T10:49:02.200Z')).toBe('4.2 s');
    expect(durationOf(start, '2026-10-29T10:49:57.960Z')).toBe('60.0 s');
    expect(durationOf(start, '2026-10-29T10:52:03.000Z')).toBe('3 min 05 s');
    expect(durationOf(start, '2026-10-29T12:00:00.000Z')).toBe('71 min 02 s');
    expect(durationOf(start, undefined)).toBeUndefined();
    expect(durationOf(start, '2026-10-29T10:48:57.000Z')).toBeUndefined();
    expect(durationOf(start, 'not a time')).toBeUndefined();
    expect(durationOf('not a time', start)).toBeUndefined();
  });
});
