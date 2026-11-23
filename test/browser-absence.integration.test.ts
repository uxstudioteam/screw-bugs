import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path, Schema } from 'effect';
import { chromium } from 'playwright-core';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { captureState, findText, hasContent } from '../src/browser-playwright/capture.js';
import { annotateAll } from '../src/browser-playwright/annotate.js';
import {
  CdpCalled,
  CdpDocument,
  ContentBox,
  FrameInfo,
  NearText,
  newSession,
} from '../src/browser-playwright/page.js';
import { Engine, resolveHighlight, resolveTarget } from '../src/core/index.js';
import { ShotPage } from '../src/schema/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, useFixtureSite } from './browser-fixture.js';

describe.skipIf(!found)('absence checks in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'checks that text does not show, in text, alt text and labels, once the page shows something',
    () =>
      Effect.gen(function* () {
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
        const preview = { css: 'iframe.preview' };
        const absent = (id: string, step: Record<string, unknown>, goto?: string) => ({
          id,
          title: id,
          ...(goto === undefined ? { continue: true } : {}),
          steps: [
            ...(goto !== undefined ? [{ action: 'goto', url: goto }] : []),
            { action: 'expectNoText', ...step },
          ],
        });
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              absent('logo', { text: 'Acme' }, '/absence'),
              absent('svg', { text: 'globex' }),
              absent('tagline', { text: 'Initech' }),
              absent('in-frame', { text: 'Hooli' }),
              absent('frame', { text: 'Hooli', frame: preview }),
              absent('scoped', { text: 'Acme', target: { css: 'h1' } }),
              absent('nowhere', { text: 'Wayne Enterprises' }),
              absent('late', { text: 'Late sample' }, '/late-text'),
              absent('slow', { text: 'Acme' }, '/slow-render'),
              absent('blank', { text: 'Acme', timeoutMs: 500 }, '/blank'),
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            [
              'logo',
              'failed',
              'Checking that "Acme" is not shown after opening /absence: "Acme" is on the page (image alt "Acme logo" in .clients).',
            ],
            [
              'svg',
              'failed',
              'Checking that "globex" is not shown: "globex" is on the page (image alt "Globex" in .clients).',
            ],
            [
              'tagline',
              'failed',
              'Checking that "Initech" is not shown: "Initech" is on the page (text "Trusted by Initech" in .tagline).',
            ],
            [
              'in-frame',
              'failed',
              'Checking that "Hooli" is not shown: "Hooli" is on the page, in iframe css "iframe.preview" (image alt "Hooli").',
            ],
            [
              'frame',
              'failed',
              'Checking that "Hooli" is not shown in iframe css "iframe.preview": "Hooli" is in that frame (image alt "Hooli").',
            ],
            ['scoped', 'passed', undefined],
            ['nowhere', 'passed', undefined],
            [
              'late',
              'failed',
              'Checking that "Late sample" is not shown after opening /late-text: "Late sample" is on the page (text "Ready Late sample").',
            ],
            [
              'slow',
              'failed',
              'Checking that "Acme" is not shown after opening /slow-render: "Acme" is on the page (image alt "Acme logo").',
            ],
            [
              'blank',
              'blocked',
              'Checking that "Acme" is not shown after opening /blank: Nothing showed on the page within 0.5 s, so there was nothing to look for "Acme" in.',
            ],
          ]);
          // A pass watches for a second, and no longer.
          const nowhere = ledger.cases.find((c) => c.id === 'nowhere')!.steps![0]!;
          expect(nowhere.endMs - nowhere.startMs).toBeGreaterThanOrEqual(1_000);
          expect(nowhere.endMs - nowhere.startMs).toBeLessThan(6_000);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
  it.live(
    'never passes an absence check on a search that did not see everything',
    () =>
      Effect.gen(function* () {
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
        const absent = (id: string, goto: string, step: Record<string, unknown>) => ({
          id,
          title: id,
          steps: [
            { action: 'goto', url: goto },
            { action: 'expectNoText', ...step },
          ],
        });
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              absent('ninth', '/nine-frames', { text: 'Sample client' }),
              absent('too-many', '/many-frames', { text: 'Sample', timeoutMs: 500 }),
              absent('late', '/late-frame', { text: 'Late client' }),
              absent('empty', '/empty-frame', { text: 'Sample', timeoutMs: 500 }),
              absent('unreadable', '/broken-frame', { text: 'Sample', timeoutMs: 500 }),
              absent('tiny-and-blank', '/trackers', { text: 'Sample', timeoutMs: 2_000 }),
              absent('pixel-text', '/pixel-text', { text: 'Sample tracker' }),
              absent('thin', '/thin-frame', { text: 'Forbidden' }),
              absent('written', '/written-late', { text: 'Sample written' }),
              absent('scoped', '/many-frames', {
                text: 'Sample',
                target: { css: 'section.about' },
              }),
              absent('shadow-text', '/shadow', { text: 'Forbidden' }),
              absent('shadow-alt', '/shadow', { text: 'Shadow logo' }),
              absent('slotted', '/shadow', { text: 'Slotted sample' }),
              absent('shadow-frame', '/shadow', { text: 'Shadow frame text' }),
              absent('closed', '/closed', { text: 'Forbidden' }),
              absent('closed-frame', '/closed', { text: 'Framed secret' }),
              absent('closed-scoped', '/closed', { text: 'Forbidden', target: { css: 'p.intro' } }),
              absent('closed-faded', '/closed', { text: 'Ghost secret' }),
              absent('css-icon', '/closed', { text: 'Anything' }),
              absent('closed-flash', '/closed-flash', { text: 'Flash secret' }),
              absent('slotted-frame', '/slotted-frame', {
                text: 'Slotted frame text',
                target: { css: 'section.inner' },
              }),
              absent('labelled', '/labelled', { text: 'Unrelated' }),
              absent('labelled-hidden', '/labelled', { text: 'Hidden name' }),
              absent('labelled-shadow', '/labelled', { text: 'Shadow name' }),
              absent('faded-frame', '/composed', { text: 'Faded frame text' }),
              absent('faded-slot', '/composed', { text: 'Slot' }),
              absent('elsewhere', '/frames-elsewhere', {
                text: 'F1',
                target: { css: 'section.about' },
              }),
              absent('inside', '/frames-inside', {
                text: 'Sample',
                target: { css: 'section.gallery' },
                timeoutMs: 500,
              }),
              {
                id: 'shadow-seen',
                title: 'shadow-seen',
                steps: [
                  { action: 'goto', url: '/shadow' },
                  { action: 'expectText', text: 'Forbidden' },
                  { action: 'screenshot', name: 'whole' },
                ],
              },
              absent('own-label', '/roots', { text: 'Forbidden', target: { role: 'button' } }),
              absent('own-alt', '/roots', { text: 'Acme', target: { css: 'img.logo' } }),
              absent('image-root', '/roots', { text: 'Globex', target: { css: 'img.logo' } }),
              absent('transparent', '/roots', { text: 'sample' }),
              absent('transparent-alt', '/roots', { text: 'Ghost' }),
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            [
              'ninth',
              'failed',
              'Checking that "Sample client" is not shown after opening /nine-frames: "Sample client" is on the page, in iframe css "iframe.f9" (text "Sample client").',
            ],
            [
              'too-many',
              'blocked',
              'Checking that "Sample" is not shown after opening /many-frames: Not everything could be looked at (the page shows 21 frames, more than the 20 that are read), so it cannot be told that "Sample" is not there.',
            ],
            [
              'late',
              'failed',
              'Checking that "Late client" is not shown after opening /late-frame: "Late client" is on the page, in iframe css "iframe.late" (text "Late client").',
            ],
            [
              'empty',
              'blocked',
              'Checking that "Sample" is not shown after opening /empty-frame: Not everything could be looked at (the frame iframe css "iframe.empty" showed nothing within 0.5 s), so it cannot be told that "Sample" is not there.',
            ],
            [
              'unreadable',
              'blocked',
              'Checking that "Sample" is not shown after opening /broken-frame: Not everything could be looked at (the frame iframe css "iframe.broken" could not be read), so it cannot be told that "Sample" is not there.',
            ],
            // 1×1 frames that stay empty or cannot be read, and a blank one, do not block.
            ['tiny-and-blank', 'passed', undefined],
            // What small frames show is read all the same.
            [
              'pixel-text',
              'failed',
              'Checking that "Sample tracker" is not shown after opening /pixel-text: "Sample tracker" is on the page, in iframe css "iframe.pixel" (text "Sample tracker").',
            ],
            [
              'thin',
              'failed',
              'Checking that "Forbidden" is not shown after opening /thin-frame: "Forbidden" is on the page, in iframe css "iframe.thin" (text "Forbidden").',
            ],
            // A blank frame is watched for the whole wait, not only the 1 s watch.
            [
              'written',
              'failed',
              'Checking that "Sample written" is not shown after opening /written-late: "Sample written" is on the page, in iframe css "iframe.written" (text "Sample written").',
            ],
            // The 21 frames elsewhere on the page do not count for a check of one section.
            ['scoped', 'passed', undefined],
            [
              'shadow-text',
              'failed',
              'Checking that "Forbidden" is not shown after opening /shadow: "Forbidden" is on the page (text "Forbidden").',
            ],
            [
              'shadow-alt',
              'failed',
              'Checking that "Shadow logo" is not shown after opening /shadow: "Shadow logo" is on the page (image alt "Shadow logo").',
            ],
            [
              'slotted',
              'failed',
              'Checking that "Slotted sample" is not shown after opening /shadow: "Slotted sample" is on the page (text "Slotted sample" in .card).',
            ],
            [
              'shadow-frame',
              'failed',
              'Checking that "Shadow frame text" is not shown after opening /shadow: "Shadow frame text" is on the page, in iframe css "iframe.shadowed" (text "Shadow frame text").',
            ],
            // A closed shadow root is read through CDP, whatever light content its host has.
            [
              'closed',
              'failed',
              'Checking that "Forbidden" is not shown after opening /closed: "Forbidden" is on the page (text "Forbidden").',
            ],
            [
              'closed-frame',
              'failed',
              'Checking that "Framed secret" is not shown after opening /closed: "Framed secret" is on the page, in iframe css "iframe.chat" (text "Framed secret").',
            ],
            ['closed-scoped', 'passed', undefined],
            ['closed-faded', 'passed', undefined],
            // A custom element drawn only by CSS, without a shadow root, blocks nothing.
            ['css-icon', 'passed', undefined],
            // Text that shows in a closed root only for a moment during the watch is seen.
            [
              'closed-flash',
              'failed',
              'Checking that "Flash secret" is not shown after opening /closed-flash: "Flash secret" is on the page (text "Flash secret").',
            ],
            // A frame slotted into the section looked in is inside it.
            [
              'slotted-frame',
              'failed',
              'Checking that "Slotted frame text" is not shown in the element section.inner after opening /slotted-frame: "Slotted frame text" is in that element (text "Slotted frame text").',
            ],
            // aria-labelledby is read, in the page and in shadow roots, and breaks nothing.
            ['labelled', 'passed', undefined],
            [
              'labelled-hidden',
              'failed',
              'Checking that "Hidden name" is not shown after opening /labelled: "Hidden name" is on the page (ARIA label "Hidden name").',
            ],
            [
              'labelled-shadow',
              'failed',
              'Checking that "Shadow name" is not shown after opening /labelled: "Shadow name" is on the page (ARIA label "Shadow name").',
            ],
            // Opacity follows the composed tree: a transparent host, a transparent slot.
            ['faded-frame', 'passed', undefined],
            ['faded-slot', 'passed', undefined],
            // Frames elsewhere on the page do not count for a scoped check; those inside do.
            ['elsewhere', 'passed', undefined],
            [
              'inside',
              'blocked',
              'Checking that "Sample" is not shown in the element section.gallery after opening /frames-inside: Not everything could be looked at (where it looks shows 21 frames, more than the 20 that are read), so it cannot be told that "Sample" is not there.',
            ],
            ['shadow-seen', 'passed', undefined],
            [
              'own-label',
              'failed',
              'Checking that "Forbidden" is not shown in a button after opening /roots: "Forbidden" is in that element (ARIA label "Forbidden").',
            ],
            [
              'own-alt',
              'failed',
              'Checking that "Acme" is not shown in the element img.logo after opening /roots: "Acme" is in that element (image alt "Acme logo").',
            ],
            ['image-root', 'passed', undefined],
            ['transparent', 'passed', undefined],
            ['transparent-alt', 'passed', undefined],
          ]);
          // Screenshots and page facts see open shadow roots too.
          const seen = ledger.cases.find((c) => c.id === 'shadow-seen')!;
          expect(seen.facts?.images?.map((image) => image.alt)).toContain('Shadow logo');
          const fs = yield* FileSystem.FileSystem;
          const shot = seen.shots!.find((s) => s.name === 'whole')!;
          const saved = yield* fs
            .readFileString(path.join(root, '.screw-bugs', 'runs', jobId, shot.page!))
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          expect(resolveHighlight({ text: 'Forbidden' }, saved)._tag).toBe('found');
          expect(resolveHighlight({ alt: 'Shadow logo' }, saved)._tag).toBe('found');
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  );

  it.live(
    'reads a whole document for an absence, or says it could not, and matches CSS as Chromium does',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const page = yield* Effect.tryPromise(() => browser.newPage());
        const search = {
          text: 'Needle',
          max: 60,
          opacity: 1,
          nodesMax: 200_000,
          labelsMax: 20_000,
        };
        const find = (options: Partial<typeof search> = {}) =>
          Effect.tryPromise(() =>
            page.locator(':root').evaluate(findText, { ...search, ...options }),
          );
        // Alt text far past the first 5,000 images is found.
        yield* Effect.tryPromise(() =>
          page.setContent(
            `<p>Logos</p>${'<img alt="x" width="2" height="2">'.repeat(6_000)}<img alt="Needle logo" width="2" height="2">`,
          ),
        );
        expect(yield* find()).toEqual({ _tag: 'found', as: 'alt', value: 'Needle logo' });
        // Past what it reads, it says so rather than that the text is absent.
        expect(yield* find({ text: 'Nowhere', labelsMax: 1_000 })).toEqual({
          _tag: 'incomplete',
          reason: 'it holds more than the 1000 images and labelled elements that are read',
        });
        yield* Effect.tryPromise(() =>
          page.setContent(`${'<p>Line</p>'.repeat(100)}<p>Needle</p>`),
        );
        expect(yield* find({ text: 'Nowhere', nodesMax: 50 })).toEqual({
          _tag: 'incomplete',
          reason: 'it holds more than 50 elements and text nodes, more than are read',
        });
        expect((yield* find({ nodesMax: 1_000 }))._tag).toBe('found');
        // Nothing transparent shows yet, so there is nothing to look at.
        yield* Effect.tryPromise(() =>
          page.setContent(
            '<div style="opacity: 0"><p>Soon</p><img alt="x" width="9" height="9"></div>',
          ),
        );
        expect(
          yield* Effect.tryPromise(() =>
            page.locator(':root').evaluate(hasContent, { opacity: 1 }),
          ),
        ).toBe(false);

        // Attribute selectors give what Chromium's own give, or refuse what was cut short. (Chromium
        // does not take the `s` flag at all, so it is checked in the unit tests only.)
        yield* Effect.tryPromise(() => page.goto(`${url}case`));
        const state = yield* Effect.tryPromise(() =>
          page.evaluate(captureState, {
            fullPage: false,
            max: 400,
            textMax: 200,
            urlMax: 300,
            attrsMax: 12,
            attrValueMax: 120,
            nodesMax: 800,
          }),
        );
        const saved = Schema.decodeUnknownSync(ShotPage)({
          version: 1,
          url: `${url}case`,
          width: 1280,
          height: 720,
          candidates: state.candidates,
          nodes: state.nodes,
          scale: state.scale,
        });
        const keyOf = (box: { x: number; y: number }) =>
          saved.candidates.find((c) => c.box.x === box.x && c.box.y === box.y)?.attrs?.['data-k'];
        for (const css of [
          '[type=text]',
          '[type=CHECKBOX]',
          '[data-kind=x]',
          '[data-kind=x i]',
          '[data-kind=X]',
          '[lang|=en]',
          '[lang=en-US]',
          '[data-name="é" i]',
          'svg[type=text]',
          'svg[type=text i]',
          'div:not([lang=EN-US])',
        ]) {
          const chromium = yield* Effect.tryPromise(() =>
            page.evaluate(
              (selector) =>
                Array.from(
                  (globalThis as any).document.querySelectorAll(selector) as ArrayLike<any>,
                ).map((el) => el.getAttribute('data-k')),
              css,
            ),
          );
          const ours = resolveTarget({ css }, saved);
          expect(chromium.length, css).toBeLessThanOrEqual(1);
          expect(ours._tag === 'found' ? keyOf(ours.box) : undefined, css).toBe(
            chromium[0] ?? undefined,
          );
        }
        // Chromium sees its end; what was saved does not, so the highlight is refused in words.
        expect(yield* Effect.tryPromise(() => page.locator('[data-long$=b]').count())).toBe(1);
        expect(resolveTarget({ css: '[data-long$=b]' }, saved)).toEqual({
          _tag: 'missing',
          reason: expect.stringContaining('was not saved whole with the screenshot'),
        });
      }).pipe(Effect.scoped),
    60_000,
  );
  it.live(
    'reads closed roots of a frame in a process of its own, and decodes what CDP answers',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. Site isolation forced, so the frame of another
        // site runs in a process of its own, as on the web.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium
              .launch({ channel: 'chrome', args: ['--site-per-process'] })
              .catch(() => chromium.launch({ args: ['--site-per-process'] })),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(`${url}oop`);
        // The frame really is in a process of its own: it has a CDP session of its own.
        const own = yield* Effect.tryPromise(async () => {
          const [pw] = browser.contexts()[0]!.pages();
          const frame = pw!.frames()[1]!;
          const cdp = await pw!.context().newCDPSession(frame);
          await cdp.detach();
          return true;
        });
        expect(own).toBe(true);
        const remote = { css: 'iframe.remote' };
        const seen = yield* session.page.watchText(
          'Forbidden remote',
          { frames: [remote] },
          1_000,
          { timeoutMs: 5_000 },
        );
        expect(seen).toEqual({
          _tag: 'shown',
          seen: { as: 'text', value: 'Forbidden remote', frames: [] },
        });
        const absent = yield* session.page.watchText(
          'Nothing like it',
          { frames: [remote] },
          1_000,
          {
            timeoutMs: 2_000,
          },
        );
        expect(absent).toEqual({ _tag: 'absent' });
        // No mark is left behind in either process.
        const pages = yield* Effect.tryPromise(async () => {
          const [pw] = browser.contexts()[0]!.pages();
          return Promise.all(
            pw!
              .frames()
              .map((frame) =>
                frame.evaluate(() => (globalThis as any)[Symbol.for('screw-bugs/absence')] ?? null),
              ),
          );
        });
        expect(pages).toEqual([null, null]);
        // CDP's answers are decoded: one that does not fit is refused, not trusted.
        const ok = { result: { value: { _tag: 'found', as: 'text', value: 'Hi', index: 0 } } };
        expect(Schema.decodeUnknownExit(CdpCalled)(ok)._tag).toBe('Success');
        for (const bad of [
          { result: { value: { _tag: 'found', as: 'text', value: 3, index: 0 } } },
          { result: { value: { _tag: 'maybe' } } },
          { result: {} },
        ])
          expect(Schema.decodeUnknownExit(CdpCalled)(bad)._tag).toBe('Failure');
        expect(
          Schema.decodeUnknownExit(CdpDocument)({ root: { backendNodeId: 1, children: [{}] } })
            ._tag,
        ).toBe('Failure');
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'a context that fails to close changes neither a session nor an annotated copy',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const real = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // Every context it makes closes, then says it failed to.
        const browser = new Proxy(real, {
          get: (target, key) => {
            if (key === 'newContext')
              return async (options?: Parameters<typeof real.newContext>[0]) => {
                const context = await target.newContext(options);
                const close = context.close.bind(context);
                context.close = async (...args) => {
                  await close(...args);
                  throw new Error('close failed');
                };
                return context;
              };
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const image = path.join(root, 'shot.png');
        const shot = yield* Effect.gen(function* () {
          const session = yield* newSession(browser, 'desktop', undefined);
          yield* session.page.goto(url);
          const shot = yield* session.page.screenshot(image, { fullPage: false });
          // Closing says nothing went wrong with a video it never had.
          expect(yield* session.close).toEqual({ videoProblem: undefined });
          return shot;
        }).pipe(Effect.scoped);
        const out = path.join(root, 'annotated.png');
        const written = yield* annotateAll(browser, [
          {
            image,
            out,
            width: shot.width,
            height: shot.height,
            marks: [{ box: { x: 10, y: 10, width: 100, height: 40 }, color: 'red', label: '1' }],
          },
        ]);
        expect(written).toEqual([out]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'drops page state that does not decode, and says so for a frame',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(url);
        const [pw] = browser.contexts()[0]!.pages();
        // Boxes as strings of digits: the page function still runs, but what it gives does not fit.
        const garbled =
          "<script>Element.prototype.getBoundingClientRect = function () { return { left: '5', top: '5', right: '60', bottom: '30', width: '55', height: '25', x: '5', y: '5' }; };</script>";
        const frame = `<iframe srcdoc="<button>Inside</button>${garbled.replace(/"/g, '&quot;')}" style="width: 400px; height: 200px"></iframe>`;
        yield* Effect.tryPromise(() => pw!.setContent(`<button>Main</button>${frame}`));
        const shot = yield* session.page.screenshot(path.join(root, 'a.png'), {
          fullPage: false,
        });
        // The frame's state is dropped, with why; the page's own is kept.
        expect(shot.frames?.[0]?.unread).toBe('what its document gave could not be read');
        expect(shot.candidates.some((c) => c.text === 'Main')).toBe(true);
        expect(shot.candidates.some((c) => c.frame !== undefined)).toBe(false);
        // The page's own state garbled: the screenshot is still taken, with nothing to name.
        yield* Effect.tryPromise(() => pw!.setContent(`<button>Main</button>${garbled}`));
        const bare = yield* session.page.screenshot(path.join(root, 'b.png'), {
          fullPage: false,
        });
        expect(bare.width).toBeGreaterThan(0);
        expect(bare.candidates).toEqual([]);
        // What `contentOf` and `nearText` give is decoded too; one that does not fit is refused.
        expect(Schema.decodeUnknownExit(ContentBox)(undefined)._tag).toBe('Success');
        expect(
          Schema.decodeUnknownExit(ContentBox)({ x: '1', y: 0, width: 1, height: 1 })._tag,
        ).toBe('Failure');
        expect(Schema.decodeUnknownExit(NearText)('Hi')._tag).toBe('Success');
        expect(Schema.decodeUnknownExit(NearText)(42)._tag).toBe('Failure');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'blocks an absence check on a frame whose description does not decode, and drops it from shots',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(url);
        const [pw] = browser.contexts()[0]!.pages();
        // The frame shows, but says it is visible with a string: its description does not fit.
        yield* Effect.tryPromise(() =>
          pw!.setContent(
            `<p>Page</p><iframe class="f" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>` +
              "<script>HTMLIFrameElement.prototype.checkVisibility = function () { return 'yes'; };</script>",
          ),
        );
        // Unknown, so the text cannot be told absent: blocked, never passed.
        const watched = yield* session.page.watchText('Nowhere', { frames: [] }, 400, {
          timeoutMs: 800,
        });
        expect(watched).toEqual({
          _tag: 'incomplete',
          reason: expect.stringContaining('a frame in the page could not be read'),
        });
        // A screenshot is still taken, without the frame it could not describe.
        const shot = yield* session.page.screenshot(path.join(root, 'a.png'), {
          fullPage: false,
        });
        expect(shot.frames).toBeUndefined();
        expect(shot.candidates.some((c) => c.text === 'Page')).toBe(true);
        // A description without what it must have is refused too.
        expect(Schema.decodeUnknownExit(FrameInfo)({ tag: 'iframe' })._tag).toBe('Failure');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'never calls a frame unique beside one it could not read, and blocks a scroll to Infinity',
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
                id: 'unread',
                title: 'Two matching frames, one unread',
                steps: [
                  { action: 'goto', url: '/frames-unread' },
                  { action: 'screenshot', name: 'unread' },
                ],
              },
              {
                id: 'read',
                title: 'One matching frame, all read',
                steps: [
                  { action: 'goto', url: '/frames-read' },
                  { action: 'screenshot', name: 'read' },
                ],
              },
              {
                id: 'scroll',
                title: 'A page scrolled to Infinity',
                steps: [
                  { action: 'goto', url: '/scroll-infinite' },
                  { action: 'scroll', by: 200 },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['unread', 'passed'],
            ['read', 'passed'],
            ['scroll', 'blocked'],
          ]);
          // Its answer does not fit: the step is blocked, never passed with it.
          expect(ledger.cases[2]!.reason).toContain('The page gave an answer that does not fit');

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const sidecar = (index: number, name: string) =>
            fs
              .readFileString(
                path.join(dir, ledger.cases[index]!.shots!.find((s) => s.name === name)!.page!),
              )
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          const highlight = { frame: { css: 'iframe.f' }, text: 'Inside' };
          // The frame it could not read is left out, but counted: the one saved is not unique.
          const unread = yield* sidecar(0, 'unread');
          expect(unread.frames).toHaveLength(1);
          expect(unread.framesUnread).toBe(1);
          expect(resolveHighlight(highlight, unread)).toEqual({
            _tag: 'ambiguous',
            reason:
              '1 other frame beside it could not be read, so the frame cannot be told apart for sure',
          });
          // Every frame read: the one that matches gets its box.
          const read = yield* sidecar(1, 'read');
          expect(read.frames).toHaveLength(2);
          expect(read.framesUnread).toBeUndefined();
          expect(resolveHighlight(highlight, read)._tag).toBe('found');
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
