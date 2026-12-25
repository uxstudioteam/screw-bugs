import { NodeHttpClient, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { ConfigProvider, Effect, FileSystem, Layer } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { TestClock } from 'effect/testing';
import {
  encodableFiles,
  HIDDEN,
  pngSize,
  renameFiles,
  scrubBundle,
  scrubText,
  scrubUrl,
  ReportRenderer,
  shareable,
  shareFiles,
  typesSecret,
  WEBP_MAX_SIDE,
  webpPath,
  webpSize,
} from '../src/core/index.js';
import { listen } from '../src/cli/report-server.js';
import {
  challengeOf,
  CLOUD_ANSWER_TIMEOUT,
  makeShareRoutes,
  onThisMachine,
  originOf,
  SHARE_PATHS,
  SHARES_KEPT,
  ShareSource,
  UPLOAD_CONCURRENCY,
} from '../src/cli/share.js';
import {
  cspHash,
  renderHtmlReport,
  renderSharePage,
  renderWalkthrough,
  reportRendererHtml,
  ReportRendererHtml,
  SHARE_PAGE_SCRIPT,
  sharePageCsp,
} from '../src/report/index.js';
import { type ReportBundle, reportBundleOf } from '../src/schema/index.js';
import { tempRoot } from './fakes.js';
import {
  awayFromThisMachine,
  bundle,
  confirm,
  fakeCloud,
  fakePng,
  fakeWebp,
  job,
  ledger,
  location,
  offered,
  own,
  PNG,
  riffWebp,
  settle,
  settleClaims,
  settleTicking,
  sharing,
  tick,
  TICKET,
  VIDEO,
  vp8,
  vp8l,
  vp8x,
  withShots,
} from './share-fixture.js';

describe('what a share holds', () => {
  it('hides credentials and secret-looking parameters in URLs, and leaves others byte for byte', () => {
    expect(scrubUrl('https://a.dev/x?lang=en&page=2')).toBe('https://a.dev/x?lang=en&page=2');
    expect(scrubUrl('https://A.dev/x')).toBe('https://A.dev/x');
    expect(scrubUrl('https://user:pw@a.dev/')).toBe('https://a.dev/');
    expect(scrubUrl('https://a.dev/?token=1&lang=en&api_key=2')).toBe(
      `https://a.dev/?token=${HIDDEN}&lang=en&api_key=${HIDDEN}`,
    );
    expect(scrubUrl('https://a.dev/cb#access_token=t&state=s&scope=read')).toBe(
      `https://a.dev/cb#access_token=${HIDDEN}&state=${HIDDEN}&scope=read`,
    );
    expect(scrubUrl('not a url')).toBe('not a url');
    // A secret holding characters that end a URL in prose is hidden whole.
    expect(scrubText('https://example.test/?token=abc)def')).toBe(
      `https://example.test/?token=${HIDDEN}`,
    );
    expect(scrubText('See https://example.test/?token=abc)def]ghi" now.')).toBe(
      `See https://example.test/?token=${HIDDEN} now.`,
    );
    // Credentials may hold what a URL's user info may (`'`, `(`, `)`, `,`; RFC 3986).
    expect(scrubText("https://us)er:p(w',x@a.dev/x")).toBe('https://a.dev/x');
    // Ending in such characters, or made of them: hidden whole, with the punctuation after it.
    expect(scrubText('See https://example.test/?token=abc)]}! now')).toBe(
      `See https://example.test/?token=${HIDDEN} now`,
    );
    expect(scrubText('See https://example.test/?token=)]}. now')).toBe(
      `See https://example.test/?token=${HIDDEN} now`,
    );
    // With nothing to hide, the sentence keeps its punctuation.
    expect(scrubText('See (https://a.dev/x?lang=en).')).toBe('See (https://a.dev/x?lang=en).');
    expect(scrubText('Open <https://a.dev/?key=k1>, "https://a.dev/?key=k2".')).toBe(
      `Open <https://a.dev/?key=${HIDDEN} "https://a.dev/?key=${HIDDEN}`,
    );
    // Punctuation after a URL that ends with a secret may be the secret's: it goes with it.
    expect(scrubText('Failed at https://a.dev/?sig=abc, then (https://b.dev/?code=1).')).toBe(
      `Failed at https://a.dev/?sig=${HIDDEN} then (https://b.dev/?code=${HIDDEN}`,
    );
    // After one that ends otherwise, it stays.
    expect(scrubText('HTTP 500 at https://a.dev/?session=s1&x=1. Then https://u:p@a.dev/.')).toBe(
      `HTTP 500 at https://a.dev/?session=${HIDDEN}&x=1. Then https://a.dev/.`,
    );
  });

  it('hides secrets in URLs relative to the page, alone and in text, and leaves others as they are', () => {
    expect(scrubUrl('/?token=s3cr3t')).toBe(`/?token=${HIDDEN}`);
    expect(scrubUrl('/reset?lang=en&code=abc#access_token=xyz&scope=read')).toBe(
      `/reset?lang=en&code=${HIDDEN}#access_token=${HIDDEN}&scope=read`,
    );
    expect(scrubUrl('./cb?state=s')).toBe(`./cb?state=${HIDDEN}`);
    expect(scrubUrl('../x?sig=1')).toBe(`../x?sig=${HIDDEN}`);
    expect(scrubUrl('?session=s1&page=2')).toBe(`?session=${HIDDEN}&page=2`);
    expect(scrubUrl('#id_token=t')).toBe(`#id_token=${HIDDEN}`);
    expect(scrubUrl('//user:pw@a.dev/x?key=k')).toBe(`//a.dev/x?key=${HIDDEN}`);
    // Nothing to hide: byte for byte, also where URLSearchParams would write it otherwise.
    for (const same of ['/x?q=a+b%20c&lang=en', '/a/b', '#section', '#fff', '//a.dev/x?lang=en'])
      expect(scrubUrl(same)).toBe(same);
    // Relative to the page's own folder, as a goto may be (`reset?code=…`), and inside other text
    // without spaces.
    expect(scrubUrl('reset?code=abc&lang=en')).toBe(`reset?code=${HIDDEN}&lang=en`);
    expect(scrubUrl('url=/reset?code=abc')).toBe(`url=/reset?code=${HIDDEN}`);
    expect(scrubUrl('//user:pw@a.dev/x')).toBe('//a.dev/x');
    // Not a URL, or nothing to hide: a word, a sentence, a selector.
    for (const other of ['token=1', 'a /x?lang=1', '#main', 'input[name="otp"]', '//note'])
      expect(scrubUrl(other)).toBe(other);
    expect(scrubText('/?token=s3cr3t')).toBe(`/?token=${HIDDEN}`);
    // In a sentence, as a reason quotes a goto: hidden whole, with punctuation after a secret.
    expect(
      scrubText('Looking for "Welcome" after opening /?token=s3cr3t: The text did not appear.'),
    ).toBe(`Looking for "Welcome" after opening /?token=${HIDDEN} The text did not appear.`);
    expect(scrubText('Went to /x?code=1&lang=en, then (./y?sig=2).')).toBe(
      `Went to /x?code=${HIDDEN}&lang=en, then (./y?sig=${HIDDEN}`,
    );
    // A path inside an absolute URL is the absolute URL's, scrubbed once.
    expect(scrubText('See https://a.dev/x?token=1 and /y?key=2 now')).toBe(
      `See https://a.dev/x?token=${HIDDEN} and /y?key=${HIDDEN} now`,
    );
    // A bare query, a path relative to the folder, after `=`, and credentials without a query.
    expect(
      scrubText('Looking for "Welcome" after opening ?token=s3cr3t: The text did not appear.'),
    ).toBe(`Looking for "Welcome" after opening ?token=${HIDDEN} The text did not appear.`);
    expect(scrubText('after opening reset?code=s3cr3t: no')).toBe(
      `after opening reset?code=${HIDDEN} no`,
    );
    expect(scrubText('Got url=/reset?code=s3cr3t back')).toBe(`Got url=/reset?code=${HIDDEN} back`);
    expect(scrubText('See //user:password@example.com/path now')).toBe(
      'See //example.com/path now',
    );
    // Credentials of an absolute URL inside other text, as in `url=…` or JSON.
    expect(scrubText('url=https://user:pw@a.dev/x?lang=en')).toBe('url=https://a.dev/x?lang=en');
    expect(scrubText('{"url":"https://user:pw@a.dev/x?lang=en"}')).toBe(
      '{"url":"https://a.dev/x?lang=en"}',
    );
    // A fragment after a query without a value, and URLs side by side in a list.
    expect(scrubText('See /reset?lang#token=s3cr3t now')).toBe(
      `See /reset?lang#token=${HIDDEN} now`,
    );
    expect(scrubText('Examples: ["/x?lang=en","/reset?token=s3cr3t"]')).toBe(
      // The secret's value runs to whitespace: the quote and bracket after it go with it.
      `Examples: ["/x?lang=en","/reset?token=${HIDDEN}`,
    );
    // Credentials of a protocol-relative URL after other text, in markdown or HTML.
    for (const [text, scrubbed] of [
      ['url=//user:pw@a.dev/x?token=foo', `url=//a.dev/x?token=${HIDDEN}`],
      ['See [link](//user:pw@a.dev/path) now', 'See [link](//a.dev/path) now'],
      ['<a href=//user:pw@a.dev/path>link</a>', '<a href=//a.dev/path>link</a>'],
    ] as const)
      expect(scrubText(text)).toBe(scrubbed);
    // A secret holding a comma or a quote is hidden whole.
    expect(scrubText('/?token=abc,s3cr3t')).toBe(`/?token=${HIDDEN}`);
    expect(scrubText("/?token=abc's3cr3t")).toBe(`/?token=${HIDDEN}`);
    // Markdown links side by side, with no space between them.
    expect(scrubText('See [a](/x?lang=en);[b](/y?token=s3cr3t) now')).toBe(
      `See [a](/x?lang=en);[b](/y?token=${HIDDEN} now`,
    );
    // A name written percent-encoded.
    expect(scrubText('/x?api%5Fkey=k&lang=en')).toBe(`/x?api%5Fkey=${HIDDEN}&lang=en`);
    // A password holding `@`, as a URL parser reads it; `//` inside a path is not a host's.
    expect(scrubText('https://user:part@s3cr3t@a.dev/path')).toBe('https://a.dev/path');
    for (const same of [
      'Opened https://a.dev/a//contact@a.dev successfully.',
      'file:///home/me@work/x',
    ])
      expect(scrubText(same)).toBe(same);
    // A URL percent-encoded inside another's parameter, as a redirect gives it.
    expect(scrubText('https://a.dev/?next=%2Freset%3Ftoken%3Ds3cr3t%26lang%3Den')).toBe(
      `https://a.dev/?next=%2Freset%3Ftoken%3D${HIDDEN}%26lang%3Den`,
    );
    expect(scrubText('url=https%3A%2F%2Fuser%3As3cr3t%40a.dev%2Fx')).toBe(
      'url=https%3A%2F%2Fa.dev%2Fx',
    );
    // Encoded and plain mixed, and a URL encoded once inside another's parameter.
    for (const [text, scrubbed] of [
      ['?next=https%3A//user:s3cr3t@a.dev/', '?next=https%3A//a.dev/'],
      ['?next=https://user%3As3cr3t%40a.dev%2F', '?next=https://a.dev%2F'],
      [
        'https%3A%2F%2Fa.dev%2F%3Fnext%3D%2F%2Fuser%3As3cr3t%40b.dev%2F',
        'https%3A%2F%2Fa.dev%2F%3Fnext%3D%2F%2Fb.dev%2F',
      ],
    ] as const)
      expect(scrubText(text)).toBe(scrubbed);
    // Slashes plain and encoded mixed, and protocol-relative in encoded JSON.
    for (const [text, scrubbed] of [
      ['?next=https%3A%2F/user%3As3cr3t%40a.dev%2Fx', '?next=https%3A%2F/a.dev%2Fx'],
      [
        '?data=%7B%22url%22%3A%22%2F%2Fuser%3As3cr3t%40a.dev%2Fx%22%7D',
        '?data=%7B%22url%22%3A%22%2F%2Fa.dev%2Fx%22%7D',
      ],
    ] as const)
      expect(scrubText(text)).toBe(scrubbed);
    // Slashes as a browser forgives them after `https:`.
    for (const text of [
      'https:////user:pw@a.dev/path',
      'https:/user:pw@a.dev/path',
      'https:user:pw@a.dev/path',
      'HTTPS:\\\\user:pw@a.dev/path',
    ])
      expect(scrubText(text)).not.toContain('pw');
    // An email address after a URL, in JSON or markdown, is not a URL's credentials.
    for (const same of [
      '{"url":"https://a.dev","email":"user@a.dev"}',
      '[https://a.dev](mailto:contact@a.dev)',
      'https://a.dev|user@a.dev',
      // The same JSON percent-encoded in a parameter.
      '?data=%7B%22url%22%3A%22https%3A%2F%2Fa.dev%22%2C%22email%22%3A%22user%40b.dev%22%7D',
      'Read the https: docs at user@a.dev now',
      // `http:` inside a path is not a URL's start.
      'https://a.dev/docs/http:contact@b.dev',
      // An email in a path after encoded slashes.
      '?next=https:%2F%2Fa.dev%2Fcontact%40b.dev',
    ])
      expect(scrubText(same)).toBe(same);
    // An encoded `&` in a plain value is the value's own.
    expect(scrubText('/x?token=ab%26cd&lang=en')).toBe(`/x?token=${HIDDEN}&lang=en`);
    // Names holding encoded delimiters, which a URL decodes as part of the name.
    expect(scrubText('https://a.dev/?token%26hint=s3cr3t')).toBe(
      `https://a.dev/?token%26hint=${HIDDEN}`,
    );
    expect(scrubText('https://a.dev/?foo%3Dtoken=s3cr3t')).toBe(
      `https://a.dev/?foo%3Dtoken=${HIDDEN}`,
    );
    // …and an encoded URL inside a name or value without a plain `=` after it is still read.
    expect(scrubText('/x?a%3Ftoken%3Ds3cr3t')).toBe(`/x?a%3Ftoken%3D${HIDDEN}`);
    // Names decoded as a URL decodes them, a broken escape and all.
    expect(scrubText('https://a.dev/?to%6Ben%=s3cr3t')).toBe(`https://a.dev/?to%6Ben%=${HIDDEN}`);
    expect(scrubText('/?%74oken%FF=s3cr3t')).toBe(`/?%74oken%FF=${HIDDEN}`);
    // A secret holding a bracket is hidden whole, as in an absolute URL.
    expect(scrubText('Opened /x?token=abc)def then')).toBe(`Opened /x?token=${HIDDEN} then`);
    // Scrubbing again changes nothing.
    for (const text of [
      'See https://u:p@a.dev/x?token=1). Then /y?code=2: done',
      'after opening ?token=s3cr3t: no',
      'https://user:part@s3cr3t@a.dev/path',
      'https://a.dev/?next=%2Freset%3Ftoken%3Ds3cr3t',
    ])
      expect(scrubText(scrubText(text))).toBe(scrubText(text));
    // Text without parameters, or none that look secret, stays as it is.
    for (const same of [
      'Opened /home and then ./docs/a.md.',
      'Is it /x? Yes.',
      'See https://a.dev/x?lang=en, then /y?page=2.',
      'Clicked #main and a[href="/x?lang=en"].',
      'Is 2+2=4? Sure, a=b.',
    ])
      expect(scrubText(same)).toBe(same);
  });

  it('scrubs long text in time linear in its length', () => {
    // Inputs that made the regular expressions retry from every position.
    // At 50,000 repeats those took seconds; linear, it is a few milliseconds.
    for (const unit of [
      '#a(',
      '?a(',
      '!',
      '/x?a=1.',
      '//a@',
      '#a"',
      '%3Fa',
      '%2F%2Fa',
      ':////',
      '%22%2F',
      'https:',
      '?a%3Fb',
      '&%3D',
      '?a%26',
    ]) {
      const text = `See ${unit.repeat(50_000)} now`;
      const start = performance.now();
      scrubText(text);
      expect(performance.now() - start).toBeLessThan(1_000);
    }
  });

  it('hides a relative goto and the reasons that quote it', () => {
    const relative = reportBundleOf(
      {
        ...job,
        spec: {
          ...job.spec,
          url: 'http://127.0.0.1:47811/',
          cases: [
            {
              id: 'home',
              title: 'Home loads',
              steps: [{ action: 'goto', url: '/?token=s3cr3t' }],
            },
          ],
        },
      },
      {
        ...ledger,
        cases: [
          {
            ...ledger.cases[0]!,
            id: 'home',
            title: 'Home loads',
            reason:
              'Looking for "Welcome" after opening /?token=s3cr3t: The text did not appear within 5 s.',
          },
        ],
      },
      {},
      '0.1.0',
    );
    const text = JSON.stringify(scrubBundle(relative));
    expect(text).not.toContain('s3cr3t');
    const goto = scrubBundle(relative).spec.cases![0]!.steps[0]!;
    expect(goto.action === 'goto' && goto.url).toBe(`/?token=${HIDDEN}`);
  });

  it('hides what was typed into fields that take secrets, and nothing else', () => {
    const steps = scrubBundle(bundle).spec.cases![0]!.steps;
    expect(steps.map((s) => (s.action === 'fill' ? s.value : undefined))).toEqual([
      'a@b.co',
      HIDDEN,
      HIDDEN,
      undefined,
      undefined,
    ]);
    expect(job.spec.cases![0]!.steps.map(typesSecret)).toEqual([false, true, true, false, false]);
  });

  it('scrubs URLs wherever they are in the bundle, and keeps everything else', () => {
    const scrubbed = scrubBundle(bundle);
    expect(scrubbed.spec.url).toBe(`https://a.dev/?invite_token=${HIDDEN}&lang=en`);
    const goto = scrubbed.spec.cases![0]!.steps[4]!;
    expect(goto.action === 'goto' && goto.url).toBe(
      `https://a.dev/reset?code=${HIDDEN}#access_token=${HIDDEN}`,
    );
    expect(scrubbed.ledger.cases[0]!.reason).toBe(
      `Step 4 (click): HTTP 500 at https://a.dev/api/login?session=${HIDDEN}&x=1.`,
    );
    expect({ ...scrubbed, spec: bundle.spec, ledger: bundle.ledger }).toEqual(bundle);
    // The bundle given is left as it was.
    expect(bundle.spec.url).toBe('https://a.dev/?invite_token=s3cr3t&lang=en');
  });

  it('holds only the screenshots and videos the bundle links to, under the run', () => {
    expect(shareFiles(bundle)).toEqual(['evidence/01/01-step4-failed.png', 'video/session-1.webm']);
    expect(shareable('annotated/01-01-abc.png')).toBe(true);
    expect(shareable('evidence/../x.png')).toBe(false);
    expect(shareable('evidence/.x.png')).toBe(false);
    expect(shareable('report.html')).toBe(false);
    expect(shareable('evidence/01/a.json')).toBe(false);
  });

  it('takes Cloud only over https, or http on this machine', () => {
    expect(originOf('https://screwbugs.dev/')).toBe('https://screwbugs.dev');
    expect(originOf('http://localhost:3000')).toBe('http://localhost:3000');
    expect(originOf('http://screwbugs.dev')).toBeUndefined();
    expect(originOf('https://u:p@screwbugs.dev')).toBeUndefined();
    expect(originOf('nope')).toBeUndefined();
  });
});

describe('the Share button', () => {
  it('links both pages to the report server, hidden until the page finds it was served there', () => {
    const href = `${SHARE_PATHS.start}?run=${job.jobId}`;
    for (const page of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
      expect(page).toMatch(
        new RegExp(`<a\\s+class="share-btn"\\s+href="${href.replace(/[?.]/g, '\\$&')}"`),
      );
      expect(page).toMatch(/class="share-btn"[^>]*\shidden/);
    }
  });

  it('is left out of pages a host renders with share: false, as Cloud does', () => {
    for (const page of [
      renderHtmlReport(bundle, { share: false }),
      renderWalkthrough(bundle, { share: false }),
    ]) {
      expect(page).not.toContain('class="share-btn"');
      expect(page).not.toContain(SHARE_PATHS.start);
    }
  });

  it.effect(
    'is left out by the engine renderer made with share: false, kept by the local one',
    () =>
      Effect.gen(function* () {
        const pages = (renderer: ReportRenderer['Service']) => [
          renderer.html(bundle),
          renderer.walkthrough(bundle),
        ];
        const hosted = yield* ReportRenderer.pipe(
          Effect.provide(reportRendererHtml({ share: false })),
        );
        const local = yield* ReportRenderer.pipe(Effect.provide(ReportRendererHtml));
        for (const page of pages(hosted)) expect(page).not.toContain('class="share-btn"');
        for (const page of pages(local)) expect(page).toContain('class="share-btn"');
      }),
  );
});

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))('sharing a run', (it) => {
  it.effect(
    'uploads the scrubbed bundle and its files with the ticket, then goes to the share',
    () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { base, get } = yield* sharing(cloud.origin);
        const { back } = yield* confirm(get, base, cloud.origin);
        expect(back.status).toBe(303);
        const progress = location(back);
        expect(progress).toMatch(new RegExp(`^${SHARE_PATHS.progress}\\?state=[0-9a-f]{64}$`));
        const { page } = yield* settle(get, progress);
        expect(page.status).toBe(303);
        expect(location(page)).toBe(`${cloud.origin}/shares/abc`);

        expect(cloud.received.map((r) => `${r.method} ${r.path} ${r.size}`).sort()).toEqual([
          'POST /api/shares 0',
          'POST /api/shares/abc/complete 0',
          'PUT /api/shares/abc/files/evidence/01/01-step4-failed.png 8',
          'PUT /api/shares/abc/files/video/session-1.webm 1000',
        ]);
        // The share starts first and completes last.
        expect(cloud.received[0]!.path).toBe('/api/shares');
        expect(cloud.received.at(-1)!.path).toBe('/api/shares/abc/complete');
        expect(cloud.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);
        const sent = cloud.received[0]!.body as {
          generator: unknown;
          bundle: ReportBundle;
          files: unknown;
        };
        expect(sent.generator).toEqual({ name: 'screw-bugs', version: '0.1.0' });
        expect(sent.bundle).toEqual(JSON.parse(JSON.stringify(scrubBundle(bundle))));
        expect(JSON.stringify(sent.bundle)).not.toMatch(/hunter2|123456|s3cr3t/);
        expect(sent.files).toEqual([
          { path: 'evidence/01/01-step4-failed.png', size: 8 },
          { path: 'video/session-1.webm', size: 1000 },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect('takes a ticket once, only for a share it started, and only from its own Cloud', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const { base, get } = yield* sharing(cloud.origin);
      const { state, back } = yield* confirm(get, base, cloud.origin);
      yield* settle(get, location(back));
      // Used already.
      const again = new URLSearchParams({ state, ticket: TICKET, api: cloud.origin });
      expect((yield* get(`${SHARE_PATHS.callback}?${again}`)).status).toBe(410);
      // Never started here.
      const made = new URLSearchParams({
        state: 'a'.repeat(64),
        ticket: TICKET,
        api: cloud.origin,
      });
      expect((yield* get(`${SHARE_PATHS.callback}?${made}`)).status).toBe(410);
      // A ticket from another Cloud.
      const started = yield* get(`${SHARE_PATHS.start}?run=${job.jobId}`, {
        'sec-fetch-site': 'same-origin',
      });
      const other = new URLSearchParams({
        state: new URL(location(started)).searchParams.get('state')!,
        ticket: TICKET,
        api: 'https://elsewhere.invalid',
      });
      expect((yield* get(`${SHARE_PATHS.callback}?${other}`)).status).toBe(400);
      // A broken ticket.
      expect(
        (yield* get(`${SHARE_PATHS.callback}?state=${'a'.repeat(64)}&ticket=x&api=y`)).status,
      ).toBe(400);
      expect(cloud.received).toHaveLength(4);
    }).pipe(Effect.scoped),
  );

  it.effect('starts only from a click in a page of its own, for a run that has ended', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const { get } = yield* sharing(cloud.origin);
      const start = `${SHARE_PATHS.start}?run=${job.jobId}`;
      expect((yield* get(start, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
      expect((yield* get(start, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
      expect((yield* get(`${SHARE_PATHS.start}?run=20261030-100000-bbbbbbbb`)).status).toBe(404);
      expect((yield* get(`${SHARE_PATHS.start}?run=../x`)).status).toBe(404);
      const running = yield* sharing(cloud.origin, {
        ...bundle,
        ledger: { ...ledger, state: 'running' },
      });
      expect((yield* running.get(start)).status).toBe(409);
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("says Cloud's own sentence when it refuses the share", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('refuse');
      const { base, get } = yield* sharing(cloud.origin);
      const { back } = yield* confirm(get, base, cloud.origin);
      const { page, text } = yield* settle(get, location(back));
      expect(page.status).toBe(502);
      expect(text).toContain('You can share 10 reports a day.');
      expect(text).toContain(`href="/${job.jobId}/report.html"`);
    }).pipe(Effect.scoped),
  );

  it.effect('sends no file anywhere but its own Cloud', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('elsewhere');
      const { base, get } = yield* sharing(cloud.origin);
      const { back } = yield* confirm(get, base, cloud.origin);
      const { page, text } = yield* settle(get, location(back));
      expect(page.status).toBe(502);
      expect(text).toContain('asked for an upload somewhere else');
      expect(cloud.received.map((r) => r.method)).toEqual(['POST']);
    }).pipe(Effect.scoped),
  );

  it.effect(
    'never uploads a file a symlink brings in from outside the run, or that Cloud would not take',
    () =>
      Effect.gen(function* () {
        const cases = [
          // A file of the user's, outside the runs folder.
          ({ file, runs }: { file: string; runs: string; dir: string }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const secret = `${runs}-private.webm`;
              yield* fs.writeFileString(secret, 'private');
              yield* fs.symlink(secret, file);
            }),
          // A file inside the run that Cloud does not take (JSON), under a name it does.
          ({ file, dir }: { file: string; runs: string; dir: string }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              yield* fs.writeFileString(`${dir}/ledger.json`, '{"private":true}');
              yield* fs.symlink(`${dir}/ledger.json`, file);
            }),
          // The video's folder, a link to a folder outside the run.
          ({ runs, dir }: { file: string; runs: string; dir: string }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const elsewhere = `${runs}-elsewhere`;
              yield* fs.makeDirectory(elsewhere);
              yield* fs.writeFileString(`${elsewhere}/session-1.webm`, 'private');
              yield* fs.remove(`${dir}/video`, { recursive: true });
              yield* fs.symlink(elsewhere, `${dir}/video`);
            }),
        ];
        for (const plant of cases) {
          const cloud = yield* fakeCloud();
          const { base, get } = yield* sharing(cloud.origin, bundle, plant);
          const { back } = yield* confirm(get, base, cloud.origin);
          expect(location((yield* settle(get, location(back))).page)).toBe(
            `${cloud.origin}/shares/abc`,
          );
          expect((cloud.received[0]!.body as { files: unknown }).files).toEqual([
            { path: 'evidence/01/01-step4-failed.png', size: 8 },
          ]);
          expect(cloud.received.filter((r) => r.method === 'PUT').map((r) => r.path)).toEqual([
            '/api/shares/abc/files/evidence/01/01-step4-failed.png',
          ]);
        }
      }).pipe(Effect.scoped),
  );

  it.effect('uploads nothing a file was swapped for after it was checked', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cloud = yield* fakeCloud('hold');
      let place = { file: '', runs: '' };
      const { base, get } = yield* sharing(cloud.origin, bundle, ({ file, runs }) => {
        place = { file, runs };
        return fs.writeFile(file, VIDEO);
      });
      const { back } = yield* confirm(get, base, cloud.origin);
      // Checked and declared; now, while Cloud thinks, the video turns into a link elsewhere.
      while (cloud.received.length === 0) yield* TestClock.withLive(Effect.sleep('10 millis'));
      const secret = `${place.runs}-private.webm`;
      yield* fs.writeFile(
        secret,
        VIDEO.map(() => 7),
      );
      yield* fs.remove(place.file);
      yield* fs.symlink(secret, place.file);
      yield* cloud.release;
      const { page, text } = yield* settle(get, location(back));
      expect(page.status).toBe(502);
      expect(text).toContain('video/session-1.webm changed while it was being shared');
      // Files go up together, so the screenshot may or may not have; the swapped one never does.
      expect(cloud.received.filter((r) => r.method === 'PUT').map((r) => r.path)).not.toContain(
        '/api/shares/abc/files/video/session-1.webm',
      );
    }).pipe(Effect.scoped),
  );

  it.effect('gives up on a Cloud that stops answering, and uploads one share at a time', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('stall');
      const { base, get } = yield* sharing(cloud.origin);
      const { back } = yield* confirm(get, base, cloud.origin);
      const progress = location(back);
      // Wait until the upload has asked Cloud to start.
      while (cloud.received.length === 0) yield* TestClock.withLive(Effect.sleep('10 millis'));
      // A second share waits for the first; its ticket stays good until then.
      const second = yield* confirm(get, base, cloud.origin);
      expect(second.back.status).toBe(409);
      expect(yield* (yield* get(progress)).text).toContain('http-equiv="refresh"');
      yield* TestClock.adjust(CLOUD_ANSWER_TIMEOUT);
      const { page, text } = yield* settle(get, progress);
      expect(page.status).toBe(502);
      expect(text).toContain('stopped answering');
      // Now the second one can go ahead.
      const again = new URLSearchParams({ state: second.state, ticket: TICKET, api: cloud.origin });
      expect((yield* get(`${SHARE_PATHS.callback}?${again}`)).status).toBe(303);
      // Let the fake Cloud's held requests end, so its server can close.
      yield* cloud.release;
    }).pipe(Effect.scoped),
  );

  it.effect(
    'from another device, shows a pairing code, claims the ticket with its secret, and uploads',
    () =>
      Effect.gen(function* () {
        const away = yield* awayFromThisMachine;
        if (away === undefined) return;
        const cloud = yield* fakeCloud();
        const { base, get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
        expect(onThisMachine(base)).toBe(false);
        const started = yield* startAway();
        expect(started.status).toBe(303);
        const progress = location(started);
        expect(progress).toMatch(new RegExp(`^${SHARE_PATHS.progress}\\?state=[0-9a-f]{64}$`));
        const codePage = yield* get(progress);
        const waiting = yield* codePage.text;
        expect(waiting).toMatch(/<output[^>]*>K7QM-4MDX<\/output>/);
        // Shown to compare with Cloud's, never copied: no Copy button, no copying script.
        expect(waiting).not.toContain('id="copy"');
        expect(waiting).not.toContain('data-code');
        expect(SHARE_PAGE_SCRIPT).not.toContain('clipboard');
        expect(waiting).toContain('Check this code on Screw Bugs Cloud');
        expect(waiting).toMatch(
          new RegExp(
            `href="${cloud.origin}/share/new\\?request=${'R'.repeat(43)}"\\s+target="_blank"`,
          ),
        );
        // The link never carries the code: Cloud shows the request's own.
        expect(waiting).not.toMatch(/href="[^"]*K7QM/);
        expect(waiting).toMatch(/<body[^>]*\sdata-phase="pairing"/);
        expect(waiting).toContain('http-equiv="refresh"');
        // Its one script, allowed by its hash; never in a frame.
        const csp = codePage.headers['content-security-policy'] ?? '';
        expect(csp).toContain(`script-src ${cspHash(SHARE_PAGE_SCRIPT)};`);
        expect(csp).toContain("frame-ancestors 'none'");
        // Claims while the share is not approved yet, with the secret behind its challenge.
        while (cloud.pairing.claims.length < 2) yield* tick;
        expect(cloud.pairing.claims[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(challengeOf(cloud.pairing.claims[0]!)).toBe(cloud.pairing.challenge);
        expect(cloud.received).toEqual([]);
        cloud.pairing.approved = true;
        // The script moves on once the body's own phase is no longer the code's.
        while (cloud.received.length === 0) yield* tick;
        expect(yield* (yield* get(progress)).text).not.toMatch(/<body[^>]*\sdata-phase="pairing"/);
        const page = yield* settleClaims(get, progress);
        expect(page.status).toBe(303);
        expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
        expect(cloud.received.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
          'POST /api/shares',
          'POST /api/shares/abc/complete',
          'PUT /api/shares/abc/files/evidence/01/01-step4-failed.png',
          'PUT /api/shares/abc/files/video/session-1.webm',
        ]);
        expect(cloud.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    'without Sec-Fetch-Site, asks first, and starts only from a post with its own Origin',
    () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { base, get, post } = yield* sharing(cloud.origin);
        const start = `${SHARE_PATHS.start}?run=${job.jobId}`;
        // A link from anywhere (a browser that says nothing about where it came from).
        const asked = yield* get(start);
        expect(asked.status).toBe(200);
        expect(yield* asked.text).toContain('Share this run on Screw Bugs Cloud?');
        const csp = asked.headers['content-security-policy'] ?? '';
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain(`form-action 'self' ${cloud.origin}`);
        expect(asked.headers['referrer-policy']).toBe('same-origin');
        expect(asked.headers['x-frame-options']).toBe('DENY');
        // Another site's post, or one that hides where it came from.
        expect((yield* post(start, { origin: 'http://evil.test' })).status).toBe(403);
        expect((yield* post(start, { origin: 'null' })).status).toBe(403);
        expect((yield* post(start)).status).toBe(403);
        // Only the start takes a post.
        const other = yield* post(`${SHARE_PATHS.progress}?state=${'a'.repeat(64)}`, {
          origin: base,
        });
        expect(other.status).toBe(405);
        expect((yield* post(`/${job.jobId}/report.html`, { origin: base })).status).toBe(405);
        expect(cloud.received).toEqual([]);
        // The page's own post starts it.
        const started = yield* post(start, { origin: base });
        expect(started.status).toBe(303);
        expect(new URL(location(started)).pathname).toBe('/share/new');
      }).pipe(Effect.scoped),
  );

  it.effect("from another device, says Cloud's sentence when the code expires", () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('expire');
      const { get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const started = yield* startAway();
      const page = yield* settleClaims(get, location(started));
      expect(page.status).toBe(502);
      expect(yield* page.text).toContain('This code expired.');
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect('from another device, claims again when an answer stops halfway', () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('slow-claim');
      const { get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const progress = location(yield* startAway());
      cloud.pairing.approved = true;
      while (cloud.pairing.held === 0) yield* tick;
      yield* TestClock.adjust(CLOUD_ANSWER_TIMEOUT);
      const page = yield* settleClaims(get, progress);
      expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
      expect(cloud.pairing.claims.length).toBeGreaterThan(1);
    }).pipe(Effect.scoped),
  );

  it.effect('from another device, never uploads a share it dropped while it claimed', () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('hold-claim');
      const { get, startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const progress = location(yield* startAway());
      cloud.pairing.approved = true;
      while (cloud.pairing.held === 0) yield* tick;
      // Newer shares push it out while Cloud holds its ticket; they themselves stay pending.
      cloud.pairing.approved = false;
      for (let i = 0; i < SHARES_KEPT; i++) yield* startAway();
      expect((yield* get(progress)).status).toBe(404);
      yield* cloud.release;
      for (let i = 0; i < 5; i++) yield* tick;
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect('from another device, says when Cloud cannot take a share that way yet', () =>
    Effect.gen(function* () {
      const away = yield* awayFromThisMachine;
      if (away === undefined) return;
      const cloud = yield* fakeCloud('old');
      const { startAway } = yield* sharing(cloud.origin, bundle, undefined, away);
      const started = yield* startAway();
      expect(started.status).toBe(502);
      expect(yield* started.text).toContain('Open the report on this computer (127.0.0.1)');
    }).pipe(Effect.scoped),
  );

  it.effect('tells a page whether sharing works at its origin, and no other site', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const { base, get } = yield* sharing(cloud.origin);
      const ready = (origin: string) => `${SHARE_PATHS.ready}?origin=${encodeURIComponent(origin)}`;
      const yes = yield* get(ready(base), { 'sec-fetch-site': 'same-origin' });
      expect(yes.status).toBe(200);
      expect(yes.headers['content-type']).toBe('image/svg+xml');
      expect(yes.headers['cache-control']).toBe('no-store');
      // Reached some other way than this server knows (a proxy that ends HTTPS before it): a
      // share's posts would carry an `Origin` it refuses.
      expect((yield* get(ready(base.replace('http:', 'https:')))).status).toBe(404);
      expect((yield* get(SHARE_PATHS.ready)).status).toBe(404);
      expect((yield* get(ready(base), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    }).pipe(Effect.scoped),
  );

  it.effect('shares a report opened over https, with every check against that origin', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const base = 'https://reports.tailnet.test:41870';
      const routes = yield* makeShareRoutes(yield* tempRoot).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ShareSource, { bundle: () => Effect.succeed(bundle) }),
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { SCREW_BUGS_CLOUD_URL: cloud.origin } }),
            ),
          ),
        ),
      );
      const ask = (method: 'GET' | 'POST', url: string, headers: Record<string, string>) =>
        routes!({ method, url, headers, base, body: () => Effect.succeed(new Uint8Array()) });
      const own = { 'sec-fetch-site': 'same-origin' };
      const ready = `${SHARE_PATHS.ready}?origin=${encodeURIComponent(base)}`;
      expect((yield* ask('GET', ready, own))!.status).toBe(200);
      // Over https a browser always says where a click came from, so the click starts it.
      const start = `${SHARE_PATHS.start}?run=${job.jobId}`;
      expect((yield* ask('GET', start, { 'sec-fetch-site': 'cross-site' }))!.status).toBe(403);
      const started = (yield* ask('GET', start, own))!;
      expect(started.status).toBe(303);
      expect(started.headers['location']).toMatch(/^\/\.screw-bugs\/share\/progress\?state=/);
      expect(cloud.pairing.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // A post from the same host over http is another origin.
      const post = (origin: string) => ask('POST', start, { origin });
      expect((yield* post('http://reports.tailnet.test:41870'))!.status).toBe(403);
      expect((yield* post(base))!.status).toBe(303);
      expect(cloud.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect('has no share routes without a share source', () =>
    Effect.gen(function* () {
      const runs = yield* tempRoot;
      const base = yield* listen(runs, 0);
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.execute(
        HttpClientRequest.get(`${base}${SHARE_PATHS.start}?run=${job.jobId}`),
      );
      expect(response.status).toBe(404);
    }).pipe(Effect.scoped),
  );
});

describe('smaller screenshots', () => {
  it('reads the size of a PNG and of whole WebP files only', () => {
    expect(pngSize(fakePng(1280, 4130, 40))).toEqual({
      width: 1280,
      height: 4130,
    });
    expect(pngSize(PNG)).toBeUndefined();
    for (const kind of ['VP8 ', 'VP8L', 'VP8X'] as const)
      expect(webpSize(fakeWebp(1280, 4130, 60, kind))).toEqual({
        width: 1280,
        height: 4130,
      });
    // Cut short, or with something after it: not one whole file.
    expect(webpSize(fakeWebp(4, 3, 40).subarray(0, 39))).toBeUndefined();
    expect(webpSize(Uint8Array.from([...fakeWebp(4, 3, 40), 0]))).toBeUndefined();
    expect(webpSize(fakePng(4, 3, 40))).toBeUndefined();
    expect(fakeWebp(4, 3, 60).length).toBe(60);
    // A header with no image, an image with no data, and chunks that do not fill the file.
    expect(webpSize(riffWebp([['VP8X', vp8x(4, 3)]]))).toBeUndefined();
    expect(webpSize(riffWebp([['VP8L', vp8l(4, 3, 5)]]))).toBeUndefined();
    expect(webpSize(riffWebp([['VP8 ', vp8(4, 3, 10)]]))).toBeUndefined();
    const cut = riffWebp([['VP8L', vp8l(4, 3, 12)]]);
    cut[16] = 200;
    expect(webpSize(cut)).toBeUndefined();
    expect(
      webpSize(Uint8Array.from([...cut.subarray(0, 4), 30, 0, 0, 0, ...cut.subarray(8)])),
    ).toBeUndefined();
    // A canvas of another size than its image, an animation, and two images.
    expect(
      webpSize(
        riffWebp([
          ['VP8X', vp8x(8, 6)],
          ['VP8L', vp8l(4, 3)],
        ]),
      ),
    ).toBeUndefined();
    expect(
      webpSize(
        riffWebp([
          ['VP8X', vp8x(4, 3, 0x02)],
          ['VP8L', vp8l(4, 3)],
        ]),
      ),
    ).toBeUndefined();
    expect(
      webpSize(
        riffWebp([
          ['VP8L', vp8l(4, 3)],
          ['VP8L', vp8l(4, 3)],
        ]),
      ),
    ).toBeUndefined();
    // Other chunks around one image are fine, padded to an even length.
    expect(
      webpSize(
        riffWebp([
          ['VP8X', vp8x(4, 3, 0x10)],
          ['ALPH', new Uint8Array(3)],
          ['VP8 ', vp8(4, 3)],
          ['EXIF', new Uint8Array(1)],
        ]),
      ),
    ).toEqual({ width: 4, height: 3 });
  });

  it('offers only screenshots the ledger describes, and renames them everywhere', () => {
    const run = {
      ...withShots(2),
      annotated: { '01-01': 'annotated/01-01-abc.png' },
    };
    expect([...encodableFiles(run)].sort()).toEqual([
      'annotated/01-01-abc.png',
      'evidence/01/01-shot.png',
      'evidence/01/02-shot.png',
    ]);
    // An older run without shots keeps its PNGs, whose names the report reads.
    expect(encodableFiles(bundle).size).toBe(1);
    expect(
      encodableFiles(
        reportBundleOf(
          job,
          {
            ...ledger,
            cases: [{ ...ledger.cases[0]!, shots: undefined } as never],
          },
          {},
          '0.1.0',
        ),
      ).size,
    ).toBe(0);
    const from = 'evidence/01/01-shot.png';
    const renamed = renameFiles(
      run,
      new Map([
        [from, webpPath(from)],
        ['annotated/01-01-abc.png', 'annotated/01-01-abc.webp'],
      ]),
    );
    const entry = renamed.ledger.cases[0]!;
    expect(entry.evidence).toEqual(['evidence/01/01-shot.webp', 'evidence/01/02-shot.png']);
    expect(Object.keys(entry.evidenceNames!)).toEqual(entry.evidence);
    expect(entry.shots!.map((shot) => shot.path)).toEqual(entry.evidence);
    expect(renamed.annotated).toEqual({ '01-01': 'annotated/01-01-abc.webp' });
  });

  it('follows the upload on a Share page whose script is allowed by its hash', () => {
    const page = renderSharePage({
      title: 'Sharing on Screw Bugs Cloud',
      text: 'Uploading the report…',
      refresh: 1,
      follow: { state: 'a'.repeat(64), run: job.jobId, routes: SHARE_PATHS },
    });
    expect(page).toContain('data-phase="following"');
    expect(page).toContain(`data-encoded="${SHARE_PATHS.encoded}"`);
    // Without script it reloads itself; with it, the script follows the share instead.
    expect(page).toContain('<noscript><meta http-equiv="refresh" content="1" /></noscript>');
    expect(page).not.toContain('data-refresh');
    expect(sharePageCsp()).toContain(`script-src ${cspHash(SHARE_PAGE_SCRIPT)};`);
    expect(sharePageCsp()).toContain("connect-src 'self'");
    expect(sharePageCsp()).toContain("img-src 'self' data:");
    expect(SHARE_PAGE_SCRIPT).not.toMatch(/innerHTML|eval\(/);
  });
});

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))('sharing faster', (it) => {
  it.effect('uploads several files at a time, never more than its limit', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud('ok', { putMillis: 50 });
      const run = withShots(8);
      const files = Object.fromEntries(
        run.ledger.cases[0]!.evidence.map((file) => [file, PNG] as const),
      );
      const { base, get } = yield* sharing(cloud.origin, run, undefined, {}, files);
      const { back } = yield* confirm(get, base, cloud.origin);
      const { page } = yield* settleTicking(get, location(back));
      expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
      expect(cloud.received.filter((r) => r.method === 'PUT')).toHaveLength(9);
      expect(cloud.puts.most).toBeGreaterThan(1);
      expect(cloud.puts.most).toBeLessThanOrEqual(UPLOAD_CONCURRENCY);
      expect(cloud.received.at(-1)!.path).toBe('/api/shares/abc/complete');
    }).pipe(Effect.scoped),
  );

  it.effect(
    "uploads the page's WebP copies in place of the screenshots, and only fitting ones",
    () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const run = withShots(3);
        const [first, second, third] = run.ledger.cases[0]!.evidence as [string, string, string];
        const pngs = {
          [first]: fakePng(4, 3, 200),
          [second]: fakePng(4, 3, 200),
          [third]: fakePng(4, 3, 200),
        };
        const {
          base,
          get,
          postBytes: post,
        } = yield* sharing(cloud.origin, run, undefined, {}, pngs);
        const { state, back } = yield* confirm(get, base, cloud.origin);
        const progress = yield* get(location(back));
        expect(progress.headers['content-security-policy']).toBe(sharePageCsp());
        const text = yield* progress.text;
        expect(text).toContain(SHARE_PAGE_SCRIPT);
        expect(text).toContain('data-phase="following"');
        const files = yield* offered(get, state);
        expect(files).toEqual([first, second, third].map((path) => ({ path, size: 200 })));
        // The page reads each screenshot through the share, as it was checked.
        const source = yield* get(`${SHARE_PATHS.source}?state=${state}&path=${first}`);
        expect(new Uint8Array(yield* source.arrayBuffer)).toEqual(pngs[first]);
        const at = (path: string) => `${SHARE_PATHS.encoded}?state=${state}&path=${path}`;
        const copy = fakeWebp(4, 3, 60);
        // As from a tailnet address: no Sec-Fetch-Site, only this server's Origin.
        expect((yield* post(at(first), copy, { 'content-type': 'image/webp' })).status).toBe(204);
        // Not the screenshot's size: refused, and the PNG goes up.
        expect((yield* post(at(second), fakeWebp(8, 6, 60), own)).status).toBe(422);
        // The page could not encode it.
        expect((yield* post(at(third), new Uint8Array(), own)).status).toBe(204);
        const { page } = yield* settle(get, location(back));
        expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
        // Too late now.
        expect((yield* post(at(third), copy, own)).status).toBe(410);

        const sent = cloud.received[0]!.body as {
          bundle: ReportBundle;
          files: unknown;
        };
        const webp = webpPath(first);
        expect(sent.files).toEqual([
          { path: webp, size: 60 },
          { path: second, size: 200 },
          { path: third, size: 200 },
          { path: 'video/session-1.webm', size: 1000 },
        ]);
        expect(sent.bundle.ledger.cases[0]!.evidence).toEqual([webp, second, third]);
        expect(sent.bundle.ledger.cases[0]!.shots!.map((shot) => shot.path)).toEqual([
          webp,
          second,
          third,
        ]);
        const put = cloud.received.find((r) => r.path === `/api/shares/abc/files/${webp}`)!;
        expect(put.type).toBe('image/webp');
        expect(put.bytes).toEqual(copy);
      }).pipe(Effect.scoped),
  );

  it.effect('uploads the PNGs when no page comes, and takes copies only from its own page', () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud();
      const run = withShots(2);
      const [first, second] = run.ledger.cases[0]!.evidence as [string, string];
      // The second is taller than a WebP can be: never offered.
      const pngs = {
        [first]: fakePng(4, 3, 200),
        [second]: fakePng(4, WEBP_MAX_SIDE + 1, 200),
      };
      const { base, get, postBytes: post } = yield* sharing(cloud.origin, run, undefined, {}, pngs);
      const { state, back } = yield* confirm(get, base, cloud.origin);
      expect(yield* offered(get, state)).toEqual([{ path: first, size: 200 }]);
      const at = (path: string, of = state) => `${SHARE_PATHS.encoded}?state=${of}&path=${path}`;
      const copy = fakeWebp(4, 3, 60);
      // Another site's page: its Origin, or its Sec-Fetch-Site.
      expect(
        (yield* post(at(first), copy, {
          'content-type': 'image/webp',
          origin: 'http://elsewhere.invalid',
        })).status,
      ).toBe(403);
      expect(
        (yield* post(at(first), copy, {
          ...own,
          'sec-fetch-site': 'cross-site',
        })).status,
      ).toBe(403);
      expect(
        (yield* post(at(first), copy, {
          ...own,
          'content-type': 'text/plain',
        })).status,
      ).toBe(415);
      expect((yield* post(at('evidence/01/09-x.png'), copy, own)).status).toBe(404);
      expect((yield* post(at(first, 'b'.repeat(64)), copy, own)).status).toBe(404);
      expect((yield* post(SHARE_PATHS.progress, copy, own)).status).toBe(405);
      expect(
        (yield* get(`${SHARE_PATHS.source}?state=${state}&path=video/session-1.webm`)).status,
      ).toBe(404);
      // No bigger than the screenshot: refused without reading it, and the PNG goes up.
      expect((yield* post(at(first), fakeWebp(4, 3, 300), own)).status).toBe(413);
      // Nothing more comes: it goes on with the PNGs.
      const { page } = yield* settleTicking(get, location(back));
      expect(location(page)).toBe(`${cloud.origin}/shares/abc`);
      expect((cloud.received[0]!.body as { files: unknown }).files).toEqual([
        { path: first, size: 200 },
        { path: second, size: 200 },
        { path: 'video/session-1.webm', size: 1000 },
      ]);
    }).pipe(Effect.scoped),
  );
});
