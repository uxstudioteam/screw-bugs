import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { Engine } from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, pages, useFixtureSite } from './browser-fixture.js';

// A chat whose messages show their Reply button only while the pointer is over them (by CSS
// `:hover`), and say so from a `mouseenter` handler of their own.
const chat = (out: string) =>
  `<style>.msg { width: 400px; padding: 16px } .msg .reply { visibility: hidden }
    .msg:hover .reply { visibility: visible }</style>
  <div class="msg" id="first"><span>Hi there</span>
    <button class="reply" onclick="document.getElementById('out').textContent = 'Replying to Hi there'">Reply</button></div>
  <div class="msg"><span>Second message</span></div>
  <p id="out">${out}</p>
  <script>document.getElementById('first').addEventListener('mouseenter', () =>
    document.body.append('The pointer is over the first message'))</script>`;
pages['/hover-chat'] = `<!doctype html><title>Chat</title>${chat('')}`;
pages['/hover-frame'] =
  `<!doctype html><title>Chat in a frame</title><p>Around the frame</p>` +
  `<iframe class="chat" style="width: 600px; height: 400px" srcdoc="${chat('').replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`;

describe.skipIf(!found)('a hover step in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'moves the pointer over an element, so a button shown only on hover can be clicked',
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
          const frame = { css: 'iframe.chat' };
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'no-hover',
                title: 'Reply without hovering',
                steps: [
                  { action: 'goto', url: '/hover-chat' },
                  {
                    action: 'click',
                    target: { role: 'button', name: 'Reply' },
                    timeoutMs: 1_000,
                  },
                ],
              },
              {
                id: 'hover',
                title: 'Reply after hovering',
                steps: [
                  { action: 'goto', url: '/hover-chat' },
                  { action: 'hover', target: { text: 'Hi there' } },
                  { action: 'expectText', text: 'The pointer is over the first message' },
                  { action: 'click', target: { role: 'button', name: 'Reply' } },
                  { action: 'expectText', text: 'Replying to Hi there' },
                ],
              },
              {
                id: 'hover-frame',
                title: 'Reply after hovering, in a frame',
                steps: [
                  { action: 'goto', url: '/hover-frame' },
                  { action: 'hover', target: { frame, text: 'Hi there' } },
                  { action: 'click', target: { frame, role: 'button', name: 'Reply' } },
                  { action: 'expectText', frame, text: 'Replying to Hi there' },
                ],
              },
              {
                id: 'hover-missing',
                title: 'Hover over nothing',
                steps: [
                  { action: 'goto', url: '/hover-chat' },
                  { action: 'hover', target: { text: 'No such message' }, timeoutMs: 1_000 },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['no-hover', 'blocked'],
            ['hover', 'passed'],
            ['hover-frame', 'passed'],
            ['hover-missing', 'blocked'],
          ]);
          expect(byId['hover-missing']?.reason).toContain('Step 2 (hover text "No such message")');

          // The hover records no time or point, only what it was; it is measured, and its
          // screenshot taken, after it.
          const hover = byId['hover']!.steps!.find((s) => s.index === 2)!;
          expect(hover.action).toEqual({ kind: 'hover' });
          expect(hover.onScreen).toMatchObject({ shown: 1 });
          expect(hover.onScreen).not.toHaveProperty('problem');
          expect(byId['hover']!.shots?.some((s) => s.name === 'step2-hover' && s.step === 2)).toBe(
            true,
          );
          const framed = byId['hover-frame']!.steps!.find((s) => s.index === 2)!;
          expect(framed.action).toEqual({ kind: 'hover' });
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
});
