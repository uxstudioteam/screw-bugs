import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Queue } from 'effect';
import { TestClock } from 'effect/testing';
import {
  AppVersion,
  type Browser,
  BrowserNotFound,
  Engine,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_STALE_MS,
  type JobEvent,
  WRITE_TIMEOUT_MS,
  Notifier,
  ProcessId,
  describeOnScreen,
  describeStep,
  evidenceFileName,
  evidencePackOf,
  fileSlug,
  frameHint,
  linkMatches,
  ReportRenderer,
  runCase,
  Storage,
  headed,
  withHint,
} from '../src/core/index.js';
import {
  annotatedFile,
  type CaseSpec,
  findingsRevision,
  type JobId,
  REASON_MAX,
  type Step,
  type Target,
} from '../src/schema/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import {
  AccountBookEmpty,
  browserHangingAfterFirstPage,
  browserHangingOnClick,
  BrowserMissing,
  browserWith,
  type FakePage,
  type FakeSite,
  FAKE_TARGET_BOX,
  FAKE_VIEWPORT,
  fakePage,
  NotifierSilent,
  storageAt,
  storageInMemory,
  tempRoot,
} from './fakes.js';

const jobUrl = 'https://a.dev/';

const site: FakeSite = {
  statuses: {
    'https://a.dev/missing': 404,
    'https://a.dev/blog': 404,
    'https://a.dev/gone': 410,
    'https://a.dev/dashboard': 200,
  },
  unreachable: ['https://down.dev/'],
  elements: [
    'label "Email"',
    'button "Sign in"',
    'link "Blog"',
    'link "Gone"',
    'link "Top"',
    'link "Secrets"',
    'link "Script"',
    'button "Local"',
    'link "Slow"',
    'link "Stuck"',
    'link "Pop"',
    'link "Pop fine"',
    'link "Pop dead"',
    'button "Frame"',
  ],
  texts: ['Welcome', 'Later'],
  loadsWhileWaiting: { Later: 'https://a.dev/gone' },
  links: {
    'button "Sign in"': 'https://a.dev/dashboard',
    'link "Blog"': 'https://a.dev/blog',
    'link "Gone"': 'https://a.dev/gone',
    'link "Top"': 'https://a.dev/#top',
    'link "Secrets"': 'file:///etc/hostname',
    'link "Script"': 'javascript:alert(1)',
    'button "Local"': 'data:text/html,<p>local</p>',
    'link "Slow"': 'https://a.dev/missing',
    'link "Stuck"': 'https://a.dev/dashboard',
  },
  scripted: ['button "Local"'],
  never: ['link "Stuck"'],
  popups: {
    'link "Pop"': 'https://a.dev/blog',
    'link "Pop fine"': 'https://a.dev/dashboard',
    'link "Pop dead"': 'https://down.dev/',
  },
  frames: { 'button "Frame"': 'data:text/html,<p>framed</p>' },
};

/** A clock for the case that ticks 100 ms every time it is read. */
const ticking = () => {
  let ms = 0;
  return Effect.sync(() => (ms += 100));
};

const caseOptions = (
  overrides: Partial<Parameters<typeof runCase>[2]> = {},
): Parameters<typeof runCase>[2] => ({
  jobUrl,
  caseNumber: 1,
  evidenceFile: (fileName) => ({
    path: `/run/evidence/${fileName}`,
    relative: `evidence/${fileName}`,
  }),
  now: ticking(),
  savePage: () => Effect.void,
  ...overrides,
});

const runSteps = (steps: ReadonlyArray<Step>, log: Array<string> = []) =>
  runCase(fakePage(site, log), { id: 'c', title: 'C', steps }, caseOptions());

const login: ReadonlyArray<Step> = [
  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
  { action: 'click', target: { role: 'button', name: 'Sign in' } },
  { action: 'expectUrl', includes: '/dashboard' },
  { action: 'expectText', text: 'Welcome' },
  { action: 'screenshot', name: 'done' },
];

describe('step executor', () => {
  it.effect('passes when every step runs and every expectation holds', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* runSteps(login, log);
      expect(entry.status).toBe('passed');
      // A screenshot at each step that acts on or finds an element, and the named one.
      expect(entry.evidence).toEqual([
        'evidence/01/01-step1-fill.png',
        'evidence/01/02-step2-click.png',
        'evidence/01/03-step4-expecttext.png',
        'evidence/01/04-done.png',
      ]);
      expect(entry.evidenceNames?.['evidence/01/04-done.png']).toBe('done');
      // A case that does not start with goto starts at the job URL.
      expect(log.filter((line) => !line.startsWith('settle'))[0]).toBe(`goto ${jobUrl}`);
    }),
  );

  it.effect('fails when an expectation does not hold, and stops there', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* runSteps(
        [
          { action: 'expectText', text: 'Goodbye' },
          { action: 'press', key: 'Enter' },
        ],
        log,
      );
      expect(entry.status).toBe('failed');
      expect(entry.step).toBe(1);
      expect(entry.reason).toBe(
        'Looking for "Goodbye" after opening https://a.dev/: The text did not appear within 5 s.',
      );
      expect(log).not.toContain('press Enter');
      expect(entry.evidence).toEqual(['evidence/01/01-step1-failed.png']);
    }),
  );

  it.effect('fails on an HTTP error status, with relative URLs resolved', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([{ action: 'goto', url: '/missing' }]);
      expect(entry.status).toBe('failed');
      expect(entry.reason).toContain('HTTP 404');
    }),
  );

  it.effect('fails on an HTTP error status a goto does not expect', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([
        { action: 'goto', url: '/missing' },
        { action: 'expectText', text: 'Welcome' },
      ]);
      expect(entry.status).toBe('failed');
      expect(entry.step).toBe(1);
      expect(entry.reason).toBe('Opening /missing: The page returned HTTP 404.');
    }),
  );

  it.effect('passes a goto or reload whose page answers with the status it expects', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* runSteps(
        [
          { action: 'goto', url: '/missing', status: 404 },
          { action: 'expectText', text: 'Welcome' },
          { action: 'reload', status: 404 },
          { action: 'expectText', text: 'Welcome' },
        ],
        log,
      );
      expect(entry.status).toBe('passed');
      expect(log).toContain('goto https://a.dev/missing');
      expect(log).toContain('reload');
    }),
  );

  it.effect('fails a goto whose page answers with another status than it expects', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      // A "soft 404": the not-found page answers 200.
      const soft = yield* runSteps(
        [
          { action: 'goto', url: '/reports', status: 404 },
          { action: 'expectText', text: 'Welcome' },
        ],
        log,
      );
      expect(soft.status).toBe('failed');
      expect(soft.step).toBe(1);
      expect(soft.reason).toBe(
        'Opening /reports: The page returned HTTP 200, not the expected 404.',
      );
      expect(log.filter((line) => line.startsWith('expectText'))).toEqual([]);

      const other = yield* runSteps([{ action: 'goto', url: '/missing', status: 410 }]);
      expect(other.reason).toBe(
        'Opening /missing: The page returned HTTP 404, not the expected 410.',
      );

      const reload = yield* runSteps([
        { action: 'goto', url: '/' },
        { action: 'reload', status: 404 },
      ]);
      expect(reload.status).toBe('failed');
      expect(reload.step).toBe(2);
      expect(reload.reason).toBe(
        'Reloading the page: The page returned HTTP 200, not the expected 404.',
      );
    }),
  );

  it.effect('fails when a click opens a page with an HTTP error status', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* runSteps(
        [
          { action: 'click', target: { role: 'link', name: 'Top' } },
          { action: 'click', target: { role: 'link', name: 'Blog' } },
          { action: 'expectText', text: 'Welcome' },
        ],
        log,
      );
      expect(entry.status).toBe('failed');
      expect(entry.step).toBe(2);
      expect(entry.reason).toBe('Clicking the "Blog" link: The page it opened returned HTTP 404.');
      expect(entry.evidence).toEqual([
        'evidence/01/01-step1-click.png',
        'evidence/01/02-step2-click.png',
        'evidence/01/03-step2-failed.png',
      ]);
      // The screenshot when it stopped shows the element of the step that decided it.
      expect(entry.shots?.at(-1)).toMatchObject({
        id: '01-03',
        kind: 'failure',
        step: 2,
        fullPage: true,
        target: FAKE_TARGET_BOX,
      });

      const gone = yield* runSteps([{ action: 'click', target: { role: 'link', name: 'Gone' } }]);
      expect(gone.reason).toBe('Clicking the "Gone" link: The page it opened returned HTTP 410.');
    }),
  );

  it.effect('records when the element was measured, apart from when the image was taken', () =>
    Effect.gen(function* () {
      // A screenshot that measures its element 50 ms in, then spends 4 s on frames and the image.
      let ms = 1000;
      const base = fakePage(site);
      const slow: FakePage = {
        ...base,
        screenshot: (path, options) =>
          base.screenshot(path, options).pipe(
            Effect.map((captured) => {
              ms += 4000;
              return { ...captured, targetAfterMs: 50 };
            }),
          ),
      };
      const entry = yield* runCase(
        slow,
        {
          id: 'c',
          title: 'C',
          steps: [{ action: 'click', target: { role: 'link', name: 'Top' } }],
        },
        caseOptions({ now: Effect.sync(() => ms) }),
      );
      expect(entry.shots?.[0]).toMatchObject({ atMs: 5000, targetAtMs: 1050 });
      // No box, no time for it.
      const none = yield* runCase(
        slow,
        { id: 'c', title: 'C', steps: [{ action: 'screenshot', name: 'plain' }] },
        caseOptions({ now: Effect.sync(() => ms) }),
      );
      expect(none.shots?.[0]).not.toHaveProperty('targetAtMs');
    }),
  );

  it.effect('records what each action did, when and where, on the video clock', () =>
    Effect.gen(function* () {
      // Every read of the clock moves it on 100 ms; the fake page acts 5 ms after it is called.
      let ms = 1000;
      const entry = yield* runCase(
        fakePage(site),
        {
          id: 'c',
          title: 'C',
          steps: [
            { action: 'click', target: { role: 'link', name: 'Top' } },
            { action: 'fill', target: { label: 'Email' }, value: 'ada@example.com' },
            { action: 'press', key: 'Enter' },
            { action: 'expectText', text: 'Welcome' },
          ],
        },
        caseOptions({ now: Effect.sync(() => (ms += 100)) }),
      );
      const [opening, click, fill, press, check] = entry.steps ?? [];
      expect(opening?.action).toMatchObject({ kind: 'goto' });
      expect(click?.action).toEqual({
        kind: 'click',
        atMs: expect.any(Number),
        point: { x: 60, y: 35 },
        target: FAKE_TARGET_BOX,
        viewport: FAKE_VIEWPORT,
      });
      // Only the mouse has a point; a fill has its field, a key press neither.
      expect(fill?.action).toEqual({
        kind: 'fill',
        atMs: expect.any(Number),
        target: FAKE_TARGET_BOX,
        viewport: FAKE_VIEWPORT,
      });
      expect(press?.action).toEqual({ kind: 'press', atMs: expect.any(Number) });
      expect(check).not.toHaveProperty('action');
      // On the video's clock, inside its step, 5 ms after the action was called.
      for (const step of [click, fill, press]) {
        expect(step!.action!.atMs).toBeGreaterThanOrEqual(step!.startMs);
        expect(step!.action!.atMs).toBeLessThanOrEqual(step!.endMs);
        expect(step!.action!.atMs! % 100).toBe(5);
      }
      // Never what was typed.
      expect(JSON.stringify(entry.steps)).not.toContain('ada@example.com');
    }),
  );

  it.effect('records an action whose input was not seen with no time and no point', () =>
    Effect.gen(function* () {
      const page = fakePage(site);
      const unseen = { ...page, click: (target: Target) => Effect.as(page.click(target), {}) };
      const entry = yield* runCase(
        unseen,
        {
          id: 'c',
          title: 'C',
          steps: [{ action: 'click', target: { role: 'link', name: 'Top' } }],
        },
        caseOptions(),
      );
      expect(entry.steps?.[1]?.action).toEqual({ kind: 'click' });
    }),
  );

  it.effect('refuses to open anything but http and https, and saves nothing from it', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const opened = (steps: ReadonlyArray<Step>) => runSteps(steps, log);
      const shots = () => log.filter((line) => line.startsWith('screenshot'));

      for (const [url, scheme] of [
        ['file:///etc/hostname', 'file:'],
        ['data:text/html,<p>hi</p>', 'data:'],
        ['javascript:alert(1)', 'javascript:'],
        ['view-source:https://a.dev/', 'view-source:'],
        ['chrome://version', 'chrome:'],
        ['blob:https://a.dev/1234', 'blob:'],
      ] as const) {
        log.length = 0;
        const entry = yield* opened([
          { action: 'goto', url },
          { action: 'screenshot', name: 'after' },
        ]);
        expect(entry).toMatchObject({
          status: 'blocked',
          step: 1,
          reason: `Opening ${url}: Refused to open a ${scheme} URL; only http and https pages are tested.`,
        });
        expect(log.some((line) => line.startsWith(`goto ${url}`))).toBe(false);
        expect(shots()).toEqual(['screenshot /run/evidence/01/01-step1-blocked.png']);
      }

      // A link is not followed at all.
      log.length = 0;
      const link = yield* opened([{ action: 'click', target: { role: 'link', name: 'Secrets' } }]);
      expect(link.reason).toBe(
        'Clicking the "Secrets" link: It links to a file: URL, so it was not clicked; only http and https pages are tested.',
      );
      expect(log).not.toContain('click link "Secrets"');
      const script = yield* opened([{ action: 'click', target: { role: 'link', name: 'Script' } }]);
      expect(script.reason).toContain('It links to a javascript: URL, so it was not clicked');

      // Anything else that ends up off the web (here a button) blocks the case, and no screenshot
      // is taken of where it went: only the one of the page before the click, which was on the web.
      log.length = 0;
      const button = yield* opened([
        { action: 'click', target: { role: 'button', name: 'Local' } },
        { action: 'screenshot', name: 'after' },
      ]);
      expect(button).toMatchObject({
        status: 'blocked',
        step: 1,
        reason:
          'Clicking the "Local" button: The page went to a data: URL; only http and https pages are tested, so nothing from it was saved.',
        evidence: ['evidence/01/01-step1-click.png'],
      });
      expect(button.facts).toBeUndefined();
      expect(shots()).toEqual(['screenshot /run/evidence/01/01-step1-click.png']);
      expect(log.indexOf('screenshot /run/evidence/01/01-step1-click.png')).toBeLessThan(
        log.indexOf('click button "Local"'),
      );
    }),
  );

  it.effect('judges page loads before the next step, as the step during which they started', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* runSteps(
        [
          { action: 'click', target: { role: 'link', name: 'Slow' } },
          { action: 'screenshot', name: 'after' },
        ],
        log,
      );
      expect(entry).toMatchObject({
        status: 'failed',
        step: 1,
        reason: 'Clicking the "Slow" link: The page it opened returned HTTP 404.',
        evidence: ['evidence/01/01-step1-click.png', 'evidence/01/02-step1-failed.png'],
      });
      // Settled before the next step, which never ran.
      expect(log.slice(log.indexOf('click link "Slow"'))).toEqual([
        'click link "Slow"',
        'settle 2',
        'screenshot /run/evidence/01/02-step1-failed.png',
      ]);

      // As the last step, it is still judged before the case is.
      const last = yield* runSteps([{ action: 'click', target: { role: 'link', name: 'Slow' } }]);
      expect(last).toMatchObject({ status: 'failed', step: 1 });

      // One that never loads blocks the case at the step that opened it.
      const stuck = yield* runSteps([
        { action: 'click', target: { role: 'link', name: 'Stuck' } },
        { action: 'expectText', text: 'Welcome' },
      ]);
      expect(stuck).toMatchObject({
        status: 'blocked',
        step: 1,
        reason: 'Clicking the "Stuck" link: The page it opened did not finish loading within 15 s.',
      });

      // One that starts while an expectation waits is that step's, though it did not cause it.
      const later = yield* runSteps([
        { action: 'expectText', text: 'Later' },
        { action: 'screenshot', name: 'after' },
      ]);
      expect(later).toMatchObject({
        status: 'failed',
        step: 1,
        reason:
          'Looking for "Later" after opening https://a.dev/: A page load that started during this step returned HTTP 410.',
      });
      expect(later.evidence.at(-1)).toBe('evidence/01/02-step1-failed.png');

      // One that cannot be loaded at all blocks the case.
      const dead = yield* runSteps([
        { action: 'click', target: { role: 'link', name: 'Pop dead' } },
        { action: 'expectText', text: 'Welcome' },
      ]);
      expect(dead).toMatchObject({
        status: 'blocked',
        step: 1,
        reason:
          'Clicking the "Pop dead" link: The page it opened in a new tab or window could not be loaded: net::ERR_CONNECTION_REFUSED.',
      });
    }),
  );

  it.effect('fails when an action opens a new tab or window with an HTTP error status', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([
        { action: 'click', target: { role: 'link', name: 'Pop fine' } },
        { action: 'click', target: { role: 'link', name: 'Pop' } },
        { action: 'expectText', text: 'Welcome' },
      ]);
      expect(entry).toMatchObject({
        status: 'failed',
        step: 2,
        reason:
          'Clicking the "Pop" link: The page it opened in a new tab or window returned HTTP 404.',
      });
    }),
  );

  it.effect('blocks a case whose frame or new tab goes off the web, and captures nothing', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* runSteps(
        [
          { action: 'click', target: { role: 'button', name: 'Frame' } },
          { action: 'screenshot', name: 'after' },
        ],
        log,
      );
      expect(entry).toMatchObject({
        status: 'blocked',
        step: 1,
        reason:
          'Clicking the "Frame" button: A frame in the page went to a data: URL; only http and https pages are tested, so nothing from it was saved.',
        evidence: ['evidence/01/01-step1-click.png'],
      });
      // Only the screenshot from before the click, when the frame was not off the web yet.
      expect(log.filter((line) => line.startsWith('screenshot'))).toEqual([
        'screenshot /run/evidence/01/01-step1-click.png',
      ]);
    }),
  );

  it.effect('passes actions that load no new document or a working one', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([
        // Only the hash changes: no document, no status.
        { action: 'click', target: { role: 'link', name: 'Top' } },
        { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
        { action: 'press', key: 'Enter' },
        { action: 'click', target: { role: 'button', name: 'Sign in' } },
        { action: 'expectUrl', includes: '/dashboard' },
      ]);
      expect(entry).toMatchObject({ status: 'passed' });
    }),
  );

  it.effect('fails on a URL that does not match', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([{ action: 'expectUrl', includes: '/settings' }]);
      expect(entry.status).toBe('failed');
      expect(entry.reason).toContain('The URL was https://a.dev/');
    }),
  );

  it.effect('is blocked when a target is not found', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([
        { action: 'fill', target: { label: 'Email' }, value: 'x' },
        { action: 'click', target: { text: 'Nowhere' } },
      ]);
      expect(entry.status).toBe('blocked');
      expect(entry.step).toBe(2);
      expect(entry.reason).toMatch(/^Clicking "Nowhere": /);
    }),
  );

  it.effect('is blocked when navigation fails, reported as step 0 for the implicit start', () =>
    Effect.gen(function* () {
      const entry = yield* runCase(
        fakePage(site),
        { id: 'c', title: 'C', steps: [{ action: 'expectText', text: 'Welcome' }] },
        caseOptions({
          jobUrl: 'https://down.dev/',
          evidenceFile: (f) => ({ path: f, relative: f }),
        }),
      );
      expect(entry.status).toBe('blocked');
      expect(entry.step).toBe(0);
    }),
  );

  it.effect('numbers screenshots, so names differing only in case never share a file', () =>
    Effect.gen(function* () {
      const entry = yield* runSteps([
        { action: 'screenshot', name: 'shot' },
        { action: 'screenshot', name: 'SHOT' },
        { action: 'screenshot', name: 'shot' },
        { action: 'screenshot', name: 'CON' },
        { action: 'screenshot', name: 'a.' },
        { action: 'expectText', text: 'Nope' },
      ]);
      const files = [
        'evidence/01/01-shot.png',
        'evidence/01/02-shot.png',
        'evidence/01/03-shot.png',
        'evidence/01/04-con.png',
        'evidence/01/05-a.png',
        'evidence/01/06-step6-failed.png',
      ];
      expect(entry.evidence).toEqual(files);
      // Unique ignoring case, as on Windows and macOS.
      expect(new Set(files.map((f) => f.toLowerCase())).size).toBe(files.length);
      // The names as the job gave them, for the report.
      expect(entry.evidenceNames).toEqual({
        [files[0]!]: 'shot',
        [files[1]!]: 'SHOT',
        [files[2]!]: 'shot',
        [files[3]!]: 'CON',
        [files[4]!]: 'a.',
        [files[5]!]: 'step6-failed',
      });
    }),
  );

  it.effect('tells each step as it starts, numbered as the ledger numbers them', () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      yield* runCase(
        fakePage(site),
        { id: 'c', title: 'C', steps: login },
        caseOptions({
          onStep: (step, kind) => Effect.sync(() => void told.push(`${step} ${kind}`)),
        }),
      );
      // Step 0 is the opening navigation the case gets, as its first step is not goto.
      expect(told).toEqual([
        '0 goto',
        '1 fill',
        '2 click',
        '3 expectUrl',
        '4 expectText',
        '5 screenshot',
      ]);
    }),
  );

  it('makes file names that are safe on every file system', () => {
    expect(evidenceFileName(1, 2, 'After Login')).toBe('01/02-after-login.png');
    expect(evidenceFileName(12, 345, 'x')).toBe('12/345-x.png');
    expect(evidenceFileName(1, 1, 'NUL')).toBe('01/01-nul.png');
    expect(evidenceFileName(1, 1, '...')).toBe('01/01-shot.png');
    expect(fileSlug('a'.repeat(100))).toHaveLength(40);
    expect(fileSlug(`${'a'.repeat(39)}.b`)).toBe('a'.repeat(39));
  });
});

const engineWith = (
  root: string,
  browser: Layer.Layer<Browser>,
  extra: {
    readonly renderer?: Layer.Layer<ReportRenderer>;
    readonly notifier?: Layer.Layer<Notifier>;
    readonly storage?: Layer.Layer<Storage>;
  } = {},
) =>
  Engine.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        browser,
        extra.storage ?? storageAt(root),
        AccountBookEmpty,
        extra.notifier ?? NotifierSilent,
        extra.renderer ?? ReportRendererHtml,
      ),
    ),
  );

describe('upload, reload and timeoutMs', () => {
  const uploadSite: FakeSite = {
    ...site,
    elements: [...(site.elements ?? []), 'button "Upload"'],
    uploads: { 'label "Résumé"': { multiple: false }, 'button "Upload"': { multiple: true } },
    texts: ['Welcome', 'Ready'],
  };
  const sources = {
    'fixtures/resume.pdf': {
      path: 'fixtures/resume.pdf',
      absolute: '/p/fixtures/resume.pdf',
      size: 2048,
    },
    'fixtures/photo.png': {
      path: 'fixtures/photo.png',
      absolute: '/p/fixtures/photo.png',
      size: 512,
    },
  } as Record<string, { path: string; absolute: string; size: number }>;
  const run = (steps: ReadonlyArray<Step>, log: Array<string>, site: FakeSite = uploadSite) =>
    runCase(
      fakePage(site, log),
      { id: 'c', title: 'C', steps },
      caseOptions({ uploads: (path) => sources[path] }),
    );

  it('describes upload and reload steps in plain words', () => {
    expect(
      describeStep({
        action: 'upload',
        target: { label: 'Upload' },
        files: ['fixtures/resume.pdf', { path: 'img/photo.png', about: 'A photo' }],
      }),
    ).toBe('upload resume.pdf, photo.png to label "Upload"');
    expect(describeStep({ action: 'reload', timeoutMs: 30_000 })).toBe('reload');
    expect(describeStep({ action: 'reload', status: 503 })).toBe('reload (expects HTTP 503)');
    expect(describeStep({ action: 'goto', url: '/reports', status: 404 })).toBe(
      'goto /reports (expects HTTP 404)',
    );
  });

  it.effect('uploads the checked files, records their names and sizes, and shows the target', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* run(
        [
          {
            action: 'upload',
            target: { role: 'button', name: 'Upload' },
            files: ['fixtures/resume.pdf', { path: 'fixtures/photo.png', about: 'A photo' }],
          },
        ],
        log,
      );
      expect(entry.status).toBe('passed');
      expect(log).toContain('upload button "Upload" /p/fixtures/resume.pdf /p/fixtures/photo.png');
      expect(entry.steps?.find((s) => s.index === 1)?.files).toEqual([
        { name: 'resume.pdf', size: 2048 },
        { name: 'photo.png', size: 512 },
      ]);
      // Other steps record no files.
      expect(entry.steps?.find((s) => s.index === 0)).not.toHaveProperty('files');
      expect(entry.shots).toEqual([
        expect.objectContaining({
          name: 'step1-upload',
          kind: 'step',
          step: 1,
          target: FAKE_TARGET_BOX,
        }),
      ]);
    }),
  );

  it.effect('blocks an upload with no file input or chooser, or too many files for one', () =>
    Effect.gen(function* () {
      const none = yield* run(
        [{ action: 'upload', target: { label: 'Nope' }, files: ['fixtures/resume.pdf'] }],
        [],
      );
      expect(none.status).toBe('blocked');
      expect(none.reason).toBe(
        'Uploading resume.pdf to the "Nope" field: No file input or file chooser for label "Nope" within 5 s.',
      );
      const many = yield* run(
        [
          {
            action: 'upload',
            target: { label: 'Résumé' },
            files: ['fixtures/resume.pdf', 'fixtures/photo.png'],
          },
        ],
        [],
      );
      expect(many.status).toBe('blocked');
      expect(many.reason).toContain('takes one file, but 2 were given.');
      // The failure screenshot shows the step's element.
      expect(many.shots?.at(-1)).toEqual(expect.objectContaining({ kind: 'failure', step: 1 }));
    }),
  );

  it.effect('never sends a file that was not checked before the run', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* run(
        [{ action: 'upload', target: { label: 'Résumé' }, files: ['secret/other.pdf'] }],
        log,
      );
      expect(entry.status).toBe('blocked');
      expect(entry.reason).toContain('The file secret/other.pdf was not checked before the run');
      expect(log.some((line) => line.startsWith('upload'))).toBe(false);
    }),
  );

  it.effect('reloads the page and judges its load like goto', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const ok = yield* run([{ action: 'reload' }, { action: 'expectText', text: 'Welcome' }], log);
      expect(ok.status).toBe('passed');
      expect(log).toContain('reload');
      const broken = yield* run([{ action: 'reload' }], [], { ...uploadSite, reloadStatus: 500 });
      expect(broken.status).toBe('failed');
      expect(broken.reason).toBe('Reloading the page: The page returned HTTP 500.');
    }),
  );

  it.effect('passes each step its own timeout, and gives page loads at least the default', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* run(
        [
          { action: 'goto', url: '/', timeoutMs: 30_000 },
          { action: 'fill', target: { label: 'Email' }, value: 'a', timeoutMs: 2_000 },
          {
            action: 'upload',
            target: { label: 'Résumé' },
            files: ['fixtures/resume.pdf'],
            timeoutMs: 60_000,
          },
          { action: 'click', target: { role: 'button', name: 'Sign in' }, timeoutMs: 120_000 },
          { action: 'expectText', text: 'Ready', timeoutMs: 180_000 },
          { action: 'reload', timeoutMs: 45_000 },
        ],
        log,
      );
      expect(entry.status).toBe('passed');
      expect(log).toEqual(
        expect.arrayContaining([
          'settle 0 (load 30000)',
          `goto ${jobUrl} (timeout 30000)`,
          'settle 1',
          'fill label "Email" (timeout 2000)',
          'settle 2 (load 60000)',
          'upload label "Résumé" /p/fixtures/resume.pdf (timeout 60000)',
          'settle 3 (load 120000)',
          'click button "Sign in" (timeout 120000)',
          'settle 4 (load 180000)',
          'hasText Ready (timeout 180000)',
          'settle 5 (load 45000)',
          'reload (timeout 45000)',
        ]),
      );
      const failed = yield* run([{ action: 'expectText', text: 'Never', timeoutMs: 10_000 }], []);
      expect(failed.reason).toBe(
        'Looking for "Never" after opening https://a.dev/: The text did not appear within 10 s.',
      );
    }),
  );

  it('lists the files of upload steps in the evidence pack, by name', () => {
    const pack = evidencePackOf(
      {
        jobId: 'j' as JobId,
        createdAt: '2026-11-02T10:00:00.000Z',
        spec: {
          version: 1,
          url: jobUrl,
          cases: [
            {
              id: 'up',
              title: 'Upload',
              steps: [
                { action: 'goto', url: '/' },
                {
                  action: 'upload',
                  target: { text: 'Upload' },
                  files: ['fixtures/resume.pdf', { path: 'b/photo.png', about: 'A photo' }],
                },
              ],
            },
          ],
        },
      },
      {
        jobId: 'j' as JobId,
        state: 'finished',
        cases: [{ id: 'up', title: 'Upload', status: 'passed', evidence: [] }],
      },
    );
    expect(pack.cases[0]?.steps[1]).toEqual(
      expect.objectContaining({
        text: 'upload resume.pdf, photo.png to text "Upload"',
        files: ['resume.pdf', 'photo.png'],
      }),
    );
    expect(pack.cases[0]?.steps[0]).not.toHaveProperty('files');
  });
});

describe('frames, waitFor and scroll', () => {
  const preview = { css: 'iframe.preview' };
  const frameSite: FakeSite = {
    ...site,
    elements: [
      ...(site.elements ?? []),
      'text "Contact" in iframe css "iframe.preview"',
      'css ".ready"',
      'css ".restyling"',
      'text "Footer" in iframe css "#inner" in iframe css "#outer"',
    ],
    texts: ['Welcome', 'Hi, I\'m Nadia in iframe css "iframe.preview"'],
  };
  const run = (steps: ReadonlyArray<Step>, log: Array<string> = []) =>
    runCase(fakePage(frameSite, log), { id: 'c', title: 'C', steps }, caseOptions());

  it('describes targets in frames, waitFor and scroll steps in plain words', () => {
    expect(describeStep({ action: 'click', target: { frame: preview, text: 'Save' } })).toBe(
      'click text "Save" in iframe css "iframe.preview"',
    );
    expect(
      describeStep({
        action: 'click',
        target: { frame: [{ css: '#outer' }, { role: 'region', name: 'Inner' }], text: 'Save' },
      }),
    ).toBe('click text "Save" in iframe region "Inner" in iframe css "#outer"');
    expect(describeStep({ action: 'expectText', text: 'Hi', frame: preview })).toBe(
      'expectText "Hi" in iframe css "iframe.preview"',
    );
    expect(describeStep({ action: 'waitFor', target: { css: '.busy' } })).toBe(
      'waitFor css ".busy" to be visible',
    );
    expect(
      describeStep({
        action: 'waitFor',
        target: { css: '.busy', frame: preview },
        state: 'detached',
      }),
    ).toBe('waitFor css ".busy" in iframe css "iframe.preview" to be detached');
    expect(describeStep({ action: 'scroll', target: { text: 'Footer' } })).toBe(
      'scroll to text "Footer"',
    );
    expect(describeStep({ action: 'scroll', to: 'bottom' })).toBe('scroll to bottom');
    expect(describeStep({ action: 'scroll', to: 'top', frame: preview })).toBe(
      'scroll to top in iframe css "iframe.preview"',
    );
    expect(describeStep({ action: 'scroll', by: -300, frame: preview })).toBe(
      'scroll by -300 px in iframe css "iframe.preview"',
    );
  });

  it.effect('acts on and expects text in frames, with the frame in every reason', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const passed = yield* run(
        [
          { action: 'click', target: { frame: preview, text: 'Contact' } },
          { action: 'expectText', text: "Hi, I'm Nadia", frame: preview },
        ],
        log,
      );
      expect(passed.status).toBe('passed');
      expect(log).toContain('click text "Contact" in iframe css "iframe.preview"');
      expect(log).toContain('hasText Hi, I\'m Nadia in iframe css "iframe.preview"');
      // The same text outside the frame is not the text inside it.
      const outside = yield* run([{ action: 'expectText', text: "Hi, I'm Nadia" }]);
      expect(outside.status).toBe('failed');
      const missing = yield* run([
        { action: 'expectText', text: 'Bye', frame: preview, timeoutMs: 2_000 },
      ]);
      expect(missing.reason).toBe(
        'Looking for "Bye" in iframe css "iframe.preview" after opening https://a.dev/: The text did not appear within 2 s.',
      );
      const blocked = yield* run([{ action: 'click', target: { frame: preview, text: 'Nope' } }]);
      expect(blocked.status).toBe('blocked');
      expect(blocked.reason).toBe(
        'Clicking "Nope" in iframe css "iframe.preview": No visible element matched text "Nope" in iframe css "iframe.preview".',
      );
    }),
  );

  it.effect('passes waitFor once the state is reached, and fails with a plain reason if not', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const passed = yield* run(
        [
          { action: 'waitFor', target: { css: '.ready' } },
          { action: 'waitFor', target: { css: '.gone' }, state: 'detached', timeoutMs: 30_000 },
          { action: 'waitFor', target: { css: '.gone' }, state: 'hidden' },
          { action: 'waitFor', target: { css: '.ready' }, state: 'attached' },
        ],
        log,
      );
      expect(passed.status).toBe('passed');
      expect(log).toContain('waitFor css ".gone" detached (timeout 30000)');
      // A screenshot after each wait; with the element only when it is meant to be there.
      expect(passed.shots?.map((shot) => [shot.name, shot.target !== undefined])).toEqual([
        ['step1-waitFor', true],
        ['step2-waitFor', false],
        ['step3-waitFor', false],
        ['step4-waitFor', true],
      ]);
      const reasons = [];
      for (const [state, css] of [
        ['visible', '.never'],
        ['attached', '.never'],
        ['hidden', '.restyling'],
        ['detached', '.restyling'],
      ] as const) {
        const entry = yield* run([{ action: 'waitFor', target: { css }, state, timeoutMs: 8_000 }]);
        expect(entry.status).toBe('failed');
        reasons.push(entry.reason?.split(': ').slice(1).join(': '));
      }
      expect(reasons).toEqual([
        'No element matching css ".never" became visible within 8 s.',
        'No element matching css ".never" appeared in the page within 8 s.',
        'An element matching css ".restyling" was still visible after 8 s.',
        'An element matching css ".restyling" was still in the page after 8 s.',
      ]);
    }),
  );

  it.effect('hovers over an element, then measures and shows what it revealed', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const shown = { shown: 1 };
      const page = fakePage(
        {
          ...site,
          elements: [...(site.elements ?? []), 'text "Hi there"'],
          onScreen: { 'text "Hi there"': shown },
        },
        log,
      );
      const entry = yield* runCase(
        page,
        {
          id: 'c',
          title: 'C',
          steps: [
            { action: 'hover', target: { text: 'Hi there' }, timeoutMs: 2_000 },
            { action: 'click', target: { role: 'button', name: 'Sign in' } },
          ],
        },
        caseOptions(),
      );
      expect(entry.status).toBe('passed');
      // The step's screenshot comes after the hover, as for a fill: what the hover showed.
      const hovered = log.indexOf('hover text "Hi there" (timeout 2000)');
      expect(hovered).toBeGreaterThan(-1);
      const shot = log.findIndex((line) => line.includes('step1-hover'));
      expect(shot).toBeGreaterThan(hovered);
      const [, hover] = entry.steps ?? [];
      // No time and no point: the browser's own mouse moves could not be told from it.
      expect(hover?.action).toEqual({ kind: 'hover' });
      expect(hover?.onScreen).toEqual(shown);
      expect(entry.shots?.[0]).toMatchObject({ name: 'step1-hover', step: 1 });

      // One that is not there blocks the case.
      const missing = yield* runSteps([{ action: 'hover', target: { text: 'Nowhere' } }]);
      expect(missing.status).toBe('blocked');
      expect(missing.reason).toContain('Hovering over "Nowhere"');
      expect(missing.shots?.some((s) => s.name === 'step1-hover')).toBe(false);
    }),
  );

  it.effect('records how checked and clicked elements showed, without changing the status', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const clipped = {
        shown: 0,
        problem: 'clipped' as const,
        by: 'div[role="menu"]',
        scrolls: true,
      };
      const steps: ReadonlyArray<Step> = [
        { action: 'waitFor', target: { css: '.ready' } },
        { action: 'waitFor', target: { css: '.restyling' } },
        { action: 'expectText', text: 'Welcome' },
        { action: 'waitFor', target: { css: '.ready' }, state: 'attached' },
        { action: 'click', target: { role: 'button', name: 'Sign in' } },
      ];
      const page = fakePage(
        {
          ...frameSite,
          onScreen: {
            'css ".ready"': { shown: 1 },
            'css ".restyling"': clipped,
            'text "Welcome"': { shown: 1 },
            'button "Sign in"': { shown: 1, problem: 'covered', by: 'div.dialog' },
          },
        },
        log,
      );
      const entry = yield* runCase(page, { id: 'c', title: 'C', steps }, caseOptions());
      expect(entry.status).toBe('passed');
      expect(entry.steps?.map((s) => [s.index, s.onScreen])).toEqual([
        // The start page the case opens first.
        [0, undefined],
        [1, { shown: 1 }],
        [2, clipped],
        [3, { shown: 1 }],
        // A wait for an element only to be in the page measures nothing.
        [4, undefined],
        [5, { shown: 1, problem: 'covered', by: 'div.dialog' }],
      ]);
      const pack = evidencePackOf(
        {
          jobId: 'j' as JobId,
          createdAt: '2026-11-02T10:00:00.000Z',
          spec: { version: 1, url: jobUrl, cases: [{ id: 'c', title: 'C', steps }] },
        },
        { jobId: 'j' as JobId, state: 'finished', cases: [entry] },
      );
      // Each measured step with its own screenshot, for the agent to compare.
      expect(pack.cases[0]?.steps[2]).toEqual(
        expect.objectContaining({ index: 2, onScreen: clipped, shot: '01-02' }),
      );
      expect(describeOnScreen(clipped)).toBe(
        '0% on screen: clipped by div[role="menu"], which scrolls',
      );
      expect(describeOnScreen({ shown: 0.4 })).toBeUndefined();
      expect(describeOnScreen({ shown: 1, problem: 'transparent', by: 'itself' })).toBe(
        'transparent: opacity below 0.1 (itself)',
      );
    }),
  );

  it.effect('says why an element in the page is not visible', () =>
    Effect.gen(function* () {
      const hidden = { 'css ".never"': { count: 2, why: 'display: none on div.menu' } };
      const entry = yield* runCase(
        fakePage({ ...frameSite, hidden }),
        { id: 'c', title: 'C', steps: [{ action: 'waitFor', target: { css: '.never' } }] },
        caseOptions(),
      );
      expect(entry.reason).toBe(
        'Waiting for the element .never to show: No element matching css ".never" became visible within 5 s; 2 are in the page, but display: none on div.menu.',
      );
    }),
  );

  it.effect('scrolls to a target, an end or by pixels, and takes a screenshot of the view', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const footer = { frame: [{ css: '#outer' }, { css: '#inner' }], text: 'Footer' };
      const entry = yield* run(
        [
          { action: 'scroll', to: 'bottom' },
          { action: 'scroll', by: 600, frame: preview },
          { action: 'scroll', target: footer },
        ],
        log,
      );
      expect(entry.status).toBe('passed');
      expect(log).toEqual(
        expect.arrayContaining([
          'scroll to bottom',
          'scroll by 600 in iframe css "iframe.preview"',
          'scroll to text "Footer" in iframe css "#inner" in iframe css "#outer"',
        ]),
      );
      expect(
        entry.shots?.map((shot) => [shot.name, shot.fullPage, shot.target !== undefined]),
      ).toEqual([
        ['step1-scroll', false, false],
        ['step2-scroll', false, false],
        ['step3-scroll', false, true],
      ]);
      const blocked = yield* run([{ action: 'scroll', target: { text: 'Nope' } }]);
      expect(blocked.status).toBe('blocked');
      expect(blocked.reason).toBe('Scrolling to "Nope": No visible element matched text "Nope".');
    }),
  );

  describe('hints when the text or element is in another frame', () => {
    const outer = { css: '#outer' };
    const inner = { css: 'iframe.inner' };

    it('names the frame to add, in the form a step takes it', () => {
      const one = { inPage: false, frames: [[preview]], count: 1 };
      expect(frameHint(one, [], false)).toBe(
        'it is in an iframe: add "frame":{"css":"iframe.preview"}',
      );
      expect(frameHint(one, [], true)).toBe(
        'it is in an iframe: add "frame":{"css":"iframe.preview"} to the target',
      );
      // Frames inside frames are a list, outermost first.
      expect(frameHint({ inPage: false, frames: [[outer, inner]], count: 1 }, [], false)).toBe(
        'it is in an iframe: add "frame":[{"css":"#outer"},{"css":"iframe.inner"}]',
      );
      // At most 2 named; how many there are in all.
      const many = { inPage: false, frames: [[preview], [outer]], count: 3 };
      expect(frameHint(many, [], false)).toBe(
        'it is in 3 iframes: add "frame":{"css":"iframe.preview"} or "frame":{"css":"#outer"} (1 more not named)',
      );
      expect(frameHint({ ...many, count: 2 }, [], false)).toBe(
        'it is in 2 iframes: add "frame":{"css":"iframe.preview"} or "frame":{"css":"#outer"}',
      );
      // In fewer words: only the first is named.
      expect(frameHint(many, [], true, 1)).toBe(
        'it is in 3 iframes: add "frame":{"css":"iframe.preview"} to the target (2 more not named)',
      );
    });

    it('says to remove or change a frame that does not hold it', () => {
      expect(frameHint({ inPage: true, frames: [], count: 0 }, [preview], false)).toBe(
        'it is not in that iframe but in the page itself: remove "frame"',
      );
      // The page itself comes first, even when other frames hold it too.
      expect(frameHint({ inPage: true, frames: [[outer]], count: 1 }, [preview], true)).toBe(
        'it is not in that iframe but in the page itself: remove "frame" from the target',
      );
      expect(frameHint({ inPage: false, frames: [[outer]], count: 1 }, [preview], true)).toBe(
        'it is not in that iframe but in another: use "frame":{"css":"#outer"} in the target',
      );
      expect(
        frameHint({ inPage: false, frames: [[outer], [outer, inner]], count: 2 }, [preview], false),
      ).toBe(
        'it is not in that iframe but in 2 others: use "frame":{"css":"#outer"} or "frame":[{"css":"#outer"},{"css":"iframe.inner"}]',
      );
      expect(frameHint({ inPage: false, frames: [], count: 0 }, [preview], false)).toBeUndefined();
    });

    it('leaves out the action before when the reason would not fit with it', () => {
      const looking = 'Looking for "Saved"';
      const message = 'The text did not appear within 5 s.';
      expect(headed([`${looking} after opening https://a.dev/`, looking], message)).toBe(
        'Looking for "Saved" after opening https://a.dev/: The text did not appear within 5 s.',
      );
      const long = `https://a.dev/${'very-long-path/'.repeat(8)}`;
      expect(headed([`${looking} after opening ${long}`, looking], message)).toBe(
        'Looking for "Saved": The text did not appear within 5 s.',
      );
    });

    it('keeps the reason with its hint within what run_status shows', () => {
      const hint = 'it is in an iframe: add "frame":{"css":"iframe.preview"}';
      const looking = 'Looking for "Get in touch"';
      const after = `${looking} after pressing Enter`;
      expect(
        withHint([after, looking], 'The text did not appear within 5 s.', 'Not found within 5 s', [
          hint,
        ]),
      ).toBe(
        'Looking for "Get in touch" after pressing Enter: The text did not appear within 5 s; it is in an iframe: add "frame":{"css":"iframe.preview"}.',
      );
      // Too long with the whole message: the short one.
      const click = withHint(
        ['Clicking "Get in touch"'],
        'No visible element matched text "Get in touch" within 5 s.',
        'Not found within 5 s',
        [`${hint} to the target`],
      );
      expect(click).toBe(
        'Clicking "Get in touch": Not found within 5 s; it is in an iframe: add "frame":{"css":"iframe.preview"} to the target.',
      );
      expect(click.length).toBeLessThanOrEqual(REASON_MAX);
      // Two frames named do not fit with the action before: that is left out, not a frame.
      const two =
        'it is in 2 iframes: add "frame":{"css":"iframe.preview"} or "frame":{"css":"iframe.preview-2"}';
      const one = 'it is in 2 iframes: add "frame":{"css":"iframe.preview"} (1 more not named)';
      expect(
        withHint([after, looking], 'The text did not appear within 5 s.', 'Not found within 5 s', [
          two,
          one,
        ]),
      ).toBe(`Looking for "Get in touch": Not found within 5 s; ${two}.`);
      // Not even without it: one frame is named.
      expect(
        withHint(
          [`Looking for "Get in touch with the team"`],
          'The text did not appear within 5 s.',
          'Not found within 5 s',
          [two, one],
        ),
      ).toBe(`Looking for "Get in touch with the team": Not found within 5 s; ${one}.`);
      // Too long even so: the head is cut at a word, the hint stays whole.
      const text = 'A very long heading that someone copied whole from the page';
      const cut = withHint(
        [`Looking for "${text}" after opening https://a.dev/`, `Looking for "${text}"`],
        `The text did not appear within 5 s.`,
        'Not found within 5 s',
        [hint],
      );
      expect(cut).toBe(
        `Looking for "A very long heading that someone copied whole from the…: Not found within 5 s; ${hint}.`,
      );
      expect(cut.length).toBeLessThanOrEqual(REASON_MAX);
      expect(cut.endsWith(`; ${hint}.`)).toBe(true);
    });

    it.effect('looks elsewhere only after a step did not find what it looked for', () =>
      Effect.gen(function* () {
        const log: Array<string> = [];
        const page = fakePage(
          {
            ...frameSite,
            elsewhere: {
              'text "Get in touch"': { inPage: false, frames: [[preview]], count: 1 },
              'text "Send"': { inPage: false, frames: [[preview]], count: 1 },
              'text "Welcome"': { inPage: true, frames: [], count: 0 },
            },
          },
          log,
        );
        const run = (steps: ReadonlyArray<Step>) =>
          runCase(page, { id: 'c', title: 'C', steps }, caseOptions());
        const text = yield* run([{ action: 'expectText', text: 'Get in touch' }]);
        expect(text.reason).toBe(
          'Looking for "Get in touch" after opening https://a.dev/: The text did not appear within 5 s; it is in an iframe: add "frame":{"css":"iframe.preview"}.',
        );
        const click = yield* run([{ action: 'click', target: { text: 'Send' } }]);
        expect(click.status).toBe('blocked');
        expect(click.reason).toBe(
          'Clicking "Send": No visible element matched text "Send"; it is in an iframe: add "frame":{"css":"iframe.preview"} to the target.',
        );
        // Too long whole: in fewer words, so the hint is not cut where reasons are.
        const waited = yield* run([{ action: 'waitFor', target: { text: 'Send' } }]);
        expect(waited.reason).toBe(
          'Waiting for "Send" to show: Not visible within 5 s; it is in an iframe: add "frame":{"css":"iframe.preview"} to the target.',
        );
        const framed = yield* run([{ action: 'expectText', text: 'Welcome', frame: preview }]);
        expect(framed.reason).toBe(
          'Looking for "Welcome" in iframe css "iframe.preview": Not found within 5 s; it is not in that iframe but in the page itself: remove "frame".',
        );
        expect(log.filter((line) => line.startsWith('findElsewhere'))).toEqual([
          'findElsewhere text "Get in touch"',
          'findElsewhere text "Send"',
          'findElsewhere text "Send"',
          'findElsewhere text "Welcome" in iframe css "iframe.preview"',
        ]);
        log.length = 0;
        // Nowhere else: the reason stays as it was.
        const nowhere = yield* run([{ action: 'expectText', text: 'Bye' }]);
        expect(nowhere.reason).toBe(
          'Looking for "Bye" after opening https://a.dev/: The text did not appear within 5 s.',
        );
        // A case that passes, an element still there and a step that failed for another reason
        // never look.
        yield* run([{ action: 'expectText', text: 'Welcome' }]);
        yield* run([{ action: 'waitFor', target: { css: '.ready' }, state: 'hidden' }]);
        yield* run([{ action: 'goto', url: 'https://down.dev/' }]);
        expect(log.filter((line) => line.startsWith('findElsewhere'))).toEqual([
          'findElsewhere text "Bye"',
        ]);
      }),
    );
  });
});

const exists = (file: string) => FileSystem.FileSystem.use((fs) => fs.exists(file));
const readText = (file: string) => FileSystem.FileSystem.use((fs) => fs.readFileString(file));
/** The run's own report. */
const ownReport = (storage: { readonly runDir: (jobId: JobId) => string }, jobId: JobId) =>
  `${storage.runDir(jobId)}/report.html`;

const cases: ReadonlyArray<CaseSpec> = [
  { id: 'login', title: 'Login works', steps: login },
  { id: 'broken', title: 'Broken link', steps: [{ action: 'click', target: { text: 'Nope' } }] },
];

layer(NodeServices.layer)('Engine', (it) => {
  it.effect('records the job, runs it in the background and writes the ledger', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.state).toBe('finished');
        expect(ledger.cases.map((c) => c.status)).toEqual(['passed', 'blocked']);
        expect(yield* engine.status(jobId)).toEqual(ledger);
      }).pipe(Effect.provide(engineWith(root, browserWith(site))));
    }),
  );

  it.effect('runs one "page loads" case when the job has none', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const ledger = yield* engine.awaitRun(yield* engine.startRun({ version: 1, url: jobUrl }));
        expect(ledger.cases).toEqual([
          expect.objectContaining({
            id: 'page-loads',
            title: 'Page loads',
            status: 'passed',
            evidence: ['evidence/01/01-page.png'],
            evidenceNames: { 'evidence/01/01-page.png': 'page' },
          }),
        ]);
      }).pipe(Effect.provide(engineWith(root, browserWith(site))));
    }),
  );

  it.effect('keeps screenshots of different cases apart, even IDs that differ only in case', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const path = yield* Path.Path;
      const log: Array<string> = [];
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        // Decoding a job rejects `a-b` next to `A-B`; the engine keeps them apart regardless.
        const jobId = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [
            { id: 'a-b', title: 'First', steps: [{ action: 'screenshot', name: 'c' }] },
            { id: 'a', title: 'Second', steps: [{ action: 'screenshot', name: 'b-c' }] },
            { id: 'A-B', title: 'Third', steps: [{ action: 'screenshot', name: 'C' }] },
          ],
        });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.cases.map((c) => c.evidence)).toEqual([
          ['evidence/01/01-c.png'],
          ['evidence/02/01-b-c.png'],
          ['evidence/03/01-c.png'],
        ]);
        const dir = path.join(root, '.screw-bugs', 'runs', jobId);
        expect(log.filter((line) => line.startsWith('screenshot'))).toEqual([
          `screenshot ${path.join(dir, 'evidence', '01', '01-c.png')}`,
          `screenshot ${path.join(dir, 'evidence', '02', '01-b-c.png')}`,
          `screenshot ${path.join(dir, 'evidence', '03', '01-c.png')}`,
        ]);
        const report = yield* readText(path.join(dir, 'report.html'));
        expect(report).toContain('src="evidence/01/01-c.png"');
        expect(report).toContain('src="evidence/02/01-b-c.png"');
        expect(report).toContain('src="evidence/03/01-c.png"');
        // Captions keep the names as given.
        expect(report).toContain('<span>C</span>');
      }).pipe(Effect.provide(engineWith(root, browserWith(site, log))));
    }),
  );

  it.effect('leaves every case not verified when no browser launches', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const ledger = yield* engine.awaitRun(
          yield* engine.startRun({ version: 1, url: jobUrl, cases }),
        );
        expect(ledger.state).toBe('errored');
        expect(ledger.error).toContain('doctor');
        expect(ledger.cases.map((c) => c.status)).toEqual(['not_verified', 'not_verified']);
      }).pipe(Effect.provide(engineWith(root, BrowserMissing)));
    }),
  );

  it.effect('marks unfinished cases not verified when the run is stopped', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      // The second case's page never opens, so the run is still going when the engine shuts down.
      const hangsOnSecondCase = browserHangingAfterFirstPage(site);
      const jobId = yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        yield* engine
          .status(jobId)
          .pipe(Effect.repeat({ until: (ledger) => ledger.cases[0]?.status === 'passed' }));
        return jobId;
      }).pipe(Effect.provide(engineWith(root, hangsOnSecondCase)));

      const ledger = yield* Effect.gen(function* () {
        return yield* (yield* Storage).readLedger(jobId);
      }).pipe(Effect.provide(storageAt(root)));
      expect(ledger.state).toBe('errored');
      expect(ledger.error).toBe('The run was stopped before it finished.');
      expect(ledger.finishedAt).toBeDefined();
      expect(ledger.cases.map((c) => c.status)).toEqual(['passed', 'not_verified']);
      expect(ledger.cases[1]?.reason).toBe('The run stopped before this case.');

      const path = yield* Path.Path;
      const html = yield* readText(path.join(root, '.screw-bugs', 'runs', jobId, 'report.html'));
      expect(html).toContain('state-errored');
      expect(html).toContain('The run was stopped before it finished.');
    }),
  );

  it.effect('records the emulated device from the browser adapter for the report', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        for (const [device, label] of [
          ['mobile', 'Fake phone'],
          [undefined, 'Fake desktop'],
        ] as const) {
          const jobId = yield* engine.startRun({
            version: 1,
            url: jobUrl,
            ...(device ? { device } : {}),
          });
          expect((yield* engine.awaitRun(jobId)).deviceLabel).toBe(label);
          const html = yield* readText(ownReport(storage, jobId));
          expect(html).toContain(label);
        }
      }).pipe(Effect.provide(Layer.merge(engineWith(root, browserWith(site)), storageAt(root))));
    }),
  );

  it.effect('records the browser the run used, as the adapter reports it, for the report', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl });
        expect((yield* engine.awaitRun(jobId)).browser).toEqual({
          type: 'chromium',
          channel: 'chrome',
          version: '141.0.0.0',
        });
        expect(yield* readText(ownReport(storage, jobId))).toContain('Chrome 141');
      }).pipe(Effect.provide(Layer.merge(engineWith(root, browserWith(site)), storageAt(root))));
    }),
  );

  it.effect('keeps the heartbeat and process ID of a running job fresh in its ledger', () =>
    Effect.gen(function* () {
      const memory = yield* storageInMemory;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        // Barrier: wait for the ledger write that records the first case.
        let first = yield* storage.readLedger(jobId);
        while (first.cases[0]?.status !== 'passed') {
          yield* Queue.take(memory.writes);
          first = yield* storage.readLedger(jobId);
        }
        expect(first).toMatchObject({ state: 'running', pid: 4242 });
        expect(first.heartbeatAt).toBe(new Date(0).toISOString());

        // Long past the stale threshold, the job still reads as running: its heartbeat kept up.
        // Storage is in memory, so each beat is written, and the heartbeat asleep again, by the
        // time `adjust` returns; the write barrier makes sure of the first half.
        const beats = 2 * (HEARTBEAT_STALE_MS / HEARTBEAT_INTERVAL_MS);
        for (let beat = 1; beat <= beats; beat++) {
          yield* Queue.clear(memory.writes);
          yield* TestClock.adjust(HEARTBEAT_INTERVAL_MS);
          yield* Queue.take(memory.writes);
          expect((yield* storage.readLedger(jobId)).heartbeatAt).toBe(
            new Date(beat * HEARTBEAT_INTERVAL_MS).toISOString(),
          );
        }
        expect((yield* storage.readLedger(jobId)).state).toBe('running');
      }).pipe(
        Effect.provide(
          Layer.merge(
            Engine.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  browserHangingAfterFirstPage(site),
                  memory.layer,
                  AccountBookEmpty,
                  NotifierSilent,
                  ReportRendererHtml,
                ),
              ),
              Layer.provide(Layer.succeed(ProcessId, 4242)),
            ),
            memory.layer,
          ),
        ),
      );
    }),
  );

  it.effect('saves where a running job is with the heartbeat, and shows it on live.html', () =>
    Effect.gen(function* () {
      const memory = yield* storageInMemory;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [
            { id: 'open', title: 'Opens', steps: [{ action: 'goto', url: '/' }] },
            { id: 'login', title: 'Login works', steps: login },
          ],
        });
        // Barrier: the ledger write that records the first case.
        let ledger = yield* storage.readLedger(jobId);
        while (ledger.cases[0]?.status !== 'passed') {
          yield* Queue.take(memory.writes);
          ledger = yield* storage.readLedger(jobId);
        }
        // Saved with the first case's end: the case that starts next, before it has a step.
        expect(ledger.progress).toEqual({ case: 2 });
        // The step it is on is saved with the next heartbeat, not as it starts.
        yield* Queue.clear(memory.writes);
        yield* TestClock.adjust(HEARTBEAT_INTERVAL_MS);
        yield* Queue.take(memory.writes);
        ledger = yield* storage.readLedger(jobId);
        expect(ledger.progress).toEqual({ case: 2, step: 2, kind: 'click' });
        const live = (yield* storage.readFile(jobId, 'live.html')) ?? '';
        expect(live).toContain('Running case 2 of 2 (login), step 2 (click).');
        expect(live).toContain('<meta http-equiv="refresh" content="3" />');
        expect(live).toContain('Running step 2 (click)');
        expect(live).toMatch(/Last updated 1 Jan 1970, [\d:]+ UTC\./);
        expect(live).not.toContain('report.html"');

        // Once it ended: no progress, and the page stops reloading and links the report.
        yield* engine.stopRun(jobId);
        ledger = yield* storage.readLedger(jobId);
        expect(ledger.state).toBe('errored');
        expect(ledger.progress).toBeUndefined();
        const ended = (yield* storage.readFile(jobId, 'live.html')) ?? '';
        expect(ended).not.toContain('http-equiv="refresh"');
        expect(ended).toContain('The run stopped: The run was stopped before it finished.');
        expect(ended).toContain('<a href="report.html">Open the report</a>');
        expect(ended).toContain('<a href="walkthrough.html">watch it step by step</a>');
      }).pipe(
        Effect.provide(
          Layer.merge(
            Engine.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  browserHangingOnClick(site),
                  memory.layer,
                  AccountBookEmpty,
                  NotifierSilent,
                  ReportRendererHtml,
                ),
              ),
            ),
            memory.layer,
          ),
        ),
      );
    }),
  );

  it.effect('never lets a heartbeat queued behind the final write overwrite the ended run', () =>
    Effect.gen(function* () {
      const memory = yield* storageInMemory;
      const base = yield* Effect.provide(
        Effect.gen(function* () {
          return yield* Storage;
        }),
        memory.layer,
      );
      const reached = yield* Queue.unbounded<string>();
      // The final write's evidence.json and report.html take 3 s each, so it spans the heartbeat
      // due at 5 s; each is within WRITE_TIMEOUT_MS.
      const slow = <A, E>(what: string, write: Effect.Effect<A, E>) =>
        Queue.offer(reached, what).pipe(Effect.andThen(Effect.sleep(3_000)), Effect.andThen(write));
      const storage = Layer.succeed(Storage, {
        ...base,
        writeFile: (jobId, relative, text) =>
          relative === 'evidence.json'
            ? slow(relative, base.writeFile(jobId, relative, text))
            : base.writeFile(jobId, relative, text),
        writeReport: (jobId, html) => slow('report.html', base.writeReport(jobId, html)),
      });
      // The run's last step after its final write: held, so the queued heartbeat gets its turn
      // before the run's scope closes.
      const notifier = Layer.succeed(Notifier, {
        notify: (event) =>
          event.state === 'finished'
            ? Queue.offer(reached, 'finished').pipe(Effect.andThen(Effect.sleep(1_000)))
            : Effect.void,
      });
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [{ id: 'open', title: 'Opens', steps: [{ action: 'goto', url: '/' }] }],
        });
        expect(yield* Queue.take(reached)).toBe('evidence.json');
        yield* TestClock.adjust(3_000);
        expect(yield* Queue.take(reached)).toBe('report.html');
        // The heartbeat is due now, while report.html is still being written: it waits its turn.
        yield* TestClock.adjust(HEARTBEAT_INTERVAL_MS - 3_000);
        yield* TestClock.adjust(1_000);
        expect(yield* Queue.take(reached)).toBe('finished');
        yield* TestClock.adjust(1_000);
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.state).toBe('finished');
        const live = (yield* base.readFile(jobId, 'live.html')) ?? '';
        expect(live).toContain('The run finished.');
        expect(live).toContain('href="report.html"');
        expect(live).toContain('href="walkthrough.html"');
        expect(live).not.toContain('http-equiv="refresh"');
      }).pipe(
        Effect.provide(
          Engine.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                browserWith(site),
                storage,
                AccountBookEmpty,
                notifier,
                ReportRendererHtml,
              ),
            ),
          ),
        ),
      );
    }),
  );

  it.effect('writes live.html from the start, and links the report once the run finished', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.progress).toBeUndefined();
        const live = yield* readText(`${storage.runDir(jobId)}/live.html`);
        expect(live).toContain('The run finished.');
        expect(live).toContain('1 passed, 0 failed, 1 blocked, 0 not verified');
        expect(live).toContain('href="report.html"');
        expect(live).toContain('href="walkthrough.html"');
        expect(live).not.toContain('http-equiv="refresh"');
        // Its own page, never the report: report.html is written only at the end, as before.
        expect(yield* storage.findReport(jobId)).toBe(ownReport(storage, jobId));
      }).pipe(Effect.provide(Layer.merge(engineWith(root, browserWith(site)), storageAt(root))));
    }),
  );

  it.effect('writes report.html when a run ends, finished or errored', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      for (const browser of [browserWith(site), BrowserMissing]) {
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const storage = yield* Storage;
          const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
          const ledger = yield* engine.awaitRun(jobId);
          const html = yield* readText(ownReport(storage, jobId));
          expect(yield* storage.findReport(jobId)).toBe(
            (yield* Path.Path).join(storage.runDir(jobId), 'report.html'),
          );
          expect(html).toContain('Login works');
          expect(html).toContain(`state-${ledger.state}`);
        }).pipe(Effect.provide(Layer.merge(engineWith(root, browser), storageAt(root))));
      }
    }),
  );

  it.effect("a run's own report replaces an interrupted one written while it looked gone", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      // The run is still going when a reader, taking its process for dead, writes a report.
      const jobId = yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        yield* engine
          .status(jobId)
          .pipe(Effect.repeat({ until: (ledger) => ledger.cases[0]?.status === 'passed' }));
        yield* storage.writeInterruptedReport(jobId, '<p>The process running this job stopped</p>');
        return jobId;
      }).pipe(
        Effect.provide(
          Layer.merge(engineWith(root, browserHangingAfterFirstPage(site)), storageAt(root)),
        ),
      );
      // The run ended (stopped here) and wrote its own report; the interrupted one is gone.
      yield* Effect.gen(function* () {
        const storage = yield* Storage;
        expect((yield* storage.readLedger(jobId)).state).toBe('errored');
        expect(yield* storage.findReport(jobId)).toMatch(/report\.html$/);
        expect(yield* readText(ownReport(storage, jobId))).toContain('stopped before it finished');
        expect(yield* exists(`${storage.runDir(jobId)}/report-interrupted.html`)).toBe(false);
      }).pipe(Effect.provide(storageAt(root)));
    }),
  );

  it.effect('a hung disk holds up stopping a run for a bounded time only', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const events: Array<JobEvent> = [];
      /** Signals each write that hangs: the final report, then the final ledger. */
      const hangs = yield* Queue.unbounded<string>();
      const hangingDisk = Layer.effect(
        Storage,
        Effect.gen(function* () {
          const real = yield* Storage;
          const hang = (what: string) =>
            Queue.offer(hangs, what).pipe(Effect.andThen(Effect.never));
          return Storage.of({
            ...real,
            writeReport: () => hang('report.html'),
            writeLedger: (ledger) =>
              ledger.state === 'errored' ? hang('ledger.json') : real.writeLedger(ledger),
          });
        }),
      ).pipe(Layer.provide(storageAt(root)));
      const engine = Engine.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            browserHangingAfterFirstPage(site),
            hangingDisk,
            AccountBookEmpty,
            Layer.succeed(Notifier, {
              notify: (event) => Effect.sync(() => void events.push(event)),
            }),
            ReportRendererHtml,
          ),
        ),
      );
      // Leaving the engine's scope stops the run, as the first Ctrl+C does.
      const stopping = yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        yield* engine
          .status(jobId)
          .pipe(Effect.repeat({ until: (ledger) => ledger.cases[0]?.status === 'passed' }));
      }).pipe(Effect.provide(engine), Effect.forkChild);

      expect(yield* Queue.take(hangs)).toBe('report.html');
      yield* TestClock.adjust(WRITE_TIMEOUT_MS - 1);
      expect(stopping.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      expect(yield* Queue.take(hangs)).toBe('ledger.json');
      yield* TestClock.adjust(WRITE_TIMEOUT_MS);
      yield* Fiber.join(stopping);
      expect(events.map((e) => e.message)).toContainEqual(
        expect.stringContaining(
          `report.html could not be written: Writing report.html took longer than ${WRITE_TIMEOUT_MS / 1000} s`,
        ),
      );
    }),
  );

  it.effect('a report that cannot be written changes nothing about the run', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const events: Array<JobEvent> = [];
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.state).toBe('finished');
        expect(ledger.cases.map((c) => c.status)).toEqual(['passed', 'blocked']);
        expect(yield* exists(ownReport(storage, jobId))).toBe(false);
        expect(events.at(-2)?.message).toContain('report.html could not be written: disk full');
        expect(events.at(-1)?.message).toBe('Run finished.');
      }).pipe(
        Effect.provide(
          Layer.merge(
            engineWith(root, browserWith(site), {
              renderer: Layer.succeed(ReportRenderer, {
                walkthrough: () => '<p>Walkthrough</p>',
                live: () => '<p>Live</p>',
                html: () => {
                  throw new Error('disk full');
                },
              }),
              notifier: Layer.succeed(Notifier, {
                notify: (event) => Effect.sync(() => void events.push(event)),
              }),
            }),
            storageAt(root),
          ),
        ),
      );
    }),
  );

  it.effect('runs every case in one session, in job order, and records it with its timings', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const log: Array<string> = [];
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        // One session: each case starts in it, failed or not, and it closes once at the end.
        expect(log.filter((line) => line === 'begin case')).toHaveLength(2);
        expect(log.filter((line) => line === 'close session')).toHaveLength(1);
        expect(log.at(-1)).toBe('close session');
        expect(ledger.sessions).toEqual([
          expect.objectContaining({
            number: 1,
            durationMs: expect.any(Number),
            videoProblem: 'Fake browsers record no video.',
          }),
        ]);
        for (const entry of ledger.cases) {
          expect(entry.session).toBe(1);
          expect(entry.startMs).toBeTypeOf('number');
          expect(entry.endMs).toBeGreaterThanOrEqual(entry.startMs!);
          expect(entry.steps?.map((s) => s.index)[0]).toBe(0);
        }
        expect(ledger.cases[1]?.startMs).toBeGreaterThanOrEqual(ledger.cases[0]!.endMs!);
        // Screenshots of steps with their element and the page state saved next to them.
        expect(ledger.cases[0]?.shots?.[0]).toMatchObject({
          id: '01-01',
          kind: 'step',
          step: 1,
          target: FAKE_TARGET_BOX,
          page: 'evidence/01/01-step1-fill.json',
        });
        expect(yield* exists(`${storage.runDir(jobId)}/evidence/01/01-step1-fill.json`)).toBe(true);
        // The evidence pack is written with the report.
        const pack = JSON.parse(yield* readText(`${storage.runDir(jobId)}/evidence.json`));
        expect(pack.cases.map((c: { id: string }) => c.id)).toEqual(['login', 'broken']);
        expect(pack.videos).toEqual([{ session: 1, problem: 'Fake browsers record no video.' }]);
        // A video problem is reported, and changes no status.
        expect(ledger.cases.map((c) => c.status)).toEqual(['passed', 'blocked']);
        const report = yield* readText(ownReport(storage, jobId));
        expect(report).toContain('Video missing or incomplete');
      }).pipe(
        Effect.provide(Layer.merge(engineWith(root, browserWith(site, log)), storageAt(root))),
      );
    }),
  );

  it.effect("records where a session's saved video stood still", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const measured: Array<string> = [];
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        expect(measured).toEqual([`${root}/.screw-bugs/runs/${jobId}/video/session-1.webm`]);
        expect(ledger.sessions?.[0]).toMatchObject({
          video: 'video/session-1.webm',
          still: [{ fromMs: 0, toMs: 1_500 }],
        });
      }).pipe(
        Effect.provide(
          engineWith(
            root,
            browserWith(site, [], {
              video: Uint8Array.from([1, 2, 3]),
              stillVideo: (file) =>
                Effect.sync(() => {
                  measured.push(file);
                  return [{ fromMs: 0, toMs: 1_500 }];
                }),
            }),
          ),
        ),
      );
    }),
  );

  it.effect('a run stopped while its video is measured still records the saved video', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const started = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        yield* Deferred.await(started);
        yield* engine.stopRun(jobId);
        const ledger = yield* engine.status(jobId);
        expect(ledger.state).toBe('errored');
        const [session] = ledger.sessions ?? [];
        expect(session).toMatchObject({ number: 1, video: 'video/session-1.webm' });
        expect(session?.endedAt).toBeTypeOf('string');
        expect(session?.still).toBeUndefined();
      }).pipe(
        Effect.provide(
          engineWith(
            root,
            browserWith(site, [], {
              video: Uint8Array.from([1, 2, 3]),
              stillVideo: () =>
                Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
            }),
          ),
        ),
      );
    }),
  );

  it.effect('stops the session when the browser crashes; later cases are not verified', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [
            { id: 'first', title: 'First', steps: [{ action: 'expectText', text: 'Nope' }] },
            { id: 'crash', title: 'Crash', steps: [{ action: 'click', target: { text: 'Boom' } }] },
            ...cases,
          ],
        });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.state).toBe('errored');
        expect(ledger.error).toBe(
          'The browser stopped working during case "crash": the page crashed.',
        );
        expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
          ['first', 'failed'],
          ['crash', 'passed'],
          ['login', 'not_verified'],
          ['broken', 'not_verified'],
        ]);
        expect(ledger.cases[2]?.reason).toBe(
          'The browser stopped working during case "crash", so this case did not run.',
        );
        expect(ledger.sessions?.[0]?.endedAt).toBeTypeOf('string');
      }).pipe(
        Effect.provide(
          engineWith(
            root,
            browserWith({
              ...site,
              elements: [...site.elements!, 'text "Boom"'],
              crashes: ['text "Boom"'],
            }),
          ),
        ),
      );
    }),
  );

  it.effect('lets a case continue on the page the case before it ended on, failed or not', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const log: Array<string> = [];
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [
            {
              id: 'make',
              title: 'Signing in makes the dashboard',
              steps: [
                { action: 'click', target: { role: 'button', name: 'Sign in' } },
                { action: 'expectText', text: 'Nope' },
              ],
            },
            {
              id: 'check',
              title: 'The dashboard it made',
              continue: true,
              steps: [{ action: 'expectUrl', includes: '/dashboard' }],
            },
            {
              id: 'fresh',
              title: 'A fresh start',
              steps: [{ action: 'expectText', text: 'Welcome' }],
            },
          ],
        });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.cases.map((c) => [c.id, c.status, c.continuedFrom])).toEqual([
          ['make', 'failed', undefined],
          ['check', 'passed', 'make'],
          ['fresh', 'passed', undefined],
        ]);
        // No navigation of its own: its steps only, numbered from 1, on the page as it was.
        expect(ledger.cases[1]?.steps?.map((s) => s.index)).toEqual([1]);
        expect(log.filter((line) => line.startsWith('goto') || line.startsWith('begin'))).toEqual([
          'begin case',
          `goto ${jobUrl}`,
          'begin case (continues)',
          'begin case',
          `goto ${jobUrl}`,
        ]);
        const pack = JSON.parse(yield* readText(`${storage.runDir(jobId)}/evidence.json`));
        expect(pack.cases[1].continuedFrom).toBe('make');
        expect(pack.cases[1].steps.map((s: { text: string }) => s.text)).toEqual([
          'expectUrl "/dashboard"',
        ]);
        const report = yield* readText(ownReport(storage, jobId));
        expect(report).toMatch(
          /Continued<\/span> from case\s*<a href="#case-make"><code>make<\/code><\/a\s*>/,
        );
      }).pipe(
        Effect.provide(Layer.merge(engineWith(root, browserWith(site, log)), storageAt(root))),
      );
    }),
  );

  it.effect('keeps a way off the web for a case that continues, and stops at a crash', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const offWeb = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [
            {
              id: 'frame',
              title: 'Frame',
              steps: [{ action: 'click', target: { role: 'button', name: 'Frame' } }],
            },
            {
              id: 'after',
              title: 'After',
              continue: true,
              steps: [{ action: 'expectText', text: 'Welcome' }],
            },
          ],
        });
        const ledger = yield* engine.awaitRun(offWeb);
        expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
          ['frame', 'blocked'],
          ['after', 'blocked'],
        ]);
        expect(ledger.cases[1]?.reason).toBe(
          'Looking for "Welcome": A frame in the page went to a data: URL; only http and https pages are tested, so nothing from it was saved.',
        );
        const crashed = yield* engine.startRun({
          version: 1,
          url: jobUrl,
          cases: [
            { id: 'crash', title: 'Crash', steps: [{ action: 'click', target: { text: 'Boom' } }] },
            {
              id: 'next',
              title: 'Next',
              continue: true,
              steps: [{ action: 'expectText', text: 'Welcome' }],
            },
          ],
        });
        expect((yield* engine.awaitRun(crashed)).cases.map((c) => c.status)).toEqual([
          'passed',
          'not_verified',
        ]);
      }).pipe(
        Effect.provide(
          engineWith(
            root,
            browserWith({
              ...site,
              elements: [...site.elements!, 'text "Boom"'],
              crashes: ['text "Boom"'],
            }),
          ),
        ),
      );
    }),
  );

  it.effect('places highlights on a phone only where it knows the screen showed them', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const sign = {
        tag: 'button',
        role: 'button',
        name: 'Sign in',
        box: { x: 1, y: 2, width: 3, height: 4 },
      };
      /** Findings with one highlight on a run on a phone whose screenshots saved `visual`. */
      const placed = (visual: { scale: number; x: number; y: number } | undefined) =>
        Effect.gen(function* () {
          const log: Array<string> = [];
          return yield* Effect.gen(function* () {
            const engine = yield* Engine;
            const jobId = yield* engine.startRun({
              version: 1,
              url: jobUrl,
              device: 'mobile',
              cases,
            });
            const ledger = yield* engine.awaitRun(jobId);
            const shot = ledger.cases[0]!.shots![1]!;
            const saved = yield* engine.submitFindings(jobId, {
              headline: 'Login works.',
              fixes: [],
              cases: [
                {
                  id: 'login',
                  highlights: [
                    { shot: shot.id, target: { role: 'button', name: 'Sign in' }, mark: 'green' },
                  ],
                },
              ],
            });
            return { shot, mark: saved.marks[shot.id]![0], annotated: saved.annotated, log };
          }).pipe(
            Effect.provide(
              Layer.merge(
                engineWith(
                  root,
                  browserWith({ ...site, candidates: [sign], ...(visual ? { visual } : {}) }, log),
                ),
                storageAt(root),
              ),
            ),
          );
        });
      // Measured where the phone showed it: placed, and drawn onto a copy.
      const known = yield* placed({ scale: 402 / 980, x: 0, y: 0 });
      expect(known.shot.visual).toEqual({ scale: 402 / 980, x: 0, y: 0 });
      expect(known.mark).toMatchObject({ box: sign.box });
      expect(known.annotated).toHaveLength(1);
      // Measured in the page's layout, as older runs were: said in words, and nothing drawn.
      const older = yield* placed(undefined);
      expect(older.shot.visual).toBeUndefined();
      expect(older.mark).toEqual({
        mark: 'green',
        target: 'button "Sign in"',
        problem:
          'the elements of this screenshot were measured in the layout of the page, which the phone may have shown scaled or moved',
      });
      expect(older.annotated).toEqual([]);
    }),
  );

  it.effect('takes findings only for an ended run, and only when they fit it', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const log: Array<string> = [];
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const storage = yield* Storage;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        const shot = ledger.cases[0]!.shots![1]!;
        const findings = {
          headline: 'Login works; the broken link is missing.',
          fixes: [
            {
              title: 'Add the link',
              severity: 'medium' as const,
              caseIds: ['broken'],
              why: 'People need it.',
              notShown: 'Seen in the design, not in this run.',
            },
          ],
          cases: [
            {
              id: 'login',
              highlights: [
                {
                  shot: shot.id,
                  target: { role: 'button', name: 'Sign in' },
                  mark: 'green' as const,
                },
                { shot: shot.id, target: { text: 'Gone' }, mark: 'red' as const },
              ],
              keyMoments: [{ ms: ledger.cases[0]!.startMs!, label: 'Start' }],
            },
          ],
        };

        const rejected = yield* Effect.flip(
          engine.submitFindings(jobId, {
            ...findings,
            fixes: [{ ...findings.fixes[0]!, caseIds: ['nope'] }],
          }),
        );
        expect(rejected).toMatchObject({ _tag: 'FindingsRejected' });
        expect(yield* storage.readFile(jobId, 'findings.json')).toBeUndefined();

        const saved = yield* engine.submitFindings(jobId, findings);
        expect(saved.path).toBe(`${storage.runDir(jobId)}/findings.json`);
        expect(saved.marks[shot.id]).toEqual([
          { mark: 'green', target: 'button "Sign in"', box: { x: 1, y: 2, width: 3, height: 4 } },
          { mark: 'red', target: 'text "Gone"', problem: 'element not found on this screenshot' },
        ]);
        // A copy with the boxes drawn in, for pull requests, named for these findings.
        const copy = `${storage.runDir(jobId)}/${annotatedFile(shot.id, findingsRevision(`${JSON.stringify(findings, null, 2)}\n`))}`;
        expect(copy).toMatch(/\/annotated\/01-02-[0-9a-f]{16}\.png$/);
        expect(saved.annotated).toEqual([copy]);
        expect(log).toContain(`annotate ${copy}`);
        // The report written from now on shows them.
        const { path, bundle } = yield* engine.writeReport(jobId);
        expect(bundle.findings?.headline).toBe(findings.headline);
        expect(yield* readText(path)).toContain('Login works; the broken link is missing.');
        // The page's address when each screenshot was taken, from its saved page state, for the
        // players' URL field.
        expect(bundle.urls?.[shot.id]).toBe(jobUrl);
      }).pipe(
        Effect.provide(
          Layer.merge(
            engineWith(
              root,
              browserWith(
                {
                  ...site,
                  candidates: [
                    {
                      tag: 'button',
                      role: 'button',
                      name: 'Sign in',
                      box: { x: 1, y: 2, width: 3, height: 4 },
                    },
                  ],
                },
                log,
              ),
            ),
            storageAt(root),
          ),
        ),
      );
    }),
  );

  it.effect('names the walkthrough in the bundle a share is made from once the run has one', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        yield* engine.awaitRun(jobId);
        expect((yield* engine.bundle(jobId)).files.walkthrough).toBe('walkthrough.html');
        const runDir = (yield* Storage).runDir(jobId);
        // A walkthrough without the run's own report (the run died between the two) is left out.
        yield* FileSystem.FileSystem.use((fs) => fs.rename(`${runDir}/report.html`, `${runDir}/r`));
        expect((yield* engine.bundle(jobId)).files.walkthrough).toBeUndefined();
        yield* FileSystem.FileSystem.use((fs) => fs.rename(`${runDir}/r`, `${runDir}/report.html`));
        yield* FileSystem.FileSystem.use((fs) => fs.remove(`${runDir}/walkthrough.html`));
        expect((yield* engine.bundle(jobId)).files.walkthrough).toBeUndefined();
      }).pipe(
        Effect.provide(Layer.merge(engineWith(root, browserWith(site, [])), storageAt(root))),
      );
    }),
  );

  it.effect('records the version that built each report bundle, apart from the one that ran', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const storage = storageAt(root);
      const withVersion = (version: string) =>
        Layer.merge(
          engineWith(root, browserWith(site, [])).pipe(
            Layer.provide(Layer.succeed(AppVersion, version)),
          ),
          storage,
        );
      // The run's own report and walkthrough: built by the version that ran it.
      const jobId = yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        const ledger = yield* engine.awaitRun(jobId);
        expect(ledger.version).toBe('0.1.0');
        const runDir = (yield* Storage).runDir(jobId);
        for (const file of ['report.html', 'walkthrough.html'])
          expect(yield* readText(`${runDir}/${file}`)).toContain(
            '<meta name="generator" content="screw-bugs 0.1.0" />',
          );
        expect((yield* engine.bundle(jobId)).generator).toEqual({
          name: 'screw-bugs',
          version: '0.1.0',
        });
        return jobId;
      }).pipe(Effect.provide(withVersion('0.1.0')));
      // Re-rendered later by a newer version (`screw-bugs report`, then findings): the newer
      // version built the bundle, while the ledger keeps the one that ran the job.
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const report = yield* engine.writeReport(jobId);
        expect(report.bundle.generator).toEqual({ name: 'screw-bugs', version: '0.2.0' });
        expect(report.bundle.ledger.version).toBe('0.1.0');
        const html = yield* readText(report.path);
        expect(html).toContain('<meta name="generator" content="screw-bugs 0.2.0" />');
        expect(html).toContain('report built with 0.2.0');
        yield* engine.submitFindings(jobId, { headline: 'Seen.', fixes: [], cases: [] });
        const withFindings = yield* engine.writeReport(jobId);
        expect(withFindings.bundle.findings?.headline).toBe('Seen.');
        expect(withFindings.bundle.generator?.version).toBe('0.2.0');
        expect(withFindings.bundle.ledger.version).toBe('0.1.0');
      }).pipe(Effect.provide(withVersion('0.2.0')));
      // A build that does not know its version leaves `generator` out.
      const unknown = yield* Engine.use((engine) => engine.bundle(jobId)).pipe(
        Effect.provide(Layer.merge(engineWith(root, browserWith(site, [])), storage)),
      );
      expect(unknown.generator).toBeUndefined();
    }),
  );

  it.effect(
    'never shows a copy drawn for older findings, even when drawing the new ones fails',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        let draws = 0;
        // The first time, the copies are drawn; the second time, no browser can be launched.
        const annotate: Browser['Service']['annotate'] = (jobs) =>
          ++draws > 1
            ? Effect.fail(new BrowserNotFound({ tried: ['chrome'] }))
            : Effect.forEach(jobs, (job) =>
                fs
                  .makeDirectory(path.dirname(job.out), { recursive: true })
                  .pipe(Effect.andThen(fs.writeFileString(job.out, 'png')), Effect.as(job.out)),
              ).pipe(Effect.orDie);
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
          const ledger = yield* engine.awaitRun(jobId);
          const shot = ledger.cases[0]!.shots![1]!;
          const writeUp = (headline: string, mark: 'red' | 'green') => ({
            headline,
            fixes: [],
            cases: [
              {
                id: 'login',
                highlights: [{ shot: shot.id, target: { role: 'button', name: 'Sign in' }, mark }],
              },
            ],
          });

          const first = yield* engine.submitFindings(jobId, writeUp('First take.', 'green'));
          expect(first.annotated).toHaveLength(1);
          const drawn = (yield* engine.bundle(jobId)).annotated?.[shot.id];
          expect(drawn).toMatch(/^annotated\/01-02-[0-9a-f]{16}\.png$/);

          const second = yield* engine.submitFindings(jobId, writeUp('Second take.', 'red'));
          expect(second.annotated).toEqual([]);
          const bundle = yield* engine.bundle(jobId);
          expect(bundle.findings?.headline).toBe('Second take.');
          expect(bundle.marks?.[shot.id]?.[0]?.mark).toBe('red');
          // The first take's copy is still on disk, with its green box; nothing shows it.
          expect(yield* exists(path.join(root, '.screw-bugs', 'runs', jobId, drawn!))).toBe(true);
          expect(bundle.annotated?.[shot.id]).toBeUndefined();
          const report = yield* readText((yield* engine.writeReport(jobId)).path);
          expect(report).toContain('Second take.');
          expect(report).not.toContain(drawn!);
        }).pipe(
          Effect.provide(
            engineWith(
              root,
              browserWith(
                {
                  ...site,
                  candidates: [
                    {
                      tag: 'button',
                      role: 'button',
                      name: 'Sign in',
                      box: { x: 1, y: 2, width: 3, height: 4 },
                    },
                  ],
                },
                [],
                { annotate },
              ),
            ),
          ),
        );
      }),
  );

  it.effect('leaves the report of the newest findings when an older one lands last', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const paused = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let hold = false;
      // Once armed, the next report write waits until it is let go: as a slow process would.
      const storage = Layer.effect(
        Storage,
        Effect.gen(function* () {
          const local = yield* Storage;
          return Storage.of({
            ...local,
            writeReport: (jobId, html) => {
              if (!hold) return local.writeReport(jobId, html);
              hold = false;
              return Deferred.succeed(paused, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(local.writeReport(jobId, html)),
              );
            },
          });
        }),
      ).pipe(Layer.provide(storageAt(root)));
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        yield* engine.awaitRun(jobId);
        const writeUp = (headline: string) => ({ headline, fixes: [], cases: [] });

        yield* engine.submitFindings(jobId, writeUp('The older findings.'));
        hold = true;
        // `screw-bugs report`: renders the older findings, then is slow to write them.
        const slow = yield* engine.writeReport(jobId).pipe(Effect.forkChild);
        yield* Deferred.await(paused);
        // Meanwhile, `submit_findings` saves newer findings and writes their report.
        yield* engine.submitFindings(jobId, writeUp('The newer findings.'));
        const newer = yield* engine.writeReport(jobId);
        expect(yield* readText(newer.path)).toContain('The newer findings.');
        // The slow write lands last; it does not stay.
        yield* Deferred.succeed(resume, undefined);
        const { path, bundle } = yield* Fiber.join(slow);
        expect(bundle.findings?.headline).toBe('The newer findings.');
        const report = yield* readText(path);
        expect(report).toContain('The newer findings.');
        expect(report).not.toContain('The older findings.');
      }).pipe(Effect.provide(engineWith(root, browserWith(site), { storage })));
    }),
  );

  it.effect('does not take findings for a run that is still going', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const engine = yield* Engine;
        const jobId = yield* engine.startRun({ version: 1, url: jobUrl, cases });
        // The first case ends; the second never starts.
        yield* engine
          .status(jobId)
          .pipe(Effect.repeat({ until: (ledger) => ledger.cases[0]?.status === 'passed' }));
        const error = yield* Effect.flip(
          engine.submitFindings(jobId, { headline: 'Too early.', fixes: [], cases: [] }),
        );
        expect(error._tag).toBe('RunNotEnded');
        yield* engine.stopRun(jobId);
      }).pipe(Effect.provide(engineWith(root, browserHangingAfterFirstPage(site))));
    }),
  );
});

describe('images and links', () => {
  const mediaSite: FakeSite = {
    ...site,
    elements: [
      ...(site.elements ?? []),
      'link "LinkedIn"',
      'link "Twitter"',
      'alt "Acme logo"',
      'css ".tagline"',
      'link "Profile" in iframe css "iframe.preview"',
    ],
    links: {
      ...site.links,
      'link "LinkedIn"': 'https://www.linkedin.com/in/ada',
      'link "Twitter"': 'https://twitter.com/ada',
      'alt "Acme logo"': 'https://acme.example/',
      'link "Profile" in iframe css "iframe.preview"': 'https://a.dev/about',
    },
  };
  const run = (steps: ReadonlyArray<Step>, log: Array<string> = []) =>
    runCase(fakePage(mediaSite, log), { id: 'c', title: 'C', steps }, caseOptions());

  it('describes alt targets and expectLink steps in plain words', () => {
    expect(describeStep({ action: 'click', target: { alt: 'Acme logo' } })).toBe(
      'click alt "Acme logo"',
    );
    expect(
      describeStep({
        action: 'expectLink',
        target: { role: 'link', name: 'LinkedIn' },
        href: 'linkedin.com/in/',
      }),
    ).toBe('expectLink link "LinkedIn" contains "linkedin.com/in/"');
    expect(
      describeStep({
        action: 'expectLink',
        target: { frame: { css: 'iframe.preview' }, role: 'link', name: 'Profile' },
        href: '/about',
        match: 'exact',
      }),
    ).toBe('expectLink link "Profile" in iframe css "iframe.preview" is "/about"');
  });

  it('matches a link address by part, or exactly with paths resolved against the page', () => {
    const page = 'https://a.dev/start';
    expect(
      linkMatches('https://www.linkedin.com/in/ada', 'linkedin.com/in/', 'contains', page),
    ).toBe(true);
    expect(linkMatches('https://twitter.com/ada', 'linkedin.com/in/', 'contains', page)).toBe(
      false,
    );
    expect(linkMatches('https://a.dev/about', '/about', 'exact', page)).toBe(true);
    expect(linkMatches('https://a.dev/about', 'https://a.dev/about', 'exact', page)).toBe(true);
    expect(linkMatches('https://a.dev/about/team', '/about', 'exact', page)).toBe(false);
  });

  it.effect('passes a link that goes where it should, with a screenshot of it', () =>
    Effect.gen(function* () {
      const entry = yield* run([
        {
          action: 'expectLink',
          target: { role: 'link', name: 'LinkedIn' },
          href: 'linkedin.com/in/',
        },
        { action: 'expectLink', target: { alt: 'Acme logo' }, href: 'acme.example' },
        {
          action: 'expectLink',
          target: { frame: { css: 'iframe.preview' }, role: 'link', name: 'Profile' },
          href: '/about',
          match: 'exact',
        },
      ]);
      expect(entry.status).toBe('passed');
      expect(entry.shots?.map((shot) => [shot.name, shot.target !== undefined])).toEqual([
        ['step1-expectLink', true],
        ['step2-expectLink', true],
        ['step3-expectLink', true],
      ]);
    }),
  );

  it.effect('fails a link that goes elsewhere, an element that is not a link, or none', () =>
    Effect.gen(function* () {
      const reasons: Array<string | undefined> = [];
      for (const step of [
        {
          action: 'expectLink',
          target: { role: 'link', name: 'Twitter' },
          href: 'linkedin.com/in/',
        },
        {
          action: 'expectLink',
          target: { role: 'link', name: 'LinkedIn' },
          href: 'https://linkedin.com/in/ada',
          match: 'exact',
        },
        { action: 'expectLink', target: { css: '.tagline' }, href: 'linkedin.com' },
        { action: 'expectLink', target: { role: 'link', name: 'GitHub' }, href: 'github.com' },
      ] satisfies ReadonlyArray<Step>) {
        const entry = yield* run([step]);
        expect(entry.status).toBe('failed');
        reasons.push(entry.reason);
      }
      expect(reasons).toEqual([
        'Checking that the "Twitter" link links to "linkedin.com/in/": The link goes to https://twitter.com/ada, which does not contain "linkedin.com/in/".',
        'Checking that the "LinkedIn" link links exactly to "https://linkedin.com/in/ada": The link goes to https://www.linkedin.com/in/ada, not https://linkedin.com/in/ada.',
        'Checking that the element .tagline links to "linkedin.com": The element matching css ".tagline" is not a link: neither it nor an element around it has an address.',
        'Checking that the "GitHub" link links to "github.com" after opening https://a.dev/: No visible element matched link "GitHub".',
      ]);
    }),
  );
});

describe('expectNoText', () => {
  const absenceSite: FakeSite = {
    ...site,
    elements: [...(site.elements ?? []), 'css ".clients"'],
    texts: ['Welcome', 'Lorem'],
    seen: {
      Acme: { as: 'alt', value: 'Acme logo', near: '.clients', frames: [] },
      Globex: {
        as: 'label',
        value: 'Globex Corporation',
        frames: [{ css: 'iframe.preview' }],
      },
    },
  };
  const run = (steps: ReadonlyArray<Step>, log: Array<string> = [], more: FakeSite = {}) =>
    runCase(
      fakePage({ ...absenceSite, ...more }, log),
      { id: 'c', title: 'C', steps },
      caseOptions(),
    );

  it('describes where it looks in plain words', () => {
    expect(describeStep({ action: 'expectNoText', text: 'Acme' })).toBe('expectNoText "Acme"');
    expect(
      describeStep({ action: 'expectNoText', text: 'Acme', frame: { css: 'iframe.preview' } }),
    ).toBe('expectNoText "Acme" in iframe css "iframe.preview"');
    expect(
      describeStep({ action: 'expectNoText', text: 'Acme', target: { css: '.clients' } }),
    ).toBe('expectNoText "Acme" in css ".clients"');
  });

  it.effect('passes when the text does not show, after watching, with a screenshot', () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const entry = yield* run([{ action: 'expectNoText', text: 'Initech' }], log);
      expect(entry.status).toBe('passed');
      expect(log).toContain('watchText Initech for 1000');
      expect(entry.shots?.map((shot) => shot.name)).toEqual(['step1-expectNoText']);
    }),
  );

  it.effect('fails when it shows, as text, alt text or a label, saying where', () =>
    Effect.gen(function* () {
      const reasons: Array<string | undefined> = [];
      for (const step of [
        { action: 'expectNoText', text: 'Lorem' },
        { action: 'expectNoText', text: 'Acme' },
        { action: 'expectNoText', text: 'Globex' },
        { action: 'expectNoText', text: 'Acme', target: { css: '.clients' } },
      ] satisfies ReadonlyArray<Step>) {
        const entry = yield* run([step]);
        expect(entry.status).toBe('failed');
        reasons.push(entry.reason);
      }
      expect(reasons).toEqual([
        'Checking that "Lorem" is not shown after opening https://a.dev/: "Lorem" is on the page (text "Lorem").',
        'Checking that "Acme" is not shown after opening https://a.dev/: "Acme" is on the page (image alt "Acme logo" in .clients).',
        'Checking that "Globex" is not shown: "Globex" is on the page, in iframe css "iframe.preview" (ARIA label "Globex Corporation").',
        'Checking that "Acme" is not shown in the element .clients after opening https://a.dev/: "Acme" is in that element (image alt "Acme logo" in .clients).',
      ]);
    }),
  );

  it.effect('is blocked when nothing shows, its target is not there, or not all was seen', () =>
    Effect.gen(function* () {
      const blank = yield* run([{ action: 'expectNoText', text: 'Acme' }], [], { blank: true });
      expect([blank.status, blank.reason]).toEqual([
        'blocked',
        'Checking that "Acme" is not shown after opening https://a.dev/: Nothing showed on the page within 5 s, so there was nothing to look for "Acme" in.',
      ]);
      const missing = yield* run([
        { action: 'expectNoText', text: 'Acme', target: { css: '.partners' } },
      ]);
      expect([missing.status, missing.reason]).toEqual([
        'blocked',
        'Checking that "Acme" is not shown in the element .partners after opening https://a.dev/: No visible element matched css ".partners".',
      ]);
      // An absence is never told from a look that could not see everything.
      const partial = yield* run([{ action: 'expectNoText', text: 'Acme' }], [], {
        unreadable: '1 frame in the page could not be read',
      });
      expect([partial.status, partial.reason]).toEqual([
        'blocked',
        'Checking that "Acme" is not shown: Not everything could be looked at (1 frame in the page could not be read), so it cannot be told that "Acme" is not there.',
      ]);
    }),
  );
});
