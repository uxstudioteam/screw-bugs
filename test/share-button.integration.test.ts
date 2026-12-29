import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Path } from 'effect';
import { SHARE_PATHS } from '../src/cli/share.js';
import { renderHtmlReport, renderWalkthrough } from '../src/report/index.js';
import { found } from './browser-fixture.js';
import { launched } from './browser-input.js';
import { tempRoot } from './fakes.js';
import { bundle } from './share-fixture.js';
import { withoutGoogleFonts } from './web-fonts.js';

// Where a page shows its Share button, in a real browser. Boundary: Playwright's API is promises.

/** What answers the page at `origin`: a report server that shares there, or something else. */
type Host = 'shares' | 'other';

describe.skipIf(!found)('the Share button in a real browser', () => {
  it.live(
    'shows wherever a report server can share the page, over http or https, and nowhere else',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const open = (html: string, url: string, host: Host) =>
          Effect.tryPromise(async () => {
            const page = await browser.newPage({ viewport: { width: 402, height: 874 } });
            const asked: Array<string> = [];
            const problems: Array<string> = [];
            page.on('console', (message) => {
              if (message.text().includes('Content Security Policy')) problems.push(message.text());
            });
            await withoutGoogleFonts(page);
            if (!url.startsWith('file:'))
              await page.route(`${new URL(url).origin}/**`, (route) => {
                const at = new URL(route.request().url());
                if (at.pathname === new URL(url).pathname)
                  return route.fulfill({ contentType: 'text/html', body: html });
                if (at.pathname !== SHARE_PATHS.ready) return route.fulfill({ status: 404 });
                asked.push(at.searchParams.get('origin') ?? '');
                return host === 'shares'
                  ? route.fulfill({
                      contentType: 'image/svg+xml',
                      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
                    })
                  : route.fulfill({ status: 404, body: 'Not found' });
              });
            await page.goto(url, { waitUntil: 'load' });
            const visible = await page.locator('a.share-btn').isVisible();
            await page.close();
            return { visible, asked, problems };
          });
        for (const html of [renderHtmlReport(bundle), renderWalkthrough(bundle)]) {
          const at = 'https://reports.tailnet.test:41870';
          expect(yield* open(html, `${at}/run/report.html`, 'shares')).toEqual({
            visible: true,
            asked: [at],
            problems: [],
          });
          // A static host over https, or a proxy the server does not know of.
          expect(yield* open(html, `${at}/run/report.html`, 'other')).toEqual({
            visible: false,
            asked: [at],
            problems: [],
          });
          // Over http, at once, without asking (an older server has no such route).
          expect(
            yield* open(html, 'http://reports.tailnet.test:41868/run/report.html', 'other'),
          ).toEqual({ visible: true, asked: [], problems: [] });
          const file = path.join(yield* tempRoot, 'report.html');
          yield* fs.writeFileString(file, html);
          expect((yield* open(html, `file://${file}`, 'other')).visible).toBe(false);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
