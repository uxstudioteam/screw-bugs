import { Effect } from 'effect';
import type { Browser as PlaywrightBrowser } from 'playwright-core';
import type { AnnotateJob } from '../core/index.js';

/** How long drawing one annotated copy may take. */
export const ANNOTATE_TIMEOUT_MS = 15_000;

/** The made-up origin the drawing page is served from; nothing is fetched from the network. */
const ORIGIN = 'http://screw-bugs.annotate';

/** Box colors on the image, the same in light and dark reports: screenshots have no theme. */
const colors = { red: '#e5484d', green: '#12a150' } as const;

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The drawing page: the screenshot at its own size, with each box and its label on top. */
export const annotationPage = (job: AnnotateJob): string => {
  // Lines grow with the image, so they read the same on a phone's 3x screenshot as on a desktop's.
  const line = Math.max(3, Math.round(job.width / 400));
  const font = Math.max(14, Math.round(job.width / 80));
  const boxes = job.marks
    .map(({ box, color, label }) => {
      // A label goes above its box, or inside it when the box touches the top of the image.
      const above = box.y >= font + 10;
      return (
        `<div class="b" style="left:${box.x}px;top:${box.y}px;width:${box.width}px;` +
        `height:${box.height}px;border-color:${colors[color]}">` +
        `<span class="l${above ? '' : ' in'}" style="background:${colors[color]}">` +
        `${escapeHtml(label)}</span></div>`
      );
    })
    .join('');
  return (
    `<!doctype html><meta charset="utf-8"><style>` +
    `html,body{margin:0;background:#fff}` +
    `.f{position:relative;width:${job.width}px;height:${job.height}px}` +
    `img{display:block;width:${job.width}px;height:${job.height}px}` +
    `.b{position:absolute;box-sizing:border-box;border:${line}px solid;border-radius:${line}px;` +
    `box-shadow:0 0 0 ${Math.ceil(line / 2)}px #fff,inset 0 0 0 ${Math.ceil(line / 2)}px #fff}` +
    `.l{position:absolute;left:-${line}px;bottom:100%;margin-bottom:${Math.ceil(line / 2)}px;` +
    `font:700 ${font}px/1 system-ui,sans-serif;color:#fff;padding:${Math.round(font / 4)}px ` +
    `${Math.round(font / 2.5)}px;border-radius:${line}px;box-shadow:0 0 0 2px #fff}` +
    `.l.in{bottom:auto;top:${line}px;left:${line}px}` +
    `</style><div class="f"><img src="${ORIGIN}/image.png" alt="">${boxes}</div>`
  );
};

/**
 * Draws one copy: the screenshot and its boxes in a page of their own, served from memory and
 * from the screenshot file (by Playwright's routing, so no request leaves the browser), then
 * captured at the image's own size.
 */
const annotateOne = (browser: PlaywrightBrowser, job: AnnotateJob) =>
  Effect.acquireRelease(
    // Boundary: Playwright's API is promises.
    Effect.tryPromise(() =>
      browser.newContext({
        viewport: { width: job.width, height: Math.min(job.height, 4_000) },
        deviceScaleFactor: 1,
        javaScriptEnabled: false,
      }),
    ),
    (context) => Effect.promise(() => context.close()).pipe(Effect.ignore),
  ).pipe(
    Effect.flatMap((context) =>
      Effect.tryPromise(async () => {
        await context.route('**/*', (route) => {
          const url = route.request().url();
          if (url === `${ORIGIN}/`)
            return route.fulfill({ contentType: 'text/html', body: annotationPage(job) });
          if (url === `${ORIGIN}/image.png`)
            return route.fulfill({ contentType: 'image/png', path: job.image });
          return route.abort();
        });
        const page = await context.newPage();
        await page.goto(`${ORIGIN}/`, { waitUntil: 'load', timeout: ANNOTATE_TIMEOUT_MS });
        await page.screenshot({ path: job.out, fullPage: true, timeout: ANNOTATE_TIMEOUT_MS });
        return job.out;
      }),
    ),
    Effect.timeoutOption(ANNOTATE_TIMEOUT_MS * 2),
    Effect.map((written) => (written._tag === 'Some' ? written.value : undefined)),
    Effect.orElseSucceed(() => undefined),
    Effect.scoped,
  );

/** Draws every job's copy in turn; resolves with the ones written. */
export const annotateAll = (browser: PlaywrightBrowser, jobs: ReadonlyArray<AnnotateJob>) =>
  Effect.forEach(jobs, (job) => annotateOne(browser, job)).pipe(
    Effect.map((written) => written.filter((out): out is string => out !== undefined)),
  );
