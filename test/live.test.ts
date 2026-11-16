import { describe, expect, it } from '@effect/vitest';
import type { CaseLedger, JobSpec } from '../src/schema/index.js';
import { progressText } from '../src/schema/index.js';
import { LIVE_CSP, LIVE_REFRESH_S, renderLivePage } from '../src/report/index.js';

const spec: JobSpec = {
  version: 1,
  url: 'https://a.dev/',
  title: 'Replies <script>alert(1)</script>',
  cases: [
    { id: 'home', title: 'Home', steps: [{ action: 'goto', url: '/' }] },
    { id: 'reply-maya', title: 'Reply to Maya', steps: [{ action: 'goto', url: '/' }] },
    { id: 'logout', title: 'Log out', steps: [{ action: 'goto', url: '/' }] },
  ],
};

const running: CaseLedger = {
  jobId: '20261116-100000-abcd1234' as never,
  state: 'running',
  heartbeatAt: '2026-11-16T10:00:05.000Z',
  cases: [
    { id: 'home', title: 'Home', status: 'failed', reason: 'Step 1 (goto /): 404.', evidence: [] },
    { id: 'reply-maya', title: 'Reply to Maya', status: 'not_verified', evidence: [] },
    { id: 'logout', title: 'Log out', status: 'not_verified', evidence: [] },
  ],
  progress: { case: 2, step: 4, kind: 'click' },
};

describe('progressText', () => {
  it('says the case, of how many, and the step with its action', () => {
    expect(progressText(running)).toBe('case 2 of 3 (reply-maya), step 4 (click)');
    expect(progressText({ ...running, progress: { case: 3 } })).toBe('case 3 of 3 (logout)');
  });

  it('says nothing unless the ledger is running and names one of its cases', () => {
    expect(progressText({ ...running, state: 'finished' })).toBeUndefined();
    expect(progressText({ ...running, progress: { case: 9 } })).toBeUndefined();
    const { progress: _, ...without } = running;
    expect(progressText(without)).toBeUndefined();
  });
});

describe('live.html', () => {
  it('shows where a running job is, every case, and reloads itself', () => {
    const page = renderLivePage({ spec, ledger: running });
    expect(page).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${LIVE_CSP.replaceAll("'", '&#39;')}" />`,
    );
    expect(page).toContain(`<meta http-equiv="refresh" content="${LIVE_REFRESH_S}" />`);
    expect(page).toContain('Running case 2 of 3 (reply-maya), step 4 (click).');
    expect(page).toContain('0 passed, 1 failed, 0 blocked, 2 not verified');
    expect(page).toContain('Running step 4 (click)');
    expect(page).toContain('Step 1 (goto /): 404.');
    // The case not reached yet is pending, not "not verified".
    expect(page.match(/>Pending</g)).toHaveLength(1);
    expect(page).toContain('Last updated 16 Nov 2026, 10:00:05 UTC.');
    // What the job says is text, never markup; and the page runs no script.
    expect(page).not.toContain('<script');
    expect(page).toContain('Replies &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page).not.toContain('report.html"');
  });

  it('once the run ended, stops reloading and links the report and the walkthrough', () => {
    const { progress: _, ...rest } = running;
    const ended = renderLivePage({
      spec,
      ledger: {
        ...rest,
        state: 'finished',
        cases: running.cases.map((c) => ({ ...c, status: 'passed' as const })),
      },
      report: 'report.html',
      walkthrough: 'walkthrough.html',
    });
    expect(ended).not.toContain('http-equiv="refresh"');
    expect(ended).toContain('The run finished.');
    expect(ended).toContain('<a href="report.html">Open the report</a>');
    expect(ended).toContain('<a href="walkthrough.html">watch it step by step</a>');
    expect(ended).not.toContain('Pending');
  });

  it('links nothing it cannot trust, and says how to get a report that was not written', () => {
    const stopped = { ...running, state: 'errored' as const, error: 'The run was stopped.' };
    expect(renderLivePage({ spec, ledger: stopped, report: 'javascript:alert(1)' })).not.toContain(
      '<a href',
    );
    const unwritten = renderLivePage({ spec, ledger: stopped });
    expect(unwritten).toContain('The run stopped: The run was stopped.');
    expect(unwritten).toContain(`screw-bugs report ${running.jobId}`);
  });

  it('says the browser is starting while the job is queued', () => {
    const { progress: _, ...rest } = running;
    expect(renderLivePage({ spec, ledger: { ...rest, state: 'queued' } })).toContain(
      'Starting the browser…',
    );
  });
});
