import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { Engine } from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, useFixtureSite } from './browser-fixture.js';

describe.skipIf(!found)('expectText after an action in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'holds only on a copy of the text that came after the action, or on another document',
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
        const send = (text: string) => [
          { action: 'fill', target: { label: 'Message' }, value: text },
          { action: 'press', key: 'Enter' },
        ];
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}chat`,
            cases: [
              {
                // The page already shows one copy; the reply adds a second.
                id: 'new-copy',
                title: 'A new reply',
                steps: [
                  ...send('My name is Markus'),
                  { action: 'expectText', text: 'My name is Markus' },
                ],
              },
              {
                // Someone else answers: the two copies there are old.
                id: 'old-copies',
                title: 'Someone else answers',
                continue: true,
                steps: [
                  ...send('My name is Maya'),
                  { action: 'expectText', text: 'My name is Maya' },
                  { action: 'expectText', text: 'My name is Markus', timeoutMs: 1_000 },
                ],
              },
              {
                // A new document shows the text again: that counts.
                id: 'new-document',
                title: 'Start over',
                continue: true,
                steps: [
                  { action: 'click', target: { role: 'link', name: 'Start over' } },
                  { action: 'expectText', text: 'My name is Markus' },
                ],
              },
              {
                // A new element with the same text, in place of the old one: that counts.
                id: 'replaced',
                title: 'Save again',
                steps: [
                  { action: 'goto', url: '/status' },
                  { action: 'click', target: { role: 'button', name: 'Save' } },
                  { action: 'expectText', text: 'Saved' },
                ],
              },
              {
                // The same element rewritten with the same text: nothing new shows.
                id: 'rewritten',
                title: 'Retry',
                continue: true,
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Retry' } },
                  { action: 'expectText', text: 'Saved', timeoutMs: 1_000 },
                ],
              },
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            ['new-copy', 'passed', undefined],
            [
              'old-copies',
              'failed',
              'Step 4 (expectText "My name is Markus"): The text "My name is Markus" already showed before step 2 (press Enter) (2 times), and no new copy of it appeared within 1 s.',
            ],
            ['new-document', 'passed', undefined],
            ['replaced', 'passed', undefined],
            [
              'rewritten',
              'failed',
              'Step 2 (expectText "Saved"): The text "Saved" already showed before step 1 (click button "Retry"), and no new copy of it appeared within 1 s.',
            ],
          ]);
          // The check's screenshot is of the reply it held on, below the one there before it.
          const boxOf = (id: string) =>
            ledger.cases
              .find((c) => c.id === id)!
              .shots!.find((shot) => shot.name.endsWith('expectText'))!.target!;
          expect(boxOf('new-copy').y).toBeGreaterThan(boxOf('new-document').y);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
});
