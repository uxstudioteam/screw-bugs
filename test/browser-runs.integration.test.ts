import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path, Schema } from 'effect';
import { devices } from 'playwright-core';
import { BrowserPlaywright, MOBILE_DEVICE } from '../src/browser-playwright/index.js';
import { Engine, STILL_MIN_MS, webmDurationMs } from '../src/core/index.js';
import { annotatedFile, findingsRevision, ShotPage } from '../src/schema/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, useFixtureSite } from './browser-fixture.js';

describe.skipIf(!found)('a real run in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'never opens or captures a page that is not http or https',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const hostname = (yield* fs
          .readFileString('/etc/hostname')
          .pipe(Effect.orElseSucceed(() => ''))).trim();
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const click = (id: string, name: string) => ({
            id,
            title: id,
            steps: [
              { action: 'goto', url: '/local' },
              { action: 'click', target: { role: 'link', name } },
              { action: 'screenshot', name: 'after' },
            ] as const,
          });
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'goto-file',
                title: 'goto a file',
                steps: [
                  { action: 'goto', url: 'file:///etc/hostname' },
                  { action: 'screenshot', name: 'after' },
                ],
              },
              {
                id: 'goto-data',
                title: 'goto data',
                steps: [{ action: 'goto', url: 'data:text/html,<p>from data</p>' }],
              },
              click('link-file', 'Hostname'),
              click('link-data', 'Data'),
              click('link-script', 'Script'),
              {
                id: 'redirect-file',
                title: 'A redirect to a file',
                steps: [{ action: 'goto', url: '/to-file' }],
              },
              {
                // Chromium itself refuses a page's own navigation to a file: nothing happens.
                id: 'script-file',
                title: 'A script that opens a file',
                steps: [
                  { action: 'goto', url: '/local' },
                  { action: 'click', target: { role: 'button', name: 'Open file' } },
                  { action: 'expectUrl', includes: '/local' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['goto-file', 'blocked'],
            ['goto-data', 'blocked'],
            ['link-file', 'blocked'],
            ['link-data', 'blocked'],
            ['link-script', 'blocked'],
            ['redirect-file', 'blocked'],
            ['script-file', 'passed'],
          ]);
          expect(byId['goto-file']?.reason).toBe(
            'Opening file:///etc/hostname: Refused to open a file: URL; only http and https pages are tested.',
          );
          expect(byId['goto-data']?.reason).toContain('Refused to open a data: URL');
          expect(byId['link-file']?.reason).toBe(
            'Clicking the "Hostname" link: It links to a file: URL, so it was not clicked; only http and https pages are tested.',
          );
          expect(byId['link-data']?.reason).toContain('It links to a data: URL');
          expect(byId['link-script']?.reason).toContain('It links to a javascript: URL');
          // No "after" screenshot anywhere: every refused case stopped before it.
          for (const id of ['goto-file', 'goto-data', 'link-file', 'link-data', 'link-script'])
            expect(byId[id]?.evidence.some((file) => file.includes('after'))).toBe(false);

          // Nothing in the run folder holds the file's contents.
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          if (hostname !== '') {
            for (const file of ['job.json', 'ledger.json', 'report.html']) {
              const text = (yield* fs.readFileString(path.join(dir, file))).replaceAll(
                'file:///etc/hostname',
                '',
              );
              expect(text).not.toContain(hostname);
            }
          }
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'uploads through hidden inputs and file choosers, waits long, and reloads',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        yield* fs.makeDirectory(path.join(root, 'fixtures'));
        const resume = path.join(root, 'fixtures', 'resume.pdf');
        const photo = path.join(root, 'fixtures', 'photo.png');
        yield* fs.writeFileString(resume, '%PDF-1.4\n%%EOF\n');
        yield* fs.writeFile(photo, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        const uploads = [
          { path: 'fixtures/resume.pdf', absolute: resume, size: 15 },
          { path: 'fixtures/photo.png', absolute: photo, size: 7 },
        ];
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const both = ['fixtures/resume.pdf', 'fixtures/photo.png'];
          const jobId = yield* engine.startRun(
            {
              version: 1,
              url,
              cases: [
                {
                  id: 'hidden-input',
                  title: 'A hidden input behind a label',
                  steps: [
                    { action: 'goto', url: '/upload-label' },
                    { action: 'upload', target: { label: 'Upload résumé' }, files: both },
                    {
                      action: 'expectText',
                      text: 'Got resume.pdf (15 bytes), photo.png (7 bytes)',
                    },
                  ],
                },
                {
                  id: 'chooser',
                  title: 'A button that opens the file chooser',
                  steps: [
                    { action: 'goto', url: '/upload-button' },
                    {
                      action: 'upload',
                      target: { role: 'button', name: 'Choose file' },
                      files: ['fixtures/resume.pdf'],
                    },
                    { action: 'expectText', text: 'Chose resume.pdf' },
                  ],
                },
                {
                  id: 'chooser-too-many',
                  title: 'Two files for a single-file chooser',
                  steps: [
                    { action: 'goto', url: '/upload-button' },
                    {
                      action: 'upload',
                      target: { role: 'button', name: 'Choose file' },
                      files: both,
                    },
                  ],
                },
                {
                  id: 'input-too-many',
                  title: 'Two files for a single-file input',
                  steps: [
                    { action: 'goto', url: '/upload-single' },
                    { action: 'upload', target: { label: 'Photo' }, files: both },
                  ],
                },
                {
                  id: 'no-input',
                  title: 'A button that opens nothing',
                  steps: [
                    { action: 'goto', url: '/upload-button' },
                    {
                      action: 'upload',
                      target: { role: 'button', name: 'Nothing' },
                      files: ['fixtures/resume.pdf'],
                      timeoutMs: 1_000,
                    },
                  ],
                },
                {
                  id: 'slow-default',
                  title: 'Slow work with the default wait',
                  steps: [
                    { action: 'goto', url: '/slow-ready' },
                    { action: 'expectText', text: 'Ready' },
                  ],
                },
                {
                  id: 'slow-long',
                  title: 'Slow work with a longer wait',
                  steps: [
                    { action: 'goto', url: '/slow-ready' },
                    { action: 'expectText', text: 'Ready', timeoutMs: 10_000 },
                  ],
                },
                {
                  id: 'reload',
                  title: 'A reload loads the page again',
                  steps: [
                    { action: 'goto', url: '/count' },
                    { action: 'expectText', text: 'Loads: 1' },
                    { action: 'reload' },
                    { action: 'expectText', text: 'Loads: 2' },
                  ],
                },
                {
                  id: 'reload-error',
                  title: 'A reload that gets an HTTP error',
                  steps: [{ action: 'goto', url: '/flaky' }, { action: 'reload' }],
                },
              ],
            },
            { uploads },
          );
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['hidden-input', 'passed'],
            ['chooser', 'passed'],
            ['chooser-too-many', 'blocked'],
            ['input-too-many', 'blocked'],
            ['no-input', 'blocked'],
            ['slow-default', 'failed'],
            ['slow-long', 'passed'],
            ['reload', 'passed'],
            ['reload-error', 'failed'],
          ]);
          expect(byId['chooser-too-many']?.reason).toBe(
            'Uploading resume.pdf, photo.png to the "Choose file" button: The file chooser that button "Choose file" opens takes one file, but 2 were given.',
          );
          expect(byId['input-too-many']?.reason).toBe(
            'Uploading resume.pdf, photo.png to the "Photo" field: The file input for label "Photo" takes one file, but 2 were given.',
          );
          expect(byId['no-input']?.reason).toBe(
            'Uploading resume.pdf to the "Nothing" button: No file input or file chooser for button "Nothing" within 1 s.',
          );
          expect(byId['slow-default']?.reason).toBe(
            'Looking for "Ready" after opening /slow-ready: The text did not appear within 5 s.',
          );
          expect(byId['reload-error']?.reason).toBe(
            'Reloading the page: The page returned HTTP 500.',
          );
          // Names and sizes, never contents; and a screenshot after the upload.
          expect(byId['hidden-input']?.steps?.find((s) => s.index === 2)?.files).toEqual([
            { name: 'resume.pdf', size: 15 },
            { name: 'photo.png', size: 7 },
          ]);
          expect(byId['chooser']?.shots).toEqual([
            expect.objectContaining({ name: 'step2-upload', kind: 'step', step: 2 }),
            expect.objectContaining({ name: 'step3-expectText', kind: 'step', step: 3 }),
          ]);
          // The button the chooser came from has its box on the screenshot.
          expect(byId['chooser']?.shots?.[0]?.target).toBeDefined();
          // The files are never copied into the run folder.
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const all = yield* fs.readDirectory(dir, { recursive: true });
          expect(all.some((file) => /resume|photo/.test(file))).toBe(false);
          const report = yield* fs.readFileString(path.join(dir, 'report.html'));
          expect(report).toContain('Reload the page');
          expect(report).toContain('(waited up to 10 s)');
          expect(report).toContain('<code>resume.pdf</code>');
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );

  it.live(
    'maps outcomes to statuses and saves the ledger and screenshots on disk',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'login',
                title: 'Signing in reaches the dashboard',
                steps: [
                  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
                  { action: 'click', target: { role: 'button', name: 'Sign in' } },
                  { action: 'expectUrl', includes: '/dashboard' },
                  { action: 'expectText', text: 'Signed in' },
                  { action: 'screenshot', name: 'dashboard' },
                ],
              },
              {
                id: 'missing',
                title: 'A missing page',
                steps: [{ action: 'goto', url: '/missing' }],
              },
              {
                id: 'broken-link',
                title: 'A link to a missing page',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'Broken' } },
                ],
              },
              {
                id: 'redirect',
                title: 'A link that redirects to a missing page',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'Moved' } },
                ],
              },
              {
                id: 'slow',
                title: 'A link to a missing page that is slow to answer',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'Slow' } },
                ],
              },
              {
                id: 'enter',
                title: 'A form that Enter submits to a missing page',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'fill', target: { label: 'Search' }, value: 'x' },
                  { action: 'press', key: 'Enter' },
                ],
              },
              {
                id: 'fine-links',
                title: 'A hash link, a missing image and a failing fetch do not fail a case',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'More' } },
                  { action: 'expectUrl', includes: '#more' },
                  { action: 'click', target: { role: 'link', name: 'Dashboard' } },
                  { action: 'expectText', text: 'Signed in' },
                ],
              },
              {
                id: 'no-button',
                title: 'A button that does not exist',
                steps: [{ action: 'click', target: { text: 'Delete everything' } }],
              },
              {
                id: 'expected-404',
                title: 'A missing page answers 404, also when reloaded and after a redirect',
                steps: [
                  { action: 'goto', url: '/missing', status: 404 },
                  { action: 'expectText', text: 'Not found' },
                  { action: 'reload', status: 404 },
                  { action: 'goto', url: '/moved', status: 404 },
                  { action: 'expectText', text: 'Not found' },
                ],
              },
              {
                id: 'soft-404',
                title: 'A page that answers 200 where a 404 is expected',
                steps: [
                  { action: 'goto', url: '/links', status: 404 },
                  { action: 'expectText', text: 'Broken' },
                ],
              },
              {
                id: 'expected-302',
                title: 'A 302 with nowhere to go is the page, and judged by its status',
                steps: [
                  { action: 'goto', url: '/stuck-redirect', status: 302 },
                  { action: 'expectText', text: 'Nowhere to go' },
                ],
              },
              {
                id: 'unexpected-302',
                title: 'A 302 with nowhere to go where a 404 is expected',
                steps: [{ action: 'goto', url: '/stuck-redirect', status: 404 }],
              },
              {
                id: 'hash-only',
                title: 'A goto that only changes the hash has no status to check',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'goto', url: '/links#more', status: 200 },
                ],
              },
              {
                id: 'later-load',
                title: 'A later page load is judged as usual, whatever the goto expected',
                steps: [{ action: 'goto', url: '/goes-missing', status: 200 }],
              },
              {
                id: 'later-tab',
                title: 'A page opened in a new tab is judged as usual',
                steps: [
                  { action: 'goto', url: '/missing', status: 404 },
                  { action: 'goto', url: '/tabs', status: 200 },
                  { action: 'click', target: { role: 'link', name: 'Broken tab' } },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.state).toBe('finished');
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['login', 'passed'],
            ['missing', 'failed'],
            ['broken-link', 'failed'],
            ['redirect', 'failed'],
            ['slow', 'failed'],
            ['enter', 'failed'],
            ['fine-links', 'passed'],
            ['no-button', 'blocked'],
            ['expected-404', 'passed'],
            ['soft-404', 'failed'],
            ['expected-302', 'passed'],
            ['unexpected-302', 'failed'],
            ['hash-only', 'blocked'],
            ['later-load', 'failed'],
            ['later-tab', 'failed'],
          ]);
          const reason = (id: string) => ledger.cases.find((c) => c.id === id)?.reason;
          expect(reason('hash-only')).toBe(
            'Opening /links#more: No new page loaded, so its HTTP status could not be checked.',
          );
          expect(reason('later-load')).toBe('Opening /goes-missing: The page returned HTTP 404.');
          expect(reason('later-tab')).toBe(
            'Clicking the "Broken tab" link: The page it opened in a new tab or window returned HTTP 404.',
          );
          expect(reason('unexpected-302')).toBe(
            'Opening /stuck-redirect: The page returned HTTP 302, not the expected 404.',
          );
          expect(reason('soft-404')).toBe(
            'Opening /links: The page returned HTTP 200, not the expected 404.',
          );
          expect(reason('missing')).toContain('HTTP 404');
          expect(reason('broken-link')).toBe(
            'Clicking the "Broken" link: The page it opened returned HTTP 404.',
          );
          for (const id of ['redirect', 'slow'])
            expect(reason(id)).toMatch(/^Clicking the "(Moved|Slow)" link: .*HTTP 404\.$/);
          expect(reason('enter')).toBe('Pressing Enter: The page it opened returned HTTP 404.');
          expect(reason('no-button')).toContain('No visible element matched text');

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          expect(yield* engine.status(jobId)).toEqual(ledger);
          for (const file of [
            'job.json',
            'ledger.json',
            ...ledger.cases.flatMap((c) => c.evidence),
          ])
            yield* fs.access(path.join(dir, file));
          // A screenshot at each step that acts on an element, and the named one.
          expect(ledger.cases[0]?.evidence).toEqual([
            'evidence/01/01-step1-fill.png',
            'evidence/01/02-step2-click.png',
            'evidence/01/03-step4-expecttext.png',
            'evidence/01/04-dashboard.png',
          ]);

          const loads = yield* engine.awaitRun(yield* engine.startRun({ version: 1, url }));
          expect(loads.cases.map((c) => c.status)).toEqual(['passed']);

          // Chromium with the iPhone's user agent, touch and viewport.
          const { width } = devices[MOBILE_DEVICE]!.viewport;
          const mobile = yield* engine.awaitRun(
            yield* engine.startRun({
              version: 1,
              url,
              device: 'mobile',
              cases: [
                {
                  id: 'iphone',
                  title: 'Looks like an iPhone',
                  steps: [
                    { action: 'goto', url: '/agent' },
                    { action: 'expectText', text: 'iPhone' },
                    { action: 'expectText', text: 'has-touch' },
                    { action: 'expectText', text: `width-${width}` },
                  ],
                },
              ],
            }),
          );
          expect(mobile.cases.map((c) => [c.status, c.reason])).toEqual([['passed', undefined]]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records one video of the session, with boxes, page state and shared cookies',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'login',
                title: 'Signing in',
                steps: [
                  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
                  { action: 'click', target: { role: 'button', name: 'Sign in' } },
                  { action: 'expectText', text: 'Signed in' },
                ],
              },
              {
                id: 'missing',
                title: 'A missing page',
                steps: [{ action: 'goto', url: '/missing' }],
              },
              {
                id: 'remember',
                title: 'Remember me',
                steps: [{ action: 'goto', url: '/remember' }],
              },
              // The cookie of the last case is still there: one session, shared storage.
              {
                id: 'who',
                title: 'Remembered',
                steps: [
                  { action: 'goto', url: '/who' },
                  { action: 'expectText', text: 'Hello Ada' },
                ],
              },
              {
                id: 'nav',
                title: 'Text kept apart',
                steps: [
                  { action: 'goto', url: '/nav' },
                  { action: 'screenshot', name: 'nav' },
                  { action: 'expectText', text: 'Not on the page' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          // A failed case does not stop the session.
          expect(ledger.cases.map((c) => c.status)).toEqual([
            'passed',
            'failed',
            'passed',
            'passed',
            'failed',
          ]);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);

          // One video for the whole session, whole and as long as the session.
          const [session] = ledger.sessions ?? [];
          expect(ledger.sessions).toHaveLength(1);
          expect(session).toMatchObject({ number: 1, video: 'video/session-1.webm' });
          expect(session?.videoProblem).toBeUndefined();
          const video = yield* fs.readFile(path.join(dir, 'video', 'session-1.webm'));
          expect(video.length).toBeGreaterThan(1000);
          const length = webmDurationMs(video)!;
          expect(length).toBe(session?.videoDurationMs);
          expect(length).toBeGreaterThan(session!.durationMs! - 2000);
          // Where the video stood still was measured, in time order and within the video.
          const still = session?.still ?? [];
          expect(session?.still).toBeDefined();
          for (const [i, s] of still.entries()) {
            expect(s.toMs - s.fromMs).toBeGreaterThanOrEqual(STILL_MIN_MS);
            expect(s.fromMs).toBeGreaterThanOrEqual(i === 0 ? 0 : still[i - 1]!.toMs);
            expect(s.toMs).toBeLessThanOrEqual(length + 1000);
          }
          // Only the session's own video: none of other tabs or raw recorder files.
          expect(yield* fs.readDirectory(path.join(dir, 'video'))).toEqual(['session-1.webm']);

          // Cases follow each other in the video.
          const [login, missing] = ledger.cases;
          expect(missing!.startMs!).toBeGreaterThanOrEqual(login!.endMs!);
          expect(login!.steps!.map((s) => s.index)).toEqual([0, 1, 2, 3]);

          // The click's screenshot, taken before the click, has the button's box.
          const click = login!.shots!.find((shot) => shot.name === 'step2-click')!;
          expect(click).toMatchObject({
            kind: 'step',
            step: 2,
            fullPage: false,
            width: 1280,
            height: 800,
          });
          expect(click.target!.width).toBeGreaterThan(10);
          expect(click.target!.height).toBeGreaterThan(5);
          // And the page state saved with it names that button at that place.
          const page = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))(
            yield* fs.readFileString(path.join(dir, click.page!)),
          );
          const button = page.candidates.find((c) => c.role === 'button' && c.name === 'Sign in');
          expect(button?.box).toEqual(click.target);
          expect(
            page.candidates.some(
              (c) => c.role === 'heading' && c.text === 'Welcome to the fixture',
            ),
          ).toBe(true);

          // Page facts for the failed case: where it was and the HTTP error, no DOM.
          expect(missing!.facts).toMatchObject({
            url: `${url}missing`,
            httpErrors: [{ url: `${url}missing`, status: 404 }],
            text: 'Not found',
          });

          // Text in separate boxes is kept apart, in page facts and in saved page state alike;
          // text that runs on inline stays whole, and hidden text is left out.
          const nav = ledger.cases.find((c) => c.id === 'nav')!;
          expect(nav.facts?.text).toBe('Home Pricing Blog New Sign up Hello there again');
          const navShot = nav.shots!.find((shot) => shot.name === 'nav')!;
          const navPage = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))(
            yield* fs.readFileString(path.join(dir, navShot.page!)),
          );
          const textOf = (role: string) => navPage.candidates.find((c) => c.role === role)?.text;
          expect(textOf('navigation')).toBe('Home Pricing Blog');
          expect(textOf('paragraph')).toBe('Hello there again');
          expect(
            navPage.candidates.find((c) => c.role === 'link' && c.name === 'Blog'),
          ).toBeDefined();

          // Highlights are placed from the saved page state and drawn onto a copy.
          const saved = yield* engine.submitFindings(jobId, {
            headline: 'Sign-in works.',
            fixes: [],
            cases: [
              {
                id: 'login',
                highlights: [
                  { shot: click.id, target: { role: 'button', name: 'Sign in' }, mark: 'green' },
                  { shot: click.id, target: { text: 'Welcome' }, mark: 'red' },
                  { shot: click.id, target: { text: 'Not on the page' }, mark: 'red' },
                ],
              },
            ],
          });
          expect(saved.marks[click.id]?.map((m) => m.box !== undefined)).toEqual([
            true,
            true,
            false,
          ]);
          const findingsText = yield* fs.readFileString(path.join(dir, 'findings.json'));
          expect(saved.annotated).toEqual([
            path.join(dir, annotatedFile(click.id, findingsRevision(findingsText))),
          ]);
          const copy = yield* fs.readFile(saved.annotated[0]!);
          // A PNG as large as the screenshot.
          const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
          expect([view.getUint32(16), view.getUint32(20)]).toEqual([1280, 800]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
});
