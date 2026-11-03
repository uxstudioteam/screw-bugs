import { describe, expect, it } from '@effect/vitest';
import { Struct } from 'effect';
import { renderHtmlReport, renderWalkthrough, WALKTHROUGH_SCRIPT } from '../src/report/index.js';
import { WALKTHROUGH_CSP } from '../src/report/walkthrough.js';
import { sha256, base64 } from '../src/report/sha256.js';
import {
  type CaseLedger,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
  runFiles,
} from '../src/schema/index.js';

const job: JobRecord = {
  jobId: '20261103-101500-ab12' as never,
  createdAt: '2026-11-03T10:15:00.000Z',
  spec: {
    version: 1,
    url: 'https://a.dev/',
    cases: [
      {
        id: 'note',
        title: 'Adding a note',
        steps: [
          { action: 'goto', url: '/notes' },
          { action: 'fill', target: { label: 'Note' }, value: 'this is a new line' },
          { action: 'click', target: { role: 'button', name: 'Save' } },
        ],
      },
      {
        id: 'saved',
        title: 'The note shows in the list',
        steps: [
          { action: 'goto', url: '/notes' },
          { action: 'expectText', text: 'this is a new line' },
        ],
      },
    ],
  },
};

const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  startedAt: '2026-11-03T10:15:01.000Z',
  finishedAt: '2026-11-03T10:15:20.000Z',
  sessions: [
    {
      number: 1,
      startedAt: '2026-11-03T10:15:01.000Z',
      video: 'video/session-1.webm',
      durationMs: 9000,
      videoDurationMs: 9000,
    },
    {
      number: 2,
      startedAt: '2026-11-03T10:15:11.000Z',
      video: 'video/session-2.webm',
      durationMs: 8000,
      videoDurationMs: 8000,
    },
  ],
  cases: [
    {
      id: 'note',
      title: 'Adding a note',
      status: 'passed',
      session: 1,
      startMs: 100,
      endMs: 8000,
      steps: [
        { index: 1, startMs: 100, endMs: 1500 },
        { index: 2, startMs: 1500, endMs: 3000 },
        { index: 3, startMs: 92_000, endMs: 93_000 },
      ],
      evidence: ['evidence/01/01-step2-fill.png', 'evidence/01/02-step3-click.png'],
      shots: [
        {
          id: '01-01',
          path: 'evidence/01/01-step2-fill.png',
          name: 'step2-fill',
          kind: 'step',
          step: 2,
          fullPage: false,
          width: 1280,
          height: 800,
          target: { x: 128, y: 80, width: 640, height: 40 },
          // Measured at 2.9 s; reading frames and taking the image went on until 7 s.
          targetAtMs: 2900,
          atMs: 7000,
        },
        {
          // A full-page screenshot is not what the video shows: no box from it.
          id: '01-02',
          path: 'evidence/01/02-step3-click.png',
          name: 'step3-click',
          kind: 'step',
          step: 3,
          fullPage: true,
          width: 1280,
          height: 3000,
          target: { x: 10, y: 2000, width: 100, height: 40 },
          atMs: 92_100,
        },
      ],
    },
    {
      id: 'saved',
      title: 'The note shows in the list',
      status: 'failed',
      reason: 'Step 2 (expectText "this is a new line"): The text did not appear within 5 s.',
      step: 2,
      session: 2,
      startMs: 50,
      endMs: 7000,
      steps: [
        { index: 1, startMs: 50, endMs: 900 },
        { index: 2, startMs: 900, endMs: 6000 },
      ],
      evidence: [],
    },
  ],
};

const bundle: ReportBundle = reportBundleOf(job, ledger);
const page = renderWalkthrough(bundle);

/** The `<li>` of a step, by its anchor. */
const row = (html: string, id: string) => {
  const start = html.indexOf(`id="wt-${id}"`);
  return html.slice(html.lastIndexOf('<li', start), html.indexOf('</li>', start));
};

describe('walkthrough', () => {
  it('is self-contained: its one script is allowed by hash and nothing loads from the network', () => {
    expect(page).toMatch(/^<!doctype html>/);
    const hash = `'sha256-${base64(sha256(new TextEncoder().encode(WALKTHROUGH_SCRIPT)))}'`;
    expect(WALKTHROUGH_CSP).toContain(`script-src ${hash}`);
    expect(page).toContain(`<script>${WALKTHROUGH_SCRIPT}</script>`);
    expect(page).not.toMatch(/(src|href)="https?:/);
    expect(page.match(/<script/g)).toHaveLength(1);
  });

  it('plays the first session and lists every session video for the player to move on to', () => {
    expect(page).toContain('id="wt-video"');
    expect(page).toMatch(/data-session="1"\s+src="video\/session-1.webm"/);
    expect(page).toContain('data-session="2" data-session-src="video/session-2.webm"');
  });

  it('gives every step that ran a timecode link into its own session, with its time', () => {
    const fill = row(page, 'note-2');
    expect(fill).toContain('data-s="1"');
    expect(fill).toContain('data-t="1.5"');
    expect(fill).toContain('href="video/session-1.webm#t=1.5"');
    expect(fill).toContain('>0:01.5</a');
    expect(fill).toContain(
      'Fill the field labelled <q class="value">Note</q> with <q class="value">this is a new line</q>',
    );
    // 92 s in reads as minutes.
    expect(row(page, 'note-3')).toContain('>1:32.0</a');
    const second = row(page, 'saved-1');
    expect(second).toContain('data-s="2"');
    expect(second).toContain('href="video/session-2.webm#t=0.05"');
  });

  it('marks no step as playing until the player says which one is', () => {
    expect(page.replace(WALKTHROUGH_SCRIPT, '')).not.toContain('aria-current');
    expect(WALKTHROUGH_SCRIPT).toContain("setAttribute('aria-current','step')");
  });

  it('draws the box of a step only from a viewport screenshot that measured its element', () => {
    const fill = row(page, 'note-2');
    expect(fill).toContain('data-box="0.1 0.1 0.5 0.05"');
    // Around the moment it was measured (2.9 s), within the step.
    expect(fill).toContain('data-b0="2.2"');
    expect(fill).toContain('data-b1="3"');
    expect(fill).toContain('data-label="Step 2"');
    expect(row(page, 'note-3')).not.toContain('data-box');
    expect(row(page, 'note-1')).not.toContain('data-box');
  });

  it('draws no box from an older run that did not record when the element was measured', () => {
    const [note, saved] = ledger.cases;
    const older = renderWalkthrough(
      reportBundleOf(job, {
        ...ledger,
        cases: [
          {
            ...note!,
            shots: (note!.shots ?? []).map(Struct.omit(['targetAtMs'])),
          },
          saved!,
        ],
      }),
    );
    expect(row(older, 'note-2')).not.toContain('data-box');
  });

  it('lists the case that failed at the top and says why at the step that decided it', () => {
    const top = page.slice(page.indexOf('wt-problems'), page.indexOf('</section>'));
    expect(top).toContain('The note shows in the list');
    expect(top).toContain('badge s-failed');
    expect(top).toContain('data-s="2"');
    expect(top).toContain('data-t="0.9"');
    expect(top).toContain(ledger.cases[1]!.reason!.replaceAll('"', '&quot;'));
    const decided = row(page, 'saved-2');
    expect(decided).toContain('st-decided');
    expect(decided).toContain('class="wt-why"');
    expect(decided).toContain('The text did not appear within 5 s.');
  });

  it('links back to the report', () => {
    expect(page).toContain(`href="${runFiles.html}"`);
  });

  it('without video still lists the steps and the error, with times that cannot be played', () => {
    const plain = renderWalkthrough(
      reportBundleOf(job, {
        jobId: ledger.jobId,
        state: ledger.state,
        cases: ledger.cases,
      }),
    );
    expect(plain).not.toContain('<video');
    expect(plain).toContain('This run has no video');
    expect(plain).not.toContain('data-t=');
    expect(plain).toContain('<span class="wt-pill off">0:01.5</span>');
    expect(plain).toContain('The text did not appear within 5 s.');
  });

  it('for an older run without timings, says the steps cannot be played', () => {
    const older: CaseLedger = {
      ...ledger,
      cases: ledger.cases.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        evidence: c.evidence,
        ...(c.reason !== undefined ? { reason: c.reason } : {}),
        ...(c.step !== undefined ? { step: c.step } : {}),
      })),
    };
    const old = renderWalkthrough(reportBundleOf(job, older));
    expect(old).toContain('recorded no step times');
    expect(old).not.toContain('data-t=');
    expect(old).toContain('Click button <q class="value">Save</q>');
    expect(old).toContain('The text did not appear within 5 s.');
  });

  it('escapes text from the job and the page', () => {
    const nasty = renderWalkthrough(
      reportBundleOf(job, {
        ...ledger,
        cases: [{ ...ledger.cases[1]!, title: '<img src=x onerror=alert(1)>' }],
      }),
    );
    expect(nasty).not.toContain('<img src=x');
    expect(nasty).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('report link to the walkthrough', () => {
  it('is shown only when the run has a walkthrough', () => {
    expect(renderHtmlReport(bundle)).not.toContain('walkthrough.html');
    const linked = renderHtmlReport({
      ...bundle,
      files: { ...bundle.files, walkthrough: runFiles.walkthrough },
    });
    expect(linked).toMatch(/class="walkthrough-link" href="walkthrough.html"/);
  });
});
