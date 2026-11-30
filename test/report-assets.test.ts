import { describe, expect, it } from '@effect/vitest';
import { Schema } from 'effect';
import {
  AssetBaseUrl,
  renderHtmlReport,
  renderWalkthrough,
  REPORT_CSP,
  reportCsp,
  WALKTHROUGH_CSP,
  walkthroughCsp,
} from '../src/report/index.js';
import { videoFixPrompt } from '../packages/core/src/report/player.js';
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
          { action: 'fill', target: { label: 'Note' }, value: 'a line' },
          { action: 'click', target: { role: 'button', name: 'Save' } },
        ],
      },
      {
        id: 'saved',
        title: 'The note shows in the list',
        steps: [
          { action: 'goto', url: '/notes' },
          { action: 'expectText', text: 'a line' },
        ],
      },
    ],
  },
};

const shot = (id: string, path: string, step: number, atMs: number) => ({
  id,
  path,
  name: `step${step}`,
  kind: 'step' as const,
  step,
  fullPage: false,
  width: 1280,
  height: 800,
  target: { x: 128, y: 80, width: 640, height: 40 },
  targetAtMs: atMs,
  atMs,
});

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
        { index: 3, startMs: 3000, endMs: 4000 },
      ],
      evidence: ['evidence/01/01-step2.png', 'evidence/01/02-step3.png'],
      shots: [
        shot('01-01', 'evidence/01/01-step2.png', 2, 2900),
        shot('01-02', 'evidence/01/02-step3.png', 3, 3900),
      ],
    },
    {
      id: 'saved',
      title: 'The note shows in the list',
      status: 'failed',
      reason: 'Step 2 (expectText "a line"): The text did not appear within 5 s.',
      step: 2,
      session: 2,
      startMs: 50,
      endMs: 7000,
      steps: [
        { index: 1, startMs: 50, endMs: 900 },
        { index: 2, startMs: 900, endMs: 6000 },
      ],
      evidence: [
        'evidence/02/01-step1.png',
        'evidence/02/02-step1.png',
        'evidence/02/03-step1.png',
        'evidence/02/04-step2-failed.png',
      ],
      shots: [
        shot('02-01', 'evidence/02/01-step1.png', 1, 100),
        shot('02-02', 'evidence/02/02-step1.png', 1, 200),
        shot('02-03', 'evidence/02/03-step1.png', 1, 300),
        shot('02-04', 'evidence/02/04-step2-failed.png', 2, 5900),
      ],
    },
  ],
};

const bundle: ReportBundle = {
  ...reportBundleOf(job, ledger, { findings: { headline: 'Saving works.', fixes: [], cases: [] } }),
  files: {
    ledger: runFiles.ledger,
    html: runFiles.html,
    evidenceDir: runFiles.evidenceDir,
    walkthrough: runFiles.walkthrough,
  },
};

const BASE = 'https://media.screwbugs.dev/runs/20261103-101500-ab12/';
const ORIGIN = 'https://media.screwbugs.dev';
const assetBaseUrl = Schema.decodeUnknownSync(AssetBaseUrl)(BASE);

/** Every `src`, `href` and `data-session-src` value on a page, unescaped. */
const links = (page: string) =>
  [...page.matchAll(/\s(src|href|data-session-src)="([^"]*)"/g)].map((m) =>
    m[2]!.replaceAll('&amp;', '&'),
  );

/** The page's policy, from its meta tag. */
const cspOf = (page: string) =>
  /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page)![1]!.replaceAll('&#39;', "'");

/** Links that are not to a file of the run: in the page, data URLs, the web, the other page. */
const notAFile = (link: string) =>
  link.startsWith('#') ||
  link.startsWith('data:') ||
  /^https:\/\/(fonts\.(googleapis|gstatic)\.com|screwbugs\.dev|github\.com|a\.dev)\b/.test(link) ||
  link === 'walkthrough.html' ||
  link === 'report.html' ||
  // The Share button: a route of the report server that served the page, never a file.
  link.startsWith('/.screw-bugs/share/start?');

const pages = (options?: Parameters<typeof renderHtmlReport>[1]) => ({
  report: renderHtmlReport(bundle, options),
  walkthrough: renderWalkthrough(bundle, options),
});

describe('asset base URL', () => {
  it('leaves both pages as they are without it', () => {
    const plain = pages();
    expect(pages({})).toEqual(plain);
    expect(pages({ assetBaseUrl: undefined })).toEqual(plain);
    expect(cspOf(plain.report)).toBe(REPORT_CSP);
    expect(cspOf(plain.walkthrough)).toBe(WALKTHROUGH_CSP);
    expect(reportCsp()).toBe(REPORT_CSP);
    expect(walkthroughCsp()).toBe(WALKTHROUGH_CSP);
    // Files by relative path, as before.
    expect(plain.report).toContain('src="evidence/02/04-step2-failed.png"');
    expect(plain.report).toContain('href="ledger.json"');
    // Paused, the player shows where the first page had loaded; it plays from 0.
    expect(plain.walkthrough).toMatch(/data-start="0"\s+src="video\/session-1.webm#t=1.5"/);
    // The findings link, on the same line as the other raw files, as before.
    expect(plain.report).toContain(
      'href="evidence.json">evidence.json</a> · <a class="file" href="findings.json">findings.json</a>',
    );
  });

  it("leaves out the link button's warning that a link to a moment opens only where it is served", () => {
    const plain = pages();
    const hosted = pages({ assetBaseUrl });
    for (const page of [plain.report, plain.walkthrough]) {
      expect(page.match(/class="link"\s+data-local/g)).toHaveLength(1);
    }
    for (const page of [hosted.report, hosted.walkthrough]) {
      expect(page).toContain('class="link"');
      expect(page).not.toMatch(/class="link"\s+data-local/);
    }
  });

  it('links every file of the run under it, and the other page relatively', () => {
    const hosted = pages({ assetBaseUrl });
    for (const page of [hosted.report, hosted.walkthrough]) {
      const files = links(page).filter((link) => !notAFile(link));
      expect(files.length).toBeGreaterThan(0);
      for (const link of files) expect(link.startsWith(BASE), link).toBe(true);
      expect(page).not.toMatch(/(src|href|data-session-src)="(evidence|video)\//);
    }
    const { report, walkthrough } = hosted;
    // Screenshots: the frame's image and link, the viewer's file link, a card's pile.
    expect(report).toContain(`src="${BASE}evidence/02/04-step2-failed.png"`);
    expect(report).toContain(
      `href="${BASE}evidence/01/02-step3.png" target="_blank" rel="noopener">evidence/01/02-step3.png</a>`,
    );
    expect(report).toMatch(
      new RegExp(`<button\\s+type="button"\\s+class="stack[^"]*"[^]*?src="${BASE}evidence/02/`),
    );
    // The videos, timecodes with their fragment, and the session list.
    expect(report).toContain(`data-start="0.1"\n          src="${BASE}video/session-1.webm#t=1.5"`);
    expect(report).toContain(`data-session-src="${BASE}video/session-1.webm"`);
    expect(report).toContain(`href="${BASE}video/session-2.webm#t=0.9"`);
    expect(walkthrough).toContain(
      `data-start="0"\n          src="${BASE}video/session-1.webm#t=1.5"`,
    );
    expect(walkthrough).toContain(`href="${BASE}video/session-2.webm#t=0.9"`);
    // The pages link each other relatively: the host serves them side by side.
    expect(report).toMatch(/<a\s+class="page"\s+href="walkthrough.html"/);
    expect(walkthrough).toMatch(/<a\s+class="page"\s+href="report.html"/);
    expect(walkthrough).toContain('<span class="words from-640">Report</span>');
  });

  it('leaves the raw data out: a host stores only screenshots and videos', () => {
    const rawFiles = [runFiles.ledger, runFiles.job, runFiles.evidence, runFiles.findings];
    const { report, walkthrough } = pages({ assetBaseUrl });
    for (const page of [report, walkthrough]) {
      expect(page).not.toContain('Raw data');
      for (const link of links(page))
        for (const file of rawFiles) expect(link.endsWith(file), link).toBe(false);
    }
    // Without it, the row and every raw file are still there, by relative path.
    const plain = renderHtmlReport(bundle);
    expect(plain).toContain('Raw data');
    for (const file of rawFiles) expect(links(plain)).toContain(file);
  });

  it('offers the prompt to fix a video that does not load only on local pages', () => {
    const local = pages();
    const hosted = pages({ assetBaseUrl });
    expect(local.report).toContain('id="rp-fix"');
    expect(local.walkthrough).toContain('id="wt-fix"');
    for (const page of [local.report, local.walkthrough])
      expect(page).toContain(
        'data-template="The screw-bugs video of run 20261103-101500-ab12 does not play in my browser.',
      );
    // A hosted page's reader has no run folder or agent to fix it with.
    for (const page of [hosted.report, hosted.walkthrough]) {
      expect(page).not.toContain('class="fix-copy"');
      expect(page).not.toContain('data-template=');
    }
    const prompt = videoFixPrompt('20261103-101500-ab12');
    expect(prompt).toContain('- Video: .screw-bugs/runs/20261103-101500-ab12/{video}\n');
    for (const field of ['{page}', '{browser}', '{error}']) expect(prompt).toContain(field);
    expect(prompt).toContain('`npx screw-bugs doctor`');
    expect(prompt).toContain('`npx screw-bugs report 20261103-101500-ab12`');
    expect(prompt).toContain('Do not change or delete anything in the run folder.');
  });

  it('lets images and media, and nothing else, load from its origin', () => {
    const hosted = pages({ assetBaseUrl });
    const expected = {
      report: [REPORT_CSP, reportCsp(ORIGIN)],
      walkthrough: [WALKTHROUGH_CSP, walkthroughCsp(ORIGIN)],
    } as const;
    for (const name of ['report', 'walkthrough'] as const) {
      const [local, policy] = expected[name];
      expect(cspOf(hosted[name])).toBe(policy);
      const directives = new Map(
        policy.split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1)]),
      );
      const before = new Map(
        local.split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1)]),
      );
      expect([...directives.keys()]).toEqual([...before.keys()]);
      for (const [directive, sources] of directives) {
        expect(sources, directive).toEqual(
          directive === 'img-src' || directive === 'media-src'
            ? [...before.get(directive)!, ORIGIN]
            : before.get(directive),
        );
      }
    }
  });

  it('joins percent-escaped bases and keeps the origin without the path', () => {
    const base = Schema.decodeUnknownSync(AssetBaseUrl)('https://cdn.example:8443/a%20b/run-1/');
    const report = renderHtmlReport(bundle, { assetBaseUrl: base });
    expect(report).toContain('src="https://cdn.example:8443/a%20b/run-1/evidence/02/');
    expect(cspOf(report)).toContain("img-src 'self' file: data: https://cdn.example:8443;");
    expect(cspOf(report)).toContain("media-src 'self' file: https://cdn.example:8443;");
  });

  it('uses the base as the URL parser normalizes it', () => {
    for (const [given, base, origin] of [
      ['https://MEDIA.Example/Runs/', 'https://media.example/Runs/', 'https://media.example'],
      ['https://media.example:443/r/', 'https://media.example/r/', 'https://media.example'],
      [
        'https://bücher.example/r/',
        'https://xn--bcher-kva.example/r/',
        'https://xn--bcher-kva.example',
      ],
    ] as const) {
      const report = renderHtmlReport(bundle, {
        assetBaseUrl: Schema.decodeUnknownSync(AssetBaseUrl)(given),
      });
      expect(report).toContain(`src="${base}evidence/02/04-step2-failed.png"`);
      expect(cspOf(report)).toContain(`img-src 'self' file: data: ${origin};`);
      expect(cspOf(report)).toContain(`media-src 'self' file: ${origin};`);
    }
  });

  it('takes only https URLs that end with a slash and cannot break out', () => {
    for (const good of [
      'https://media.screwbugs.dev/',
      BASE,
      'https://localhost:8443/x/',
      'https://media.example/a%20b/',
      'https://MEDIA.example/',
      'https://media.example:443/',
      'https://bücher.example/',
    ])
      expect(Schema.is(AssetBaseUrl)(good), good).toBe(true);
    for (const bad of [
      '',
      'http://media.example/',
      'file:///runs/',
      'javascript:alert(1)//',
      'data:,x/',
      '//media.example/',
      'https://media.example',
      'https://media.example/runs',
      'https://media.example/a"b/',
      "https://media.example/a'b/",
      'https://media.example/a;b/',
      'https://media.example/a,b/',
      'https://media.example/a b/',
      'https://media.example/a\nb/',
      'https://media.example/a<b/',
      'https://media.example/a\\b/',
      'https://media.example/%zz/',
      ' https://media.example/',
      'https://user:pw@media.example/',
      'https://media.example/?q=1/',
      'https://media.example/#x/',
      'https://media.example/./',
      'https://media.example/%2E/',
      'https://media.example/a?/',
      'https://media.example/a#/',
      'https://media.example/a/../',
      "https://media.example/'; script-src *; /",
    ])
      expect(Schema.is(AssetBaseUrl)(bad), JSON.stringify(bad)).toBe(false);
  });

  it('refuses to render with an unchecked base URL', () => {
    const forged = { assetBaseUrl: 'https://evil.example/"><script>/' as AssetBaseUrl };
    expect(() => renderHtmlReport(bundle, forged)).toThrow();
    expect(() => renderWalkthrough(bundle, forged)).toThrow();
  });
});

describe('links between the pages', () => {
  /** The menu bar's links to another page of the run: `[href, name]` each. */
  const pageLinks = (page: string) =>
    [
      ...page.matchAll(
        /<a\s+class="page"\s+href="([^"]*)"\s+aria-label="([^"]*)"\s*>[^]*?<span class="words from-640">([^<]*)<\/span><\/a/g,
      ),
    ].map((m) => {
      expect(m[3]).toBe(m[2]);
      return [m[1], m[2]];
    });
  const withoutWalkthrough: ReportBundle = {
    ...bundle,
    files: { ledger: runFiles.ledger, html: runFiles.html, evidenceDir: runFiles.evidenceDir },
  };

  for (const [name, options] of [
    ['on disk', undefined],
    ['with an asset base URL', { assetBaseUrl }],
  ] as const) {
    describe(name, () => {
      it('the report links to the walkthrough, relatively, only when the run has one', () => {
        expect(pageLinks(renderHtmlReport(bundle, options))).toEqual([
          ['walkthrough.html', 'Walkthrough'],
        ]);
        const alone = renderHtmlReport(withoutWalkthrough, options);
        expect(pageLinks(alone)).toEqual([]);
        expect(alone).not.toContain('walkthrough.html');
      });

      it('the walkthrough always links back to the report, relatively', () => {
        for (const run of [bundle, withoutWalkthrough])
          expect(pageLinks(renderWalkthrough(run, options))).toEqual([['report.html', 'Report']]);
        // A report path that is not a plain relative one: the run's own report.html, never it.
        const odd = { ...bundle, files: { ...bundle.files, html: '/elsewhere/../report.html' } };
        expect(pageLinks(renderWalkthrough(odd, options))).toEqual([['report.html', 'Report']]);
      });
    });
  }
});
