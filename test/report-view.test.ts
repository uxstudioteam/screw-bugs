import { NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect, FileSystem, Schema } from 'effect';
import { ICONS, type IconName, LUCIDE_SOURCE } from '../packages/core/src/report/icons.js';
import { REPORT_SCRIPT } from '../packages/core/src/report/html.js';
import { renderHtmlReport, renderWalkthrough, WALKTHROUGH_SCRIPT } from '../src/report/index.js';
import { REPO_URL } from '../packages/core/src/report/markup.js';
import { PLAYER_JS, recordingShape } from '../packages/core/src/report/player.js';
import {
  cardShots,
  caseShots,
  caseSpans,
  browserWords,
  caseViews,
  deviceWords,
  displayUrl,
  evaluationOf,
  formatClock,
  formatDate,
  previewMs,
  ACTION_AFTER_MS,
  ACTION_BEFORE_MS,
  IDLE_MARGIN_MS,
  IDLE_MIN_MS,
  idleStretches,
  RELOAD_MIN_MS,
  reloads,
  reportHeading,
  stepText,
  urlAt,
  urlTimeline,
} from '../packages/core/src/report/view.js';
import {
  type CaseLedger,
  type Findings,
  type JobRecord,
  JobSpec,
  type ReportBundle,
  reportBundleOf,
  type Shot,
} from '../src/schema/index.js';

const job: JobRecord = {
  jobId: '20261104-235000-ab12' as never,
  createdAt: '2026-11-04T23:50:00.000Z',
  spec: {
    version: 1,
    url: 'https://notes.dev/',
    cases: [
      {
        id: 'open',
        title: 'Open the Work folder',
        steps: [
          { action: 'goto', url: '/work' },
          { action: 'click', target: { role: 'link', name: 'Q4 planning' } },
          { action: 'screenshot', name: 'note' },
        ],
      },
      {
        id: 'rename',
        title: 'Rename the note',
        continue: true,
        steps: [
          { action: 'fill', target: { label: 'Title' }, value: 'Q4 review' },
          { action: 'expectText', text: 'Q4 review' },
        ],
      },
      { id: 'later', title: 'Never reached', steps: [{ action: 'press', key: 'Tab' }] },
    ],
  },
};

const shot = (id: string, step: number, atMs: number, extra: Partial<Shot> = {}): Shot => ({
  id,
  path: `evidence/${id.slice(0, 2)}/${id.slice(3)}-step${step}.png`,
  name: `step${step}`,
  kind: 'step',
  step,
  fullPage: false,
  width: 1280,
  height: 800,
  atMs,
  ...extra,
});

const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  startedAt: '2026-11-04T23:50:01.000Z',
  finishedAt: '2026-11-04T23:50:37.400Z',
  sessions: [
    {
      number: 1,
      startedAt: '2026-11-04T23:50:01.000Z',
      video: 'video/session-1.webm',
      videoDurationMs: 36_000,
    },
  ],
  cases: [
    {
      id: 'open',
      title: 'Open the Work folder',
      status: 'passed',
      session: 1,
      startMs: 0,
      endMs: 5_000,
      steps: [
        { index: 1, startMs: 0, endMs: 1_200 },
        { index: 2, startMs: 1_200, endMs: 1_600 },
        { index: 3, startMs: 4_000, endMs: 4_300 },
      ],
      evidence: ['evidence/01/01-step2.png', 'evidence/01/02-step3.png'],
      shots: [shot('01-01', 2, 1_500), shot('01-02', 3, 4_200, { kind: 'named', name: 'note' })],
      facts: { url: 'https://notes.dev/work/q4', httpErrors: [] },
    },
    {
      id: 'rename',
      title: 'Rename the note',
      status: 'failed',
      reason: 'Step 2 (expectText "Q4 review"): The text "Q4 review" did not appear.',
      step: 2,
      session: 1,
      startMs: 5_000,
      steps: [
        { index: 1, startMs: 5_000, endMs: 5_600 },
        { index: 2, startMs: 5_600, endMs: 10_600 },
      ],
      evidence: ['evidence/02/01-step1.png', 'evidence/02/02-step2-failed.png'],
      shots: [
        shot('02-01', 1, 5_500),
        shot('02-02', 2, 10_700, {
          path: 'evidence/02/02-step2-failed.png',
          kind: 'failure',
          name: 'step2-failed',
          fullPage: true,
        }),
      ],
    },
    { id: 'later', title: 'Never reached', status: 'not_verified', evidence: [] },
  ],
};

const urls = { '01-01': 'https://notes.dev/work', '02-02': 'https://notes.dev/work/q4?edit=1' };
const bundle = reportBundleOf(job, ledger, { urls });

describe('the player clock and the meta row', () => {
  it('reads times to the second, and the run date the same for every reader', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(36_400)).toBe('0:36');
    expect(formatClock(65_999)).toBe('1:05');
    expect(formatClock(3_723_000)).toBe('1:02:03');
    expect(formatClock(-5)).toBe('0:00');
    expect(formatDate('2026-11-04T23:50:01.000Z')).toBe('Nov 4, 2026 · 23:50 UTC');
    expect(formatDate('not a time')).toBe('not a time');
  });

  it('says when the run started in the reader’s own time, and in UTC without script', () => {
    for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
      const iso = bundle.startedAt;
      // Its year apart, which a phone leaves out.
      const [, day, year, rest] = /^(.+?)(, \d{4})( .*)$/.exec(formatDate(iso))!;
      const time = page.slice(page.indexOf('<time class="when"'), page.indexOf('</time'));
      expect(time.replace(/\s+>/g, '>').replace(/>\n\s*/g, '>')).toBe(
        `<time class="when" datetime="${iso}">${day}<span class="year">${year}</span>${rest}`,
      );
      expect(formatDate(iso)).toMatch(/ UTC$/);
    }
    // The shared script: the same form in the browser's zone, the full date and zone as its title.
    expect(PLAYER_JS).toContain("d.querySelectorAll('time.when[datetime]')");
    expect(PLAYER_JS).toContain("hourCycle:'h23'");
    expect(PLAYER_JS).toContain('String.fromCharCode(183)');
    expect(PLAYER_JS).toContain("y.className='year'");
    expect(renderHtmlReport(bundle)).toContain('.menubar .when .year { display: none; }');
    expect(PLAYER_JS).toContain("timeStyle:'long'");
  });

  it('keeps the pages’ scripts plain ASCII with no backslash, backtick or interpolation', () => {
    for (const script of [REPORT_SCRIPT, WALKTHROUGH_SCRIPT]) {
      expect(script).toMatch(/^[ -~\n]*$/);
      expect(script).not.toMatch(/[\\`]|\$\{/);
    }
  });

  it('shows an address without its scheme, cut short, and the device in a word', () => {
    expect(displayUrl('https://notes.dev/work')).toBe('notes.dev/work');
    expect(displayUrl(`http://a.dev/${'x'.repeat(100)}`, 20)).toBe(`a.dev/${'x'.repeat(13)}…`);
    expect(deviceWords({ kind: 'desktop', label: 'Desktop' })).toBe('desktop');
    expect(deviceWords({ kind: 'mobile', label: 'Mobile' })).toBe('phone');
    expect(deviceWords({ kind: 'mobile', label: 'iPhone 17 (Chromium)' })).toBe(
      'iPhone 17 (Chromium)',
    );
  });

  it('names the browser the run recorded, with Chrome’s logo only for Chrome and Chromium', () => {
    const version = '131.0.6778.33';
    // Chrome, by its channel.
    expect(browserWords({ type: 'chromium', channel: 'chrome', version })).toEqual({
      text: 'Chrome 131',
      chromeLogo: true,
    });
    expect(browserWords({ type: 'chromium', channel: 'chrome-beta', version })?.text).toBe(
      'Chrome 131',
    );
    // Playwright's own Chromium, and its headless shell: no channel, or Chromium's.
    expect(browserWords({ type: 'chromium', version })).toEqual({
      text: 'Chromium 131',
      chromeLogo: true,
    });
    expect(browserWords({ type: 'chromium', channel: 'chromium', version })?.text).toBe(
      'Chromium 131',
    );
    // Any other browser: its words alone.
    expect(browserWords({ type: 'chromium', channel: 'msedge', version })).toEqual({
      text: 'Edge 131',
      chromeLogo: false,
    });
    expect(browserWords({ type: 'firefox', version: '144.0' })).toEqual({
      text: 'Firefox 144',
      chromeLogo: false,
    });
    expect(browserWords({ type: 'webkit', version: '26.0' })).toEqual({
      text: 'WebKit 26',
      chromeLogo: false,
    });
    // A run that recorded none shows none.
    expect(browserWords(undefined)).toBeUndefined();
  });

  it('names the browser in Run details only when the run recorded it', () => {
    const details = (page: string) => page.slice(page.indexOf('id="details"'));
    // Runs from before ledgers kept the browser: no browser row at all.
    expect(bundle.browser).toBeUndefined();
    expect(details(renderHtmlReport(bundle))).not.toMatch(/Chrom|<dt>Browser/);
    const chrome = reportBundleOf(job, {
      ...ledger,
      browser: { type: 'chromium', channel: 'chrome', version: '131.0.6778.33' },
    });
    expect(details(renderHtmlReport(chrome))).toMatch(/<dt>Browser<\/dt>\s*<dd>Chrome 131<\/dd>/);
    const edge = reportBundleOf(job, {
      ...ledger,
      browser: { type: 'chromium', channel: 'msedge', version: '131.0.2903.70' },
    });
    expect(details(renderHtmlReport(edge))).toContain('Edge 131');
  });

  it("takes the recording's shape from what the run measured, and nothing else", () => {
    expect(recordingShape(bundle)).toBe(1.6);
    const unmeasured = reportBundleOf(job, {
      ...ledger,
      cases: ledger.cases.map((c) => ({ ...c, shots: [], steps: [] })),
    });
    expect(recordingShape(unmeasured)).toBeUndefined();
  });

  it('links GitHub to the repository package.json names', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const text = yield* fs.readFileString('package.json');
      const pkg = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ repository: Schema.Struct({ url: Schema.String }) })),
      )(text);
      expect(pkg.repository.url).toBe(`git+${REPO_URL}.git`);
    }).pipe(Effect.provide(NodeServices.layer), Effect.runPromise));
});

describe('step labels', () => {
  it('say the HTTP status a goto or reload expects', () => {
    expect(stepText({ action: 'goto', url: '/reports', status: 404 })).toBe(
      'Go to /reports (expects HTTP 404)',
    );
    expect(stepText({ action: 'goto', url: '/reports' })).toBe('Go to /reports');
    expect(stepText({ action: 'reload', status: 503 })).toBe('Reload the page (expects HTTP 503)');
  });
});

describe('the heading', () => {
  const titled = (titles: ReadonlyArray<string | undefined>) => ({
    ...ledger,
    cases: ledger.cases.map((c, i) => {
      const title = titles[i];
      const { facts: _facts, ...rest } = c;
      return title === undefined
        ? rest
        : { ...rest, facts: { url: 'https://notes.dev/', title, httpErrors: [] } };
    }),
  });

  it("is the run's name from the job, before anything the run recorded", () => {
    const named = { ...job, spec: { ...job.spec, title: '  Notes app walkthrough ' } };
    expect(reportHeading(reportBundleOf(named, titled(['Notes'])))).toBe('Notes app walkthrough');
  });

  it("else the app's page title, from the first case that recorded one", () => {
    // A blank one does not count: the next case's is used.
    expect(reportHeading(reportBundleOf(job, titled(['  ', 'Notes · Work', 'Other'])))).toBe(
      'Notes · Work',
    );
  });

  it('else the host of the target', () => {
    expect(reportHeading(bundle)).toBe('notes.dev');
    expect(reportHeading(reportBundleOf(job, titled([undefined, ''])))).toBe('notes.dev');
    const local = { ...job, spec: { ...job.spec, url: 'http://127.0.0.1:47123/inbox' } };
    expect(reportHeading(reportBundleOf(local, ledger))).toBe('127.0.0.1:47123');
  });

  it('is shown as the report heading', () => {
    const named = { ...job, spec: { ...job.spec, title: 'Notes <app> walkthrough' } };
    expect(renderHtmlReport(reportBundleOf(named, ledger))).toContain(
      '<h1>Notes &lt;app&gt; walkthrough</h1>',
    );
  });

  it('is one short line in the job: at most 80 characters, not blank', () => {
    const decode = Schema.decodeUnknownExit(JobSpec);
    const spec = (title: string) => ({ version: 1, url: 'https://notes.dev/', title });
    expect(decode(spec('Checkout on mobile'))._tag).toBe('Success');
    expect(decode(spec('x'.repeat(81)))._tag).toBe('Failure');
    expect(decode(spec('   '))._tag).toBe('Failure');
    // Jobs recorded before it still decode.
    expect(decode({ version: 1, url: 'https://notes.dev/' })._tag).toBe('Success');
  });
});

describe('icons', () => {
  it('puts GitHub’s mark, one per theme, left of the repository’s name on both pages', () => {
    for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
      const start = page.lastIndexOf('<a', page.indexOf('class="gh"'));
      const link = page.slice(start, page.indexOf('</a', start));
      expect(link).toMatch(
        /^<a\s+class="gh"\s+href="https:\/\/github\.com\/uxstudioteam\/screw-bugs"\s+target="_blank"\s+rel="noopener noreferrer"\s+aria-label="uxstudioteam\/screw-bugs on GitHub"/,
      );
      // Dark ink for the light theme, white for the dark one; decorative, then the word.
      expect(link).toMatch(
        /<svg class="logo gh-light"[^>]*aria-hidden="true"><path fill="#1b1f23"/,
      );
      expect(link).toMatch(/<svg class="logo gh-dark"[^>]*aria-hidden="true"><path fill="#fff"/);
      // The name only on a wide screen; below, the mark alone, named by its label.
      expect(link).toMatch(
        /<\/svg><span class="words from-1280">uxstudioteam\/screw-bugs<\/span>$/,
      );
      // Shown by the page's theme, the reader's choice included, as the brand bug is.
      expect(page).toContain(
        ':root[data-theme="dark"] :is(.bug-light, .gh-light) { display: none; }',
      );
      expect(page).toContain(
        ':root:not([data-theme="light"]) :is(.bug-dark, .gh-dark) { display: block; }',
      );
    }
  });

  const elements = (svg: string) => svg.match(/<[a-z]+ [^>]*\/>/g) ?? [];
  const lucide = new Set(Object.values(ICONS).flatMap(elements));

  it('uses only vendored Lucide icons, by names the icon map has', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const names = new Set<string>();
      for (const file of yield* fs.readDirectory('packages/core/src/report')) {
        if (!file.endsWith('.ts')) continue;
        const text = yield* fs.readFileString(`packages/core/src/report/${file}`);
        for (const [, name] of text.matchAll(/\bicon\(\s*'([a-z-]+)'/g)) names.add(name!);
      }
      expect(names.size).toBeGreaterThan(10);
      for (const name of names) expect(Object.keys(ICONS)).toContain(name as IconName);
      // What the pages draw as icons is Lucide's own elements, never one drawn by hand.
      for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
        const icons = page.match(/<svg\s+class="icon[^"]*"[^>]*>[\s\S]*?<\/svg>/g) ?? [];
        expect(icons.length).toBeGreaterThan(5);
        for (const svg of icons) {
          expect(svg).toContain('viewBox="0 0 24 24"');
          expect(elements(svg).length).toBeGreaterThan(0);
          for (const element of elements(svg)) expect(lucide).toContain(element);
        }
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.runPromise));

  it("carries Lucide's version, source and license notices", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const text = yield* fs.readFileString('packages/core/src/report/icons.ts');
      expect(LUCIDE_SOURCE).toBe('lucide-static@1.70.0');
      for (const notice of [
        'https://unpkg.com/lucide-static@1.70.0/icons/',
        'ISC License',
        'Copyright (c) 2026 Lucide Icons and Contributors',
        'Permission to use, copy, modify, and/or distribute this software for any',
        'copyright notice and this permission notice appear in all copies.',
        'THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES',
        // The icons derived from Feather keep its MIT notice.
        'Copyright (c) 2013-present Cole Bemis',
        'The above copyright notice and this permission notice shall be included in all',
      ])
        expect(text).toContain(notice);
    }).pipe(Effect.provide(NodeServices.layer), Effect.runPromise));
});

describe('cases on the video', () => {
  it("places each case from its start to its end, else to its last step's end", () => {
    const spans = caseSpans(bundle);
    expect(spans.get('open')).toEqual({ session: 1, startMs: 0, endMs: 5_000 });
    // No recorded end: up to where its last step ended.
    expect(spans.get('rename')).toEqual({ session: 1, startMs: 5_000, endMs: 10_600 });
    // Never started: not on the video at all.
    expect(spans.has('later')).toBe(false);
  });

  it('follows the address only where the run recorded one, never guessing before', () => {
    const points = urlTimeline(bundle);
    expect(points.map((p) => [p.ms, p.url])).toEqual([
      // The goto step, once it ran, at the address it opened (resolved against the job URL).
      [1_200, 'https://notes.dev/work'],
      // Each screenshot's saved page state.
      [1_500, 'https://notes.dev/work'],
      // The page when the case ended.
      [5_000, 'https://notes.dev/work/q4'],
      [10_700, 'https://notes.dev/work/q4?edit=1'],
    ]);
    expect(urlAt(points, 1, 500)).toBeUndefined();
    expect(urlAt(points, 1, 3_000)).toBe('https://notes.dev/work');
    expect(urlAt(points, 1, 8_000)).toBe('https://notes.dev/work/q4');
    expect(urlAt(points, 2, 8_000)).toBeUndefined();
    // A screenshot whose page state was not read gives nothing.
    expect(urlTimeline(reportBundleOf(job, ledger)).map((p) => p.ms)).toEqual([1_200, 5_000]);
  });

  it('shows a paused player the first page loaded, never the blank one before it', () => {
    const points = urlTimeline(bundle);
    // Before the first goto ended the video shows no page: the frame where it had loaded instead.
    expect(previewMs(points, 1, 0)).toBe(1_200);
    expect(previewMs(points, 1, 1_000)).toBe(1_200);
    // From there on, the time itself.
    expect(previewMs(points, 1, 1_200)).toBe(1_200);
    expect(previewMs(points, 1, 5_000)).toBe(5_000);
    // A session with no address recorded keeps its time.
    expect(previewMs(points, 2, 0)).toBe(0);
    // Both pages load that frame and keep the time chosen for the clock and for playing.
    for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
      expect(page).toMatch(/data-start="0"\s+src="[^"]*session-1\.webm#t=1\.2"/);
      expect(page).toContain('notes.dev/work</span');
    }
  });

  it('skips only stretches where no step ran, keeping a little of either end', () => {
    expect(idleStretches(bundle)).toEqual([
      // Between the click and the screenshot.
      { session: 1, fromMs: 1_600 + IDLE_MARGIN_MS, toMs: 4_000 - IDLE_MARGIN_MS },
      // After the last step, to the end of the video.
      { session: 1, fromMs: 10_600 + IDLE_MARGIN_MS, toMs: 36_000 - IDLE_MARGIN_MS },
    ]);
    // The wait in step 2 of `rename` (5.6 s to 10.6 s) is not idle: what it waited for could
    // show at any moment. Gaps shorter than 1.5 s are played.
    expect(idleStretches(bundle).some((g) => g.fromMs < 10_600 && g.toMs > 5_600)).toBe(false);
  });

  it('skips where the measured video stood still, even in a wait, but never around an action', () => {
    const [first, second, ...rest] = ledger.cases;
    const measured: CaseLedger = {
      ...ledger,
      sessions: [
        {
          ...ledger.sessions![0]!,
          still: [
            // The click at 1.4 s happened in here: the cursor and its ripple are kept.
            { fromMs: 0, toMs: 4_000 },
            // A wait in which the page stood still.
            { fromMs: 6_000, toMs: 10_000 },
            // Too short to skip once a little of either end is kept.
            { fromMs: 11_000, toMs: 12_800 },
          ],
        },
      ],
      cases: [
        {
          ...first!,
          steps: first!.steps!.map((s) =>
            s.index === 2 ? { ...s, action: { kind: 'click' as const, atMs: 1_400 } } : s,
          ),
        },
        second!,
        ...rest,
      ],
    };
    // Without the click, the first still stretch would be skipped from the start of the video.
    expect(idleStretches(reportBundleOf(job, { ...measured, cases: ledger.cases }))[0]).toEqual({
      session: 1,
      fromMs: 0,
      toMs: 4_000 - IDLE_MARGIN_MS,
    });
    // With it, what is left of that stretch around the click (ACTION_BEFORE_MS before it,
    // ACTION_AFTER_MS after) is shorter than IDLE_MIN_MS once its margins are kept, so it plays;
    // after the last step the video moved, so nothing there is skipped.
    expect(1_400 - ACTION_BEFORE_MS - IDLE_MARGIN_MS).toBeLessThan(IDLE_MIN_MS);
    expect(4_000 - (1_400 + ACTION_AFTER_MS) - 2 * IDLE_MARGIN_MS).toBeLessThan(IDLE_MIN_MS);
    expect(idleStretches(reportBundleOf(job, measured))).toEqual([
      { session: 1, fromMs: 6_000 + IDLE_MARGIN_MS, toMs: 10_000 - IDLE_MARGIN_MS },
    ]);

    // A fill records no time: its whole step (5 s to 5.6 s, inside a still stretch here) plays.
    const filled: CaseLedger = {
      ...measured,
      sessions: [{ ...measured.sessions![0]!, still: [{ fromMs: 3_000, toMs: 8_000 }] }],
      cases: measured.cases.map((c) =>
        c.id === 'rename'
          ? {
              ...c,
              steps: c.steps!.map((s) =>
                s.index === 1 ? { ...s, action: { kind: 'fill' as const } } : s,
              ),
            }
          : c,
      ),
    };
    expect(idleStretches(reportBundleOf(job, filled))).toEqual([
      { session: 1, fromMs: 5_600 + IDLE_MARGIN_MS, toMs: 8_000 - IDLE_MARGIN_MS },
    ]);
  });
});

describe('reloads on the video', () => {
  const reloadJob: JobRecord = {
    ...job,
    spec: {
      ...job.spec,
      cases: [
        {
          id: 'reload',
          title: 'Reload the notes',
          steps: [
            { action: 'goto', url: '/work' },
            { action: 'click', target: { role: 'link', name: 'Q4 planning' } },
            { action: 'reload' },
            { action: 'expectText', text: 'Q4 planning' },
            { action: 'reload' },
          ],
        },
      ],
    },
  };
  const reloadLedger: CaseLedger = {
    ...ledger,
    sessions: [{ ...ledger.sessions![0]!, videoDurationMs: 20_000 }],
    cases: [
      {
        id: 'reload',
        title: 'Reload the notes',
        status: 'passed',
        session: 1,
        startMs: 0,
        endMs: 8_400,
        steps: [
          { index: 1, startMs: 0, endMs: 1_000 },
          { index: 2, startMs: 1_000, endMs: 1_400 },
          { index: 3, startMs: 3_000, endMs: 3_200 },
          { index: 4, startMs: 3_200, endMs: 3_500 },
          { index: 5, startMs: 6_000, endMs: 8_400 },
        ],
        evidence: [],
      },
    ],
  };
  const reloadBundle = reportBundleOf(reloadJob, reloadLedger);

  it('marks each reload step from its start, at least RELOAD_MIN_MS, and never a goto or click', () => {
    expect(RELOAD_MIN_MS).toBe(1_500);
    expect(reloads(reloadBundle)).toEqual([
      // A quick reload is stretched, so "Reloading page" can be read.
      { session: 1, fromMs: 3_000, toMs: 3_000 + RELOAD_MIN_MS },
      // A longer one lasts until it ended.
      { session: 1, fromMs: 6_000, toMs: 8_400 },
    ]);
    expect(reloads(bundle)).toEqual([]);
  });

  it('marks a goto to the address the page is already at, as the goto every case starts with', () => {
    // An app that stays at one address: each case after the first starts by going to the job's
    // URL again (added), and one goes elsewhere on its own.
    const record: JobRecord = {
      ...job,
      spec: {
        ...job.spec,
        cases: [
          { id: 'one', title: 'One', steps: [{ action: 'click', target: { text: 'A' } }] },
          { id: 'two', title: 'Two', steps: [{ action: 'click', target: { text: 'B' } }] },
          {
            id: 'three',
            title: 'Three',
            steps: [
              { action: 'goto', url: '/work' },
              { action: 'goto', url: 'https://notes.dev/work' },
            ],
          },
        ],
      },
    };
    const at = (
      id: string,
      startMs: number,
      steps: NonNullable<CaseLedger['cases'][number]['steps']>,
    ) => ({
      id,
      title: id,
      status: 'passed' as const,
      session: 1,
      startMs,
      endMs: steps.at(-1)!.endMs,
      steps,
      evidence: [],
      facts: {
        url: id === 'three' ? 'https://notes.dev/work' : 'https://notes.dev/',
        httpErrors: [],
      },
    });
    const sameUrl = reportBundleOf(record, {
      ...ledger,
      sessions: [{ ...ledger.sessions![0]!, videoDurationMs: 20_000 }],
      cases: [
        at('one', 0, [
          { index: 0, startMs: 0, endMs: 900 },
          { index: 1, startMs: 900, endMs: 1_200 },
        ]),
        at('two', 2_000, [
          { index: 0, startMs: 2_000, endMs: 4_000 },
          { index: 1, startMs: 4_000, endMs: 4_300 },
        ]),
        at('three', 5_000, [
          { index: 1, startMs: 5_000, endMs: 5_400 },
          { index: 2, startMs: 6_000, endMs: 6_300 },
        ]),
      ],
    });
    // An address the run cut to its first 300 characters is the same one.
    const long = `https://notes.dev/?q=${'x'.repeat(400)}`;
    const cut = reportBundleOf(
      { ...record, spec: { ...record.spec, url: long } },
      {
        ...sameUrl.ledger,
        cases: sameUrl.ledger.cases.map((c) => ({
          ...c,
          facts: { url: long.slice(0, 300), httpErrors: [] },
        })),
      },
    );
    expect(reloads(cut)).toContainEqual({ session: 1, fromMs: 2_000, toMs: 4_000 });
    // A full address of exactly 300 characters (a screenshot's) is not cut: a goto to a longer
    // one that starts with it goes elsewhere.
    const exact = `https://notes.dev/?q=${'x'.repeat(300 - 'https://notes.dev/?q='.length)}`;
    const elsewhere = reportBundleOf(
      {
        ...record,
        spec: {
          ...record.spec,
          cases: [
            {
              id: 'one',
              title: 'One',
              steps: [
                { action: 'goto', url: exact },
                { action: 'goto', url: `${exact}&other=1` },
              ],
            },
          ],
        },
      },
      {
        ...sameUrl.ledger,
        cases: [
          {
            ...sameUrl.ledger.cases[0]!,
            id: 'one',
            steps: [
              { index: 1, startMs: 0, endMs: 900 },
              { index: 2, startMs: 1_000, endMs: 1_300 },
            ],
          },
        ],
      },
    );
    expect(exact).toHaveLength(300);
    expect(reloads(elsewhere)).toEqual([]);
    expect(reloads(sameUrl)).toEqual([
      // The first case's goto has no address before it; the second's reloads the job's URL.
      { session: 1, fromMs: 2_000, toMs: 4_000 },
      // `/work` from the job's URL goes elsewhere; the absolute one to the same address reloads.
      { session: 1, fromMs: 6_000, toMs: 6_000 + RELOAD_MIN_MS },
    ]);
  });

  it('never skips the time a reload is marked', () => {
    // An older run: the gap after the quick reload's step (3.5 s to 6 s) would be skipped; with
    // the reload marked until 4.5 s, what is left is too short.
    expect(idleStretches(reloadBundle)).toEqual([
      { session: 1, fromMs: 8_400 + IDLE_MARGIN_MS, toMs: 20_000 - IDLE_MARGIN_MS },
    ]);
    // A measured run whose picture stood still throughout.
    const still = reportBundleOf(reloadJob, {
      ...reloadLedger,
      sessions: [{ ...reloadLedger.sessions![0]!, still: [{ fromMs: 0, toMs: 20_000 }] }],
    });
    expect(idleStretches(still)).toEqual([
      { session: 1, fromMs: 0, toMs: 3_000 - IDLE_MARGIN_MS },
      { session: 1, fromMs: 8_400 + IDLE_MARGIN_MS, toMs: 20_000 - IDLE_MARGIN_MS },
    ]);
  });

  it('gives both players the label and the reloads, and a run without one neither', () => {
    for (const page of [renderHtmlReport(reloadBundle), renderWalkthrough(reloadBundle)]) {
      expect(page).toMatch(
        /<span class="reload" aria-hidden="true"\s*><svg class="icon"[^>]*>.*?<\/svg>Reloading page<\/span/,
      );
      expect(page).toMatch(/data-reload="1"\s+data-from="3"\s+data-to="4.5"/);
      expect(page).toMatch(/data-reload="1"\s+data-from="6"\s+data-to="8.4"/);
      expect(page.match(/data-reload="/g)).toHaveLength(2);
    }
    for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
      expect(page).not.toContain('class="reload"');
      expect(page).not.toContain('data-reload="');
    }
  });
});

describe('screenshots in a case card', () => {
  const [open, rename, later] = caseViews(bundle);

  it('calls the page when a case stopped its Actual, and nothing Expected without a green mark', () => {
    const shots = caseShots(rename!);
    expect(shots.map((s) => [s.shot.path, s.role, s.step])).toEqual([
      ['evidence/02/01-step1.png', 'shot', 'Step 1 of 2'],
      ['evidence/02/02-step2-failed.png', 'actual', 'Step 2 of 2'],
    ]);
    // A passed case has no Actual.
    expect(caseShots(open!).map((s) => s.role)).toEqual(['shot', 'shot']);
    expect(caseShots(later!)).toEqual([]);
    expect(cardShots(caseShots(rename!))).toMatchObject({ small: [], more: 1 });
    expect(cardShots(caseShots(rename!)).large.map((s) => s.role)).toEqual(['actual']);
    expect(cardShots(caseShots(open!))).toMatchObject({ large: [], more: 0 });
  });

  it('calls a screenshot Expected only when the agent marked it green and nowhere red', () => {
    const box = { x: 1, y: 2, width: 3, height: 4 };
    const marked = (marks: NonNullable<ReportBundle['marks']>) =>
      caseShots(caseViews(reportBundleOf(job, ledger, { marks }))[1]!);
    const green = { mark: 'green' as const, target: 'heading "Q4"', box };
    const red = { mark: 'red' as const, target: 'text "Q4"', box };
    expect(marked({ '02-01': [green] }).map((s) => s.role)).toEqual(['expected', 'actual']);
    expect(marked({ '02-01': [green, red] }).map((s) => s.role)).toEqual(['shot', 'actual']);
    // The Actual stays the Actual, whatever the agent marked on it.
    expect(marked({ '02-02': [green] }).map((s) => s.role)).toEqual(['shot', 'actual']);
    const cards = cardShots(marked({ '02-01': [green] }));
    expect(cards.large.map((s) => s.role)).toEqual(['expected', 'actual']);
    expect(cards.more).toBe(0);
    // In a case that passed, a screenshot the agent marked is shown large, whatever the color.
    const passed = caseViews(reportBundleOf(job, ledger, { marks: { '01-02': [red] } }))[0]!;
    expect(cardShots(caseShots(passed))).toMatchObject({ small: [], more: 1 });
    expect(cardShots(caseShots(passed)).large.map((s) => s.shot.path)).toEqual([
      'evidence/01/02-step3.png',
    ]);
  });

  it("uses a stopped case's last screenshot as its Actual when none was taken as it stopped", () => {
    const blocked = reportBundleOf(job, {
      ...ledger,
      cases: [
        ledger.cases[0]!,
        {
          ...ledger.cases[1]!,
          status: 'blocked',
          evidence: ['evidence/02/01-step1.png'],
          shots: [shot('02-01', 1, 5_500)],
        },
      ],
    });
    expect(caseShots(caseViews(blocked)[1]!).map((s) => s.role)).toEqual(['actual']);
  });
});

describe('the evaluation', () => {
  const findings: Findings = {
    headline: 'Mostly working, with one blocker.',
    fixes: [
      { title: 'Tidy the list', severity: 'low', caseIds: ['open'], why: 'It looks cramped.' },
      { title: 'Save the new title', severity: 'high', caseIds: ['rename'], why: 'It is lost.' },
    ],
    cases: [],
  };

  it("is the agent's verdict and fixes, with the code's counts under it", () => {
    const evaluation = evaluationOf(reportBundleOf(job, ledger, { findings }));
    expect(evaluation.verdict).toBe('Mostly working, with one blocker.');
    expect(evaluation.byAgent).toBe(true);
    expect(evaluation.counts).toBe('1 of 3 cases passed');
    // Issues most severe first; the one to fix first is the agent's own first.
    expect(evaluation.issues.map((i) => i.title)).toEqual(['Save the new title', 'Tidy the list']);
    expect(evaluation.fixFirst).toEqual({ title: 'Tidy the list', why: 'It looks cramped.' });
  });

  it('without a write-up, is made from the counts alone', () => {
    expect(evaluationOf(bundle)).toEqual({
      verdict: '1 of 3 cases passed',
      byAgent: false,
      counts: '1 failed, 1 not verified, 1 passed.',
      issues: [],
      fixFirst: undefined,
    });
    // A write-up with nothing to fix has no "fix first".
    expect(
      evaluationOf(reportBundleOf(job, ledger, { findings: { ...findings, fixes: [] } })).fixFirst,
    ).toBeUndefined();
  });
});
