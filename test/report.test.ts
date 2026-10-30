import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REPORT_CSP, REPORT_SCRIPT } from '../src/report/html.js';
import { renderHtmlReport, renderPrSummary } from '../src/report/index.js';
import { base64, sha256 } from '../src/report/sha256.js';
import { durationOf, formatTime, formatTimecode } from '../src/report/view.js';
import {
  type CaseLedger,
  type Findings,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
} from '../src/schema/index.js';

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
    expect(page).toMatch(/<span class="cap">\s*<span>Dashboard<\/span>/);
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
    expect(folders).toMatch(/<span class="cap">\s*<span>dashboard<\/span>/);
    // Before that, one flat folder.
    const flat = older({
      signup: ['evidence/signup-dashboard.png'],
      taken: ['evidence/taken-step3-failed.png'],
    });
    expect(flat).toMatch(/class="shot prominent"[^]*?evidence\/taken-step3-failed\.png/);
    expect(flat).toMatch(/<span class="cap">\s*<span>dashboard<\/span>/);
  });

  it('renders exactly the same page for the same run', async () => {
    await expect(page).toMatchFileSnapshot('__snapshots__/report.html');
  });

  it('is self-contained: one inline script allowed by its hash, no external styles or fonts', () => {
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page).toContain(`<script>${REPORT_SCRIPT}</script>`);
    expect(page).not.toContain('<link');
    expect(page).not.toContain('@import');
    expect(page).not.toContain('url(');
    expect(page).not.toMatch(/(src|href)="https?:\/\/(?!a\.dev)/);
    // The policy: nothing from the network; images and video from the run folder; the script by
    // the SHA-256 of its exact text.
    const hash = createHash('sha256').update(REPORT_SCRIPT).digest('base64');
    expect(REPORT_CSP).toContain(`script-src 'sha256-${hash}'`);
    expect(REPORT_CSP).toContain("default-src 'none'");
    expect(REPORT_CSP).toContain("media-src 'self' file:");
    expect(REPORT_CSP).toContain("img-src 'self' file: data:");
    expect(page).toContain(`content="${REPORT_CSP.replaceAll("'", '&#39;')}"`);
  });

  it('has a light and a dark theme, following the system unless the reader picks one', () => {
    // Without script: the system's choice, through the media query.
    expect(page).toContain('@media (prefers-color-scheme: dark) { :root:not([data-theme="light"])');
    // With script: the switch, hidden until the script shows it, sets data-theme.
    expect(page).toContain(':root[data-theme="dark"]');
    expect(page).toMatch(/<div class="theme" id="theme"[^>]*hidden>/);
    for (const theme of ['light', 'dark', 'system'])
      expect(page).toContain(`data-theme-set="${theme}"`);
    // The choice is kept where the browser allows, and a page from disk that forbids it still works.
    expect(REPORT_SCRIPT).toContain('try{localStorage.setItem');
    expect(REPORT_SCRIPT).toContain('try{m=localStorage.getItem');
    // Both themes define every color the statuses, marks and the agent's write-up use.
    const [light, dark] = [
      page.slice(page.indexOf(':root {'), page.indexOf('@media (prefers-color-scheme')),
      page.slice(page.indexOf(':root[data-theme="dark"]')),
    ];
    for (const token of [
      '--passed:',
      '--failed:',
      '--blocked:',
      '--agent:',
      '--legend-red:',
      '--marker:',
    ])
      for (const theme of [light, dark]) expect(theme).toContain(token);
  });

  it('computes SHA-256 like node:crypto', () => {
    for (const text of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'é'.repeat(100), REPORT_SCRIPT])
      expect(base64(sha256(new TextEncoder().encode(text)))).toBe(
        createHash('sha256').update(text).digest('base64'),
      );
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
        '| Case | Status | Reason | Video at |',
        '| --- | --- | --- | --- |',
        '| A taken email gets an error | ❌ Failed | Step 3 (expectText "already registered"): The text "already registered" did not appear. | — |',
        '| Never reached | ➖ Not verified | — | — |',
        '',
        'Target: https://a.dev/ (Desktop) · Job `20261029-104857-3f9a`',
        'Full report with video, steps and screenshots: `.screw-bugs/runs/20261029-104857-3f9a/report.html`',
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

/** The run above as this version records it: one session with its video, timings and shots. */
const recorded: CaseLedger = {
  ...ledger,
  version: '0.0.0',
  sessions: [
    {
      number: 1,
      startedAt: '2026-10-29T10:48:58.000Z',
      endedAt: '2026-10-29T10:49:10.400Z',
      durationMs: 12_400,
      video: 'video/session-1.webm',
      videoDurationMs: 12_300,
    },
  ],
  cases: [
    {
      ...ledger.cases[0]!,
      session: 1,
      startMs: 0,
      endMs: 5_000,
      steps: [
        { index: 1, startMs: 0, endMs: 900 },
        { index: 2, startMs: 900, endMs: 1_500 },
      ],
      shots: [
        {
          id: '01-01',
          path: 'evidence/01/01-dashboard.png',
          name: 'Dashboard',
          kind: 'named',
          step: 4,
          fullPage: true,
          width: 1280,
          height: 2000,
          page: 'evidence/01/01-dashboard.json',
          atMs: 4_800,
        },
      ],
    },
    {
      ...ledger.cases[1]!,
      session: 1,
      startMs: 5_000,
      endMs: 12_000,
      steps: [
        { index: 0, startMs: 5_000, endMs: 5_400 },
        { index: 1, startMs: 5_400, endMs: 6_000 },
        { index: 2, startMs: 6_000, endMs: 6_300 },
        { index: 3, startMs: 6_300, endMs: 11_900 },
      ],
      shots: [
        {
          id: '02-01',
          path: 'evidence/02/01-step3-failed.png',
          name: 'step3-failed',
          kind: 'failure',
          step: 3,
          fullPage: true,
          width: 1280,
          height: 1000,
          target: { x: 100, y: 200, width: 300, height: 40 },
          atMs: 11_950,
        },
      ],
      facts: { url: 'https://a.dev/signup', httpErrors: [] },
    },
    ledger.cases[2]!,
  ],
};

const findings: Findings = {
  headline: 'Signup works, but a taken email gets no error at all.',
  fixes: [
    {
      title: 'Polish the dashboard greeting',
      severity: 'low',
      caseIds: ['signup'],
      why: 'It reads oddly.',
    },
    {
      title: 'Show an error for a taken email',
      severity: 'high',
      caseIds: ['taken'],
      why: 'Users are stuck with no feedback.',
    },
  ],
  cases: [
    {
      id: 'taken',
      did: ['Entered an email that is already registered and pressed Enter.'],
      worked: ['The form accepted the input.'],
      didnt: ['No error message appeared.'],
      highlights: [
        {
          shot: '02-01',
          target: { label: 'Email' },
          mark: 'red',
          note: 'No error next to the field',
        },
        { shot: '02-01', target: { text: 'Gone' }, mark: 'green' },
      ],
      keyMoments: [{ ms: 6_300, label: 'Waiting for the error' }],
      observed: ['The submit button stays enabled while the request runs.'],
    },
  ],
  nextTests: ['A taken email in another letter case'],
};

const written: ReportBundle = reportBundleOf(job, recorded, {
  findings,
  marks: {
    '02-01': [
      {
        mark: 'red',
        target: 'label "Email"',
        note: 'No error next to the field',
        box: { x: 128, y: 100, width: 256, height: 50 },
      },
      { mark: 'green', target: 'text "Gone"', problem: 'element not found on this screenshot' },
    ],
  },
  annotated: { '02-01': 'annotated/02-01.png' },
});

describe('investigation report', () => {
  const page = renderHtmlReport(written);
  const section = (id: string) => {
    const from = page.indexOf(`id="case-${id}"`);
    return page.slice(from, page.indexOf('</section>', from));
  };

  it('leads with the agent headline, labelled as its write-up, next to the code verdict', () => {
    const headline = page.slice(page.indexOf('class="agent headline-block"'));
    expect(headline).toMatch(/Agent's write-up[^]*?Signup works, but a taken email gets no error/);
    expect(page).toMatch(/Decided by code[^<]*<\/span>\s*1 of 3 cases passed/);
    expect(page).toContain('Statuses decided by code in a real browser; write-up by the agent.');
    expect(page).not.toContain('has not submitted a write-up');
  });

  it('lists what to fix most severe first, linking to the cases with their real status', () => {
    const fix = page.slice(page.indexOf('id="fix"'), page.indexOf('id="details-title"'));
    expect(fix.indexOf('Show an error for a taken email')).toBeLessThan(
      fix.indexOf('Polish the dashboard greeting'),
    );
    expect(fix).toMatch(/sev-high">High[^]*?href="#case-taken"[^]*?badge s-failed/);
    // A crop of the marked screenshot, its box placed in the crop.
    expect(fix).toContain('class="crop"');
    expect(fix).toMatch(/class="mk mk-red[^"]*"\s+style="left:/);
  });

  it('plays the session video from the case, and links timecodes that work without script', () => {
    const taken = section('taken');
    expect(taken).toContain('src="video/session-1.webm#t=5.0"');
    expect(taken).toContain('id="video-taken"');
    // A key moment and every step: a link to the video at that time; the script seeks in place.
    expect(taken).toMatch(
      /<a\s+class="tc"\s+href="video\/session-1\.webm#t=6\.3"\s+data-v="video-taken"\s+data-t="6\.3"[^>]*>0:06<\/a\s*><span>Waiting for the error/,
    );
    expect(taken).toContain('href="video/session-1.webm#t=5.4"');
    expect(page).toContain('Cases ran one after another, in job order, in one browser session');
  });

  it("shows the agent's did, worked and didn't, and flags what no step checked", () => {
    const taken = section('taken');
    expect(taken).toMatch(/class="agent writeup"[^]*?Agent's write-up/);
    expect(taken).toContain('Entered an email that is already registered and pressed Enter.');
    expect(taken).toContain('The form accepted the input.');
    expect(taken).toContain('No error message appeared.');
    expect(taken).toMatch(/Observed, not checked by a step[^]*?The submit button stays enabled/);
    // The status is the code's, whatever the agent wrote.
    expect(taken.slice(0, taken.indexOf('</header>'))).toContain('badge s-failed');
  });

  it('draws marks over the untouched screenshot, toggled without script, and never guesses', () => {
    const taken = section('taken');
    expect(taken).toContain('src="evidence/02/01-step3-failed.png"');
    expect(taken).toMatch(/<input type="checkbox" class="mk-toggle" id="marks-02-01" checked/);
    expect(taken).toMatch(/<label class="mk-switch" for="marks-02-01">/);
    // The red box, as a share of the image: x 128 of 1280 and y 100 of 1000, less a little padding.
    expect(taken).toMatch(/class="mk mk-red[^"]*"\s+style="left:9\.75%;top:9\.68%;/);
    // The element the step acted on, drawn by code, dashed and labelled as the code's.
    expect(taken).toMatch(/class="mk mk-step"/);
    expect(taken).toContain('Step 3 acted on this element');
    // A highlight that could not be placed is said in words, with no box.
    expect(taken).toContain('not drawn: element not found on this screenshot');
    expect(taken.match(/class="mk mk-green/g)).toBeNull();
  });

  it('lists the next tests as the agent wrote them', () => {
    expect(page).toMatch(/What to test next[^]*?A taken email in another letter case/);
  });

  it('renders from run data alone when no write-up was submitted', () => {
    const plain = renderHtmlReport(reportBundleOf(job, recorded));
    expect(plain).not.toContain('id="fix"');
    expect(plain).not.toContain("Agent's write-up");
    expect(plain).toContain('<h1 class="headline">1 of 3 cases passed</h1>');
    expect(plain).toContain('The agent has not submitted a write-up for this run.');
    expect(plain).toContain('src="video/session-1.webm#t=5.0"');
  });

  it('says when the video is missing or incomplete, and keeps every status', () => {
    const broken = renderHtmlReport(
      reportBundleOf(job, {
        ...recorded,
        sessions: [
          {
            ...recorded.sessions![0]!,
            videoProblem: 'The video is 2.0 s long, but the session ran for 12.4 s.',
          },
        ],
      }),
    );
    expect(broken).toContain('Video missing or incomplete');
    expect(broken).toContain('The video is 2.0 s long, but the session ran for 12.4 s.');
    const missing = renderHtmlReport(
      reportBundleOf(job, {
        ...recorded,
        sessions: [
          {
            number: 1,
            startedAt: recorded.startedAt!,
            endedAt: recorded.finishedAt!,
            videoProblem: 'Video could not be recorded: no ffmpeg.',
          },
        ],
      }),
    );
    expect(missing).toContain('Video could not be recorded: no ffmpeg.');
    expect(missing).not.toContain('<video');
    expect(missing).toMatch(/<span class="tc off">0:06<\/span>/);
    const plain = renderHtmlReport(reportBundleOf(job, recorded));
    for (const html of [broken, missing])
      expect(html.match(/class="badge s-[a-z_]+"/g)).toEqual(
        plain.match(/class="badge s-[a-z_]+"/g),
      );
  });

  it('formats timecodes as people read them', () => {
    expect(formatTimecode(0)).toBe('0:00');
    expect(formatTimecode(6_300)).toBe('0:06');
    expect(formatTimecode(65_000)).toBe('1:05');
    expect(formatTimecode(3_723_000)).toBe('1:02:03');
  });

  it('gives a PR summary with the headline, fixes, video, failure timecodes and drawn copies', () => {
    const markdown = renderPrSummary(written);
    expect(markdown).toContain(
      '### ❌ screw-bugs: Signup works, but a taken email gets no error at all.',
    );
    expect(markdown).toContain(
      "**Code decided:** 1 of 3 cases passed. _The headline and fixes are the agent's write-up._",
    );
    expect(markdown.indexOf('1. **High: Show an error')).toBeLessThan(
      markdown.indexOf('2. **Low: Polish'),
    );
    expect(markdown).toContain(
      '| A taken email gets an error | ❌ Failed | Step 3 (expectText "already registered"): The text "already registered" did not appear. | 0:06 |',
    );
    expect(markdown).toContain(
      'Video: `.screw-bugs/runs/20261029-104857-3f9a/video/session-1.webm`',
    );
    expect(markdown).toContain(
      '- `.screw-bugs/runs/20261029-104857-3f9a/annotated/02-01.png` (case `taken`)',
    );
  });
});
