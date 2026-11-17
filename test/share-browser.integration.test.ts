import { NodeHttpClient, NodeServices } from '@effect/platform-node';
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { pngSize, webpPath, webpSize } from '../src/core/index.js';
import { found } from './browser-fixture.js';
import { launched } from './browser-input.js';
import { confirm, fakeCloud, location, sharing, withShots } from './share-fixture.js';

describe.skipIf(!found)('sharing from a real browser', () => {
  {
    {
      it.live(
        'encodes the screenshots as WebP of their own size, and the share holds those',
        () =>
          Effect.gen(function* () {
            const browser = yield* launched;
            // A real screenshot to share. Boundary: Playwright's API is promises.
            const shot = yield* Effect.tryPromise(async () => {
              const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
              await page.setContent(
                '<body style="margin:0;font:20px sans-serif"><h1>Shared</h1>' +
                  '<p>A page with some words and colours on it.</p>' +
                  '<div style="height:120px;background:linear-gradient(90deg,#3c8a1e,#d33)"></div>',
              );
              const png = new Uint8Array(await page.screenshot());
              await page.close();
              return png;
            });
            expect(pngSize(shot)).toEqual({ width: 640, height: 400 });
            const run = withShots(1);
            const file = run.ledger.cases[0]!.evidence[0]!;
            const cloud = yield* fakeCloud();
            const { base, get } = yield* sharing(
              cloud.origin,
              run,
              undefined,
              {},
              { [file]: shot },
            );
            const { back } = yield* confirm(get, base, cloud.origin);
            // The person's browser follows Cloud back to the progress page, and stays there.
            const problems: Array<string> = [];
            const page = yield* Effect.tryPromise(async () => {
              const page = await browser.newPage();
              page.on('console', (message) => {
                if (message.type() === 'error') problems.push(message.text());
              });
              page.on('pageerror', (error) => problems.push(String(error)));
              await page.goto(`${base}${location(back)}`);
              await page.waitForURL(`${cloud.origin}/shares/abc`, { timeout: 30_000 });
              return page;
            });
            yield* Effect.tryPromise(() => page.close());
            expect(problems).toEqual([]);

            const webp = webpPath(file);
            const sent = cloud.received[0]!.body as { bundle: typeof run; files: unknown };
            expect(sent.bundle.ledger.cases[0]!.evidence).toEqual([webp]);
            const put = cloud.received.find((r) => r.path === `/api/shares/abc/files/${webp}`)!;
            expect(put.type).toBe('image/webp');
            expect(webpSize(put.bytes!)).toEqual({ width: 640, height: 400 });
            expect(put.size).toBeLessThan(shot.length);
          }).pipe(
            Effect.scoped,
            Effect.provide(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp)),
          ),
        60_000,
      );
    }
  }
});
