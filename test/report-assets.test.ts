import { describe, expect, it } from '@effect/vitest';
import { ConfigProvider, Effect, Schema } from 'effect';
import {
  AssetBaseUrl,
  FeedbackOrigin,
  renderHtmlReport,
  renderWalkthrough,
  REPORT_CSP,
  REPORT_SCRIPT,
  reportCsp,
  WALKTHROUGH_CSP,
  walkthroughCsp,
} from '../src/report/index.js';
import { videoFixPrompt } from '../packages/core/src/report/player.js';
import { ACCOUNT_SCRIPT } from '../packages/core/src/report/menu-bar.js';
import { cspHash } from '../packages/core/src/report/sha256.js';
import {
  type CaseLedger,
  type JobRecord,
  type ReportBundle,
  reportBundleOf,
  runFiles,
  ReportFeedback,
} from '../src/schema/index.js';
import { localFeedback } from '../src/cli/report-feedback.js';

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

describe('the Feedback button', () => {
  const attrs = (page: string) =>
    [...page.matchAll(/ data-fb-([a-z]+)="([^"]*)"/g)].map((m) => `${m[1]}=${m[2]}`);

  it('is on both local pages, sending to screw-bugs Cloud anonymously, with no metadata', () => {
    const plain = pages();
    for (const page of [plain.report, plain.walkthrough]) {
      expect(page).toMatch(/<button\s+type="button"\s+class="fb-open"[^>]*hidden\s*>/);
      expect(page).toContain('data-origin="https://screwbugs.dev"');
      expect(page).toContain('data-path="/api/report-feedback"');
      expect(page).toContain(`data-job="${job.jobId}"`);
      expect(page).not.toMatch(/\sdata-(hosted|credentials)[\s>]/);
      // A local page says what it sends: nothing of the report but what is pointed at.
      expect(page).toContain('nothing else from this report');
      expect(attrs(page)).toEqual([]);
      expect(cspOf(page)).toContain('connect-src https://screwbugs.dev;');
    }
    expect(plain.report).toContain('data-kind="report"');
    expect(plain.walkthrough).toContain('data-kind="walkthrough"');
  });

  it('is left out with feedback false, and then the pages connect nowhere', () => {
    const off = pages({ feedback: false });
    for (const page of [off.report, off.walkthrough]) {
      // The script still has the code, which finds no button and does nothing.
      expect(page).not.toContain('class="fb-open"');
      expect(page).not.toContain('class="fb"');
      expect(page).not.toContain('id="fb-bar"');
      expect(page).not.toContain('.fb-bar {');
      expect(cspOf(page)).not.toContain('connect-src');
    }
    expect(cspOf(off.report)).toBe(reportCsp(undefined, false));
    expect(cspOf(off.walkthrough)).toBe(walkthroughCsp(undefined, false));
  });

  it("is a link to the project's GitHub issues in a new tab on the local pages, with no form", () => {
    const local = pages({ feedback: 'issues' });
    for (const page of [local.report, local.walkthrough]) {
      expect(page).toMatch(
        /<a\s+class="fb-open"\s+href="https:\/\/github\.com\/uxstudioteam\/screw-bugs\/issues"\s+target="_blank"\s+rel="noopener noreferrer"\s+aria-label="Feedback on GitHub issues"\s*>/,
      );
      expect(page).not.toMatch(/<button\s+type="button"\s+class="fb-open"/);
      expect(page).not.toContain('class="fb"');
      expect(page).not.toContain('id="fb-bar"');
      expect(page).not.toContain('.fb-bar {');
      expect(page).toContain('.menubar .ends a.fb-open:not(.share-btn) {');
      expect(cspOf(page)).not.toContain('connect-src');
    }
    expect(cspOf(local.report)).toBe(reportCsp(undefined, false));
    expect(cspOf(local.walkthrough)).toBe(walkthroughCsp(undefined, false));
  });

  it('sends to another Cloud, with its cookies only when asked', () => {
    const dev = pages({ feedback: { origin: 'http://localhost:3000' } });
    expect(dev.report).toContain('data-origin="http://localhost:3000"');
    expect(cspOf(dev.report)).toContain('connect-src http://localhost:3000;');
    expect(dev.report).not.toMatch(/\sdata-credentials[\s>]/);
    const hosted = pages({
      assetBaseUrl,
      feedback: { origin: 'https://screwbugs.dev', credentials: true },
    });
    for (const page of [hosted.report, hosted.walkthrough]) {
      expect(page).toMatch(/\sdata-hosted\s/);
      expect(page).toMatch(/\sdata-credentials\s/);
      expect(page).toContain('this page’s address');
    }
  });

  it('takes only an origin of Cloud as where to send', () => {
    const ok = Schema.is(FeedbackOrigin);
    for (const good of [
      'https://screwbugs.dev',
      'https://staging.screwbugs.dev:8443',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
      'http://localhost:3000',
    ])
      expect(ok(good), good).toBe(true);
    for (const bad of [
      'http://screwbugs.dev',
      'https://screwbugs.dev/',
      'https://screwbugs.dev/api',
      'https://a@screwbugs.dev',
      'https://screwbugs.dev; script-src *',
      'https://screwbugs.dev"',
      'ftp://screwbugs.dev',
      'screwbugs.dev',
    ])
      expect(ok(bad), bad).toBe(false);
    // A caller that skipped decoding cannot get an unchecked origin into the page.
    expect(() =>
      renderHtmlReport(bundle, { feedback: { origin: 'https://x.dev; img-src *' } }),
    ).toThrow();
  });

  it('marks the parts of the pages with the run metadata only when asked, changing nothing else', () => {
    const plain = pages({ assetBaseUrl });
    const meta = pages({ assetBaseUrl, metadata: true });
    const strip = (page: string) => page.replaceAll(/ data-fb-[a-z]+="[^"]*"/g, '');
    expect(strip(meta.report)).toBe(plain.report);
    expect(strip(meta.walkthrough)).toBe(plain.walkthrough);
    expect(attrs(plain.report)).toEqual([]);
    const report = attrs(meta.report);
    // Cases (their cards and Tests rows), steps, screenshots, the failed case's issue, the player.
    for (const want of [
      'case=note',
      'case=saved',
      'step=1',
      'step=2',
      'step=3',
      'shot=01-01',
      'shot=02-04',
      'issue=issue-saved',
      'player=',
    ])
      expect(report, want).toContain(want);
    const walkthrough = attrs(meta.walkthrough);
    for (const want of ['case=note', 'case=saved', 'step=1', 'step=2', 'player='])
      expect(walkthrough, want).toContain(want);
    // Also on a local page, when a caller asks.
    expect(attrs(pages({ metadata: true }).report)).toContain('case=note');
  });
});

describe('ReportFeedback', () => {
  const target = {
    page: 'report',
    selector: 'article.case[data-id="note"]',
    tag: 'article',
    text: 'Adding a note Passed',
    label: '',
    html: '<article class="case">…</article>',
    rect: { x: 0, y: 400, width: 549, height: 120 },
  };
  const feedback = {
    message: 'The second case is hard to read.',
    page: { kind: 'report', hosted: false, version: '0.1.13' },
    targets: [target],
    viewport: { width: 1280, height: 800 },
    userAgent: 'Mozilla/5.0',
  };

  it('takes what a local page sends, and a hosted page its address and the parts', () => {
    expect(Schema.is(ReportFeedback)(feedback)).toBe(true);
    const hosted = {
      ...feedback,
      page: {
        kind: 'walkthrough',
        hosted: true,
        url: 'https://reports.screwbugs.dev/abc123/walkthrough',
      },
      targets: [{ ...target, part: { case: 'note', step: '2', session: '1', time: 3.25 } }],
    };
    expect(Schema.is(ReportFeedback)(hosted)).toBe(true);
  });

  it('refuses an empty message, too many things, and an address that is not https', () => {
    const is = Schema.is(ReportFeedback);
    expect(is({ ...feedback, message: '  ' })).toBe(false);
    expect(is({ ...feedback, targets: Array.from({ length: 11 }, () => target) })).toBe(false);
    expect(
      is({ ...feedback, page: { ...feedback.page, url: 'file:///home/me/report.html' } }),
    ).toBe(false);
    expect(is({ ...feedback, page: { ...feedback.page, kind: 'live' } })).toBe(false);
  });
});

describe("the local reports' feedback setting", () => {
  const withEnv = (env: Record<string, string>) =>
    localFeedback.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

  it.effect("links the project's GitHub issues, whatever Cloud SCREW_BUGS_CLOUD_URL names", () =>
    Effect.gen(function* () {
      expect(yield* withEnv({})).toBe('issues');
      expect(yield* withEnv({ SCREW_BUGS_FEEDBACK: '1' })).toBe('issues');
      expect(yield* withEnv({ SCREW_BUGS_CLOUD_URL: 'http://localhost:3000/' })).toBe('issues');
      expect(yield* withEnv({ SCREW_BUGS_CLOUD_URL: 'http://cloud.example' })).toBe('issues');
    }),
  );

  it.effect('is off with SCREW_BUGS_FEEDBACK=0', () =>
    Effect.gen(function* () {
      for (const value of ['0', 'false', 'no', 'OFF'])
        expect(yield* withEnv({ SCREW_BUGS_FEEDBACK: value })).toBe(false);
    }),
  );
});

describe("Cloud's extras on the report", () => {
  /** The run summary card's markup. */
  const cardOf = (page: string) =>
    page.slice(page.indexOf('<aside class="sum"'), page.indexOf('</aside>'));
  const withSpec = (spec: Partial<JobRecord['spec']>) => ({
    ...bundle,
    spec: { ...bundle.spec, ...spec },
  });
  const slackTrigger = {
    trigger: {
      source: 'slack' as const,
      prompt: 'Check notes.',
      url: 'https://acme.slack.com/archives/C1/p1',
    },
  };

  it('starts the card with the tested address, without its scheme and trailing slash, then a divider', () => {
    const card = cardOf(renderHtmlReport(bundle));
    expect(card).toMatch(
      /^<aside class="sum" aria-label="Run summary">\s*<div class="sum-top">\s*<a\s+class="sum-url"\s+href="https:\/\/a\.dev\/"\s+target="_blank"\s+rel="noopener noreferrer"\s+title="https:\/\/a\.dev\/"/,
    );
    expect(card).toContain('<span class="sum-url-text">a.dev</span>');
    expect(card).toMatch(
      /<\/a\s*>\s*<button class="sum-tog"[^>]*>[\s\S]*?<\/button>\s*<\/div>\s*<div class="sum-more" id="sum-more">\s*<div class="sum-in">\s*<hr class="sum-hr" \/>\s*<p class="sum-chips">/,
    );
    const deep = cardOf(
      renderHtmlReport(withSpec({ url: 'http://staging.copyfol.io/app/?q=<b>&x="1"/' })),
    );
    expect(deep).toContain(
      '<span class="sum-url-text">staging.copyfol.io/app/?q=&lt;b&gt;&amp;x=&quot;1&quot;</span>',
    );
    expect(deep).toContain(
      'title="http://staging.copyfol.io/app/?q=&lt;b&gt;&amp;x=&quot;1&quot;/"',
    );
    expect(cardOf(renderHtmlReport(withSpec({ url: 'https://staging.copyfol.io' })))).toContain(
      '<span class="sum-url-text">staging.copyfol.io</span>',
    );
    // An address that is not a web page is text, never a link.
    const odd = cardOf(renderHtmlReport(withSpec({ url: 'javascript:alert(1)' })));
    expect(odd).toContain('<p class="sum-url" title="javascript:alert(1)">');
    expect(odd).not.toContain('href="javascript:');
  });

  it('shows what the run cost as a pill after the device, only when above 0', () => {
    const pills = (page: string) => cardOf(page).match(/class="pill[^"]*"/g)?.length ?? 0;
    const plain = renderHtmlReport(bundle);
    const cost = renderHtmlReport(bundle, { costUsd: 0.487 });
    expect(cardOf(cost)).toMatch(
      /Desktop[^<]*<\/span\s*><span class="pill mono"\s*><span class="sr">Cost: <\/span>\$0\.49<\/span\s*>/,
    );
    expect(pills(cost)).toBe(pills(plain) + 1);
    expect(cardOf(renderHtmlReport(bundle, { costUsd: 12 }))).toContain('$12.00</span');
    expect(cardOf(renderHtmlReport(bundle, { costUsd: 0.004 }))).toContain(
      '<span class="sr">Cost: </span>&lt;$0.01</span',
    );
    for (const costUsd of [
      undefined,
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '0.5' as never,
    ]) {
      expect(renderHtmlReport(bundle, { costUsd })).toBe(plain);
    }
  });

  it('links where Cloud posted the report in the place of where the request came from', () => {
    const asked = withSpec(slackTrigger);
    const plain = renderHtmlReport(asked);
    expect(cardOf(plain)).toContain('<span>View on Slack</span>');
    const github = cardOf(
      renderHtmlReport(asked, {
        reply: { source: 'github', url: 'https://github.com/acme/app/pull/7#issuecomment-1' },
      }),
    );
    expect(github).toMatch(
      /<a\s+class="sum-src"\s+href="https:\/\/github\.com\/acme\/app\/pull\/7#issuecomment-1"\s+target="_blank"\s+rel="noopener noreferrer"\s*>/,
    );
    expect(github).toContain('<span>Read the report on GitHub</span>');
    expect(github).not.toContain('acme.slack.com');
    expect(github.match(/class="sum-src"/g)).toHaveLength(1);
    const slack = cardOf(
      renderHtmlReport(bundle, {
        reply: { source: 'slack', url: 'https://acme.slack.com/archives/C1/p2' },
      }),
    );
    expect(slack).toContain('<span>Read the report on Slack</span>');
    expect(slack).toContain('fill="#36c5f0"');
    // Without one, or with one that is not what it should be, the request's link as before.
    for (const reply of [
      undefined,
      { source: 'github', url: 'javascript:alert(1)' },
      { source: 'github', url: 'not a url' },
      { source: 'gitlab', url: 'https://gitlab.com/a' },
      { source: 'slack' },
      'https://github.com/a' as never,
    ]) {
      expect(renderHtmlReport(asked, { reply: reply as never })).toBe(plain);
    }
  });

  it('puts Sign in beside Feedback for a Cloud app, connecting to it, and nothing without one', () => {
    const plain = renderHtmlReport(bundle);
    expect(plain).not.toContain('acct');
    const hosted = renderHtmlReport(bundle, { account: { origin: 'https://screwbugs.dev' } });
    expect(hosted).toMatch(
      /class="fb-open"[\s\S]*?<\/button><a\s+class="acct-btn"\s+id="acct"\s+href="https:\/\/screwbugs\.dev\/sign-in\?next=%2Fshares"\s+data-origin="https:\/\/screwbugs\.dev"/,
    );
    expect(hosted).toContain('<span class="acct-word">Sign in</span>');
    expect(hosted).toContain('.menubar .ends a.acct-btn:not(.share-btn) {');
    // On a phone, beside it, Share is by its icon alone so the date keeps its room.
    expect(hosted).toContain(
      '.menubar.lean .ends .share-btn { width: 32px; height: 32px; padding: 0; }',
    );
    expect(plain).not.toContain('.menubar.lean .ends .share-btn');
    expect(hosted).toContain(`<script>${ACCOUNT_SCRIPT}</script>`);
    expect(ACCOUNT_SCRIPT).toContain("fetch(o+'/api/report-viewer',{credentials:'include'})");
    expect(ACCOUNT_SCRIPT).toContain("a.href=o+'/shares'");
    expect(ACCOUNT_SCRIPT).toContain("textContent='My shares'");
    // The same origin as Feedback's is in connect-src once, and the button's script is allowed.
    expect(cspOf(hosted)).toBe(
      reportCsp(undefined, 'https://screwbugs.dev', 'https://screwbugs.dev'),
    );
    expect(cspOf(hosted)).toContain('connect-src https://screwbugs.dev;');
    expect(cspOf(hosted)).toContain(
      `script-src ${cspHash(REPORT_SCRIPT)} ${cspHash(ACCOUNT_SCRIPT)};`,
    );
    // Another one is added; without Feedback it is the only one.
    const dev = renderHtmlReport(bundle, { account: { origin: 'http://localhost:3000' } });
    expect(cspOf(dev)).toContain('connect-src https://screwbugs.dev http://localhost:3000;');
    const alone = renderHtmlReport(bundle, {
      feedback: false,
      account: { origin: 'https://screwbugs.dev' },
    });
    expect(cspOf(alone)).toContain('connect-src https://screwbugs.dev;');
    expect(alone).toContain('class="acct-btn"');
    // Without one, or with one that is not a Cloud origin, no button and the same policy.
    for (const account of [
      undefined,
      { origin: 'https://screwbugs.dev/' },
      { origin: 'http://screwbugs.dev' },
      { origin: 'https://screwbugs.dev; script-src *' },
      { origin: 42 },
      {},
      'https://screwbugs.dev',
    ]) {
      expect(renderHtmlReport(bundle, { account: account as never })).toBe(plain);
    }
    expect(cspOf(plain)).toBe(REPORT_CSP);
    // The walkthrough has none of it.
    expect(renderWalkthrough(bundle, { account: { origin: 'https://screwbugs.dev' } })).toBe(
      renderWalkthrough(bundle),
    );
  });
});
