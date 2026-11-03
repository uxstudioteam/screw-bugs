import { Effect } from 'effect';
import type { Browser as PlaywrightBrowser } from 'playwright-core';
import { type AnnotateJob, clipBox, outsetBox, placeLabels } from '../core/index.js';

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
  const [padY, padX] = [Math.round(font / 4), Math.round(font / 2.5)];
  // A box's line goes outside its element, a white ring (`ring`) away from it, so it never covers
  // the element; only at the image's edge, with no room outside, is it cut back onto it.
  const ring = Math.ceil(line / 2);
  // Labels go outside their boxes, past the line's outer white ring too.
  const gap = ring + 4;
  const image = { x: 0, y: 0, width: job.width, height: job.height };
  const marks = job.marks.map((mark) => ({
    ...mark,
    box: clipBox(outsetBox(mark.box, line + ring), image),
  }));
  // Bold digits and letters are at most about 0.62 em wide; the label's white ring adds 2px a side.
  const places = placeLabels(
    job,
    marks.map(({ box, label }) => ({
      box,
      label: {
        width: Math.ceil(label.length * font * 0.62) + 2 * padX + 4,
        height: font + 2 * padY + 4,
      },
    })),
    gap,
    job.obstacles,
  );
  const boxes = marks
    .map(
      ({ box, color, label }, i) =>
        `<div class="b" style="left:${box.x}px;top:${box.y}px;width:${box.width}px;` +
        `height:${box.height}px;border-color:${colors[color]}">` +
        `<span class="l ${places[i]!.spot}" style="background:${colors[color]}` +
        `${places[i]!.shift > 0 ? `;margin-left:${Math.round(places[i]!.shift)}px` : ''}">` +
        `${escapeHtml(label)}</span></div>`,
    )
    .join('');
  // Label offsets are from the box's inner edge: its line, then the gap.
  const off = `calc(100% + ${line + gap}px)`;
  return (
    `<!doctype html><meta charset="utf-8"><style>` +
    `html,body{margin:0;background:#fff}` +
    `.f{position:relative;width:${job.width}px;height:${job.height}px;overflow:hidden}` +
    `img{display:block;width:${job.width}px;height:${job.height}px}` +
    `.b{position:absolute;box-sizing:border-box;border:${line}px solid;border-radius:${line}px;` +
    `box-shadow:0 0 0 ${ring}px #fff,inset 0 0 0 ${ring}px #fff}` +
    `.l{position:absolute;white-space:nowrap;` +
    `font:700 ${font}px/1 system-ui,sans-serif;color:#fff;padding:${padY}px ${padX}px;` +
    `border-radius:${line}px;box-shadow:0 0 0 2px #fff}` +
    `.above-start,.above-end{bottom:${off}}.below-start,.below-end{top:${off}}` +
    `.above-start,.below-start{left:-${line}px}.above-end,.below-end{right:-${line}px}` +
    `.right{left:${off};top:-${line}px}.left{right:${off};top:-${line}px}` +
    `.inside{left:0;top:0}` +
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
    // A copy that was written stays written: a context that fails to close changes nothing.
    (context) => Effect.tryPromise(() => context.close()).pipe(Effect.ignore),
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
