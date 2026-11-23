import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path, Schema } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { ELSEWHERE_TIMEOUT_MS } from '../src/browser-playwright/page.js';
import { checkUploads } from '../src/cli/uploads.js';
import { Engine, resolveHighlight } from '../src/core/index.js';
import { type CaseEntry, REASON_MAX, ShotPage, type Target } from '../src/schema/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, remoteOriginOf, useFixtureSite } from './browser-fixture.js';

describe.skipIf(!found)('frames and pages in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'acts and looks inside same- and cross-origin frames, waits for states, and scrolls',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // A text file named .pdf, sent on purpose: only its type check is skipped.
        yield* fs.makeDirectory(path.join(root, 'fixtures'));
        yield* fs.writeFileString(path.join(root, 'fixtures', 'fake.pdf'), 'Not a PDF at all.');
        const preview = { css: 'iframe.preview' };
        const remoteFrame = { css: 'iframe.remote' };
        const spec = {
          version: 1,
          url,
          cases: [
            {
              id: 'frames',
              title: 'Clicks and text inside frames',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'click', target: { frame: preview, role: 'button', name: 'Contact' } },
                { action: 'expectText', text: 'Message sent', frame: preview },
                { action: 'click', target: { frame: remoteFrame, text: 'Remote button' } },
                { action: 'expectText', text: 'Remote clicked', frame: remoteFrame },
                { action: 'screenshot', name: 'framed' },
              ],
            },
            {
              id: 'not-in-page',
              title: 'Text in a frame is not on the page itself',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'expectText', text: "Hi, I'm Nadia", timeoutMs: 1_000 },
              ],
            },
            {
              id: 'restyle',
              title: 'A template switch restyles the preview',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'click', target: { role: 'button', name: 'Template B' } },
                { action: 'waitFor', target: { css: '.preview--restyling' }, state: 'attached' },
                {
                  action: 'waitFor',
                  target: { css: 'iframe.preview--restyling' },
                  state: 'detached',
                },
                { action: 'expectText', text: '(template B)', frame: preview },
              ],
            },
            {
              id: 'restyle-slow',
              title: 'A wait too short for the restyle',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'click', target: { role: 'button', name: 'Template B' } },
                {
                  action: 'waitFor',
                  target: { css: 'iframe.preview--restyling' },
                  state: 'detached',
                  timeoutMs: 300,
                },
              ],
            },
            {
              id: 'scroll',
              title: 'Content below the first screen, in the preview and the page',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'expectText', text: "Hi, I'm Nadia", frame: preview },
                { action: 'scroll', frame: preview, to: 'bottom' },
                { action: 'scroll', target: { frame: preview, text: "Hi, I'm Nadia" } },
                { action: 'scroll', frame: preview, by: 1_000 },
                { action: 'scroll', to: 'bottom' },
                { action: 'scroll', by: -5_000 },
                { action: 'scroll', target: { frame: preview, text: 'Nowhere' }, timeoutMs: 500 },
              ],
            },
            {
              id: 'mismatch',
              title: 'A text file named .pdf is sent on purpose',
              steps: [
                { action: 'goto', url: '/upload-label' },
                {
                  action: 'upload',
                  target: { label: 'Upload résumé' },
                  files: [{ path: 'fixtures/fake.pdf', allowMismatch: true }],
                },
                { action: 'expectText', text: 'Got fake.pdf (17 bytes)' },
              ],
            },
          ],
        } as const;
        const { sources, needed } = yield* checkUploads(root, spec);
        expect(needed).toEqual([]);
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
          const jobId = yield* engine.startRun(spec, { uploads: sources });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            ['frames', 'passed', undefined],
            [
              'not-in-page',
              'failed',
              'Looking for "Hi, I\'m Nadia" after opening /editor: Not found within 1 s; it is in an iframe: add "frame":{"css":"iframe[title=\'Preview\']"}.',
            ],
            ['restyle', 'passed', undefined],
            [
              'restyle-slow',
              'failed',
              'Waiting for the element iframe.preview--restyling to leave the page after clicking the "Template B" button: An element matching css "iframe.preview--restyling" was still in the page after 0.3 s.',
            ],
            [
              'scroll',
              'blocked',
              'Scrolling to "Nowhere" in iframe css "iframe.preview": No visible element matched text "Nowhere" in iframe css "iframe.preview" within 0.5 s.',
            ],
            ['mismatch', 'passed', undefined],
          ]);

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const shotsOf = (entry: CaseEntry | undefined) =>
            Effect.forEach(entry?.shots ?? [], (shot) =>
              fs.readFileString(path.join(dir, shot.page!)).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))),
                Effect.map((page) => ({ shot, page })),
              ),
            );
          const find = (page: ShotPage, target: Target) => resolveHighlight(target, page);

          // The full-page screenshot: both frames, with elements in each at their place on it.
          const framed = (yield* shotsOf(byId['frames'])).find((s) => s.shot.name === 'framed')!;
          const scale = framed.page.scale;
          const at = (x: number, y: number, width: number, height: number) => ({
            x: x * scale,
            y: y * scale,
            width: width * scale,
            height: height * scale,
          });
          expect(framed.page.frames?.map((f) => [f.tag, f.classes, f.parent, f.box])).toEqual([
            ['iframe', ['preview'], undefined, at(110, 160, 600, 300)],
            ['iframe', ['remote'], undefined, at(800, 150, 400, 200)],
          ]);
          expect(framed.page.frames?.[0]?.name).toBe('Preview');
          expect(framed.page.frames?.[1]?.url).toBe(`${remoteOriginOf()}/remote`);
          const heading = find(framed.page, { frame: preview, role: 'heading', name: 'Nadia' });
          expect(heading).toMatchObject({ _tag: 'found', box: { x: 110 * scale, y: 160 * scale } });
          expect(heading._tag === 'found' && heading.box.height).toBeCloseTo(40 * scale, 0);
          const remoteButton = find(framed.page, {
            frame: remoteFrame,
            role: 'button',
            name: 'Remote button',
          });
          expect(remoteButton._tag).toBe('found');
          if (remoteButton._tag === 'found') {
            expect(remoteButton.box.x).toBeGreaterThanOrEqual(800 * scale);
            expect(remoteButton.box.y).toBeGreaterThan(150 * scale);
            expect(remoteButton.box.y + remoteButton.box.height).toBeLessThanOrEqual(350 * scale);
          }
          // The preview's own heading is not the page's.
          expect(find(framed.page, { role: 'heading', name: 'Nadia' })).toMatchObject({
            _tag: 'missing',
            reason: expect.stringContaining('it is inside a frame'),
          });
          // Below the preview's first screen: in its document, but not where it shows.
          expect(find(framed.page, { frame: preview, text: 'Deep in the preview' })).toMatchObject({
            _tag: 'missing',
            reason: expect.stringContaining('outside the part of its frame'),
          });
          // The step screenshots show the element in the frame the step acted on.
          const steps = yield* shotsOf(byId['frames']);
          const click = steps.find((s) => s.shot.name === 'step2-click')!;
          expect(click.shot.target).toMatchObject({ x: expect.any(Number) });
          expect(click.shot.target!.x).toBeGreaterThanOrEqual(110 * scale);
          expect(click.shot.target!.y).toBeGreaterThanOrEqual(160 * scale);
          // Page facts give the start of each visible frame's text.
          expect(byId['frames']?.facts?.frames?.map((f) => f.text?.slice(0, 13))).toEqual([
            "Hi, I'm Nadia",
            'Remote frame ',
          ]);

          // After the restyle: the preview's new heading, after waiting for the class to go.
          const restyled = yield* shotsOf(byId['restyle']);
          expect(restyled.map((s) => s.shot.name)).toEqual([
            'step2-click',
            'step3-waitFor',
            'step4-waitFor',
            'step5-expectText',
          ]);
          expect(
            find(restyled.at(-1)!.page, { frame: preview, text: "Hi, I'm Nadia (template B)" }),
          ).toMatchObject({ _tag: 'found' });

          // Scrolling the preview to its bottom brings its deep content where it shows; scrolling
          // the page to its bottom, the page's.
          const scrolled = yield* shotsOf(byId['scroll']);
          const named = (name: string) => scrolled.find((s) => s.shot.name === name)!.page;
          const deep = { frame: preview, text: 'Deep in the preview' };
          expect(find(named('step2-expectText'), deep)._tag).toBe('missing');
          expect(find(named('step3-scroll'), deep)).toMatchObject({ _tag: 'found' });
          expect(find(named('step4-scroll'), deep)._tag).toBe('missing');
          expect(find(named('step5-scroll'), deep)).toMatchObject({ _tag: 'found' });
          expect(find(named('step5-scroll'), { text: 'Page bottom' })._tag).toBe('missing');
          expect(find(named('step6-scroll'), { text: 'Page bottom' })).toMatchObject({
            _tag: 'found',
          });
          // Scrolled past it: the preview is off the top of this view, so it has no frame here.
          expect(named('step6-scroll').frames).toBeUndefined();
          expect(find(named('step7-scroll'), deep)).toMatchObject({ _tag: 'found' });
          expect(
            scrolled.filter((s) => s.shot.kind === 'step').every((s) => !s.shot.fullPage),
          ).toBe(true);

          // The file was sent although its content is not a PDF; the report says why it could be.
          expect(byId['mismatch']?.steps?.find((s) => s.index === 2)?.files).toEqual([
            { name: 'fake.pdf', size: 17 },
          ]);
          const report = yield* fs.readFileString(path.join(dir, 'report.html'));
          expect(report).toContain('type check skipped on purpose');
          expect(report).toContain(
            'Wait for the element matching <code>iframe.preview--restyling</code> to be gone from the page',
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
  it.live(
    'says which frame holds text or an element a step did not find, or that none does',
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
        const contact = { css: '#contact' };
        const at = (id: string, ...steps: ReadonlyArray<Record<string, unknown>>) => ({
          id,
          title: id,
          steps: [{ action: 'goto', url: '/hints' }, ...steps],
        });
        const quick = { timeoutMs: 500 };
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              at('text', { action: 'expectText', text: 'Get in touch', ...quick }),
              at('click', { action: 'click', target: { text: 'Send' }, ...quick }),
              at('nested', { action: 'expectText', text: 'Deep text', ...quick }),
              at('wait', { action: 'waitFor', target: { text: 'Deep text' }, ...quick }),
              at('three', { action: 'expectText', text: 'Hey', timeoutMs: 1_000 }),
              at('in-page', { action: 'expectText', text: 'Page text', frame: contact, ...quick }),
              at('other', {
                action: 'click',
                target: { frame: contact, text: 'Promo text' },
                ...quick,
              }),
              at('nowhere', { action: 'expectText', text: 'Nowhere at all', ...quick }),
              at('hidden', { action: 'expectText', text: 'Hidden frame text', ...quick }),
              at(
                'passes',
                { action: 'expectText', text: 'Get in touch', frame: contact },
                {
                  action: 'click',
                  target: { frame: [{ css: '.shell' }, { css: 'iframe' }], text: 'Deep text' },
                },
              ),
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          const reasons = Object.fromEntries(ledger.cases.map((c) => [c.id, c.reason]));
          expect(reasons).toEqual({
            text: 'Looking for "Get in touch" after opening /hints: The text did not appear within 0.5 s; it is in an iframe: add "frame":{"css":"#contact"}.',
            click:
              'Clicking "Send": No visible element matched text "Send" within 0.5 s; it is in an iframe: add "frame":{"css":"#contact"} to the target.',
            // Frames inside frames: the whole way there, outermost first.
            nested:
              'Looking for "Deep text": Not found within 0.5 s; it is in an iframe: add "frame":[{"css":"iframe.shell"},{"css":"iframe[title=\'Inner box\']"}].',
            // Too long whole: the label gives way (here, all but its number); the hint stays whole.
            wait: 'Waiting for…: Not visible within 0.5 s; it is in an iframe: add "frame":[{"css":"iframe.shell"},{"css":"iframe[title=\'Inner box\']"}] to the target.',
            three:
              'Looking for "Hey": Not found within 1 s; it is in 3 iframes: add "frame":{"css":"iframe.a"} or "frame":{"css":"iframe.b"} (1 more not named).',
            'in-page':
              'Looking for "Page text" in iframe css "#contact": Not found within 0.5 s; it is not in that iframe but in the page itself: remove "frame".',
            other:
              'Clicking "Promo…: Not found within 0.5 s; it is not in that iframe but in another: use "frame":{"css":"iframe[data-testid=\'promo\']"} in the target.',
            // Nowhere, or only in a frame nobody sees: nothing to add.
            nowhere:
              'Looking for "Nowhere at all" after opening /hints: The text did not appear within 0.5 s.',
            hidden:
              'Looking for "Hidden frame text" after opening /hints: The text did not appear within 0.5 s.',
            passes: undefined,
          });
          for (const reason of Object.values(reasons))
            expect(reason?.length ?? 0).toBeLessThanOrEqual(REASON_MAX);
          // Looking elsewhere is bounded: the step's own wait, the look and the screenshot.
          const text = ledger.cases.find((c) => c.id === 'text')!;
          const looked = text.steps!.at(-1)!;
          const shot = text.shots!.at(-1)!;
          expect(shot.atMs! - looked.endMs).toBeLessThan(ELSEWHERE_TIMEOUT_MS + 3_000);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'judges what frames show like the page: transparent, cut away, below where it shows, faded in',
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
        const twice = { css: 'iframe.twice' };
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}frames-seen`,
            cases: [
              {
                id: 'seen',
                title: 'The whole page with its frames',
                steps: [{ action: 'screenshot', name: 'whole' }],
              },
              {
                id: 'kept',
                title: 'Scrolled before a full-page screenshot, and still there after it',
                steps: [
                  { action: 'scroll', frame: twice, to: 'bottom' },
                  { action: 'scroll', by: 1_000 },
                  { action: 'screenshot', name: 'whole' },
                  { action: 'scroll', by: 1 },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['seen', 'passed'],
            ['kept', 'passed'],
          ]);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const shotOf = (index: number, name: string) =>
            fs
              .readFileString(
                path.join(dir, ledger.cases[index]!.shots!.find((s) => s.name === name)!.page!),
              )
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          const find = (page: ShotPage, target: Target) => resolveHighlight(target, page);

          const whole = yield* shotOf(0, 'whole');
          const scale = whole.scale;
          const inFrame = (start: string) =>
            whole.candidates.find((c) => c.frame !== undefined && c.text?.startsWith(start));
          expect(whole.frames?.map((f) => f.classes?.[0])).toEqual([
            'faint',
            'cut',
            'twice',
            'fade',
          ]);
          // Seen through an almost transparent <iframe>, its text is not seen.
          expect(inFrame('Faint text')?.visible).toBe(false);
          expect(find(whole, { frame: { css: 'iframe.faint' }, text: 'Faint text' })).toEqual({
            _tag: 'missing',
            reason: 'the element was not visible when the screenshot was taken',
          });
          // The box around the frame cuts it off after 60 px: only that much of it shows, and what
          // is below is cut away, as in the page.
          expect(whole.frames?.[1]?.box.height).toBeCloseTo(60 * scale, 0);
          expect(inFrame('Shown part')).not.toHaveProperty('visible');
          expect(inFrame('Cut part')?.visible).toBe(false);
          // The frame's box is only the part that shows, so a highlight there says it is outside.
          expect(find(whole, { frame: { css: 'iframe.cut' }, text: 'Cut part' })).toEqual({
            _tag: 'missing',
            reason:
              'the element is outside the part of its frame css "iframe.cut" that shows on this screenshot',
          });
          // A copy below where the frame shows is left out, and said so.
          const top = find(whole, { frame: twice, role: 'button', name: 'Publish' });
          expect(top).toMatchObject({
            _tag: 'found',
            ignored:
              '1 more match outside the part of its frame css "iframe.twice" that shows on this screenshot was ignored',
          });
          // Scrolled through before the screenshot, the far frame's text faded in.
          expect(inFrame('Faded in')).toBeDefined();
          expect(inFrame('Faded in')).not.toHaveProperty('visible');
          expect(find(whole, { frame: { css: 'iframe.fade' }, text: 'Faded in' })._tag).toBe(
            'found',
          );
          // The transparent frame has no text to tell in the page facts.
          const texts = ledger.cases[0]!.facts?.frames?.map((f) => f.text) ?? [];
          expect(texts.some((t) => t?.includes('Shown part'))).toBe(true);
          expect(texts.some((t) => t?.includes('Faint'))).toBe(false);

          // The scroll-through leaves the frame where the step scrolled it: its second button
          // is the one that shows, below where the first one did.
          const kept = yield* shotOf(1, 'whole');
          const bottom = find(kept, { frame: twice, role: 'button', name: 'Publish' });
          expect(bottom).toMatchObject({ _tag: 'found', ignored: expect.any(String) });
          expect(bottom._tag === 'found' && top._tag === 'found' && bottom.box.y > top.box.y).toBe(
            true,
          );
          // And the page where the step scrolled it: one pixel further after it, not at its top.
          const marker = (page: ShotPage) =>
            page.candidates.find((c) => c.text === 'Middle marker')!.box.y / scale;
          expect(marker(yield* shotOf(1, 'step2-scroll'))).toBeCloseTo(500, 0);
          expect(marker(yield* shotOf(1, 'step4-scroll'))).toBeCloseTo(499, 0);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'saves images and links in page state, and checks links and images by alt text',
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
        const preview = { css: 'iframe.preview' };
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}media`,
            cases: [
              {
                id: 'links',
                title: 'Links and logos',
                steps: [
                  {
                    action: 'expectLink',
                    target: { role: 'link', name: 'LinkedIn' },
                    href: 'linkedin.com/in/',
                  },
                  {
                    action: 'expectLink',
                    target: { role: 'link', name: 'About' },
                    href: '/about',
                    match: 'exact',
                  },
                  { action: 'expectLink', target: { alt: 'twitter' }, href: 'twitter.com/ada' },
                  { action: 'waitFor', target: { alt: 'Globex' } },
                  {
                    action: 'expectLink',
                    target: { frame: preview, role: 'link', name: 'Site' },
                    href: 'https://ada.example/',
                    match: 'exact',
                  },
                  { action: 'waitFor', target: { frame: preview, alt: 'Frame logo' } },
                  { action: 'screenshot', name: 'whole' },
                ],
              },
              {
                id: 'wrong',
                title: 'A link that goes elsewhere',
                steps: [
                  {
                    action: 'expectLink',
                    target: { role: 'link', name: 'LinkedIn' },
                    href: 'twitter.com',
                    timeoutMs: 1_000,
                  },
                ],
              },
              {
                id: 'not-link',
                title: 'A heading is not a link',
                steps: [
                  {
                    action: 'expectLink',
                    target: { role: 'heading', name: 'Ada Lovelace' },
                    href: 'ada',
                  },
                ],
              },
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            ['links', 'passed', undefined],
            [
              'wrong',
              'failed',
              `Checking that the "LinkedIn" link links to "twitter.com" after opening ${url}media: The link goes to https://www.linkedin.com/in/ada, which does not contain "twitter.com".`,
            ],
            [
              'not-link',
              'failed',
              `Checking that the "Ada Lovelace" heading links to "ada" after opening ${url}media: The element matching heading "Ada Lovelace" is not a link: neither it nor an element around it has an address.`,
            ],
          ]);
          // The facts list what the page shows: logos by alt text and source, social links.
          const facts = ledger.cases[0]!.facts!;
          expect(facts.images).toEqual([
            { alt: 'Acme logo', src: `${url}pic.png`, width: 80, height: 40 },
            { alt: 'Globex', width: 60, height: 30 },
            { alt: 'Inline badge', src: 'data:image/png;base64,…', width: 20, height: 20 },
            { alt: 'Twitter', src: `${url}pic.png`, width: 16, height: 16 },
          ]);
          expect(facts.links).toEqual([
            { text: 'LinkedIn', href: 'https://www.linkedin.com/in/ada' },
            { text: 'About', href: `${url}about` },
            { text: 'Twitter', href: 'https://twitter.com/ada' },
          ]);
          expect(facts.frames?.[0]).toMatchObject({
            images: [{ alt: 'Frame logo', src: `${url}pic.png`, width: 30, height: 30 }],
            links: [{ text: 'Site', href: 'https://ada.example/' }],
          });
          // The page state of a screenshot has them too, and highlights find images by alt text.
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'whole')!;
          const whole = yield* fs
            .readFileString(path.join(dir, shot.page!))
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          const acme = whole.candidates.find((c) => c.alt === 'Acme logo');
          expect(acme).toMatchObject({ tag: 'img', src: `${url}pic.png` });
          expect(whole.candidates.find((c) => c.alt === 'Globex')).toMatchObject({ tag: 'svg' });
          expect(whole.candidates.find((c) => c.alt === 'Inline badge')?.src).toBe(
            'data:image/png;base64,…',
          );
          expect(whole.candidates.find((c) => c.text === 'About')?.href).toBe(`${url}about`);
          expect(resolveHighlight({ alt: 'Globex' }, whole)._tag).toBe('found');
          expect(resolveHighlight({ frame: preview, alt: 'Frame logo' }, whole)._tag).toBe('found');
          // Highlights take the CSS steps take: attributes, what an element is in, frames too.
          for (const target of [
            { css: '.clients img[alt="Acme logo"]' },
            { css: 'footer > a[href*="linkedin.com/in/"]' },
            { css: 'section.clients > svg[role=img]' },
            { frame: { css: 'iframe[data-test="preview"]' }, css: 'a[href^="https://ada"]' },
            { frame: { css: 'body > iframe.preview' }, css: 'body img' },
          ] satisfies ReadonlyArray<Target>)
            expect(resolveHighlight(target, whole)._tag, JSON.stringify(target)).toBe('found');
          expect(resolveHighlight({ css: 'section > a' }, whole)._tag).toBe('missing');
          // The evidence pack points at each screenshot's page state.
          const pack = JSON.parse(yield* fs.readFileString(path.join(dir, 'evidence.json')));
          expect(pack.cases[0].shots.find((s: { name: string }) => s.name === 'whole').page).toBe(
            shot.page,
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'continues a case on the page the case before it made, even after that case failed',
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
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}make`,
            cases: [
              {
                id: 'generate',
                title: 'Generate a page',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Generate' } },
                  { action: 'expectText', text: 'Something else', timeoutMs: 500 },
                ],
              },
              {
                id: 'url',
                title: 'It has a URL of its own',
                continue: true,
                steps: [{ action: 'expectUrl', includes: '/generated/' }],
              },
              {
                id: 'heading',
                title: 'It shows its heading',
                continue: true,
                steps: [{ action: 'expectText', text: 'Your generated page' }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.continuedFrom])).toEqual([
            ['generate', 'failed', undefined],
            ['url', 'passed', 'generate'],
            ['heading', 'passed', 'url'],
          ]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
});
