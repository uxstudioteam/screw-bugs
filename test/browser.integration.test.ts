import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Layer, Path } from 'effect';
import { devices } from 'playwright-core';
import { BrowserPlaywright, deviceLabel, MOBILE_DEVICE } from '../src/browser-playwright/index.js';
import { Browser, Engine } from '../src/core/index.js';
import { ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';

const pages: Record<string, string> = {
  '/': `<!doctype html><title>Fixture</title>
    <h1>Welcome to the fixture</h1>
    <form action="/dashboard">
      <label for="email">Email</label><input id="email" name="email">
      <button type="submit">Sign in</button>
    </form>`,
  '/dashboard': `<!doctype html><title>Dashboard</title><p>Signed in</p>`,
  // Links to error pages, and things that must not count as one: a hash link, a missing image
  // and a failing fetch.
  '/links': `<!doctype html><title>Links</title>
    <a href="/missing">Broken</a> <a href="/moved">Moved</a> <a href="/slow-missing">Slow</a>
    <a href="#more">More</a> <a href="/dashboard">Dashboard</a>
    <img src="/missing.png" alt="">
    <form action="/missing"><label>Search <input name="q"></label></form>
    <p id="more">More below</p>
    <script>fetch('/api/missing')</script>`,
  '/agent': `<!doctype html><title>Agent</title>
    <meta name="viewport" content="width=device-width">
    <p id="agent"></p>
    <script>
      document.getElementById('agent').textContent = [
        navigator.userAgent,
        navigator.maxTouchPoints > 0 ? 'has-touch' : 'no-touch',
        'width-' + innerWidth,
      ].join(' ');
    </script>`,
};

const serve = () =>
  new Promise<Server>((resolve) => {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://x').pathname;
      if (path === '/moved') {
        response.writeHead(302, { location: '/missing' });
        return response.end();
      }
      const html = pages[path];
      const send = () => {
        response.writeHead(html ? 200 : 404, { 'content-type': 'text/html' });
        response.end(html ?? '<p>Not found</p>');
      };
      if (path === '/slow-missing') setTimeout(send, 500);
      else send();
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });

describe('mobile device profile', () => {
  it('is an iPhone Playwright knows', () => {
    const profile = devices[MOBILE_DEVICE];
    expect(MOBILE_DEVICE).toMatch(/^iPhone /);
    expect(profile?.userAgent).toContain('iPhone');
    expect(profile?.hasTouch).toBe(true);
  });

  it('is what reports call the mobile device', () => {
    expect(deviceLabel('mobile')).toBe(`${MOBILE_DEVICE} (Chromium)`);
    expect(deviceLabel('desktop')).toBe('Desktop');
  });
});

// Skipped, not failed, on machines without a browser: doctor is the place that reports that.
const found = await Effect.runPromise(
  Effect.gen(function* () {
    return yield* (yield* Browser).detect;
  }).pipe(
    Effect.provide(BrowserPlaywright),
    Effect.orElseSucceed(() => undefined),
  ),
);
if (!found) {
  console.warn(
    'Skipping the real-browser test: no Chrome, Edge or Playwright Chromium could be launched.',
  );
}

describe.skipIf(!found)('a real run in a real browser', () => {
  let server: Server;
  let url: string;
  beforeAll(async () => {
    server = await serve();
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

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
          ]);
          const reason = (id: string) => ledger.cases.find((c) => c.id === id)?.reason;
          expect(reason('missing')).toContain('HTTP 404');
          expect(reason('broken-link')).toBe(
            'Step 2 (click link "Broken"): The page it opened returned HTTP 404.',
          );
          for (const id of ['redirect', 'slow'])
            expect(reason(id)).toMatch(/^Step 2 \(click link .*HTTP 404\.$/);
          expect(reason('enter')).toBe(
            'Step 3 (press Enter): The page it opened returned HTTP 404.',
          );
          expect(reason('no-button')).toContain('No visible element matched text');

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          expect(yield* engine.status(jobId)).toEqual(ledger);
          for (const file of [
            'job.json',
            'ledger.json',
            ...ledger.cases.flatMap((c) => c.evidence),
          ])
            yield* fs.access(path.join(dir, file));
          expect(ledger.cases[0]?.evidence).toEqual(['evidence/login-dashboard.png']);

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
});
