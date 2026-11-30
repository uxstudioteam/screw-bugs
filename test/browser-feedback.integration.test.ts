import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Effect, FileSystem, Path, Schema } from 'effect';
import type { Page, Route } from 'playwright-core';
import {
  AssetBaseUrl,
  type RenderOptions,
  renderHtmlReport,
  renderWalkthrough,
} from '../src/report/index.js';
import {
  type CaseLedger,
  type JobRecord,
  ReportFeedback,
  reportBundleOf,
} from '../src/schema/index.js';
import { tempRoot } from './fakes.js';
import { found } from './browser-fixture.js';
import { launched } from './browser-input.js';
import { withoutGoogleFonts } from './web-fonts.js';

// The Feedback button of the report and the walkthrough in a real browser: write, point at a part
// of the page, send. Cloud is stood in for by Playwright's route on the page's feedback origin, so
// the request is real (the page's policy and CORS apply) but never leaves the machine. Page code
// is text: the project has no DOM types.

const ORIGIN = 'http://127.0.0.1:9';

const job: JobRecord = {
  jobId: '20261103-101500-ab12' as never,
  createdAt: '2026-11-03T10:15:00.000Z',
  spec: {
    version: 1,
    url: 'https://example.test/',
    cases: [
      { id: 'note', title: 'Adding a note', steps: [{ action: 'scroll', by: 100 }] },
      { id: 'saved', title: 'The note shows in the list', steps: [{ action: 'scroll', by: 100 }] },
    ],
  },
};

const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  sessions: [{ number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' }],
  cases: [
    {
      id: 'note',
      title: 'Adding a note',
      status: 'passed',
      session: 1,
      startMs: 100,
      endMs: 900,
      steps: [{ index: 1, startMs: 100, endMs: 400 }],
      evidence: [],
    },
    {
      id: 'saved',
      title: 'The note shows in the list',
      status: 'failed',
      reason: 'The text did not appear.',
      session: 1,
      startMs: 1000,
      endMs: 1900,
      steps: [{ index: 1, startMs: 1000, endMs: 1400 }],
      evidence: [],
    },
  ],
};

const bundle = reportBundleOf(job, ledger);

interface Sent {
  readonly bodies: Array<unknown>;
  readonly credentials: Array<boolean>;
  readonly referers: Array<string | undefined>;
}

/** Stands in for Cloud: takes the posts (and their preflights) to the feedback endpoint. */
const cloud = async (page: Page, reply: { status: number; body: string }): Promise<Sent> => {
  const sent: Sent = { bodies: [], credentials: [], referers: [] };
  await page.route(`${ORIGIN}/api/report-feedback`, async (route: Route) => {
    const request = route.request();
    const origin = request.headers()['origin'] ?? '*';
    const cors = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    sent.bodies.push(JSON.parse(request.postData() ?? 'null'));
    sent.credentials.push('cookie' in request.headers());
    sent.referers.push(request.headers()['referer']);
    return route.fulfill({
      status: reply.status,
      headers: { ...cors, 'content-type': 'application/json' },
      body: reply.body,
    });
  });
  return sent;
};

/** Polls `state` in the page until `check` holds, at most 10 s. */
const until = async <S>(page: Page, state: string, check: (s: S) => boolean) => {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const now = await page.evaluate<S>(state);
    if (check(now)) return now;
    if (performance.now() > deadline)
      throw new Error(`The page did not get there within 10 s: ${JSON.stringify(now)}`);
    await page.waitForTimeout(50);
  }
};

const popover = `(() => {
  const f = document.getElementById('fb');
  return {
    open: !f.hidden,
    done: !f.querySelector('.fb-done').hidden,
    picks: [...f.querySelectorAll('.fb-chip .fb-name')].map((e) => e.textContent),
    lines: document.querySelectorAll('#fb-lines .fb-line').length,
    error: f.querySelector('.fb-err').hidden ? '' : f.querySelector('.fb-err').textContent,
    current: (document.querySelector('.t-row.on') || { dataset: {} }).dataset.case || '',
  };
})()`;

interface Popover {
  readonly open: boolean;
  readonly done: boolean;
  readonly picks: ReadonlyArray<string>;
  readonly lines: number;
  readonly error: string;
  readonly current: string;
}

/** Writes the page with `options` to a run folder and opens it from disk. */
const opened = (kind: 'report' | 'walkthrough', options: RenderOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* tempRoot;
    yield* fs.writeFileString(path.join(dir, 'report.html'), renderHtmlReport(bundle, options));
    yield* fs.writeFileString(
      path.join(dir, 'walkthrough.html'),
      renderWalkthrough(bundle, options),
    );
    return `file://${path.join(dir, `${kind}.html`)}`;
  });

describe.skipIf(!found)('the Feedback button in a real browser', () => {
  it.live(
    'a local report: points at parts of both pages without acting on them, sends anonymously, and clears the draft',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        const url = yield* opened('report', { feedback: { origin: ORIGIN } });
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          const sent = await cloud(page, { status: 201, body: '{"id":"f1"}' });
          await page.goto(url);
          await page.locator('#fb-open').click();
          await page.locator('.fb-msg').fill('The failed case is hard to find.');
          await page.locator('.fb-pick').click();
          const picking = await page.evaluate<boolean>(
            `!document.getElementById('fb-bar').hidden && document.getElementById('fb').hidden`,
          );
          // The click picks what is under it (the row's title) and does nothing else.
          await page.locator('.t-row[data-case="saved"]').click();
          // Outlined and numbered on the page while the popover is up.
          const picked = await until<Popover>(
            page,
            popover,
            (s) => s.open && s.picks.length === 1 && s.lines === 1,
          );
          // The draft is kept while the page reloads.
          await page.reload();
          await page.locator('#fb-open').click();
          const kept = await until<Popover>(page, popover, (s) => s.open);
          const message = await page.locator('.fb-msg').inputValue();
          // The local Share button (shown when served over http:) links to its run: picked, it
          // goes without the link, and nothing picked names the job.
          await page.evaluate(`document.querySelector('a.share-btn').hidden = false`);
          await page.locator('.fb-pick').click();
          // Its padding, so the link itself is picked.
          await page.locator('a.share-btn').click({ position: { x: 10, y: 16 } });
          await until<Popover>(page, popover, (s) => s.picks.length === 2);
          // The draft follows to the walkthrough, where a step is picked too, and is sent there.
          await page.goto(url.replace('report.html', 'walkthrough.html'));
          await page.locator('#fb-open').click();
          await page.locator('.fb-pick').click();
          await page.locator('#wt-saved-1 .wt-text').click();
          await until<Popover>(page, popover, (s) => s.picks.length === 3);
          await page.locator('.fb-form .fb-send').click();
          const done = await until<Popover>(page, popover, (s) => s.done);
          await page.locator('.fb-more').click();
          const after = await page.evaluate<{ message: string; stored: string | null }>(
            `({ message: document.querySelector('.fb-msg').value, stored: localStorage.getItem('screw-bugs-feedback:${job.jobId}') })`,
          );
          return { errors, sent, picking, picked, kept, message, done, after };
        });
        expect(result.errors).toEqual([]);
        expect(result.picking).toBe(true);
        expect(result.picked.picks).toEqual(['span “The note shows in the list : Failed”']);
        expect(result.picked.lines).toBe(1);
        // A click on the row would have made its case the current one.
        expect(result.picked.current).toBe('note');
        expect(result.kept.picks).toHaveLength(1);
        expect(result.message).toBe('The failed case is hard to find.');
        expect(result.sent.bodies).toHaveLength(1);
        expect(result.sent.credentials).toEqual([false]);
        const body = Schema.decodeUnknownSync(ReportFeedback)(result.sent.bodies[0]);
        expect(body.message).toBe('The failed case is hard to find.');
        // A local page says nothing of where it is or which run.
        expect(body.page).toEqual({ kind: 'walkthrough', hosted: false });
        expect(JSON.stringify(body)).not.toContain(job.jobId);
        expect(JSON.stringify(body)).not.toContain('file://');
        expect(JSON.stringify(body)).not.toContain('/.screw-bugs/share');
        // Each pick says the page it was picked on.
        expect(body.targets.map((t) => t.page)).toEqual(['report', 'report', 'walkthrough']);
        expect(body.targets[1]!.html).toContain('class="share-btn"');
        const [target] = body.targets;
        expect(target!.tag).toBe('span');
        expect(target!.selector).toContain('[data-case="saved"]');
        expect(target!.text).toContain('The note shows in the list');
        expect(target!).not.toHaveProperty('part');
        expect(result.done.done).toBe(true);
        expect(result.after).toEqual({ message: '', stored: null });
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'served by a report server, on a phone: a tap picks, and the post names no page address',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const browser = yield* launched;
        const url = yield* opened('report', { feedback: { origin: ORIGIN } });
        const html = yield* fs.readFileString(url.slice('file://'.length));
        const result = yield* Effect.tryPromise(async () => {
          const context = await browser.newContext({
            viewport: { width: 390, height: 800 },
            hasTouch: true,
            isMobile: true,
          });
          const page = await context.newPage();
          await withoutGoogleFonts(page);
          // As the report server serves it, on a tailnet name.
          const served = `http://pop-os.test:41000/.screw-bugs/runs/${job.jobId}/report.html`;
          await page.route(served, (route) =>
            route.fulfill({ status: 200, contentType: 'text/html', body: html }),
          );
          const sent = await cloud(page, { status: 201, body: '{}' });
          await page.goto(served);
          await page.locator('#fb-open').tap();
          await page.locator('.fb-msg').fill('On a phone.');
          // Text on the page that names where it is served (as the link button's warning does).
          await page.evaluate(
            `(() => {
              const t = document.querySelector('.t-row[data-case="saved"] .t-title');
              t.textContent = 'Only on devices that reach ' + location.host;
              // An attribute holding it, which a selector would otherwise name the part by.
              t.setAttribute('aria-label', 'Open at ' + location.host);
              // And an ID (a case ID can be any name), which a selector would start from.
              t.id = 'at-' + location.hostname;
            })()`,
          );
          await page.locator('.fb-pick').tap();
          await page.locator('.t-row[data-case="saved"] .t-title').tap();
          const picked = await until<Popover>(page, popover, (s) => s.open && s.picks.length === 1);
          await page.locator('.fb-form .fb-send').tap();
          await until<Popover>(page, popover, (s) => s.done);
          await context.close();
          return { picked, sent };
        });
        expect(result.picked.current).toBe('note');
        expect(result.sent.referers).toEqual([undefined]);
        const body = JSON.stringify(result.sent.bodies[0]);
        expect(body).not.toContain('pop-os');
        expect(body).not.toContain(job.jobId);
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'tabs share the draft: a clear empties both, a send keeps what another tab wrote meanwhile',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        const url = yield* opened('report', { feedback: { origin: ORIGIN } });
        const result = yield* Effect.tryPromise(async () => {
          const context = await browser.newContext();
          const [one, two] = [await context.newPage(), await context.newPage()];
          for (const page of [one, two]) {
            await withoutGoogleFonts(page);
            await page.goto(url);
            await page.locator('#fb-open').click();
          }
          await one.locator('.fb-msg').fill('Draft');
          const shared = await until<string>(
            two,
            `document.querySelector('.fb-msg').value`,
            (v) => v === 'Draft',
          );
          await one.locator('.fb-clear').click();
          const cleared = await until<string>(
            two,
            `document.querySelector('.fb-msg').value`,
            (v) => v === '',
          );
          // Tab one sends; Cloud answers only once tab two has written something new: first a
          // success, then a refusal.
          let answer = () => {};
          let answered = new Promise<void>((resolve) => {
            answer = resolve;
          });
          let status = 201;
          await context.route(`${ORIGIN}/api/report-feedback`, async (route) => {
            const cors = {
              'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
              'access-control-allow-headers': 'content-type',
            };
            if (route.request().method() === 'OPTIONS')
              return route.fulfill({ status: 204, headers: cors });
            await answered;
            return route.fulfill({ status, headers: cors, body: '{}' });
          });
          await one.locator('.fb-msg').fill('First');
          await until<string>(two, `document.querySelector('.fb-msg').value`, (v) => v === 'First');
          await one.locator('.fb-form .fb-send').click();
          await until<boolean>(one, `document.querySelector('.fb-msg').readOnly`, (v) => v);
          await two.locator('.fb-msg').fill('Second');
          answer();
          await until<Popover>(one, popover, (s) => s.done);
          const kept = await two.evaluate<string>(`document.querySelector('.fb-msg').value`);
          const stored = await one.evaluate<string | null>(
            `localStorage.getItem('screw-bugs-feedback:${job.jobId}')`,
          );
          // A refused send also takes up what another tab wrote meanwhile.
          answered = new Promise<void>((resolve) => {
            answer = resolve;
          });
          status = 500;
          await one.locator('.fb-more').click();
          await until<string>(
            one,
            `document.querySelector('.fb-msg').value`,
            (v) => v === 'Second',
          );
          await one.locator('.fb-form .fb-send').click();
          await until<boolean>(one, `document.querySelector('.fb-msg').readOnly`, (v) => v);
          await two.locator('.fb-msg').fill('Third');
          answer();
          const refused = await until<Popover>(one, popover, (s) => s.error !== '');
          const after = await until<string>(
            one,
            `document.querySelector('.fb-msg').value`,
            (v) => v === 'Third',
          );
          await context.close();
          return {
            shared,
            cleared,
            kept,
            stored: stored === null ? null : JSON.parse(stored).m,
            refused: refused.done,
            after,
          };
        });
        expect(result).toEqual({
          shared: 'Draft',
          cleared: '',
          kept: 'Second',
          stored: 'Second',
          refused: false,
          after: 'Third',
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live('a refused send keeps the draft where the browser will not store it', () =>
    Effect.gen(function* () {
      const browser = yield* launched;
      const url = yield* opened('report', { feedback: { origin: ORIGIN } });
      const result = yield* Effect.tryPromise(async () => {
        const page = await browser.newPage();
        await withoutGoogleFonts(page);
        // Storage full: every write is refused.
        await page.addInitScript(`Storage.prototype.setItem = function () {
          throw new DOMException('Full', 'QuotaExceededError');
        }`);
        await cloud(page, { status: 500, body: '{}' });
        await page.goto(url);
        await page.locator('#fb-open').click();
        await page.locator('.fb-msg').fill('Kept here.');
        await page.locator('.fb-form .fb-send').click();
        await until<Popover>(page, popover, (s) => s.error !== '');
        return page.locator('.fb-msg').inputValue();
      });
      expect(result).toBe('Kept here.');
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    'a hosted walkthrough with metadata: the pick says its case and step, cookies go along, and a refusal shows',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        const assetBaseUrl = Schema.decodeUnknownSync(AssetBaseUrl)(
          'https://media.screwbugs.dev/abc123/',
        );
        const url = yield* opened('walkthrough', {
          assetBaseUrl,
          share: false,
          metadata: true,
          feedback: { origin: ORIGIN, credentials: true },
        });
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
          const errors: Array<string> = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await withoutGoogleFonts(page);
          await page.route('https://media.screwbugs.dev/**', (route) => route.abort());
          const sent = await cloud(page, {
            status: 429,
            body: '{"message":"That’s a lot of feedback in an hour."}',
          });
          await page.goto(url);
          await page.locator('#fb-open').click();
          await page.locator('.fb-msg').fill('Step names are cut.');
          await page.locator('.fb-pick').click();
          await page.locator('#wt-saved-1 .wt-text').click();
          await until<Popover>(page, popover, (s) => s.open && s.picks.length === 1);
          // A part of the player, before any session switch: its session and time go too.
          await page.locator('.fb-pick').click();
          await page.locator('#wt-url').click();
          await until<Popover>(page, popover, (s) => s.open && s.picks.length === 2);
          await page.locator('.fb-form .fb-send').click();
          const refused = await until<Popover>(page, popover, (s) => s.error !== '');
          const message = await page.locator('.fb-msg').inputValue();
          return { errors, sent, refused, message };
        });
        expect(result.errors).toEqual([]);
        expect(result.sent.bodies).toHaveLength(1);
        const body = Schema.decodeUnknownSync(ReportFeedback)(result.sent.bodies[0]);
        // Opened from disk here, so no https address to give.
        expect(body.page).toMatchObject({ kind: 'walkthrough', hosted: true });
        expect(body.targets[0]!.part).toMatchObject({ case: 'saved', step: '1' });
        expect(body.targets[1]!.part).toEqual({ session: '1', time: 0 });
        // Cloud's refusal is shown, and the draft stays.
        expect(result.refused.error).toBe('That’s a lot of feedback in an hour.');
        expect(result.refused.done).toBe(false);
        expect(result.message).toBe('Step names are cut.');
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
});
