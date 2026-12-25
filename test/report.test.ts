import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { annotationPage } from '../src/browser-playwright/annotate.js';
import {
  elementBoxes,
  labelArea,
  type LabelPlace,
  outsetBox,
  placeLabels,
} from '../src/core/index.js';
import {
  BUG_DARK,
  BUG_GIF_ON_DARK,
  BUG_GIF_ON_LIGHT,
  BUG_LIME,
  bugStill,
} from '../packages/core/src/report/bug.js';
import { REPORT_CSP, REPORT_SCRIPT } from '../packages/core/src/report/html.js';
import {
  AssetBaseUrl,
  renderHtmlReport,
  renderPrSummary,
  renderWalkthrough,
} from '../src/report/index.js';
import { Schema } from 'effect';
import { base64, sha256 } from '../packages/core/src/report/sha256.js';
import {
  CROP_NARROW,
  CROP_WIDE,
  cropAround,
  durationOf,
  formatTime,
  formatTimecode,
  fragmentSeconds,
  idleStretches,
} from '../packages/core/src/report/view.js';
import { WALKTHROUGH_SCRIPT } from '../packages/core/src/report/walkthrough.js';
import {
  MARK_CLOSE,
  MARK_OPEN,
  REPORT_PLACEHOLDER,
} from '../packages/core/src/report/agent-copy.js';
import { menuBarStyles } from '../packages/core/src/report/menu-bar.js';
import { styles } from '../packages/core/src/report/styles.js';
import {
  type Box,
  type Candidate,
  type CaseLedger,
  type Findings,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
} from '../src/schema/index.js';
import { GOOGLE_FONTS_LINKS, withoutGoogleFontsLinks } from './web-fonts.js';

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

  it("leads an issue with a plain reason, the run's own folded under More info", () => {
    const said =
      'Looking for "already registered" after pressing Enter: The text did not appear within 5 s.';
    const plainPage = renderHtmlReport(
      reportBundleOf(job, {
        ...ledger,
        cases: ledger.cases.map((c) => (c.id === 'taken' ? { ...c, reason: said } : c)),
      }),
    );
    const issues = plainPage.slice(
      plainPage.indexOf('id="issues"'),
      plainPage.indexOf('</section>', plainPage.indexOf('id="issues"')),
    );
    expect(issues).toContain(
      '<p class="issue-reason">The text &quot;already registered&quot; did not appear on the page (waited 5 s).</p>',
    );
    expect(issues).toMatch(
      /<details class="more-info">\s*<summary>[\s\S]*?More info<\/summary>\s*<p class="more-text">Looking for &quot;already registered&quot; after pressing Enter: The text did not appear within 5 s\.<\/p>/,
    );
    // The screenshot is of the page as it was, as every one is: alone, it needs no label.
    expect(issues).not.toContain('<figcaption>Actual</figcaption>');
    // A reason worded as no step of this run words it is shown as it is, with nothing folded.
    const old = page.slice(page.indexOf('id="issues"'));
    expect(old).toContain(
      '<p class="issue-reason">Step 3 (expectText &quot;already registered&quot;): The text &quot;already registered&quot; did not appear.</p>',
    );
    expect(old.slice(0, old.indexOf('</article>'))).not.toContain('more-info');
  });

  it('shows the summary, what was asked, the target and every case with its status', () => {
    expect(page).toMatch(/^<!doctype html>/);
    expect(page).toContain('New users can sign up, and a taken email gets a clear error.');
    expect(page).not.toMatch(/summarized from case titles/i);
    expect(page).toContain('make sure signup still works after my refactor');
    expect(page).toContain('https://a.dev/');
    expect(page).toContain('Desktop');
    expect(page).toContain('12.5 s');
    for (const entry of ledger.cases) {
      const section = page.slice(page.indexOf(`id="case-${entry.id}"`));
      expect(section).toContain(entry.title);
      // Its status as an icon and in words, never color alone.
      const head = section.slice(0, section.indexOf('</h3>'));
      expect(head).toContain(`class="st s-${entry.status}"`);
      expect(head).toMatch(/Passed|Failed|Not verified/);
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

  it('shows uploads with their files, sizes and abouts, reloads, and non-default waits', () => {
    const uploadJob: JobRecord = {
      ...job,
      spec: {
        version: 1,
        url: 'https://a.dev/',
        cases: [
          {
            id: 'portfolio',
            title: 'A résumé becomes a portfolio',
            steps: [
              { action: 'goto', url: '/new', timeoutMs: 15_000 },
              {
                action: 'upload',
                target: { role: 'button', name: 'Upload' },
                files: [
                  { path: 'fixtures/resume.pdf', about: 'A 2-page <b>PDF</b> résumé' },
                  'fixtures/photo.png',
                ],
              },
              { action: 'expectText', text: 'Ready', timeoutMs: 120_000 },
              { action: 'reload', timeoutMs: 30_000 },
              { action: 'expectText', text: 'Ready', timeoutMs: 5_000 },
              { action: 'expectText', text: 'Shared', timeoutMs: 60_000 },
            ],
          },
        ],
      },
    };
    const uploadLedger: CaseLedger = {
      jobId: job.jobId,
      state: 'finished',
      cases: [
        {
          id: 'portfolio',
          title: 'A résumé becomes a portfolio',
          status: 'failed',
          step: 5,
          evidence: [],
          steps: [
            { index: 1, startMs: 0, endMs: 900 },
            {
              index: 2,
              startMs: 900,
              endMs: 1_400,
              files: [
                { name: 'resume.pdf', size: 24_576 },
                { name: 'photo.png', size: 900 },
              ],
            },
          ],
        },
      ],
    };
    const html = renderHtmlReport(reportBundleOf(uploadJob, uploadLedger));
    expect(html).toContain(
      'Upload <q class="value">resume.pdf, photo.png</q> to button <q class="value">Upload</q>',
    );
    expect(html).toMatch(
      /<code>resume\.pdf<\/code>\s*<span class="note">24 KB<\/span>: A 2-page &lt;b&gt;PDF&lt;\/b&gt; résumé/,
    );
    expect(html).toMatch(/<code>photo\.png<\/code>\s*<span class="note">900 B<\/span><\/span/);
    expect(html).toContain('Reload the page');
    expect(html).toContain('(waited up to 120 s)');
    expect(html).toContain('(waited up to 30 s)');
    // Not run yet: it would have waited; defaults are not mentioned.
    expect(html).toContain('(waits up to 60 s)');
    expect(html).not.toContain('up to 15 s');
    expect(html).not.toContain('up to 5 s');
  });

  it('writes frames, waits, scrolls and files that skip their type check as sentences', () => {
    const preview = { css: 'iframe.preview' };
    const framesJob: JobRecord = {
      ...job,
      spec: {
        version: 1,
        url: 'https://a.dev/',
        cases: [
          {
            id: 'preview',
            title: 'The preview shows the portfolio',
            steps: [
              { action: 'click', target: { frame: preview, text: 'Contact' } },
              {
                action: 'click',
                target: { frame: [preview, { label: 'Card' }], role: 'link', name: 'Mail' },
              },
              { action: 'waitFor', target: { css: '.restyling' }, state: 'detached' },
              { action: 'waitFor', target: { frame: preview, text: 'Ready' } },
              { action: 'scroll', to: 'bottom' },
              { action: 'scroll', by: 800, frame: preview },
              { action: 'scroll', by: -200 },
              { action: 'scroll', target: { frame: preview, text: 'Footer' } },
              { action: 'expectText', text: "Hi, I'm Nadia", frame: preview },
              {
                action: 'upload',
                target: { label: 'Résumé' },
                files: [
                  { path: 'fixtures/fake.pdf', about: 'Text named .pdf', allowMismatch: true },
                ],
              },
            ],
          },
        ],
      },
    };
    const html = renderHtmlReport(
      reportBundleOf(framesJob, {
        jobId: job.jobId,
        state: 'finished',
        cases: [{ id: 'preview', title: 'Preview', status: 'passed', evidence: [] }],
      }),
    );
    for (const sentence of [
      'Click text <q class="value">Contact</q> in the frame <code>iframe.preview</code>',
      'Click link <q class="value">Mail</q> in the frame labelled <q class="value">Card</q> in the frame <code>iframe.preview</code>',
      'Wait for the element matching <code>.restyling</code> to be gone from the page',
      'Wait for text <q class="value">Ready</q> in the frame <code>iframe.preview</code> to be visible',
      'Scroll to the bottom of the page',
      'Scroll down 800 px in the frame <code>iframe.preview</code>',
      'Scroll up 200 px',
      'Scroll to text <q class="value">Footer</q> in the frame <code>iframe.preview</code>',
      'Expect the text <q class="value">Hi, I&#39;m Nadia</q> to appear in the frame <code>iframe.preview</code>',
    ])
      expect(html).toContain(sentence);
    expect(html).toMatch(
      /<code>fake\.pdf<\/code>\s*<span class="note">\(type check skipped on purpose\)<\/span>: Text named \.pdf/,
    );
  });

  it('references screenshots by paths relative to the run folder', () => {
    expect(page).toContain('src="evidence/01/01-dashboard.png"');
    expect(page).toContain('src="evidence/02/01-step3-failed.png"');
    // The screenshot taken when a case stopped is its "Actual".
    expect(page).toMatch(/role-actual[^]*?evidence\/02\/01-step3-failed\.png/);
    // Captioned with the name the job gave it, not the file name.
    expect(page).toMatch(/<span class="cap">\s*<span>Dashboard<\/span>/);
    // Only the Share button links by absolute path: to the report server that served the page.
    expect(withoutGoogleFontsLinks(page)).not.toMatch(
      /(src|href)="(\/(?!\.screw-bugs\/share\/start\?)|[a-z]+:\/\/(?!a\.dev|screwbugs\.dev"|github\.com\/uxstudioteam\/))/,
    );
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
    expect(folders).toMatch(/role-actual[^]*?evidence\/taken\/step3-failed\.png/);
    expect(folders).toMatch(/<span class="cap">\s*<span>dashboard<\/span>/);
    // Before that, one flat folder.
    const flat = older({
      signup: ['evidence/signup-dashboard.png'],
      taken: ['evidence/taken-step3-failed.png'],
    });
    expect(flat).toMatch(/role-actual[^]*?evidence\/taken-step3-failed\.png/);
    expect(flat).toMatch(/<span class="cap">\s*<span>dashboard<\/span>/);
  });

  it('renders exactly the same page for the same run', async () => {
    await expect(page).toMatchFileSnapshot('__snapshots__/report.html');
  });

  it('is self-contained but for Geist from Google Fonts: one inline script allowed by its hash', () => {
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page).toContain(`<script>${REPORT_SCRIPT}</script>`);
    // The links are the favicon, inline, and Google Fonts': two preconnects and one stylesheet.
    expect(page.match(/<link/g)).toHaveLength(4);
    expect(page).toMatch(
      /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="data:image\/svg\+xml,/,
    );
    for (const link of GOOGLE_FONTS_LINKS) expect(page.split(link)).toHaveLength(2);
    const rest = withoutGoogleFontsLinks(page);
    expect(rest).not.toMatch(/(src|href)="[^"]*fonts\.(googleapis|gstatic)\.com/);
    expect(page).not.toContain('@import');
    expect(page).not.toContain('url(');
    // Links out only to the target, the website and the project's home; nothing loads from them.
    expect(rest).not.toMatch(
      /(src|href)="https?:\/\/(?!a\.dev|screwbugs\.dev"|github\.com\/uxstudioteam\/screw-bugs")/,
    );
    expect(page).not.toMatch(/src="https?:/);
    // The policy: from the network only Google Fonts' stylesheet and fonts, and posts to screw-bugs
    // Cloud for the Feedback button; images and video from the run folder; the script by the SHA-256
    // of its exact text.
    const hash = createHash('sha256').update(REPORT_SCRIPT).digest('base64');
    expect(REPORT_CSP).toBe(
      "default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; " +
        'connect-src https://screwbugs.dev; ' +
        "font-src https://fonts.gstatic.com; style-src 'unsafe-inline' https://fonts.googleapis.com; " +
        `script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`,
    );
    expect(REPORT_CSP.match(/https?:\/\/[^\s;]+/g)).toEqual([
      'https://screwbugs.dev',
      'https://fonts.gstatic.com',
      'https://fonts.googleapis.com',
    ]);
    expect(page).toContain(`content="${REPORT_CSP.replaceAll("'", '&#39;')}"`);
  });

  it('has a light and a dark theme, following the system unless the reader picks one', () => {
    // Without script: the system's choice, through the media query.
    expect(page).toContain('@media (prefers-color-scheme: dark) { :root:not([data-theme="light"])');
    // With script: the switch, hidden until the script shows it, sets data-theme.
    expect(page).toContain(':root[data-theme="dark"]');
    expect(page).toMatch(/<button\s+class="theme"\s+type="button"[^>]*hidden\s*>/);
    // It cycles light, dark and the system's, as the sign-in page's does.
    expect(REPORT_SCRIPT).toContain("T=['light','dark','system']");
    expect(REPORT_SCRIPT).toContain('themeCycle(b,K)');
    // The choice is kept where the browser allows, and a page from disk that forbids it still works.
    expect(REPORT_SCRIPT).toContain('if(key)try{localStorage.setItem(key,m)}catch(e){}');
    expect(REPORT_SCRIPT).toContain('try{theme=localStorage.getItem');
    // Both themes define every color the statuses, the accent and the text use.
    const [light, dark] = [
      page.slice(
        page.indexOf(':root {'),
        page.indexOf('@media (prefers-color-scheme', page.indexOf(':root {')),
      ),
      page.slice(page.indexOf(':root[data-theme="dark"]')),
    ];
    for (const token of [
      '--bg:',
      '--text:',
      '--muted:',
      '--pass:',
      '--fail:',
      '--fail-text:',
      '--accent:',
      '--accent-subtle:',
    ])
      for (const theme of [light, dark]) expect(theme).toContain(token);
  });

  it('names the theme button, which shows an icon per theme, and what it switches to', () => {
    expect(page).toMatch(
      /class="theme"\s+type="button"\s+aria-label="Theme from system\. Switch to light theme"\s+title="Theme from system"/,
    );
    for (const theme of ['system', 'light', 'dark'])
      expect(page).toMatch(new RegExp(`<span class="t-${theme}"><svg class="icon"`));
    for (const name of [
      "N={light:'Light theme',dark:'Dark theme',system:'Theme from system'}",
      "'. Switch to '",
    ])
      expect(REPORT_SCRIPT).toContain(name);
    expect(page).not.toMatch(/>(Light|Dark|Auto)<\/button/);
  });

  it('shows the animated bug of the page theme in the top bar, still where motion is reduced', () => {
    const brand = page.slice(
      page.indexOf('<a class="brand capsule"'),
      page.indexOf('class="when"'),
    );
    // One inline GIF per theme, decorative, at 3 device pixels per cell of its 15-cell grid on a 2x
    // screen, hard-edged on any.
    expect(brand).toContain(`src="${BUG_GIF_ON_LIGHT}"`);
    expect(brand).toContain(`src="${BUG_GIF_ON_DARK}"`);
    expect(BUG_GIF_ON_LIGHT).toMatch(/^data:image\/gif;base64,R0lGODlh/);
    expect(BUG_GIF_ON_DARK).toMatch(/^data:image\/gif;base64,R0lGODlh/);
    expect(brand.match(/<img\s+src="data:image\/gif;base64,[^"]+"\s+alt=""\s*\/>/g)).toHaveLength(
      2,
    );
    expect(page).toContain('.bug { display: block; flex: none; width: 24px; height: 24px; }');
    // The bug and the wordmark link to the website, in a new tab, as on the sign-in page.
    expect(brand).toMatch(
      /^<a class="brand capsule" href="https:\/\/screwbugs\.dev" target="_blank" rel="noopener noreferrer"/,
    );
    // screw-bugs is in beta: the pill follows the name.
    expect(brand).toContain(
      '<span class="brand-name">screw bugs</span><span class="beta">Beta</span></a',
    );
    // On a phone the pill must not push the brand into the date: the walkthrough's bar hides it
    // with the name, and the report's lean bar keeps the bug and the pill without the name below
    // 480 px, then the bug alone below 380 px.
    expect(menuBarStyles).toContain(
      '.menubar.with-mid :is(.brand-name, .beta, .share-word) { position: absolute;',
    );
    expect(menuBarStyles).toMatch(
      /@media \(max-width: 479px\) \{\s*\.menubar\.lean \.brand-name \{ position: absolute;/,
    );
    expect(menuBarStyles).toMatch(
      /@media \(max-width: 379px\) \{\s*\.menubar\.lean :is\(\.brand-name, \.beta\) \{ position: absolute;/,
    );
    // With less motion, the first frame as an SVG in the GIF's color.
    for (const color of [BUG_DARK, BUG_LIME])
      expect(brand).toContain(
        `<source media="(prefers-reduced-motion: reduce)" srcset="${bugStill(color)}"`,
      );
    expect(decodeURIComponent(bugStill(BUG_LIME))).toContain(`fill="${BUG_LIME}"`);
    expect(bugStill(BUG_LIME)).not.toMatch(/\s/);
    // The dark bug shows in the dark theme, from the system or the reader's choice.
    expect(page).toContain(
      ':root:not([data-theme="light"]) :is(.bug-light, .gh-light) { display: none; } :root:not([data-theme="light"]) :is(.bug-dark, .gh-dark) { display: block; }',
    );
    expect(page).toContain(':root[data-theme="dark"] :is(.bug-dark, .gh-dark) { display: block; }');
    expect(page).toContain('image-rendering: pixelated');
  });

  it('opens the player in place: beside it a list of the cases as tall as the player block', () => {
    // Closed at first by the script, as a video card under Tests; open without script.
    expect(page).toMatch(/<section class="rp-stage" id="report-player" aria-label="Report video">/);
    expect(page.indexOf('id="tests"')).toBeLessThan(page.indexOf('id="report-player"'));
    expect(page.indexOf('id="report-player"')).toBeLessThan(page.indexOf('class="after"'));
    expect(REPORT_SCRIPT).toContain("stage.classList.add('closed','openable');openB.hidden=false;");
    const played = renderHtmlReport(written);
    expect(played).toMatch(
      /<button\s+type="button"\s+class="rp-open"\s+id="rp-open"\s+aria-label="Play report video"\s+hidden/,
    );
    expect(played).toContain('<p class="rp-watch" aria-hidden="true">Watch the report</p>');
    // A run with no video has no card to open: its cards show in full.
    expect(page).not.toContain('class="rp-watch"');
    expect(page).toContain('.rp-stage.closed :is(.rp-right, .controls, .nowplaying, .big-play');
    // Not a popup: the player on the left, the list beside it, exactly as tall as the player
    // block (its size contained), scrolling on its own.
    expect(page).not.toMatch(/<dialog[^>]*rp-stage/);
    expect(page).toContain(
      '.rp-stage:not(.closed) { display: grid; grid-template-columns: minmax(0, 1fr) 412px; gap: 32px; width: 1141px;',
    );
    // The player as large as the list leaves it, with its controls at most 80% of the view.
    expect(page).toContain(
      '.rp-stage.fit:not(.closed) .rp-sticky { --player-cap: calc(80dvh - var(--pb-ctl, 90px)); }',
    );
    // Fullscreen lifts the caps: it sizes the player itself.
    expect(page).toContain(
      '.rp:is(:fullscreen, .focus) .rp-stage.fit .rp-sticky { --player-cap: none; }',
    );
    expect(page).toContain('.rp-stage.fit:not(.closed) .rp-right { contain: size; }');
    expect(page).toContain(
      '.rp-stage.fit .rp-list { height: 100%; overflow-y: auto; overscroll-behavior: contain; }',
    );
    // Narrower, the list under the player, as tall as the view leaves under the top bar.
    expect(page).toContain(
      '.rp-stage.fit .rp-right { height: calc(100dvh - var(--bar) - var(--pb-h, 0px) - 36px);',
    );
    expect(REPORT_SCRIPT).toContain("stage.style.setProperty('--pb-h',");
    expect(page).toMatch(
      /<div class="rp-list" id="rp-list" role="region" aria-label="Tests" tabindex="0">/,
    );
    // A collapse button at the end of the controls, and Esc, close it again.
    expect(played).toMatch(/class="rp-close"\s+id="rp-close"\s+aria-label="Close the player"/);
    expect(REPORT_SCRIPT).toContain(
      "d.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&!fs&&isOpen()",
    );
    // Narrower, the player gives up height so the list keeps its least under it.
    expect(page).toContain(
      '.rp-stage.fit .rp-sticky { --player-cap: max(140px, calc(100dvh - var(--bar) - 36px - 160px - var(--pb-rest, 150px))); }',
    );
    // The player's window keeps the recording's shape.
    expect(page).toContain(
      '.rp-sticky .window { width: min(var(--win-cap), calc((100cqh - var(--win-h)) * var(--arw, 1.6) + var(--win-w))); margin: 0 auto; }',
    );
  });

  it('keeps the top bar on top and fades the list of cases only where cards are cut off', () => {
    expect(page).toMatch(/\.menubar \{ position: sticky; top: 0; z-index: 10;/);
    expect(page).toContain('.menubar.solid { background: var(--bg); }');
    expect(page).toMatch(/<header class="menubar with-mid solid lean">/);
    // --bar is the bar's own height: 56 px, 72 px from 768 px wide.
    expect(page).toContain('--bar: 56px;');
    expect(page).toContain('@media (min-width: 768px) { :root { --bar: 72px; } }');
    expect(page).toContain('.menubar { height: 72px; padding: 0 32px; }');
    expect(page).toContain('<div class="rp-fade top" aria-hidden="true"></div>');
    expect(page).toContain('<div class="rp-fade bottom" aria-hidden="true"></div>');
    expect(page).toMatch(/\.rp-fade \{[^}]*height: 64px; opacity: 0; pointer-events: none;/);
    expect(REPORT_SCRIPT).toContain(
      'const t=list.scrollTop>1,b=list.scrollTop+list.clientHeight<list.scrollHeight-1;',
    );
    expect(REPORT_SCRIPT).toContain('topEdge()');
  });

  it('sums the run up in a card: its length and device, the verdict, the prompt and its source', () => {
    const triggered = renderHtmlReport(
      reportBundleOf(
        {
          ...job,
          spec: {
            ...job.spec,
            trigger: {
              source: 'slack',
              prompt: 'check  signup\nafter my refactor',
              url: 'https://acme.slack.com/archives/C1/p1',
            },
          },
        },
        recorded,
      ),
    );
    const card = triggered.slice(
      triggered.indexOf('<aside class="sum"'),
      triggered.indexOf('</aside>'),
    );
    // Under the title in the page; beside the column on a wide window, the title then Issues.
    expect(triggered.indexOf('<h1>')).toBeLessThan(triggered.indexOf('<aside class="sum"'));
    expect(triggered).toContain(
      '.rp-top { display: grid; grid-template-columns: 260px 549px; grid-template-rows: auto 1fr; column-gap: 51px; width: 860px; margin-left: -311px;',
    );
    expect(triggered).toMatch(
      /\.rp-top > \.sum \{ position: sticky; top: calc\(var\(--bar\) \+ 24px\); grid-column: 1; grid-row: 1 \/ 3;/,
    );
    // It fades away only while its box overlaps the open player's: only where the script runs and
    // there is a player to open, never on a run with no video; never merely because the player is
    // open and in view (a short report on a tall window could not scroll it away again).
    expect(REPORT_SCRIPT).toContain("stage.classList.add('closed','openable')");
    expect(triggered).toContain(
      '.rp.sum-covered:has(.rp-stage.openable:not(.closed)) .rp-top > .sum { opacity: 0; visibility: hidden; }',
    );
    expect(REPORT_SCRIPT).toContain(
      "rp.classList.toggle('sum-covered',a.width>0&&a.height>0&&b.width>0&&b.height>0&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)",
    );
    expect(REPORT_SCRIPT).toContain('const soon=()=>{if(!raf)raf=requestAnimationFrame(cover)}');
    expect(REPORT_SCRIPT).not.toContain('player-seen');
    expect(REPORT_SCRIPT).not.toContain('sum-up');
    expect(triggered).not.toContain('class="rp-meta"');
    expect(triggered).not.toContain('class="trig');
    // Two pills of one style, then Summary (the verdict), Prompt (in italics) and the source.
    expect(card.match(/class="pill/g)).toHaveLength(2);
    expect(card).toMatch(/<p class="sum-k">Summary<\/p>\s*<p class="verdict" id="verdict">/);
    expect(card).toMatch(
      /<p class="sum-k">Prompt<\/p>\s*<div class="sum-prompt"><p class="sum-prompt-text">check {2}signup\nafter my refactor<\/p><\/div>/,
    );
    expect(triggered).toMatch(/\.sum-prompt-text \{[^}]*font-style: italic;/);
    expect(card).toMatch(
      /<a class="sum-src" href="https:\/\/acme\.slack\.com\/archives\/C1\/p1" target="_blank" rel="noopener noreferrer"\s*>/,
    );
    expect(card).toContain('fill="#36c5f0"');
    expect(card).toContain('<span>View on Slack</span>');
    // Its prompt is always in full, also on a narrower window once the card is open: never cut to
    // one line, nothing to tap.
    expect(triggered).not.toMatch(/\.sum-prompt-text \{[^}]*(nowrap|ellipsis)/);
    expect(REPORT_SCRIPT).not.toContain("d.querySelector('.sum-prompt')");
    // Narrower, it is folded to its address row by the script (open without it), with a button
    // that only the script shows; on a wide window the button never shows and it never folds.
    expect(card).toContain(
      '<button class="sum-tog" type="button" aria-expanded="true" aria-controls="sum-more" hidden>',
    );
    expect(card).toContain('<div class="sum-more" id="sum-more">');
    expect(card).not.toContain('class="sum folded"');
    expect(REPORT_SCRIPT).toContain('fold(true);sumB.hidden=false;');
    expect(triggered).toMatch(/@media \(min-width: 1236px\) \{\s*\.sum-tog \{ display: none; \}/);
    expect(triggered).toContain(
      '  .sum.folded .sum-more { grid-template-rows: 0fr; opacity: 0; visibility: hidden;',
    );
    expect(REPORT_SCRIPT).toContain("sum.classList.add('still');fold(true);");
    // Run details say it too.
    const details = triggered.slice(triggered.indexOf('id="details"'));
    expect(details).toMatch(
      /<dt>Started from<\/dt>\s*<dd><a href="https:\/\/acme\.slack\.com[^"]*"[^>]*\s*>Slack comment<\/a\s*><\/dd>/,
    );
    // A local agent's has no link; an older run shows its instructions; with neither, no prompt.
    const local = renderHtmlReport(
      reportBundleOf(
        { ...job, spec: { ...job.spec, trigger: { source: 'local-agent', prompt: 'Check it.' } } },
        recorded,
      ),
    );
    expect(local).toContain('<p class="sum-prompt-text">Check it.</p>');
    expect(local).not.toContain('class="sum-src"');
    const older = renderHtmlReport(
      reportBundleOf({ ...job, spec: { ...job.spec, instructions: 'Old request.' } }, recorded),
    );
    expect(older).toContain('<p class="sum-prompt-text">Old request.</p>');
    const none = renderHtmlReport(
      reportBundleOf({ ...job, spec: { version: 1, url: job.spec.url } }, recorded),
    );
    expect(none).not.toContain('class="sum-prompt"');
    // Only the divider under the tested address.
    expect(none.match(/class="sum-hr"/g)).toHaveLength(1);
    expect(none).toContain('<p class="sum-k">Summary</p>');
  });

  it('lists the tests compactly, each row opening the player at its case', () => {
    const tests = page.slice(page.indexOf('id="tests"'), page.indexOf('id="report-player"'));
    expect(page).toContain('<section class="block tests v4i" id="tests"');
    expect(tests).toMatch(/<p class="t-sum">/);
    expect(tests).toMatch(/<a\s+class="t-row s-passed"\s+href="#case-signup"\s+data-case="signup"/);
    expect(REPORT_SCRIPT).toContain(
      "setCurrent(c,go.matches('.t-row')&&playable(c)?'play':true,false)",
    );
    expect(page).toContain(':is(.case, .t-row).on .time { background: var(--accent);');
  });

  it('floats the walkthrough at the bottom right, staying there as the page scrolls', () => {
    const floating = renderHtmlReport({
      ...written,
      files: { ...written.files, walkthrough: 'walkthrough.html' },
    });
    expect(floating).toMatch(
      /<a class="float" href="walkthrough\.html" aria-label="Watch the walkthrough">/,
    );
    expect(page).not.toContain('class="float"');
    expect(page).toContain('.float { position: fixed; right: 24px; bottom: 24px;');
    expect(floating).toContain('<span class="narrow">Walkthrough</span>');
    expect(floating).toContain('class="float-btn play"');
    // Its picture is a screenshot: the page loads one video at a time.
    const float = floating.slice(floating.indexOf('<a class="float"'));
    expect(float.slice(0, float.indexOf('</a>'))).not.toContain('<video');
    expect(float.slice(0, float.indexOf('</a>'))).toMatch(
      /<img src="evidence\/[^"]+\.png" alt="" loading="lazy"/,
    );
    // It stays while the page scrolls, also on a phone.
    expect(REPORT_SCRIPT).not.toContain('.float');
    expect(page).not.toContain('.float.away');
    // It enters smoothly a moment after the page shows, filled backwards only; reduced motion
    // turns it off with every other animation.
    expect(page).toContain('.float { animation: float-in .7s var(--ease-out) .6s backwards; }');
    expect(page).toContain(
      '@keyframes float-in { from { opacity: 0; transform: translateY(32px) scale(.94); } }',
    );
    expect(page).toContain('animation: none !important');
    // Fullscreen leaves it out.
    expect(page).toContain('.fs:is(:fullscreen, .focus) .float { display: none !important; }');
  });

  it('floats "Check out the report" on the walkthrough, entering as the report\'s card does', () => {
    const walkthrough = renderWalkthrough(written);
    expect(walkthrough).toMatch(
      /<a class="float" href="report\.html" aria-label="Check out the report">/,
    );
    const float = walkthrough.slice(walkthrough.indexOf('<a class="float"'));
    const card = float.slice(0, float.indexOf('</a>'));
    expect(card).toContain('class="float-btn file-text"');
    expect(card).toContain('<span class="narrow">Report</span>');
    expect(card).toMatch(/<img src="evidence\/[^"]+\.png" alt="" loading="lazy"/);
    expect(walkthrough).toContain(
      '.float { animation: float-in .7s var(--ease-out) .6s backwards; }',
    );
    // It stays while the page scrolls, also on a phone.
    expect(WALKTHROUGH_SCRIPT).not.toContain('.float');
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
    expect(derived).toContain('(summarized from case titles)');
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
    return page.slice(from, page.indexOf('</article>', from));
  };

  it('leads with the agent headline under the code counts, and says whose is which in Run details', () => {
    expect(page).toMatch(
      /<p class="sum-k">Summary<\/p>\s*<p class="verdict" id="verdict">Signup works, but a taken email gets no error at all\.<\/p>/,
    );
    const details = page.slice(page.indexOf('id="details"'));
    expect(details).toMatch(
      /Statuses decided by code in a real\s+browser; the verdict, issues and areas not tested are the agent&#39;s write-up\./,
    );
    expect(page).not.toContain('has not submitted a write-up');
  });

  it("copies each issue for the reader's coding agent, and all of them at once", () => {
    const md = (id: string) => {
      const m = new RegExp(`<template id="${id}"\\s*>([\\s\\S]*?)</template\\s*>`).exec(page);
      return (m?.[1] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&amp;', '&');
    };
    // A lime button in each issue's footer, with its hint; a secondary one by the heading.
    expect(page).toMatch(
      /<button\s+type="button"\s+class="cp copy-agent"\s+data-copy="copy-fix-2"\s+aria-label="Copy issue 1 for agent"/,
    );
    expect(page).toContain(
      '<span class="copy-hint">Steps, timestamps and report link included</span>',
    );
    expect(page).toMatch(
      /class="cp copy-all"\s+data-copy="copy-all"\s+aria-label="Copy all issues for agent"/,
    );
    expect(page).toContain('<p class="sr" id="copy-said" aria-live="polite"></p>');
    // The most severe first, as Markdown: what, where, the steps, the evidence, the runner's own
    // error, the test and the report (its address filled in by the page's script).
    const taken = md('copy-fix-2');
    expect(taken).toMatch(
      /^## Show an error for a taken email\nUsers are stuck with no feedback\.\n\nWhere: https:\/\/a\.dev\/\nSteps to reproduce:\n1\. /,
    );
    expect(taken).toContain(
      '1. Go to `https://a.dev/`\n2. Fill the field labelled “Email” with “old@example.com”\n3. Press `Enter`',
    );
    expect(taken).toContain('Evidence:\n- ');
    expect(taken).toContain(`${MARK_OPEN}url:evidence/02/01-step3-failed.png${MARK_CLOSE}`);
    expect(taken).toContain(
      'Raw error: taken: Step 3 (expectText "already registered"): The text "already registered" did not appear.',
    );
    expect(
      taken.endsWith(`
Test: taken · Report: ${REPORT_PLACEHOLDER}`),
    ).toBe(true);
    const all = md('copy-all');
    expect(all.startsWith('# ')).toBe(true);
    expect(all).toContain(`Report: ${REPORT_PLACEHOLDER}`);
    expect(all.indexOf('## Show an error for a taken email')).toBeLessThan(
      all.indexOf('## Polish the dashboard greeting'),
    );
    expect(REPORT_SCRIPT).toContain(
      "u.search='';u.hash='';u.username='';u.password='';return u.href",
    );
    expect(REPORT_SCRIPT).toContain("l.textContent='Copied';b.classList.add('copied')");
    // Never a secret: what was typed into a password field, nor a URL's token.
    const secret = renderHtmlReport(
      reportBundleOf(
        {
          ...job,
          spec: {
            ...job.spec,
            url: 'https://a.dev/?token=s3cr3t',
            cases: job.spec.cases!.map((c) =>
              c.id === 'taken'
                ? {
                    ...c,
                    steps: [
                      { action: 'fill', target: { label: 'Password' }, value: 'hunter2' },
                      ...c.steps,
                    ],
                  }
                : c,
            ),
          },
        },
        recorded,
        { findings },
      ),
    );
    const copies = [...secret.matchAll(/<template id="copy-[^"]+"\s*>([\s\S]*?)<\/template\s*>/g)]
      .map((m) => m[1])
      .join('\n');
    expect(copies).toContain('Where: https://a.dev/?token=');
    expect(copies).not.toContain('s3cr3t');
    expect(copies).not.toContain('hunter2');
    // The run's own text is copied as it is: a placeholder's marks never come from it.
    const marked = renderHtmlReport(
      reportBundleOf(job, recorded, {
        findings: {
          ...findings,
          fixes: [
            {
              title: `See {{url:settings}} and ${MARK_OPEN}report${MARK_CLOSE}`,
              severity: 'high',
              caseIds: ['taken'],
              why: 'It breaks.',
            },
          ],
        },
      }),
    );
    const one = /<template id="copy-fix-1"\s*>([\s\S]*?)<\/template\s*>/.exec(marked)?.[1] ?? '';
    expect(one).toContain('## See {{url:settings}} and report');
    expect(one.split(MARK_OPEN).length).toBe(3);
    // A hosted page's file addresses are scrubbed inside their marks, which always stay whole.
    const hosted = renderHtmlReport(written, {
      assetBaseUrl: Schema.decodeUnknownSync(AssetBaseUrl)(
        'https://cdn.example/runs/%3Ftoken%3Dabc/',
      ),
      share: false,
    });
    const copy = /<template id="copy-fix-2"\s*>([\s\S]*?)<\/template\s*>/.exec(hosted)?.[1] ?? '';
    expect(copy).not.toContain('abc');
    expect(copy.split(MARK_OPEN).length).toBe(copy.split(MARK_CLOSE).length);
    expect(copy).toMatch(
      new RegExp(`${MARK_OPEN}url:https://cdn\\.example/[^${MARK_CLOSE}]*${MARK_CLOSE}`),
    );
  });

  it("keeps a fix's copy and a failed case's apart, whatever the case is called", () => {
    const clash = renderHtmlReport(
      reportBundleOf(
        {
          ...job,
          spec: {
            ...job.spec,
            cases: job.spec.cases!.map((c) => (c.id === 'taken' ? { ...c, id: '1' } : c)),
          },
        },
        {
          ...recorded,
          cases: recorded.cases.map((c) => (c.id === 'taken' ? { ...c, id: '1' } : c)),
        },
        {
          findings: {
            ...findings,
            fixes: [{ title: 'Greeting', severity: 'low', caseIds: ['signup'], why: 'Odd.' }],
          },
        },
      ),
    );
    expect(clash).toContain('<template id="copy-fix-1"');
    expect(clash).toContain('<template id="copy-case-1"');
    expect(clash.match(/<template id="copy-(fix|case)-1"/g)).toHaveLength(2);
    // Space on the cut prompt expands it, never opening the player instead.
    expect(REPORT_SCRIPT).toContain(
      "[role=slider],[role=button]')))return;e.preventDefault();go()",
    );
  });

  it('links every issue to the video, and says so when the run does not show it', () => {
    const issue = (of: string, n: number) => {
      const from = of.indexOf(`id="issue-${n}"`);
      return of.slice(from, of.indexOf('</article>', from));
    };
    const withFix = (fix: Partial<Findings['fixes'][number]>) =>
      issue(
        renderHtmlReport(
          reportBundleOf(job, recorded, {
            findings: { ...findings, fixes: [{ ...findings.fixes[0]!, ...fix }] },
          }),
        ),
        1,
      );
    const row = (card: string) => /<p class="issue-watch">([\s\S]*?)<\/p>/.exec(card)?.[1] ?? '';

    // Findings saved before a fix had to say what shows it: the test it names, from its start.
    const old = row(issue(page, 1));
    expect(old).toContain('Its test in the video');
    expect(old).toMatch(/<a\s+class="tc"\s+href="video\/session-1\.webm#t=0"/);
    expect(old).toContain(job.spec.cases![0]!.title);
    expect(issue(page, 1)).not.toContain('Not shown in this run');
    // A test that failed: from the step that decided it.
    expect(row(issue(page, 2))).toMatch(/href="video\/session-1\.webm#t=6\.3"/);

    // Only the video shows it: that moment.
    const video = row(withFix({ video: { caseId: 'signup', ms: 900 } }));
    expect(video).toContain('Shown in the video');
    expect(video).toMatch(/href="video\/session-1\.webm#t=0\.9"/);

    // No screenshot shows it then, so none of its test's is put there, nor in what is copied.
    const byTest = findings.fixes[1]!;
    expect(withFix(byTest)).toContain('class="ev-grid');
    const onlyVideo = withFix({ ...byTest, video: { caseId: byTest.caseIds[0]!, ms: 900 } });
    expect(onlyVideo).not.toContain('class="ev-grid');
    expect(onlyVideo).not.toContain('.png');

    // A session whose video was not saved, or ended before that moment, has nothing to link to.
    const [session] = recorded.sessions!;
    const { video: _, ...unsaved } = session!;
    for (const gone of [unsaved, { ...session!, videoDurationMs: 500 }]) {
      const card = issue(
        renderHtmlReport(reportBundleOf(job, { ...recorded, sessions: [gone] }, { findings })),
        2,
      );
      expect(card).toContain('class="issue-title"');
      expect(card).not.toContain('issue-watch');
      expect(card).not.toContain('in the video:');
    }

    // Nothing in the run shows it: the card says so, with how it was seen, and its test is only
    // the related one.
    const outside = withFix({ notShown: 'Measured by hand on a <slow> device.' });
    expect(outside).toMatch(
      /<p class="issue-outside">\s*<strong>Not shown in this run\.<\/strong> Measured by hand on a &lt;slow&gt; device\.\s*<\/p>/,
    );
    expect(row(outside)).toContain('Related test');
    expect(outside).not.toContain('class="ev-grid');
    const copied = /<template id="copy-fix-1"\s*>([\s\S]*?)<\/template\s*>/.exec(outside)![1]!;
    expect(copied).toContain('Not shown in this run: Measured by hand on a');
    expect(copied).toContain('Steps of the related test:');
    expect(copied).not.toContain('Steps to reproduce');

    // Evidence has its own time on each screenshot, so no second link.
    const withEvidence = (run: CaseLedger) =>
      renderHtmlReport(
        reportBundleOf(job, run, {
          findings: {
            ...findings,
            fixes: [
              {
                ...findings.fixes[1]!,
                caseIds: ['taken', 'signup'],
                evidence: [{ shot: '02-01', target: { label: 'Email' }, mark: 'red' }],
              },
            ],
          },
          marks: {
            '02-01': [
              {
                mark: 'red',
                target: 'label "Email"',
                box: { x: 128, y: 100, width: 256, height: 50 },
                fixes: [0],
              },
            ],
          },
        }),
      );
    const shown = issue(withEvidence(recorded), 1);
    expect(shown).toContain('class="ev-time"');
    expect(row(shown)).toBe('');
    // Unless the video of that screenshot's session was not saved: then the first of its tests
    // whose video was.
    const split = row(
      issue(
        withEvidence({
          ...recorded,
          sessions: [session!, { ...unsaved, number: 2 }],
          cases: recorded.cases.map((c) => (c.id === 'taken' ? { ...c, session: 2 } : c)),
        }),
        1,
      ),
    );
    expect(split).toContain('Its test in the video');
    expect(split).toMatch(/href="video\/session-1\.webm#t=0"/);

    // A failed test no fix names links to where it failed too.
    const alone = renderHtmlReport(reportBundleOf(job, recorded));
    const card = alone.slice(alone.indexOf('id="issue-taken"'));
    expect(row(card.slice(0, card.indexOf('</article>')))).toMatch(/#t=6\.3"/);
  });

  it('lists what to fix most severe first, linking to the cases with their real status', () => {
    const issues = page.slice(page.indexOf('id="issues"'), page.indexOf('id="tests"'));
    // Issues come first in the column, before the tests.
    expect(page.indexOf('id="issues"')).toBeLessThan(page.indexOf('id="tests"'));
    expect(issues.indexOf('Show an error for a taken email')).toBeLessThan(
      issues.indexOf('Polish the dashboard greeting'),
    );
    // Numbered in that order; the severity is said to screen readers only.
    expect(issues).toMatch(
      /<h3 class="issue-title">\s*1\. Show an error for a taken email<span class="sr"> \(High\)<\/span>/,
    );
    expect(issues).toMatch(/<h3 class="issue-title">\s*2\. Polish the dashboard greeting/);
    expect(issues).not.toContain('Fix first');
  });

  it('plays the session video from the case, and links timecodes that work without script', () => {
    const taken = section('taken');
    // One player for the page, at the first case; each case knows its place on the video.
    expect(page.match(/<video/g)).toHaveLength(1);
    // Paused at the case's start, it shows the page its goto had loaded by 0.9 s, not the blank
    // one before; playing starts at the case's start.
    expect(page).toMatch(/data-start="0"\s+src="video\/session-1.webm#t=0.9"/);
    expect(taken).toMatch(/data-s="1"\s+data-t0="5"\s+data-t1="12"/);
    // A key moment and every step: a link to the video at that time; the script seeks in place.
    expect(taken).toMatch(
      /<a\s+class="tc"\s+href="video\/session-1\.webm#t=6\.3"\s+data-s="1"\s+data-t="6\.3"[^>]*>0:06\.3<\/a\s*>\s*<span\s*>Waiting for the error/,
    );
    expect(taken).toContain('href="video/session-1.webm#t=5.4"');
    expect(page).toContain('Cases ran one after another, in job order, in one browser session');
  });

  it("shows the agent's did, worked and didn't, and flags what no step checked", () => {
    const taken = section('taken');
    expect(taken).toMatch(/class="writeup"[^]*?The agent's write-up/);
    expect(taken).toContain('Entered an email that is already registered and pressed Enter.');
    expect(taken).toContain('The form accepted the input.');
    expect(taken).toContain('No error message appeared.');
    expect(taken).toMatch(/Observed, not checked by a step[^]*?The submit button stays enabled/);
    // The status is the code's, whatever the agent wrote.
    expect(taken.slice(0, taken.indexOf('</h3>'))).toContain('class="st s-failed"');
  });

  it('draws marks over the untouched screenshot, toggled without script, and never guesses', () => {
    const taken = section('taken');
    expect(taken).toContain('src="evidence/02/01-step3-failed.png"');
    expect(taken).toMatch(/<input type="checkbox" class="mk-toggle" id="marks-02-01" checked/);
    expect(taken).toMatch(/<label class="mk-switch" for="marks-02-01"\s*>/);
    // The issue that names the case shows its Actual, zoomed in on the marks: the red box is
    // exactly over its element (x 128, y 100, 256 wide), as a share of the crop (x 0, y -10, 512
    // wide); its line is drawn outside it, by the styles.
    const issue = page.slice(
      page.indexOf('id="issue-2"'),
      page.indexOf('</article>', page.indexOf('id="issue-2"')),
    );
    expect(issue).toMatch(/class="frame zoom v-wide"[^>]*style="aspect-ratio:512 \/ 320"/);
    expect(issue).toMatch(
      /class="mk mk-red"\s+style="left:25%;top:28\.125%;width:50%;height:15\.625%"/,
    );
    // A narrow figure gets a crop of its own, which keeps its labels in it.
    expect(issue).toMatch(/class="frame zoom v-narrow"[^>]*style="aspect-ratio:512 \/ 400"/);
    // The case's own card shows its screenshots as a pile that opens the viewer at its Actual.
    // A button, never a link: a screenshot opens in the viewer, never in a tab.
    expect(taken).toMatch(
      /<button\s+type="button"\s+class="stack st-actual"[^>]*data-shot="0"[^>]*>\s*<img\s+src="evidence\/02\/01-step3-failed\.png"/,
    );
    expect(page).not.toMatch(/<a\s[^>]*class="(frame|stack)/);
    // The element the step acted on, drawn by code, dashed and labelled as the code's.
    expect(taken).toMatch(/class="mk mk-step"/);
    expect(taken).toContain('Step 3 acted on this element');
    // A highlight that could not be placed is said in words, with no box.
    expect(taken).toContain('not drawn: element not found on this screenshot');
    expect(taken.match(/class="mk mk-green/g)).toBeNull();
  });

  it("shows a fix's evidence from two cases side by side, with every mark on those shots", () => {
    const compared = renderHtmlReport(
      reportBundleOf(job, recorded, {
        findings: {
          ...findings,
          fixes: [
            {
              title: 'The greeting and the error disagree',
              severity: 'medium',
              caseIds: ['taken', 'signup'],
              why: 'One says welcome, the other nothing.',
              evidence: [
                {
                  shot: '02-01',
                  target: { label: 'Email' },
                  mark: 'red',
                  note: 'No error here',
                },
                {
                  shot: '01-01',
                  target: { role: 'img', name: 'Banner' },
                  mark: 'green',
                  note: 'Banner text',
                  region: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
                },
              ],
            },
          ],
          notTested: [{ what: 'Signing in after', why: 'It never got there.', caseId: 'later' }],
        },
        marks: {
          '02-01': [
            {
              mark: 'red',
              target: 'label "Email"',
              note: 'No error next to the field',
              box: { x: 128, y: 100, width: 256, height: 50 },
              fixes: [0],
            },
            {
              mark: 'green',
              target: 'text "Gone"',
              box: { x: 600, y: 600, width: 80, height: 20 },
            },
          ],
          '01-01': [
            {
              mark: 'green',
              target: 'img "Banner"',
              box: { x: 200, y: 400, width: 400, height: 200 },
              part: { x: 400, y: 500, width: 200, height: 100 },
              fixes: [0],
            },
          ],
        },
      }),
    );
    const issue = compared.slice(
      compared.indexOf('id="issue-1"'),
      compared.indexOf('</article>', compared.indexOf('id="issue-1"')),
    );
    // Two figures side by side, in the order the agent gave them, each captioned with its note
    // and the case it is from, and opening the viewer at its place among the issue's shots.
    expect(issue).toContain('class="ev-grid two"');
    const figures = issue.match(/<figure class="shot ev[^"]*">/g);
    expect(figures).toEqual(['<figure class="shot ev ev-red">', '<figure class="shot ev">']);
    expect(issue.indexOf('No error here')).toBeLessThan(issue.indexOf('Banner text'));
    expect(issue).toMatch(
      /<span class="ev-cap"\s*>No error here<\/span\s*><span class="ev-case">A taken email gets an error</,
    );
    // Each one says when it was taken, as a timecode that plays the video from there.
    expect(issue).toMatch(/<span class="ev-time"><a\s+class="tc"[^>]*data-t="[\d.]+"/);
    expect(issue).toMatch(
      /class="frame zoom"[^>]*data-shot="0"[^]*class="frame zoom"[^>]*data-shot="1"/,
    );
    // Both shots' frames are cut to the image's own shape, so they line up.
    expect(issue).toMatch(/class="frame zoom"[^>]*style="aspect-ratio:\d+ \/ \d+"/);
    // The lazy images need their original dimensions before WebKit can see them in the crop.
    const previews =
      issue.slice(0, issue.indexOf('<template class="shots"')).match(/<img\b[^>]+>/g) ?? [];
    expect(previews).toHaveLength(2);
    expect(previews[0]).toMatch(/loading="lazy"\s+width="1280" height="1000"/);
    expect(previews[1]).toMatch(/loading="lazy"\s+width="1280" height="2000"/);
    // The case's other highlight on that shot is drawn too: every mark on it, numbered.
    expect(issue).toMatch(/class="mk mk-red"[^>]*>\s*<span[^>]*>1<\/span/);
    // A region: its part marked, with the whole element dashed around it.
    expect(issue).toMatch(/class="mk-el mk-green"/);
    // The viewer steps through the issue's own shots, with their legends.
    expect(issue).toMatch(/<template class="shots"[^]*01-step3-failed[^]*01-dashboard/);
    expect(issue).toContain('(part of img &quot;Banner&quot;)');
    // A case that could not finish is under "What I didn't check", with the area it left out.
    const unchecked = compared.slice(
      compared.indexOf('id="not-tested"'),
      compared.indexOf('id="details"'),
    );
    expect(unchecked).toMatch(
      /id="skip-later"[^]*Never reached[^]*Left untested<\/span> Signing in after/,
    );
    expect(unchecked).toMatch(/href="#case-later"\s*>Because “Never reached” did not finish/);
  });

  it('names on each case the issues found in it, numbered and linked as Issues lists them', () => {
    // Issues lists the high fix (the findings' second, `#issue-2`) first, as issue 1.
    const taken = section('taken');
    expect(taken).toMatch(
      /<ul class="case-issues"[^>]*>\s*<li>\s*<a class="case-issue"\s+href="#issue-2"\s*><span class="ci-n">Issue 1<\/span\s*><span class="ci-t">Show an error for a taken email<\/span>/,
    );
    // A case that passed its checks says so too.
    const signup = section('signup');
    expect(signup).toMatch(
      /<a class="case-issue"\s+href="#issue-1"\s*><span class="ci-n">Issue 2<\/span\s*><span class="ci-t">Polish the dashboard greeting<\/span>/,
    );
    expect(section('later')).not.toContain('case-issues');
    // So does each case's row in Tests.
    const tests = page.slice(page.indexOf('id="tests"'), page.indexOf('id="report-player"'));
    expect(tests).toMatch(/data-case="taken"[^]*?<span class="t-issues"\s*>Issue 1<\/span\s*>/);
    expect(tests).toMatch(/data-case="signup"[^]*?<span class="t-issues"\s*>Issue 2<\/span\s*>/);
    expect(tests.match(/class="t-issues"/g)).toHaveLength(2);
    // A case that passed its checks but has an issue gets a warning sign after its check, on its
    // card and its row, kept with it as one item (a phone's Tests row places them as one); a case
    // that failed does not (its status already says so).
    const warning =
      /<span class="st-pair"\s*><span class="st s-passed"[^]*?<\/span\s*><span\s+class="st-warn"\s+role="img"\s+aria-label="Unrelated issue found"\s+title="Unrelated issue found"/;
    expect(signup).toMatch(warning);
    expect(taken).not.toContain('st-warn');
    expect(tests.slice(tests.indexOf('data-case="signup"'))).toMatch(warning);
    expect(tests.match(/class="st-warn"/g)).toHaveLength(1);
    expect(section('later')).not.toContain('st-warn');
  });

  it('names an issue on a case only its evidence shows, and on the step that showed it', () => {
    const shown = renderHtmlReport(
      reportBundleOf(job, recorded, {
        findings: {
          ...findings,
          fixes: [
            {
              title: 'The form overflows the card',
              severity: 'medium',
              caseIds: ['signup'],
              why: 'A long value stretches it.',
              evidence: [{ shot: '02-01', target: { label: 'Email' }, mark: 'red' }],
            },
          ],
        },
        marks: {
          '02-01': [
            {
              mark: 'red',
              target: 'label "Email"',
              box: { x: 128, y: 100, width: 256, height: 50 },
              fixes: [0],
            },
          ],
        },
      }),
    );
    const card = (id: string) => {
      const from = shown.indexOf(`id="case-${id}"`);
      return shown.slice(from, shown.indexOf('</article>', from));
    };
    // Named by the fix, and shown by its evidence: both cases link it.
    expect(card('signup')).toMatch(/class="case-issue"\s+href="#issue-1"/);
    const taken = card('taken');
    expect(taken).toMatch(/class="case-issue"\s+href="#issue-1"/);
    // The step whose screenshot is the evidence (step 3) carries it, and no other step does.
    expect(taken.match(/class="step-issue"/g)).toHaveLength(1);
    expect(taken).toMatch(
      /<span class="step-n">3<\/span>[^]*?<a class="step-issue"\s+href="#issue-1"\s*>Issue 1<\/a>[^]*?<\/li>/,
    );
    expect(taken.slice(0, taken.indexOf('<span class="step-n">3</span>'))).not.toContain(
      'step-issue',
    );
  });

  it('says in words, instead of drawing it, when the element a step acted on is off the image', () => {
    const offImage = (shot: Record<string, unknown>) => {
      const cases = recorded.cases.map((c) =>
        c.id === 'taken' ? { ...c, shots: c.shots!.map((s) => ({ ...s, ...shot })) } : c,
      );
      const html = renderHtmlReport(reportBundleOf(job, { ...recorded, cases }));
      const from = html.indexOf('id="case-taken"');
      return html.slice(from, html.indexOf('</article>', from));
    };
    const notDrawn =
      'Step 3 acted on an element not drawn here <span class="note">(code; not drawn: the element was outside this screenshot)</span>';
    // Recorded so by the run.
    const said = offImage({
      target: undefined,
      targetProblem: 'the element was outside this screenshot',
    });
    expect(said).toContain(notDrawn);
    expect(said).not.toMatch(/class="mk mk-step"/);
    // A run from before that recorded the box anyway, below the image.
    const old = offImage({ target: { x: 100, y: 1200, width: 300, height: 40 } });
    expect(old).toContain(notDrawn);
    expect(old).not.toMatch(/class="mk mk-step"/);
    expect(old).not.toContain('Step 3 acted on this element');
  });

  it('says in words when a screenshot or the video cannot load, with or without script', () => {
    const taken = section('taken');
    // Every screenshot frame holds the words under its image, so they show only if it fails;
    // until the script finds that, they are kept from screen readers.
    const frames = page.match(/class="frame[^"]*"[^>]*>[^]*?<img\s+src="[^"]+"/g) ?? [];
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      const src = /<img\s+src="([^"]+)"/.exec(frame)![1]!;
      expect(frame).toMatch(
        new RegExp(
          `<span class="unloaded" aria-hidden="true"\\s*><strong>Screenshot didn't load:</strong> <code>${src.replaceAll('.', '\\.')}</code>\\. Open this report from its run folder in a browser\\.</span\\s*><img`,
        ),
      );
    }
    // The file path under each screenshot is a link to it.
    expect(taken).toMatch(
      /<a class="file" href="evidence\/02\/01-step3-failed\.png" target="_blank" rel="noopener"\s*>evidence\/02\/01-step3-failed\.png<\/a\s*>/,
    );
    // The video's words are hidden until the script finds it cannot load; they keep its link.
    expect(page).toMatch(
      /<p class="unloaded-video" id="rp-unloaded" hidden>\s*<strong>Video didn't load:<\/strong> <a href="video\/session-1\.webm">video\/session-1\.webm<\/a>\. Open this page\s+from its run folder in a browser, or open the file\s+directly\.<span class="fix-video"\s*><button type="button" class="fix-copy" id="rp-fix">\s*Copy a prompt for your coding agent<\/button\s*><span class="fix-done" role="status"><\/span\s*><textarea[^>]*data-template="The screw-bugs video of run [^"]+"[^>]*hidden\s*><\/textarea>\s*<\/span>\s*<\/p>/,
    );
    expect(page).toMatch(/<a class="file" href="video\/session-1\.webm">/);
    // Distinct from a video the run itself found missing or incomplete.
    expect(page).not.toContain('Video missing or incomplete');
    // The script listens for errors as they happen (they do not bubble, so in the capture phase),
    // looks for images that failed before it ran and hides the boxes; a video that fails shows
    // its words in the player's place.
    expect(REPORT_SCRIPT).toContain("d.addEventListener('error',");
    expect(REPORT_SCRIPT).toContain("t.matches('figure img,.stack img'))badImg(t)},true)");
    expect(REPORT_SCRIPT).toContain('i.complete&&i.naturalWidth===0');
    expect(REPORT_SCRIPT).toContain(
      "v.addEventListener('error',bad);if(v.error)queueMicrotask(bad)",
    );
    expect(styles).toContain('.broken .frame > img, .broken .mk { display: none; }');
    expect(styles).toContain('.player.broken .screen { display: none; }');
  });

  it('has one player, which works without script and is never covered by its controls', () => {
    // One video for the page, so one connection at most on a server without range requests:
    // it can never starve the screenshots.
    const videos = page.match(/<video[^>]*>/g)!;
    expect(videos).toHaveLength(1);
    expect(videos[0]).toContain('preload="metadata"');
    // Without script, the browser's own controls; the script swaps in the page's, under it.
    expect(videos[0]).toMatch(/\scontrols\s/);
    expect(page).toMatch(/<div class="controls" id="rp-controls" hidden>/);
    expect(REPORT_SCRIPT).toContain("v.removeAttribute('controls');c.hidden=false");
    // The scrubber is a slider with a segment per case, the speeds and switches are buttons.
    expect(page).toMatch(/class="scrub"\s+role="slider"\s+tabindex="0"/);
    expect(page).toMatch(/class="seg s-failed"\s+data-case="taken"/);
    expect(page).toMatch(/data-rate="0.5"\s+aria-pressed="false"/);
    expect(page).toMatch(/id="rp-loop"\s+aria-pressed="false"/);
    // The case playing now is announced.
    expect(page).toMatch(/class="nowplaying" id="rp-now" aria-live="polite"/);
  });

  it('offers "Skip inactive", as the walkthrough does, and marks what it skips', () => {
    const idle = idleStretches(written);
    expect(idle.length).toBeGreaterThan(0);
    // On by default, beside "Loop case"; remembered with the walkthrough's switch.
    expect(page).toMatch(/id="rp-skip"\s+aria-pressed="true"/);
    expect(REPORT_SCRIPT).toContain("const sk='screw-bugs-skip'");
    expect(WALKTHROUGH_SCRIPT).toContain("const sk='screw-bugs-skip'");
    // Each stretch is marked on its session's track, over the case segments.
    const g = idle[0]!;
    expect(page).toMatch(
      new RegExp(
        `class="idle"\\s+data-a="${fragmentSeconds(g.fromMs)}"\\s+data-b="${fragmentSeconds(g.toMs)}"`,
      ),
    );
    // A stretch past the end of the case being looped starts the case again instead.
    expect(REPORT_SCRIPT).toContain('if(lp&&lastT<x[1]&&to>=x[1]-0.03)to=x[0]');
    // A run where nothing stood idle has no switch.
    const busy = renderHtmlReport(reportBundleOf(job, { ...ledger, sessions: [] }));
    expect(busy).not.toContain('id="rp-skip"');
  });

  it('goes fullscreen as the walkthrough does: the whole page, the step playing now under the video', () => {
    // The page, not only the video, with the walkthrough's layout (the shared \`.fs\` styles).
    expect(page).toContain('<div class="rp fs device-desktop"');
    expect(page).toContain('<main class="rp-main fs-main">');
    expect(page).toContain('<div class="rp-sticky fs-stage">');
    expect(REPORT_SCRIPT).toContain("full:d.querySelector('.rp'),");
    expect(page).toContain('.fs:is(:fullscreen, .focus) .fs-main { display: block;');
    expect(page.indexOf('.fs-cap, .fs-ico, .fs-close { display: none; }')).toBeGreaterThan(
      page.indexOf('.rp-sticky .controls { width: 100%; }'),
    );
    // On a wide screen in the browser's window, as the walkthrough's.
    expect(REPORT_SCRIPT).toContain("inPage:()=>matchMedia('(min-width: 901px)').matches,");
    expect(WALKTHROUGH_SCRIPT).toContain("inPage:()=>matchMedia('(min-width: 901px)').matches,");
    // The cases and the case playing now stay out; the controls (Loop case, Skip inactive) stay.
    expect(page).toContain(
      '.rp:is(:fullscreen, .focus) :is(.rp-col > :not(.rp-stage), .rp-right, .nowplaying, .video-notes, .rp-watch, .rp-close) { display: none !important; }',
    );
    // The caption is in the window, filled from the steps the run did, checks left out.
    expect(page).toMatch(/<div class="screen">[\s\S]*<p class="fs-cap" id="rp-cap" hidden><\/p>/);
    const caps = /<template id="rp-steps"\s*>([\s\S]*?)<\/template\s*>/.exec(page)?.[1] ?? '';
    expect(caps).toMatch(/<span\s+data-s="1"\s+data-t="[\d.]+"/);
    expect(caps).not.toMatch(/>Expect /);
    expect(REPORT_SCRIPT).toContain('if(a!==said){said=a;caption(cap,a)}');
    // The list never scrolls while fullscreen hides it; leaving shows the case playing.
    expect(REPORT_SCRIPT).toContain('if(fs||!list||!isOpen()||!list.clientHeight)return;');
    expect(REPORT_SCRIPT).toContain('if(cur&&cur!==was.c)toCard(cur)');
  });

  it('counts what was not tested in its fold, and never says all passed then', () => {
    const allPassed: CaseLedger = {
      ...recorded,
      cases: recorded.cases.map((c) => ({ ...c, status: 'passed' as const })),
    };
    const gaps = renderHtmlReport(
      reportBundleOf(job, allPassed, {
        findings: {
          ...findings,
          notTested: [
            { what: 'Exporting a portfolio', why: 'It needs a paid account.' },
            { what: 'Mobile layout', why: 'The run used a desktop browser only.' },
            { what: 'Signing in with Google', why: 'No test account.' },
          ],
        },
      }),
    );
    expect(gaps).toMatch(/<\/span>3 passed<\/span>/);
    expect(gaps).not.toContain('All 3 cases passed');
    const block = gaps.slice(gaps.indexOf('id="not-tested"'), gaps.indexOf('id="next"'));
    // Its own fold, "What I didn't check", the first one after the tests, closed.
    expect(gaps.indexOf('id="tests"')).toBeLessThan(gaps.indexOf('id="not-tested"'));
    expect(gaps.indexOf('id="not-tested"')).toBeLessThan(gaps.indexOf('id="next"'));
    expect(gaps).toContain('<details class="fold" id="not-tested">');
    expect(block).toMatch(/What I didn't check <span class="n">\(3\)<\/span>/);
    expect(block).toMatch(
      /<li>\s*<strong>Exporting a portfolio<\/strong> <span class="why">It needs a paid account\.<\/span>\s*<\/li>/,
    );
    // Without any, a run whose cases all passed says so, as before.
    const none = renderHtmlReport(reportBundleOf(job, allPassed, { findings }));
    expect(none).toMatch(/<\/span>3 passed<\/span>/);
    expect(none).not.toContain('id="not-tested"');
    // One area is one.
    const one = renderHtmlReport(
      reportBundleOf(job, allPassed, {
        findings: { ...findings, notTested: [{ what: 'Billing', why: 'Out of scope.' }] },
      }),
    );
    expect(one).toMatch(/What I didn't check <span class="n">\(1\)<\/span>/);
    // The PR summary says the same, and lists them as the agent's.
    const markdown = renderPrSummary(
      reportBundleOf(job, allPassed, {
        findings: { ...findings, notTested: [{ what: 'Billing', why: 'Out of scope.' }] },
      }),
    );
    expect(markdown).toContain(
      "**Code decided:** 3 of 3 cases passed · 1 area not tested. _The headline, fixes and what was not tested are the agent's write-up._",
    );
    expect(markdown).toContain(
      "#### Not tested _(agent's write-up)_\n\n- **Billing:** Out of scope.",
    );
  });

  it('says in the legend when other matches were left out as not on the screenshot', () => {
    const ignoring = renderHtmlReport(
      reportBundleOf(job, recorded, {
        findings,
        marks: {
          '02-01': [
            {
              mark: 'red',
              target: 'button "Save"',
              box: { x: 128, y: 100, width: 256, height: 50 },
              ignored: '1 more match outside this screenshot was ignored',
            },
          ],
        },
      }),
    );
    expect(ignoring).toMatch(
      /\(button &quot;Save&quot;; 1 more match outside this screenshot was ignored\)/,
    );
  });

  it('lists the next tests as the agent wrote them', () => {
    expect(page).toMatch(/What to test next[^]*?A taken email in another letter case/);
  });

  it('renders from run data alone when no write-up was submitted', () => {
    const plain = renderHtmlReport(reportBundleOf(job, recorded));
    expect(plain).not.toContain('class="issues"');
    expect(plain).not.toContain('class="fix-first"');
    expect(plain).not.toMatch(/agent's write-up/i);
    // The verdict is the code's counts, and Tests counts each status.
    expect(plain).toContain('<p class="verdict" id="verdict">1 of 3 cases passed</p>');
    for (const count of ['1 passed', '1 failed', '1 not verified'])
      expect(plain).toContain(`</span>${count}</span>`);
    expect(plain).toContain('The agent has not submitted a write-up for this run.');
    expect(plain).toMatch(/data-start="0"\s+src="video\/session-1.webm#t=0.9"/);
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
    expect(missing).toMatch(/<span class="tc off">0:06\.3<\/span>/);
    const plain = renderHtmlReport(reportBundleOf(job, recorded));
    const statusesOf = (html: string) =>
      html.slice(html.indexOf('<section class="cases"')).match(/class="st s-[a-z_]+"/g);
    for (const html of [broken, missing]) expect(statusesOf(html)).toEqual(statusesOf(plain));
  });

  it('formats timecodes as people read them, to a tenth of a second', () => {
    expect(formatTimecode(0)).toBe('0:00.0');
    expect(formatTimecode(240)).toBe('0:00.2');
    expect(formatTimecode(6_300)).toBe('0:06.3');
    expect(formatTimecode(65_449)).toBe('1:05.4');
    expect(formatTimecode(3_723_400)).toBe('1:02:03.4');
    // Rounding carries into the seconds, minutes and hours.
    expect(formatTimecode(59_960)).toBe('1:00.0');
    expect(formatTimecode(9_951)).toBe('0:10.0');
    expect(formatTimecode(3_599_950)).toBe('1:00:00.0');
    expect(formatTimecode(-50)).toBe('0:00.0');
  });

  it('seeks to the precise time, in seconds with decimals', () => {
    expect(fragmentSeconds(6_300)).toBe('6.3');
    expect(fragmentSeconds(59_960)).toBe('59.96');
    expect(fragmentSeconds(1_234)).toBe('1.234');
    expect(fragmentSeconds(5_000)).toBe('5');
    expect(fragmentSeconds(-10)).toBe('0');
    const quick = renderHtmlReport(
      reportBundleOf(job, {
        ...recorded,
        cases: [
          recorded.cases[0]!,
          {
            ...recorded.cases[1]!,
            steps: [{ index: 1, startMs: 5_240, endMs: 5_300 }],
          },
          recorded.cases[2]!,
        ],
      }),
    );
    expect(quick).toMatch(
      /href="video\/session-1\.webm#t=5\.24"\s+data-s="1"\s+data-t="5\.24"[^>]*>0:05\.2</,
    );
    // The case's range on the player's clock, to the second.
    expect(quick).toMatch(/<span class="sr">Plays <\/span>0:05–0:12<\/span/);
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
      '| A taken email gets an error | ❌ Failed | Step 3 (expectText "already registered"): The text "already registered" did not appear. | 0:06.3 |',
    );
    expect(markdown).toContain(
      'Video: `.screw-bugs/runs/20261029-104857-3f9a/video/session-1.webm`',
    );
    expect(markdown).toContain(
      '- `.screw-bugs/runs/20261029-104857-3f9a/annotated/02-01.png` (case `taken`)',
    );
  });
});

describe('labels on drawn boxes', () => {
  const frame = { width: 1280, height: 800 };
  const label = { width: 60, height: 20 };
  const gap = 6;
  const areaOf = (box: Box, place: LabelPlace) => labelArea(box, label, place, gap);
  const inFrame = (a: Box) =>
    a.x >= 0 && a.y >= 0 && a.x + a.width <= frame.width && a.y + a.height <= frame.height;
  const overlaps = (a: Box, b: Box) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it('puts a label above its box, outside it, when there is room', () => {
    const box = { x: 400, y: 300, width: 120, height: 40 };
    const [place] = placeLabels(frame, [{ box, label }], gap);
    expect(place).toEqual({ spot: 'above-start', shift: 0 });
    expect(overlaps(areaOf(box, place!), box)).toBe(false);
  });

  it('flips below at the top edge, and lines up with the end at the right edge', () => {
    const top = { x: 400, y: 4, width: 120, height: 30 };
    const topRight = { x: 1250, y: 4, width: 26, height: 30 };
    const bottomRight = { x: 1250, y: 770, width: 26, height: 26 };
    const tall = { x: 1200, y: 0, width: 76, height: 800 };
    const places = [top, topRight, bottomRight, tall].map(
      (box) => placeLabels(frame, [{ box, label }], gap)[0]!,
    );
    expect(places.map((p) => p.spot)).toEqual(['below-start', 'below-end', 'above-end', 'left']);
    for (const [i, box] of [top, topRight, bottomRight, tall].entries()) {
      const area = areaOf(box, places[i]!);
      expect(inFrame(area)).toBe(true);
      expect(overlaps(area, box)).toBe(false);
    }
  });

  it('keeps the labels of two boxes on one element apart', () => {
    // A highlight and the step's box on the same nav link, at the top of the page.
    const link = { x: 600, y: 12, width: 40, height: 22 };
    const below = { x: 600, y: 300, width: 40, height: 22 };
    const placed = [link, below].map((box) => {
      const places = placeLabels(
        frame,
        [
          { box, label: { width: 22, height: 20 } },
          { box, label },
        ],
        gap,
      );
      const first = labelArea(box, { width: 22, height: 20 }, places[0]!, gap);
      const second = labelArea(box, label, places[1]!, gap);
      expect(overlaps(first, second)).toBe(false);
      for (const area of [first, second]) {
        expect(inFrame(area)).toBe(true);
        expect(overlaps(area, box)).toBe(false);
      }
      return places;
    });
    // Side by side in one row, on the side with room, rather than over the neighbouring text.
    expect(placed[0]).toEqual([
      { spot: 'below-start', shift: 0 },
      { spot: 'below-start', shift: 28 },
    ]);
    expect(placed[1]).toEqual([
      { spot: 'above-start', shift: 0 },
      { spot: 'above-start', shift: 28 },
    ]);
  });

  it('puts a label below first when asked, as the step label of a field, above when no room', () => {
    const field = { x: 400, y: 300, width: 300, height: 40 };
    const last = { x: 400, y: 770, width: 300, height: 26 };
    expect(placeLabels(frame, [{ box: field, label, prefer: 'below' }], gap)).toEqual([
      { spot: 'below-start', shift: 0 },
    ]);
    expect(placeLabels(frame, [{ box: last, label, prefer: 'below' }], gap)).toEqual([
      { spot: 'above-start', shift: 0 },
    ]);
  });

  it('goes inside its box only when no spot outside fits the image', () => {
    const whole = { x: 0, y: 0, width: 1280, height: 800 };
    expect(placeLabels(frame, [{ box: whole, label }], gap)).toEqual([
      { spot: 'inside', shift: 0 },
    ]);
  });

  describe('a field and its own label, both marked, one just above the other', () => {
    // A red box on the label "Name", 4px above a green box on its field; the step acted on the
    // field too. The boxes are drawn a little outside their elements, so they nearly touch.
    const name = { x: 400, y: 270, width: 52, height: 24 };
    const field = { x: 400, y: 298, width: 300, height: 40 };
    const number = { width: 22, height: 20 };
    const step = { width: 60, height: 20 };
    const place = (fieldBox = field, nameBox = name) =>
      placeLabels(
        frame,
        [
          { box: nameBox, label: number },
          { box: fieldBox, label: number },
          { box: fieldBox, label: step, prefer: 'below' },
        ],
        gap,
      );
    const areas = (places: ReadonlyArray<LabelPlace>, fieldBox = field, nameBox = name) => [
      labelArea(nameBox, number, places[0]!, gap),
      labelArea(fieldBox, number, places[1]!, gap),
      labelArea(fieldBox, step, places[2]!, gap),
    ];
    /** Whether a label lies in the rows between the two boxes. */
    const inGap = (area: Box, top: Box, bottom: Box) =>
      area.y < bottom.y && area.y + area.height > top.y + top.height;

    it('puts each label on the far side from the other box, never in the gap', () => {
      const places = place();
      expect(places).toEqual([
        { spot: 'above-start', shift: 0 },
        { spot: 'below-start', shift: 0 },
        { spot: 'below-start', shift: 28 },
      ]);
      const [first, second, third] = areas(places);
      for (const area of [first!, second!, third!]) {
        expect(inGap(area, name, field)).toBe(false);
        expect(inFrame(area)).toBe(true);
        for (const box of [name, field]) expect(overlaps(area, box)).toBe(false);
      }
      for (const [a, b] of [
        [first!, second!],
        [first!, third!],
        [second!, third!],
      ] as const)
        expect(overlaps(a, b)).toBe(false);
    });

    it('goes beside the field when the box of the next label is just below it too', () => {
      const email = { x: 400, y: 342, width: 52, height: 24 };
      const places = placeLabels(
        frame,
        [
          { box: name, label: number },
          { box: email, label: number },
          { box: field, label: step, prefer: 'below' },
        ],
        gap,
      );
      expect(places[2]).toEqual({ spot: 'right', shift: 0 });
      // The label of "Email" goes below it, away from the field.
      expect(places[1]!.spot.startsWith('below')).toBe(true);
    });

    it('keeps out of the gap when the field fills the image, so nothing fits beside it', () => {
      const narrow = { width: 300, height: 400 };
      const wideField = { x: 0, y: 160, width: 300, height: 40 };
      const label = { x: 0, y: 132, width: 52, height: 24 };
      const places = placeLabels(
        narrow,
        [
          { box: label, label: number },
          { box: wideField, label: number },
          { box: wideField, label: step, prefer: 'below' },
        ],
        gap,
      );
      const [first, second, third] = areas(places, wideField, label);
      for (const area of [first!, second!, third!]) {
        expect(inGap(area, label, wideField)).toBe(false);
        expect(area.x >= 0 && area.y >= 0 && area.x + area.width <= narrow.width).toBe(true);
      }
      expect(places.map((p) => p.spot)).toEqual(['above-start', 'below-start', 'below-start']);
    });
  });

  it('places the labels of the drawn-in copies the same way, outside their boxes', () => {
    const page = annotationPage({
      image: '/a.png',
      out: '/b.png',
      width: 1280,
      height: 800,
      marks: [
        { box: { x: 600, y: 2, width: 40, height: 22 }, color: 'red', label: '1' },
        { box: { x: 600, y: 2, width: 40, height: 22 }, color: 'green', label: '2' },
        { box: { x: 300, y: 400, width: 100, height: 30 }, color: 'green', label: '3' },
      ],
    });
    expect(page.match(/class="l [a-z-]+"/g)).toEqual([
      'class="l below-start"',
      'class="l below-start"',
      'class="l above-start"',
    ]);
    // The second label of the element sits right after the first: its width and the gap.
    expect(page).toContain('background:#12a150;margin-left:32px');
    // The box goes around its element, its 3px line a 2px white ring away from it, cut at the
    // edge of the image: 600 - 3 - 2 = 595, and 2 + 22 + 5 = 29 down.
    expect(page).toContain('left:595px;top:0px;width:50px;height:29px');
    expect(page).toContain('border:3px solid');
    expect(page).toContain('inset 0 0 0 2px #fff');
  });
});

describe('zoomed thumbnails', () => {
  it('crops around the element with room, in the image shape, inside the image', () => {
    const link = { x: 700, y: 20, width: 60, height: 24 };
    const crop = cropAround(1280, 800, [link])!;
    expect(crop).toEqual({ x: 474, y: 0, width: 512, height: 320 });
    // The element is in it, with room around.
    expect(crop.x).toBeLessThan(link.x - 24);
    expect(crop.x + crop.width).toBeGreaterThan(link.x + link.width + 24);
  });

  it('shifts the crop to stay in the image at its edges', () => {
    expect(cropAround(1280, 800, [{ x: 1250, y: 780, width: 20, height: 10 }])).toEqual({
      x: 768,
      y: 480,
      width: 512,
      height: 320,
    });
    expect(cropAround(1280, 800, [{ x: 0, y: 0, width: 10, height: 10 }])).toMatchObject({
      x: 0,
      y: 0,
    });
  });

  it('covers every box, grows for tall ones, and gives a strip of a full-page screenshot', () => {
    const crop = cropAround(1280, 800, [
      { x: 100, y: 100, width: 50, height: 20 },
      { x: 600, y: 300, width: 50, height: 20 },
    ])!;
    expect(crop.x).toBeLessThanOrEqual(100);
    expect(crop.x + crop.width).toBeGreaterThanOrEqual(650);
    expect(crop.y).toBeLessThanOrEqual(100);
    expect(crop.y + crop.height).toBeGreaterThanOrEqual(320);
    const page = cropAround(1280, 6000, [{ x: 200, y: 3000, width: 300, height: 40 }])!;
    expect(page.width / page.height).toBeCloseTo(1.6, 1);
    expect(page.y).toBeGreaterThan(2500);
    const tall = cropAround(1280, 6000, [{ x: 200, y: 3000, width: 300, height: 900 }])!;
    expect(tall.height).toBeGreaterThanOrEqual(900);
  });

  it('shows the whole image with no box, or when the crop would be most of it', () => {
    expect(cropAround(1280, 800, [])).toBeUndefined();
    expect(cropAround(1280, 800, [{ x: 10, y: 10, width: 1200, height: 760 }])).toBeUndefined();
  });

  it('shows a step screenshot whole with its step box, and zooms a failure in on its marks', () => {
    const page = renderHtmlReport(
      reportBundleOf(job, {
        ...recorded,
        cases: [
          {
            ...recorded.cases[0]!,
            shots: [
              {
                id: '01-01',
                path: 'evidence/01/01-dashboard.png',
                name: 'step2-click',
                kind: 'step',
                step: 2,
                fullPage: false,
                width: 1280,
                height: 800,
                target: { x: 700, y: 20, width: 60, height: 24 },
              },
            ],
          },
          recorded.cases[1]!,
          recorded.cases[2]!,
        ],
      }),
    );
    const from = page.indexOf('id="case-signup"');
    const signup = page.slice(from, page.indexOf('</article>', from));
    // The card's pile: the whole image, linking the untouched file.
    expect(signup).toMatch(
      /<button\s+type="button"\s+class="stack"[^>]*data-shot="0"[^>]*>\s*<img\s+src="evidence\/01\/01-dashboard\.png"/,
    );
    // In the viewer, whole, with the step's box exactly over its element: 700 / 1280, 20 / 800.
    expect(signup).toMatch(
      /class="mk mk-step"\s+style="left:54\.6875%;top:2\.5%;width:4\.6875%;height:3%"/,
    );
    expect(signup).toMatch(/class="mk-n at-below-start"\s*>Step 2</);
    // The screenshot of a failure, its Actual, zooms in on its box.
    const taken = page.slice(page.indexOf('id="issue-taken"'));
    expect(
      taken.slice(
        taken.indexOf('role-actual'),
        taken.indexOf('</figure>', taken.indexOf('role-actual')),
      ),
    ).toContain('frame zoom');
  });

  it('puts labels outside their boxes in the report, never over the element', () => {
    const page = renderHtmlReport(written);
    expect(page).not.toContain('mk-in');
    for (const spot of page.match(/class="mk-n at-([a-z-]+)"/g) ?? [])
      expect(spot).not.toContain('inside');
    expect(styles).toMatch(/\.at-above-start, \.at-above-end \{ bottom: calc\(100% \+ var\(--ot\)/);
  });
});

/*
 * The page a user saw on their phone: an error message on one line across the whole page, just
 * below the button that sent the form (from a real run's saved page state, 1280 × 800).
 */
const signupPage = {
  version: 1 as const,
  url: 'http://localhost/signup',
  width: 1280,
  height: 800,
  scale: 1,
  candidates: [
    { tag: 'main', role: 'main', box: { x: 8, y: 47, width: 1264, height: 225 } },
    { tag: 'form', role: 'form', box: { x: 8, y: 106, width: 1264, height: 132 }, parent: 0 },
    { tag: 'p', box: { x: 8, y: 180, width: 1264, height: 21 }, parent: 1 },
    { tag: 'label', text: 'Password', box: { x: 8, y: 181, width: 61, height: 17 }, parent: 2 },
    { tag: 'input', role: 'textbox', box: { x: 73, y: 180, width: 185, height: 21 }, parent: 2 },
    {
      tag: 'button',
      role: 'button',
      name: 'Create account',
      box: { x: 8, y: 217, width: 106, height: 21 },
      parent: 1,
    },
    {
      tag: 'p',
      role: 'status',
      text: 'Please enter a valid email address.',
      box: { x: 8, y: 254, width: 1264, height: 18 },
      parent: 0,
    },
  ] satisfies ReadonlyArray<Candidate>,
};
const errorLine = signupPage.candidates[6]!.box;
const button = signupPage.candidates[5]!.box;

describe('lines that never cover what they mark', () => {
  const overlaps = (a: Box, b: Box) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it('grows a box by a line on every side', () => {
    expect(outsetBox({ x: 10, y: 20, width: 100, height: 18 }, 5)).toEqual({
      x: 5,
      y: 15,
      width: 110,
      height: 28,
    });
  });

  it('draws the line of a drawn-in copy outside its element, a ring away from it', () => {
    const page = annotationPage({
      image: '/a.png',
      out: '/b.png',
      width: 1280,
      height: 800,
      marks: [{ box: errorLine, color: 'red', label: '1' }],
    });
    const [, x, y, w, h] = page
      .match(/class="b" style="left:([\d.]+)px;top:([\d.]+)px;width:([\d.]+)px;height:([\d.]+)px/)!
      .map(Number);
    const [, line] = page.match(/border:(\d+)px solid/)!.map(Number);
    // The line's inner edge (the box less its line) leaves room for the ring around the element.
    const inner = { x: x! + line!, y: y! + line!, width: w! - 2 * line!, height: h! - 2 * line! };
    expect(inner.x).toBeLessThan(errorLine.x);
    expect(inner.y).toBeLessThan(errorLine.y);
    expect(inner.x + inner.width).toBeGreaterThan(errorLine.x + errorLine.width);
    expect(inner.y + inner.height).toBeGreaterThan(errorLine.y + errorLine.height);
  });

  it('puts report boxes exactly over their element, and draws their lines outside it', () => {
    // The box is the element; the line is drawn by a pseudo-element pushed out by gap and line.
    expect(styles).toContain('--in: calc(-1 * (var(--gap) + var(--bw)))');
    expect(styles).toMatch(
      /\.mk::before \{[^}]*inset: var\(--t\) var\(--r\) var\(--b\) var\(--l\)/,
    );
    // Thinner on narrow frames, never thinner than a readable least; never a fill over the element.
    expect(styles).toMatch(/\.mk \{ --bw: clamp\(1\.5px, [\d.]+cqi, 3px\)/);
    expect(styles).not.toMatch(/^\.mk(::before)? \{[^}]*background/m);
    expect(styles).toMatch(/\.mk-n \{[^}]*font: 700 12px\/1\.4 var\(--sans\)/);
  });

  it('keeps labels off the elements around a marked one, when there is room elsewhere', () => {
    const frame = { width: 1280, height: 800 };
    const label = { width: 40, height: 40 };
    const box = outsetBox(errorLine, 6);
    // Only the other marks count: above it, lined up with its start, as before.
    expect(placeLabels(frame, [{ box, label }], 6)).toEqual([{ spot: 'above-start', shift: 0 }]);
    const obstacles = elementBoxes(signupPage);
    const [place] = placeLabels(frame, [{ box, label }], 6, obstacles);
    // With the page's elements: not over the button just above, but below, where nothing is.
    expect(place).toEqual({ spot: 'below-start', shift: 0 });
    for (const element of obstacles)
      if (element !== errorLine)
        expect(overlaps(labelArea(box, label, place!, 6), element)).toBe(false);
    expect(overlaps(labelArea(box, label, { spot: 'above-start', shift: 0 }, 6), button)).toBe(
      true,
    );
  });

  it('keeps labels off only the innermost elements, as outer ones hold everything', () => {
    const boxes = elementBoxes(signupPage);
    expect(boxes).toContainEqual(button);
    expect(boxes).toContainEqual(errorLine);
    // Not the main area, the form or the row that holds the field and its label.
    expect(boxes).toHaveLength(4);
  });

  /** The line's text where the page put it: a box of `width` at `x`, as its sidecar saves it. */
  const textAt = (x: number, width = 250): Box => ({ x, y: 255, width, height: 16 });
  const contains = (outer: Box, inner: Box) =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height;

  it('crops a narrow figure so a line across the whole page reads, around its text', () => {
    const line = { ...errorLine, content: textAt(12) };
    const narrow = cropAround(1280, 800, [line], CROP_NARROW)!;
    // At the narrowest frame the line is at least as tall as asked for.
    const shown = (errorLine.height * CROP_NARROW.frame) / narrow.width;
    expect(shown).toBeGreaterThanOrEqual(CROP_NARROW.readable!);
    // Its text, at its start, is in the crop; the rest of the line goes on past the crop's edge.
    expect(contains(narrow, line.content)).toBe(true);
    expect(narrow.x).toBeLessThanOrEqual(errorLine.x);
    expect(narrow.x + narrow.width).toBeLessThan(errorLine.x + errorLine.width);
    expect(narrow.y).toBeLessThan(errorLine.y);
    expect(narrow.y + narrow.height).toBeGreaterThan(errorLine.y + errorLine.height);
    // Wide figures zoom in too, less; without a height to read at, the line gives no crop.
    const wide = cropAround(1280, 800, [line], CROP_WIDE)!;
    expect((errorLine.height * CROP_WIDE.frame) / wide.width).toBeGreaterThanOrEqual(
      CROP_WIDE.readable!,
    );
    expect(contains(wide, line.content)).toBe(true);
    expect(wide.width).toBeGreaterThan(narrow.width);
    expect(cropAround(1280, 800, [line])).toBeUndefined();
  });

  it.each([
    // Centred: the middle of the page.
    ['centred', textAt(515)],
    // Right-aligned, and right-to-left text, which lines up at the right by default.
    ['right-aligned', textAt(1010)],
    ['right-to-left', textAt(1060, 200)],
  ])('crops a line across the page around its %s text, not its blank start', (_, content) => {
    const narrow = cropAround(1280, 800, [{ ...errorLine, content }], CROP_NARROW)!;
    expect((errorLine.height * CROP_NARROW.frame) / narrow.width).toBeGreaterThanOrEqual(
      CROP_NARROW.readable!,
    );
    expect(contains(narrow, content)).toBe(true);
    // The crop is cut around the text, inside the line, never past the image.
    expect(narrow.x).toBeGreaterThan(errorLine.x);
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(1280);
  });

  it('centres the cut on text wider than the crop, and keeps it inside the element', () => {
    const narrow = cropAround(
      1280,
      800,
      [{ ...errorLine, content: textAt(300, 680) }],
      CROP_NARROW,
    )!;
    expect(narrow.x + narrow.width / 2).toBeCloseTo(300 + 680 / 2, -1);
    // Text the sidecar says reaches past the element is cut to it first.
    const past = cropAround(
      1280,
      800,
      [{ ...errorLine, content: textAt(1200, 400) }],
      CROP_NARROW,
    )!;
    expect(past.x + past.width).toBe(1280);
  });

  it('shows a line across the page whole when where its text is is not known', () => {
    // Older sidecars, and step boxes measured without it: no guess at where its text starts.
    expect(cropAround(1280, 800, [errorLine], CROP_NARROW)).toBeUndefined();
    const wide = cropAround(1280, 800, [errorLine], CROP_WIDE);
    expect(wide === undefined || contains(wide, errorLine)).toBe(true);
    const page = cropAround(1280, 3000, [{ ...errorLine, y: 1500 }], CROP_NARROW)!;
    expect(page.x).toBeLessThanOrEqual(errorLine.x);
    expect(page.x + page.width).toBeGreaterThanOrEqual(errorLine.x + errorLine.width);
  });

  it('leaves the side a crop cuts open, also when the element reaches the image edge past it', () => {
    // A line across the whole image: its left side is on the image's edge, its right one on the
    // narrow crop's edge, a long way before the image's.
    const box = { x: 0, y: 254, width: 1280, height: 18 };
    const bundle = reportBundleOf(
      job,
      {
        ...recorded,
        cases: recorded.cases.map((c) =>
          c.id === 'taken'
            ? {
                ...c,
                shots: [
                  {
                    id: '02-01',
                    path: 'evidence/02/01-step3-failed.png',
                    name: 'step3-failed',
                    kind: 'failure' as const,
                    step: 3,
                    fullPage: false,
                    width: 1280,
                    height: 800,
                  },
                ],
              }
            : c,
        ),
      },
      {
        findings,
        marks: {
          '02-01': [{ mark: 'red', target: 'text "Wrong"', box, content: textAt(12) }],
        },
      },
    );
    const page = renderHtmlReport(bundle);
    const from = page.indexOf('class="frame zoom v-narrow"');
    expect(from).toBeGreaterThan(0);
    const narrow = page.slice(from, page.indexOf('</a', from));
    const classes = narrow.match(/class="(mk mk-red[^"]*)"/)![1]!.split(' ');
    expect(classes).toContain('fl-l');
    expect(classes).toContain('cut-r');
    expect(classes).not.toContain('fl-r');
    // The wide crop is cut on the right too; only the whole image shows the line's right end.
    const wideFrom = page.indexOf('class="frame zoom v-wide"');
    const wide = page.slice(wideFrom, page.indexOf('</a', wideFrom));
    expect(wide.match(/class="(mk mk-red[^"]*)"/)![1]!.split(' ')).not.toContain('fl-r');
  });
});

describe('report typography', () => {
  it('uses Geist and Geist Mono, with system fonts as their fallback, and embeds no font', () => {
    expect(styles).toContain('--sans: "Geist", ui-sans-serif, system-ui, sans-serif;');
    expect(styles).toContain(
      '--mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;',
    );
    // The fonts come from Google Fonts' stylesheet, linked in the head; the styles load none.
    expect(styles).not.toMatch(/@font-face|@import|url\(/);
    expect(styles).not.toMatch(/--serif|ui-serif|Georgia|Inter\b/);
    // Every family is one of the two stacks, through the scale; no weight or slant is ever faked.
    expect(styles).not.toContain('font-family:');
    expect(styles).toContain('font-synthesis: none;');
  });

  it("sets the report's type as its design does", () => {
    const page = renderHtmlReport(bundle);
    const all = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
    expect(page).toContain(menuBarStyles);
    expect(all).toContain(
      '.rp-head h1 { margin: 0; max-width: 440px; font: 700 32px/40px var(--sans); letter-spacing: -1px;',
    );
    // Four sizes and no others, anywhere on the page: 32, 24, 16 and 12 px; nothing relative.
    const sizes = new Set(
      [...all.matchAll(/(?:font: [^;]*?|font-size: )(\d+(?:\.\d+)?)(px|em|rem)/g)].map(
        (m) => `${m[1]}${m[2]}`,
      ),
    );
    expect([...sizes].toSorted()).toEqual(['12px', '16px', '24px', '32px']);
    expect(all).toMatch(
      /:is\(\.block, \.issues-head\) > h2 \{[^}]*font: var\(--t-section\); letter-spacing: var\(--ls-section\)/,
    );
    // Bold issue titles, semibold test titles and fold rows, the evidence's step in italics (Geist
    // has none: only it may be slanted by the browser).
    expect(all).toMatch(/\.issue-title \{[^}]*font: 700 16px\/22px/);
    expect(all).toMatch(/\.case-head h3 \{[^}]*font: 600 16px\/20px/);
    expect(all).toMatch(/\.after h2 \{[^}]*font: 600 16px\/20px/);
    expect(all).toContain('.ev .ev-case { font-synthesis: style; }');
    expect(all).toContain('font-synthesis: none;');
    expect(all).not.toContain('text-transform: uppercase');
  });

  it('uses the lime accent only as a fill, behind dark text', () => {
    expect(styles).not.toMatch(/[^-]color: var\(--accent\)/);
    expect(styles).toMatch(/--on-accent: #1d211c/);
  });
});

describe("a case the agent's findings mark passed", () => {
  const verdict = 'The step expected the wrong text; the page shows the "already in use" error.';
  const judged = reportBundleOf(job, ledger, {
    findings: {
      headline: 'Signup works; one check looked for the wrong words.',
      fixes: [],
      cases: [{ id: 'taken', passed: verdict }],
    },
  });
  const page = renderHtmlReport(judged);
  const card = page.slice(page.indexOf('id="case-taken"'), page.indexOf('id="case-later"'));

  it("shows it passed, labelled as the agent's review, with the checks' result and reason beside it", () => {
    const head = card.slice(0, card.indexOf('</h3>'));
    expect(head).toContain('class="st s-passed"');
    expect(card).toContain('data-status="passed"');
    expect(card).toMatch(
      /Passed by the agent's review<\/span>\s*The step expected the wrong text; the page shows the &quot;already in use&quot; error\./,
    );
    expect(card).toContain('Checks: failed: Step 3 (expectText &quot;already registered&quot;)');
    // The code's reason shows once, beside the verdict; not as a failure of its own.
    expect(card).not.toContain('<p class="reason">');
  });

  it('counts it as passed in Tests, says the agent decided it, and lists no issue for it', () => {
    expect(page).toMatch(/2 passed \(1 by the agent(&#39;|&#x27;|')s review\)/);
    expect(page).toMatch(/1 marked passed by the agent(&#39;|&#x27;|')s review/);
    expect(page).not.toContain('id="issue-taken"');
  });

  it('shows it passed in the walkthrough and the PR summary, with the verdict', () => {
    const walkthrough = renderWalkthrough(judged);
    const block = walkthrough.slice(walkthrough.indexOf('id="wt-taken"'));
    expect(block.slice(0, block.indexOf('</h3>') + 200)).toContain('s-passed');
    expect(walkthrough).toContain("Passed by the agent's review: The step expected the wrong text");
    expect(walkthrough).toContain('(Checks: failed)');
    const problems = walkthrough.slice(walkthrough.indexOf('Did not pass'));
    expect(problems).not.toContain('A taken email gets an error');
    const summary = renderPrSummary(judged);
    expect(summary).toContain(
      "**Code and agent decided:** 2 of 3 cases passed (1 passed by the agent's review).",
    );
    expect(summary).toContain('✅ 2 passed · ❌ 0 failed');
    expect(summary).toContain(
      "| A taken email gets an error | ✅ Passed | Passed by the agent's review: " +
        'The step expected the wrong text; the page shows the "already in use" error. ' +
        '(Checks: failed); Step 3 (expectText "already registered")',
    );
  });

  it('keeps the code status in the bundle, and renders older findings as before', () => {
    expect(judged.ledger.cases[1]!.status).toBe('failed');
    const plain = renderHtmlReport(
      reportBundleOf(job, ledger, { findings: { headline: 'x', fixes: [], cases: [] } }),
    );
    expect(plain).toContain('</span>1 passed</span>');
    expect(plain).not.toMatch(/by the agent(&#39;|&#x27;|')s review/);
  });
});

describe("a case the agent's findings mark failed", () => {
  const verdict = 'Arlo answered, claiming "My name is Maya" (messages table).';
  const judged = reportBundleOf(job, ledger, {
    findings: {
      headline: 'Signup passes its checks, but the dashboard greets the wrong user.',
      fixes: [],
      cases: [{ id: 'signup', failed: verdict, didnt: ['The greeting names another user.'] }],
    },
  });
  const page = renderHtmlReport(judged);
  const card = page.slice(page.indexOf('id="case-signup"'), page.indexOf('id="case-taken"'));

  it("shows it failed, labelled as the agent's verdict, with the checks' result beside it", () => {
    const head = card.slice(0, card.indexOf('</h3>'));
    expect(head).toContain('class="st s-failed"');
    expect(head).toContain('Failed');
    expect(head).not.toContain('s-passed');
    expect(card).toContain('data-status="failed"');
    expect(card).toMatch(
      /Agent's verdict<\/span>\s*Arlo answered, claiming &quot;My name is Maya&quot;/,
    );
    expect(card).toContain('Checks passed');
  });

  it('counts it as failed in Tests, and says the agent decided it', () => {
    expect(page).not.toContain('</span>1 passed</span>');
    expect(page).toMatch(/2 failed \(1 by the agent(&#39;|&#x27;|')s review\)/);
    expect(page).toMatch(/1 marked failed by the agent(&#39;|&#x27;|')s review/);
    expect(page).not.toContain('data-filter');
  });

  it('leaves a case without it as the code decided, also when it lists what did not work', () => {
    const listed = renderHtmlReport(
      reportBundleOf(job, ledger, {
        findings: {
          headline: 'Fine.',
          fixes: [],
          cases: [{ id: 'signup', didnt: ['The button is small.'] }],
        },
      }),
    );
    expect(listed).toContain('</span>1 passed</span>');
    expect(listed).not.toContain("Agent's verdict");
  });

  it('shows it failed in the walkthrough and the PR summary, with the verdict', () => {
    const walkthrough = renderWalkthrough(judged);
    const block = walkthrough.slice(walkthrough.indexOf('id="wt-signup"'));
    expect(block.slice(0, block.indexOf('</h3>') + 200)).toContain('s-failed');
    expect(walkthrough).toContain("Agent's verdict: Arlo answered");
    expect(walkthrough).toContain('(Checks passed)');
    expect(walkthrough.slice(walkthrough.indexOf('Did not pass'))).toContain(
      'Signing up reaches the dashboard',
    );
    const summary = renderPrSummary(judged);
    expect(summary).toContain('### ❌ screw-bugs:');
    expect(summary).toContain(
      "**Code and agent decided:** 0 of 3 cases passed (1 marked failed by the agent's review).",
    );
    expect(summary).toContain('✅ 0 passed · ❌ 2 failed');
    expect(summary).toContain(
      '| Signing up reaches the dashboard | ❌ Failed | Agent\'s verdict: Arlo answered, claiming "My name is Maya" (messages table). (Checks passed) | — |',
    );
  });

  it('keeps the code status in the bundle itself', () => {
    expect(judged.ledger.cases[0]!.status).toBe('passed');
  });
});
