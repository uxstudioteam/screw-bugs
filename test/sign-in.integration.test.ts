import { beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeHttpClient, NodeServices } from '@effect/platform-node';
import { fetchSiteIcon } from '../src/cli/sign-in.js';
import { Effect, Layer, Schema } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import {
  AccountBook,
  Browser,
  Engine,
  type SignInBrowser,
  type SignInFrame,
} from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { SavedSession } from '../src/schema/index.js';

/** What the browser gives: the cookies and storage, before the account book adds where and when. */
const BrowserState = Schema.Struct({
  cookies: SavedSession.fields.cookies,
  origins: SavedSession.fields.origins,
});
import { AccountBookLocal } from '../src/store-local/index.js';
import { NotifierSilent, storageAt, tempRoot } from './fakes.js';
import { found, fixtureUrl, heldClosed, useFixtureSite } from './browser-fixture.js';

/** Frames until one fits `wanted`; fails after `tries` waits. */
const frameWhere = (live: SignInBrowser, wanted: (frame: SignInFrame) => boolean, tries = 20) =>
  Effect.gen(function* () {
    let seq = 0;
    let last: SignInFrame | undefined;
    for (let i = 0; i < tries; i++) {
      const frame = yield* live.frame(seq, 1_000);
      if (frame === undefined) continue;
      seq = frame.seq;
      last = frame;
      if (wanted(frame)) return frame;
    }
    return yield* Effect.die(
      `No frame as wanted; the last showed ${last?.url ?? 'nothing'} at ${last?.width ?? 0} px`,
    );
  });

const frameAt = (live: SignInBrowser, part: string) =>
  frameWhere(live, (frame) => frame.url.includes(part));

describe.skipIf(!found)('signing in from the live view, in a real browser', () => {
  useFixtureSite();
  let url: string;
  beforeAll(() => {
    url = fixtureUrl();
  });

  it.live(
    'streams the page, plays typing into it, saves its site and starts a run signed in',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const origin = new URL(url).origin;
        const session = yield* Effect.scoped(
          Effect.gen(function* () {
            const live = yield* (yield* Browser).signIn(`${url}sign-in`);
            // The app names itself in the live view: its title and icon.
            expect(live.site).toEqual({
              title: 'Sign in',
              icons: [`${origin}/pic.png`, `${origin}/favicon.ico`],
            });
            const first = yield* frameAt(live, '/sign-in');
            expect([first.width, first.height]).toEqual([1280, 800]);
            expect(first.jpeg.length).toBeGreaterThan(100);
            // The frame shows the whole viewport (a window that kept room for a toolbar, as
            // macOS's did, is made big enough first).
            expect(first.contents.width).toBeGreaterThanOrEqual(1280);
            expect(first.contents.height).toBeGreaterThanOrEqual(800);
            // A smaller viewer gets a smaller viewport, also narrower than a window can be (macOS
            // keeps one at least 500 wide): the frame then shows more, the viewport in its corner.
            yield* live.input({ type: 'viewport', width: 390, height: 700 });
            const small = yield* frameWhere(live, (frame) => frame.width === 390);
            expect(small.height).toBe(700);
            expect(small.contents.width).toBeGreaterThanOrEqual(390);
            expect(small.contents.height).toBeGreaterThanOrEqual(700);
            yield* live.input({ type: 'key', key: 'Tab', modifiers: [] });
            yield* live.input({ type: 'text', text: 'ada@example.com' });
            yield* live.input({ type: 'key', key: 'Enter', modifiers: [] });
            yield* frameAt(live, '/who');
            return yield* live.save(origin);
          }),
        );
        const saved = Schema.decodeUnknownSync(Schema.fromJsonString(BrowserState))(session);
        expect(saved.cookies.map((c) => c.name)).toEqual(['who']);

        yield* Effect.gen(function* () {
          yield* (yield* AccountBook).save(
            { label: 'ada', about: 'A signed-in user', origin, savedAt: new Date().toISOString() },
            session,
          );
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            account: 'ada',
            cases: [
              {
                id: 'signed-in',
                title: 'Signed in',
                steps: [
                  { action: 'goto', url: '/who' },
                  { action: 'expectText', text: 'Hello Ada' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            ['signed-in', 'passed', undefined],
          ]);
          expect(ledger.sessions?.[0]?.account).toBe('ada');
        }).pipe(
          Effect.provide(
            Engine.layer.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  BrowserPlaywright,
                  storageAt(root),
                  AccountBookLocal(root),
                  NotifierSilent,
                  ReportRendererHtml,
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.provide(BrowserPlaywright), Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    "fetches the app's icon only from its origin, small, as an image, without redirects",
    () =>
      Effect.gen(function* () {
        const origin = new URL(url).origin;
        const icon = (urls: ReadonlyArray<string>) => fetchSiteIcon(origin, urls);
        expect(yield* icon([`${origin}/pic.png`])).toMatch(
          /^data:image\/png;base64,[A-Za-z0-9+/=]+$/,
        );
        // Another origin is never asked, nor a redirect followed, nor a page or a big image taken.
        expect(yield* icon(['http://127.0.0.2:1/pic.png'])).toBeUndefined();
        expect(yield* icon([`${origin}/moved`])).toBeUndefined();
        expect(yield* icon([`${origin}/sign-in`])).toBeUndefined();
        expect(yield* icon([`${origin}/big.png`])).toBeUndefined();
        // A response refused on its headers is closed, even with its body still coming.
        const closed = heldClosed.count;
        expect(yield* icon([`${origin}/held`])).toBeUndefined();
        yield* Effect.sleep('50 millis').pipe(
          Effect.repeat({ until: () => heldClosed.count > closed, times: 40 }),
        );
        expect(heldClosed.count).toBe(closed + 1);
        // The first that works, after those that do not.
        expect(yield* icon([`${origin}/big.png`, `${origin}/pic.png`])).toMatch(/^data:image\/png/);
      }).pipe(Effect.provide(NodeHttpClient.layerNodeHttp)),
  );
});
