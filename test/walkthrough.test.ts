import { describe, expect, it } from '@effect/vitest';
import { Struct } from 'effect';
import { renderHtmlReport, renderWalkthrough, WALKTHROUGH_SCRIPT } from '../src/report/index.js';
import {
  actionLabel,
  stepAction,
  WALKTHROUGH_CSP,
} from '../packages/core/src/report/walkthrough.js';
import { menuBarStyles } from '../packages/core/src/report/menu-bar.js';
import { REPORT_SCRIPT } from '../packages/core/src/report/html.js';
import { sha256, base64 } from '../packages/core/src/report/sha256.js';
import { TARGET_UNPLACED } from '../src/core/index.js';
import {
  type CaseLedger,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
  runFiles,
} from '../src/schema/index.js';
import { GOOGLE_FONTS_LINKS, withoutGoogleFontsLinks } from './web-fonts.js';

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
  it('is self-contained but for Geist from Google Fonts: its one script is allowed by hash', () => {
    expect(page).toMatch(/^<!doctype html>/);
    const hash = `'sha256-${base64(sha256(new TextEncoder().encode(WALKTHROUGH_SCRIPT)))}'`;
    expect(page).toContain(`<script>${WALKTHROUGH_SCRIPT}</script>`);
    expect(page.match(/<script/g)).toHaveLength(1);
    // The links are its favicon, inline, and Google Fonts': two preconnects and one stylesheet.
    expect(page.match(/<link/g)).toHaveLength(4);
    expect(page).toMatch(
      /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="data:image\/svg\+xml,/,
    );
    for (const link of GOOGLE_FONTS_LINKS) expect(page.split(link)).toHaveLength(2);
    const rest = withoutGoogleFontsLinks(page);
    expect(rest).not.toMatch(/(src|href)="[^"]*fonts\.(googleapis|gstatic)\.com/);
    expect(page).not.toContain('@import');
    expect(page).not.toContain('url(');
    // The only other outside links are the website and the project's home; nothing loads from them.
    expect(rest).not.toMatch(
      /(src|href)="https?:\/\/(?!screwbugs\.dev"|github\.com\/uxstudioteam\/screw-bugs")/,
    );
    expect(page).not.toMatch(/src="https?:/);
    // From the network, the policy allows only Google Fonts' stylesheet and its fonts, and posts to
    // screw-bugs Cloud for the Feedback button.
    expect(WALKTHROUGH_CSP).toBe(
      "default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; " +
        'connect-src https://screwbugs.dev; ' +
        "font-src https://fonts.gstatic.com; style-src 'unsafe-inline' https://fonts.googleapis.com; " +
        `script-src ${hash}; base-uri 'none'; form-action 'none'`,
    );
    expect(WALKTHROUGH_CSP.match(/https?:\/\/[^\s;]+/g)).toEqual([
      'https://screwbugs.dev',
      'https://fonts.gstatic.com',
      'https://fonts.googleapis.com',
    ]);
    expect(page).toContain(`content="${WALKTHROUGH_CSP.replaceAll("'", '&#39;')}"`);
  });

  it('sets type from the same scale as the report, in Geist with system fallbacks, never 600', () => {
    // Outside the menu bar, whose type is screw-bugs Cloud's landing page's.
    const css = page
      .slice(page.indexOf('<style>'), page.indexOf('</style>'))
      .replace(menuBarStyles, '');
    expect(css).toContain('--sans: "Geist", ui-sans-serif, system-ui, sans-serif;');
    expect(css).toContain('--mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;');
    expect(css).not.toMatch(/@font-face/);
    expect(css).toContain('font-synthesis: none;');
    expect(css).not.toMatch(/font-weight: 600|font: 600/);
    expect(css).toMatch(/\.wt-step \{[^}]*font: var\(--t-body-lg\)/);
    expect(css).toMatch(/\.wt-pill \{[^}]*font: var\(--t-mono\)/);
    expect(css).not.toMatch(/text-transform: uppercase/);
  });

  it('plays the first session and lists every session video for the player to move on to', () => {
    expect(page).toContain('id="wt-video"');
    // From 0, showing where the first page had loaded until it plays.
    expect(page).toMatch(/data-session="1"\s+data-start="0"\s+src="video\/session-1.webm#t=1.5"/);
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

  it('leaves out checks, also one that decided its case, which says why under its title', () => {
    const [note, saved] = ledger.cases;
    const [noteCase, savedCase] = job.spec.cases ?? [];
    const checked = renderWalkthrough(
      reportBundleOf(
        {
          ...job,
          spec: {
            ...job.spec,
            cases: [
              {
                ...noteCase!,
                steps: [...noteCase!.steps, { action: 'expectUrl', includes: '/notes' }],
              },
              savedCase!,
            ],
          },
        },
        {
          ...ledger,
          cases: [
            {
              ...note!,
              steps: [...(note!.steps ?? []), { index: 4, startMs: 93_000, endMs: 93_100 }],
            },
            saved!,
          ],
        },
      ),
    );
    expect(checked).not.toContain('id="wt-note-4"');
    expect(checked).toContain('Script · 4 actions');
    expect(checked).not.toContain('id="wt-saved-2"');
    expect(checked).not.toContain('Expect the text');
    expect(checked).not.toContain('Statuses decided by code');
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

  describe('cursor and actions over the video', () => {
    const viewport = { width: 1280, height: 800 };
    const [note, saved] = ledger.cases;
    const actedBundle = reportBundleOf(job, {
      ...ledger,
      cases: [
        {
          ...note!,
          steps: [
            { index: 1, startMs: 100, endMs: 1500, action: { kind: 'goto', atMs: 100 } },
            {
              index: 2,
              startMs: 1500,
              endMs: 3000,
              action: {
                kind: 'fill',
                atMs: 1620,
                target: { x: 128, y: 80, width: 640, height: 40 },
                viewport,
              },
            },
            {
              index: 3,
              startMs: 3000,
              endMs: 4000,
              action: {
                kind: 'click',
                atMs: 3456,
                point: { x: 640, y: 400 },
                // Partly off the viewport: kept to the part in it.
                target: { x: 600, y: 380, width: 80, height: 840 },
                viewport,
              },
            },
          ],
        },
        saved!,
      ],
    });
    const acted = renderWalkthrough(actedBundle);

    it('gives each action its time and, as shares of the viewport, its point and element', () => {
      const click = row(acted, 'note-3');
      expect(click).toContain('data-act="click"');
      expect(click).toContain('data-at="3.456"');
      expect(click).toContain('data-a1="4"');
      expect(click).toContain('data-pt="0.5 0.5"');
      expect(click).toContain('data-tb="0.4688 0.475 0.0625 0.525"');
      expect(click).toContain('data-al="Click &quot;Save&quot;"');
      // Typing: its field, no mouse point, and the value as the step gives it.
      const fill = row(acted, 'note-2');
      expect(fill).toContain('data-act="fill"');
      expect(fill).toContain('data-tb="0.1 0.1 0.5 0.05"');
      expect(fill).not.toContain('data-pt');
      expect(fill).toContain('data-al="Type &quot;this is a new line&quot;"');
      const goto = row(acted, 'note-1');
      expect(goto).toContain('data-act="goto"');
      expect(goto).not.toContain('data-tb');
    });

    it('gives an action whose input was not seen no time and no point, only its label', () => {
      const viewport = { width: 1280, height: 800 };
      expect(stepAction({ kind: 'click' })).toEqual({});
      // A point without a time is never drawn.
      expect(stepAction({ kind: 'click', point: { x: 640, y: 400 }, viewport })).toEqual({});
      expect(
        stepAction({ kind: 'fill', target: { x: 128, y: 80, width: 640, height: 40 }, viewport }),
      ).toEqual({ tb: '0.1 0.1 0.5 0.05' });
      // Its row says what it was and its label, with no time; the script labels it while its
      // step plays.
      const [note] = ledger.cases;
      const untimed = renderWalkthrough(
        reportBundleOf(job, {
          ...ledger,
          cases: [
            {
              ...note!,
              steps: [
                { index: 1, startMs: 100, endMs: 1500, action: { kind: 'goto', atMs: 100 } },
                { index: 2, startMs: 1500, endMs: 3000, action: { kind: 'fill' } },
                { index: 3, startMs: 3000, endMs: 4000, action: { kind: 'click' } },
              ],
            },
          ],
        }),
      );
      // A fill records no time or element: its ring is the step's own box, when that shows.
      const fill = row(untimed, 'note-2');
      expect(fill).toContain('data-act="fill"');
      expect(fill).toContain('data-tb="0.1 0.1 0.5 0.05"');
      expect(fill).toContain('data-box="0.1 0.1 0.5 0.05"');
      expect(fill).not.toContain('data-at');
      expect(WALKTHROUGH_SCRIPT).toContain("x.k==='fill'&&x.b&&t>=x.b0&&t<=x.b1");
      const click = row(untimed, 'note-3');
      expect(click).toContain('data-act="click"');
      expect(click).toContain('data-al="Click &quot;Save&quot;"');
      expect(click).not.toContain('data-at');
      expect(click).not.toContain('data-pt');
      expect(WALKTHROUGH_SCRIPT).toContain("x.k==='fill'||!(x.at>=0)?t>=x.t0&&t<=x.t1");
    });

    it('labels a hover by its element, with no time or point, and hides the cursor after it', () => {
      const note = job.spec.cases?.[0];
      const hovered = renderWalkthrough(
        reportBundleOf(
          {
            ...job,
            spec: {
              ...job.spec,
              cases: [
                {
                  ...note!,
                  steps: [
                    note!.steps![0]!,
                    { action: 'hover', target: { text: 'Pinned note' } },
                    note!.steps![2]!,
                  ],
                },
              ],
            },
          },
          {
            ...ledger,
            cases: [
              {
                ...ledger.cases[0]!,
                steps: [
                  { index: 1, startMs: 100, endMs: 1500, action: { kind: 'goto', atMs: 100 } },
                  { index: 2, startMs: 1500, endMs: 3000, action: { kind: 'hover' } },
                ],
              },
            ],
          },
        ),
      );
      const hover = row(hovered, 'note-2');
      expect(hover).toContain('data-act="hover"');
      expect(hover).toContain('data-al="Hover &quot;Pinned note&quot;"');
      // Its label sits by the step's own box, from the screenshot taken after it.
      expect(hover).toContain('data-tb="0.1 0.1 0.5 0.05"');
      expect(hover).not.toContain('data-at');
      expect(hover).not.toContain('data-pt');
      expect(hover).toContain('Hover over');
      expect(hover).toContain('M4.037 4.688');
      // Marked as a hover that ran, which hides the cursor (tested in a real browser).
      expect(hover).toContain('data-hv');
      expect(row(hovered, 'note-1')).not.toContain('data-hv');
      expect(actionLabel({ action: 'hover', target: { role: 'button', name: 'Reply' } })).toBe(
        'Hover "Reply"',
      );
      expect(stepAction({ kind: 'hover' })).toEqual({});
    });

    it('draws nothing without its script: the cursor and the switch start hidden', () => {
      for (const id of ['wt-cursor', 'wt-ripple', 'wt-ring', 'wt-act', 'wt-cursor-toggle'])
        expect(acted).toMatch(new RegExp(`id="${id}"[^>]*hidden`));
      expect(acted).toMatch(/id="wt-cursor-on" checked \/> Cursor<\/label/);
      // Remembered like the theme, and storage that throws is survived.
      expect(WALKTHROUGH_SCRIPT).toContain("try{fon=localStorage.getItem(ck)!=='off'}catch(e){}");
      expect(WALKTHROUGH_SCRIPT).toContain("ck='screw-bugs-cursor'");
    });

    it("draws the same over the report's video, with the report's own Cursor switch", () => {
      const report = renderHtmlReport(actedBundle);
      const steps = /<template id="rp-steps"\s*>([\s\S]*?)<\/template\s*>/.exec(report)?.[1] ?? '';
      expect(steps).toContain('data-act="click"');
      expect(steps).toContain('data-at="3.456"');
      expect(steps).toContain('data-pt="0.5 0.5"');
      expect(steps).toContain('data-al="Click &quot;Save&quot;"');
      expect(steps).toContain('data-tb="0.1 0.1 0.5 0.05"');
      for (const id of ['rp-cursor', 'rp-ripple', 'rp-ring', 'rp-act', 'rp-cursor-toggle'])
        expect(report).toMatch(new RegExp(`id="${id}"[^>]*hidden`));
      expect(report).toMatch(/id="rp-cursor-on" checked \/> Cursor<\/label/);
      // One script for both players, remembered as one setting.
      expect(REPORT_SCRIPT).toContain("pointer('rp',{rows:caps,P:()=>P})");
      expect(REPORT_SCRIPT).toContain('ov.fx(t,ov.geo());');
      expect(REPORT_SCRIPT).toContain("ck='screw-bugs-cursor'");
      expect(WALKTHROUGH_SCRIPT).toContain("pointer('wt',{rows:steps,box,P:()=>P})");
    });

    it('has no action data from an older run that did not record them', () => {
      const markup = page.replace(WALKTHROUGH_SCRIPT, '');
      expect(markup).not.toContain('data-act');
      expect(markup).not.toContain('data-pt');
    });

    it('labels an action in a few words, from the step', () => {
      const click = (target: object) => actionLabel({ action: 'click', target } as never);
      expect(click({ role: 'button', name: 'Save' })).toBe('Click "Save"');
      expect(click({ text: 'Read more' })).toBe('Click "Read more"');
      expect(click({ css: '.menu > a' })).toBe('Click .menu > a');
      expect(click({ role: 'checkbox' })).toBe('Click the checkbox');
      expect(actionLabel({ action: 'fill', target: { label: 'Name' }, value: 'Ada' })).toBe(
        'Type "Ada"',
      );
      expect(actionLabel({ action: 'fill', target: { label: 'Name' }, value: '' })).toBe(
        'Clear "Name"',
      );
      expect(actionLabel({ action: 'press', key: 'Enter' })).toBe('Press Enter');
      expect(actionLabel({ action: 'reload' })).toBe('Reload');
      expect(actionLabel({ action: 'goto', url: '/notes' })).toBe('Go to /notes');
      expect(
        actionLabel({ action: 'upload', target: { label: 'CV' }, files: ['fixtures/cv.pdf'] }),
      ).toBe('Upload "cv.pdf"');
      expect(actionLabel({ action: 'scroll', to: 'bottom' })).toBe(
        'Scroll to the bottom of the page',
      );
      const long = actionLabel({
        action: 'fill',
        target: { label: 'Bio' },
        value: 'a very long text that goes on and on well past the label',
      });
      expect(long.length).toBeLessThanOrEqual(48);
      expect(long).toMatch(/^Type "a very long.*…"$/);
    });
  });

  it('lists the cases that did not pass, and says why under the case a check decided', () => {
    const from = page.indexOf('class="wt-problems"');
    const top = page.slice(from, page.indexOf('</section>', from));
    expect(top).toContain('The note shows in the list');
    expect(top).toContain('class="tag s-failed"');
    expect(top).toContain('data-s="2"');
    expect(top).toContain('data-t="0.9"');
    expect(top).toContain(ledger.cases[1]!.reason!.replaceAll('"', '&quot;'));
    const from2 = page.indexOf('id="wt-saved"');
    const block = page.slice(from2, page.indexOf('</ol>', from2));
    expect(block).toContain('class="wt-why s-failed wt-case-why"');
    expect(block).toContain('The text did not appear within 5 s.');
  });

  it('links back to the report', () => {
    expect(page).toContain(`href="${runFiles.html}"`);
  });

  it('has the report’s top bar: sticky, with the animated bug, the date and the theme button', () => {
    expect(page).toMatch(/<header class="menubar with-mid solid">/);
    expect(page).toMatch(/\.menubar \{ position: sticky; top: 0;/);
    expect(page.match(/<img\s+src="data:image\/gif;base64,/g)).toHaveLength(2);
    expect(page.match(/<source media="\(prefers-reduced-motion: reduce\)"/g)).toHaveLength(2);
    expect(page).toMatch(/<div class="mid capsule"><time class="when"/);
    expect(page).toContain('aria-label="Theme from system. Switch to light theme"');
    expect(page).toMatch(/<button\s+class="theme"\s+type="button"[^>]*hidden\s*>/);
  });

  it('pins the player under the top bar on a phone, and fades the script where rows scrolled away', () => {
    expect(page).toMatch(
      /\.wt-stage \{ --fit-top: max\(var\(--wt-top, 0px\), var\(--bar\)\);[^}]*position: sticky; top: var\(--bar\);/,
    );
    // The player and its controls fit on screen together, as the report's do.
    expect(page).toMatch(
      /\.wt-stage \{[^}]*display: flex; flex-direction: column; max-height: calc\(100dvh - var\(--fit-top\) - var\(--fit-gap\)\);/,
    );
    expect(WALKTHROUGH_SCRIPT).toContain("stg.style.setProperty('--wt-y',");
    // The top fade grows with the script's own scroll, only where the browser can drive it so.
    expect(page).toContain(
      'mask-image: linear-gradient(to bottom, transparent, #000 var(--wt-fade)',
    );
    expect(page).toMatch(
      /@supports \(animation-timeline: scroll\(\)\) \{\s*\.wt\.live \.wt-script \{ animation: wt-fade linear both; animation-timeline: scroll\(self\);/,
    );
    // The current step is the top row that shows, below whatever covers the script.
    expect(WALKTHROUGH_SCRIPT).toContain('cover()-panel.getBoundingClientRect().top');
  });

  it('puts the script beside the player on a wide screen, as tall as the player and its controls', () => {
    expect(page).toContain('Script · ');
    expect(page).not.toContain('· decided by code');
    expect(page).toMatch(
      /@media \(min-width: 1100px\) \{\s*\.wt:not\(\.device-mobile\):not\(\.expanded\) \.wt-main \{ grid-template-columns:/,
    );
    expect(page).toMatch(
      /\.wt\.live:not\(\.device-mobile\):not\(\.expanded\) \.wt-panel \{[^}]*contain: size;/,
    );
  });

  it('makes the whole page fullscreen, with the step playing now as a caption under the video', () => {
    // The page, not only the video: the top bar and the controls stay, the script is left out.
    expect(WALKTHROUGH_SCRIPT).toContain("P=player('wt',{tick,full:w,");
    expect(WALKTHROUGH_SCRIPT).toContain("d.addEventListener('fullscreenchange',refit)");
    expect(page).toMatch(
      /\.wt:is\(:fullscreen, \.focus\) :is\([^)]*\.wt-panel[^)]*\) \{ display: none !important; \}/,
    );
    // The caption is in the window, empty until the script copies the playing step's words in.
    expect(page).toMatch(/<div class="screen">[\s\S]*<p class="fs-cap" id="wt-cap" hidden><\/p>/);
    expect(WALKTHROUGH_SCRIPT).toContain('on=a;say(a);');
    // Screen readers get the caption too, in place of the hidden script.
    expect(page).not.toMatch(/class="fs-cap"[^>]*aria-hidden/);
    // An expanded script's smaller video never holds the video small in fullscreen.
    expect(page).not.toMatch(/\.wt\.expanded \.wt-stage/);
    expect(page.match(/\.expanded:not\(:fullscreen, \.focus\) \.wt-stage \{/g)).toHaveLength(4);
    // A step that gives the page input has its icon, shown only in the caption.
    expect(page).toMatch(
      /<span class="fs-ico"><svg\s+class="icon"[^>]*>[\s\S]*?<\/svg><\/span>Click /,
    );
    expect(page).toContain('.fs-cap, .fs-ico, .fs-close { display: none; }');
    // Its button turns into "Exit fullscreen" while it is.
    expect(page).toContain('class="icon i-out"');
    expect(WALKTHROUGH_SCRIPT).toContain("f?'Exit fullscreen':'Fullscreen'");
  });

  it('lays the video out large when it is clicked on a wide screen, then plays and pauses it; the big play button only plays', () => {
    expect(WALKTHROUGH_SCRIPT).toContain('expand:true,');
    expect(WALKTHROUGH_SCRIPT).toContain(
      "v.addEventListener('click',()=>{if(down!==null)return;if(grow())v.play().catch(()=>{});else play.click()});",
    );
    expect(WALKTHROUGH_SCRIPT).toContain("big.addEventListener('click',()=>{v.play()");
    // Only by the screen's width: a phone without fullscreen keeps its script on a click.
    expect(WALKTHROUGH_SCRIPT).toContain('const grow=()=>{if(!o.expand||!o.inPage||!o.inPage()||');
    expect(page).toMatch(/\.screen video \{[^}]*cursor: pointer;/);
  });

  it("on a wide screen lays the page out as fullscreen without taking the browser's screen", () => {
    expect(WALKTHROUGH_SCRIPT).toContain("inPage:()=>matchMedia('(min-width: 901px)').matches,");
    // The class, not the Fullscreen API, and Escape leaves it as it leaves fullscreen.
    expect(WALKTHROUGH_SCRIPT).toContain('else if(inPage())focus(true);');
    expect(WALKTHROUGH_SCRIPT).toContain("e.key==='Escape'");
    // The same layout either way; only real fullscreen scrolls inside the element.
    expect(page).toContain('<div class="wt fs device-desktop"');
    expect(page).toContain('<main class="wt-main fs-main">');
    expect(page).toContain('.fs:is(:fullscreen, .focus) .fs-main { display: block;');
    expect(page).toContain('.fs:fullscreen { overflow: auto; }');
    expect(page).not.toMatch(/\.(wt|fs):fullscreen [.:]/);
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

describe('boxes on a phone', () => {
  const phone: JobRecord = { ...job, spec: { ...job.spec, device: 'mobile' } };
  const [note, saved] = ledger.cases;
  const scroll = {
    kind: 'scroll' as const,
    atMs: 1620,
    target: { x: 40, y: 80, width: 80, height: 40 },
    viewport: { width: 402, height: 681 },
  };
  /** The phone run's walkthrough and report, with each shot's and the scroll's record given. */
  const render = (visual: object, scale: object) => {
    const run = reportBundleOf(phone, {
      ...ledger,
      cases: [
        {
          ...note!,
          shots: (note!.shots ?? []).map((shot) => ({ ...shot, ...visual })),
          steps: [
            note!.steps![0]!,
            { index: 2, startMs: 1500, endMs: 3000, action: { ...scroll, ...scale } },
            note!.steps![2]!,
          ],
        },
        saved!,
      ],
    });
    return { walkthrough: renderWalkthrough(run), report: renderHtmlReport(run) };
  };

  it('are drawn when the run measured them where the phone showed them', () => {
    const { walkthrough, report } = render(
      { visual: { scale: 402 / 980, x: 0, y: 0 } },
      { scale: 402 / 980 },
    );
    expect(row(walkthrough, 'note-2')).toContain('data-box="0.1 0.1 0.5 0.05"');
    expect(row(walkthrough, 'note-2')).toContain('data-tb="0.0995 0.1175 0.199 0.0587"');
    expect(report).not.toContain(TARGET_UNPLACED);
  });

  it('are not drawn from an older run, which measured them in the page’s layout', () => {
    const { walkthrough, report } = render({}, {});
    expect(row(walkthrough, 'note-2')).not.toContain('data-box');
    expect(row(walkthrough, 'note-2')).not.toContain('data-tb');
    // Said in words instead, on the screenshot it would have been drawn on.
    expect(report).toContain(TARGET_UNPLACED);
    // On a desktop, where the layout is what shows, they are drawn as they always were.
    const desktop = renderWalkthrough(
      reportBundleOf(job, {
        ...ledger,
        cases: [
          {
            ...note!,
            steps: [
              note!.steps![0]!,
              { index: 2, startMs: 1500, endMs: 3000, action: scroll },
              note!.steps![2]!,
            ],
          },
          saved!,
        ],
      }),
    );
    expect(row(desktop, 'note-2')).toContain('data-box="0.1 0.1 0.5 0.05"');
    expect(row(desktop, 'note-2')).toContain('data-tb=');
  });
});

describe('report link to the walkthrough', () => {
  it('is shown only when the run has a walkthrough', () => {
    expect(renderHtmlReport(bundle)).not.toContain('walkthrough.html');
    const linked = renderHtmlReport({
      ...bundle,
      files: { ...bundle.files, walkthrough: runFiles.walkthrough },
    });
    expect(linked).toMatch(
      /<a\s+class="page"\s+href="walkthrough.html"\s+aria-label="Walkthrough"\s*><svg class="icon"[^]*?<\/svg><span class="words from-640">Walkthrough<\/span><\/a/,
    );
  });
});

describe('where a failed or blocked case stopped', () => {
  const [note, saved] = ledger.cases;
  const blocked: ReportBundle = reportBundleOf(job, {
    ...ledger,
    cases: [
      note!,
      {
        ...saved!,
        status: 'blocked',
        reason: 'Step 2 (expectText "this is a new line"): No visible element matched within 5 s.',
      },
    ],
  });
  const card = (report: string) => {
    const start = report.indexOf('id="case-saved"');
    return report.slice(start, report.indexOf('</article>', start));
  };

  it('names the step it stopped at and plays from the last step that worked, on the card', () => {
    const report = renderHtmlReport(blocked);
    const saved = card(report);
    expect(saved).toMatch(
      /<p class="stop">\s*<span class="k">Stopped at<\/span>Step 2: Expect the text <q class="value">this is a new line<\/q> to appear\s*<\/p>/,
    );
    // Step 1 started 50 ms into session 2's video: its timecode plays from there.
    expect(saved).toMatch(
      /<span class="k">Last step that worked<\/span>Step 1: Go to <code>\/notes<\/code>\s*<a\s+class="tc"\s+href="video\/session-2.webm#t=0.05"\s+data-s="2"\s+data-t="0.05"\s+aria-label="Play the video from 0:00\.1: the last step that worked"/,
    );
    // And in "What I didn't check", where a blocked case is listed.
    const skip = report.slice(report.indexOf('id="skip-saved"'));
    expect(skip.slice(0, skip.indexOf('skip-links'))).toContain('Last step that worked');
  });

  it('shows it on a failed case in Issues too', () => {
    const report = renderHtmlReport(bundle);
    const issue = report.slice(report.indexOf('id="issue-saved"'));
    expect(issue.slice(0, issue.indexOf('</article>'))).toContain(
      '<span class="k">Last step that worked</span>Step 1: Go to',
    );
  });

  it('links the last step that worked in the walkthrough, beside where it was decided', () => {
    const walk = renderWalkthrough(blocked);
    const start = walk.indexOf('class="wt-problems"');
    const problems = walk.slice(start, walk.indexOf('</section>', start));
    expect(problems).toMatch(
      /last step that worked \(step 1\)\s*<a\s+class="wt-pill"\s+href="video\/session-2.webm#t=0.05"\s+data-s="2"\s+data-t="0.05"\s+aria-label="Play from 0:00\.1: the last step that worked: Go to \/notes"/,
    );
  });

  it('has no last step when the first step decided it, and nothing for a case the review passed', () => {
    const first = reportBundleOf(job, {
      ...ledger,
      cases: [note!, { ...saved!, status: 'blocked', step: 1 }],
    });
    expect(card(renderHtmlReport(first))).toContain(
      '<span class="k">Stopped at</span>Step 1: Go to',
    );
    expect(renderHtmlReport(first)).not.toContain('Last step that worked');
    expect(renderWalkthrough(first)).not.toContain('last step that worked');
    const reviewed = renderHtmlReport({
      ...blocked,
      findings: {
        headline: 'The note was saved.',
        fixes: [],
        cases: [{ id: 'saved', passed: 'The check looked for the wrong text.' }],
      },
    });
    expect(card(reviewed)).not.toContain('class="stop"');
  });
});
