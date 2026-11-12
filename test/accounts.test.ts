import { NodeHttpServer, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Schema, Semaphore } from 'effect';
import { Headers, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { bestIconsFirst, type IconLink, stateOfSite } from '../src/browser-playwright/sign-in.js';
import { makeSignInApp, type SignInOutcome } from '../src/cli/sign-in.js';
import {
  AccountBook,
  Engine,
  needsSignIn,
  RENEW_GRACE_MS,
  type SavedAccount,
  sentTo,
  sessionExpired,
  type SignInBrowser,
  SITE_TITLE_MAX,
  siteIconType,
  siteTitle,
} from '../src/core/index.js';
import { JobSpec, type SignInInput } from '../src/schema/index.js';
import { AccountBookLocal } from '../src/store-local/index.js';
import { ReportRendererHtml, renderSignInPage } from '../src/report/index.js';
import { appName } from '../src/report/sign-in.js';
import { browserWith, NotifierSilent, storageAt, tempRoot } from './fakes.js';

const NOW = Date.parse('2026-11-11T12:00:00.000Z');

const saved = (
  overrides: {
    readonly origin?: string;
    readonly savedAt?: string;
    readonly expires?: number;
  } = {},
): SavedAccount => ({
  entry: {
    label: 'trial-user',
    about: 'On a trial',
    origin: overrides.origin ?? 'http://localhost:3000',
    savedAt: overrides.savedAt ?? '2026-11-01T12:00:00.000Z',
  },
  sessionPath: '/p/.screw-bugs/accounts/trial-user.json',
  sessionText: '{"cookies":[],"origins":[]}',
  session: {
    account: {
      label: 'trial-user',
      origin: overrides.origin ?? 'http://localhost:3000',
      savedAt: overrides.savedAt ?? '2026-11-01T12:00:00.000Z',
    },
    cookies: [{ name: 'sid', domain: 'localhost', expires: overrides.expires ?? -1 }],
    origins: [],
  },
});

describe('account rules', () => {
  it('keeps only the cookies the browser sends to the app', () => {
    expect(sentTo('https://app.acme.dev', 'app.acme.dev')).toBe(true);
    expect(sentTo('https://app.acme.dev', '.acme.dev')).toBe(true);
    expect(sentTo('https://app.acme.dev', 'api.acme.dev')).toBe(false);
    // The parent's host-only cookie goes to the parent alone.
    expect(sentTo('https://app.acme.dev', 'acme.dev')).toBe(false);
    expect(sentTo('https://acme.dev', 'acme.dev')).toBe(true);
    expect(sentTo('https://app.acme.dev', '.github.com')).toBe(false);
    // Hosts that only share a public suffix are other sites.
    expect(sentTo('https://shop.co.uk', 'login.co.uk')).toBe(false);
    expect(sentTo('https://me.github.io', 'other.github.io')).toBe(false);
    expect(sentTo('https://evilacme.dev', '.acme.dev')).toBe(false);
    expect(sentTo('http://localhost:3000', 'localhost')).toBe(true);
    expect(sentTo('http://127.0.0.1:3000', 'localhost')).toBe(false);
  });

  it('drops the cookies and storage of other sites from a saved session', () => {
    const cookie = (name: string, domain: string) => ({
      name,
      domain,
      value: 'v',
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax' as const,
    });
    const kept = stateOfSite(
      {
        cookies: [
          cookie('sid', 'app.acme.dev'),
          cookie('pref', '.acme.dev'),
          cookie('other', 'api.acme.dev'),
          cookie('parent', 'acme.dev'),
          cookie('user_session', 'github.com'),
        ],
        origins: [
          { origin: 'https://app.acme.dev', localStorage: [] },
          { origin: 'https://api.acme.dev', localStorage: [] },
          { origin: 'https://github.com', localStorage: [] },
        ],
      },
      'https://app.acme.dev',
    );
    expect(kept.cookies.map((c) => c.name)).toEqual(['sid', 'pref']);
    expect(kept.origins.map((o) => o.origin)).toEqual(['https://app.acme.dev']);
  });

  it('says when a job needs a person to sign in first', () => {
    const url = 'http://localhost:3000/dashboard';
    expect(needsSignIn('trial-user', url, undefined, NOW)).toEqual({ _tag: 'none' });
    expect(needsSignIn('trial-user', url, { ...saved(), session: undefined }, NOW)).toEqual({
      _tag: 'none',
    });
    expect(needsSignIn('trial-user', url, saved(), NOW)).toBeUndefined();
    expect(needsSignIn('trial-user', 'https://staging.acme.dev', saved(), NOW)).toEqual({
      _tag: 'origin',
      saved: 'http://localhost:3000',
    });
    // Every cookie expired: the browser would start with none of them.
    expect(needsSignIn('trial-user', url, saved({ expires: NOW / 1000 - 60 }), NOW)).toEqual({
      _tag: 'expired',
    });
    expect(
      needsSignIn('trial-user', url, saved({ expires: NOW / 1000 + 60 }), NOW),
    ).toBeUndefined();
    // `renew` asks once: a session saved just now is the one it asked for.
    const renew = { label: 'trial-user', renew: true };
    expect(needsSignIn(renew, url, saved(), NOW)).toEqual({ _tag: 'renew' });
    const justNow = new Date(NOW - RENEW_GRACE_MS / 2).toISOString();
    expect(needsSignIn(renew, url, saved({ savedAt: justNow }), NOW)).toBeUndefined();
  });

  it("reads the app's title and icon type as the live view shows them", () => {
    expect(siteTitle('  Acme\n  Dashboard ')).toBe('Acme Dashboard');
    expect(siteTitle(' \n ')).toBeUndefined();
    expect(siteTitle('x'.repeat(200))).toHaveLength(SITE_TITLE_MAX);
    expect(siteIconType('image/PNG; charset=binary')).toBe('image/png');
    expect(siteIconType('image/svg+xml')).toBe('image/svg+xml');
    expect(siteIconType('text/html')).toBeUndefined();
    expect(siteIconType(undefined)).toBeUndefined();
  });

  it('tries the sharpest icon first: SVG, then the largest, then touch icons', () => {
    const link = (href: string, extra: Partial<IconLink> = {}): IconLink => ({
      rel: 'icon',
      href,
      type: '',
      sizes: '',
      ...extra,
    });
    const order = bestIconsFirst([
      link('/apple.png', { rel: 'apple-touch-icon', sizes: '180x180' }),
      link('/favicon.ico', { sizes: '32x32' }),
      link('/favicon-16.png', { sizes: '16x16' }),
      link('/big.png', { sizes: '192x192' }),
      link('/favicon.svg', { type: 'image/svg+xml' }),
      link('/other.png'),
    ]).map((each) => each.href);
    expect(order).toEqual([
      '/favicon.svg',
      '/big.png',
      '/favicon.ico',
      '/favicon-16.png',
      '/other.png',
      '/apple.png',
    ]);
  });

  it('a session with no cookies has not expired', () => {
    expect(sessionExpired({ cookies: [] }, NOW)).toBe(false);
  });

  it('a job takes a label, or a label with what kind of user it is', () => {
    const decode = Schema.decodeUnknownSync(JobSpec);
    expect(decode({ version: 1, url: 'https://a.dev', account: 'trial-user' }).account).toBe(
      'trial-user',
    );
    expect(
      decode({
        version: 1,
        url: 'https://a.dev',
        account: { label: 'paid-user', about: 'Pro plan, paying monthly', renew: true },
      }).account,
    ).toEqual({ label: 'paid-user', about: 'Pro plan, paying monthly', renew: true });
    expect(() => decode({ version: 1, url: 'https://a.dev', account: 'Trial User' })).toThrow();
    expect(() =>
      decode({ version: 1, url: 'https://a.dev', account: { label: 'a', about: 'x\ny' } }),
    ).toThrow();
  });
});

layer(NodeServices.layer)('account book on disk', (it) => {
  it.effect('saves, lists, finds and removes accounts, with private session files', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* Effect.gen(function* () {
        const book = yield* AccountBook;
        expect(yield* book.list).toEqual([]);
        expect(yield* book.find('trial-user')).toBeUndefined();
        const entry = {
          label: 'trial-user',
          about: 'On a trial',
          origin: 'http://localhost:3000',
          savedAt: '2026-11-11T12:00:00.000Z',
        };
        yield* book.save(
          entry,
          JSON.stringify({
            cookies: [{ name: 'sid', domain: 'localhost', expires: -1 }],
            origins: [],
          }),
        );
        expect(book.file).toBe(path.join(root, '.screw-bugs', 'accounts.json'));
        expect(yield* book.list).toEqual([entry]);
        const found = yield* book.find('trial-user');
        expect(found?.entry).toEqual(entry);
        expect(found?.session?.cookies).toHaveLength(1);
        const session = path.join(root, '.screw-bugs', 'accounts', 'trial-user.json');
        expect(found?.sessionPath).toBe(session);
        // The text a run starts from is the file as it was read, not a path read again later.
        expect(found?.sessionText).toBe(yield* fs.readFileString(session));
        if (path.sep === '/') {
          expect((yield* fs.stat(session)).mode & 0o777).toBe(0o600);
          expect((yield* fs.stat(path.dirname(session))).mode & 0o777).toBe(0o700);
        }
        // The list never holds the session.
        expect(yield* fs.readFileString(book.file)).not.toContain('sid');
        // The data folder ignores itself, so none of it is committed.
        expect(yield* fs.readFileString(path.join(root, '.screw-bugs', '.gitignore'))).toBe('*\n');
        // Saving again replaces it.
        yield* book.save({ ...entry, about: 'Trial ended' }, '{"cookies":[],"origins":[]}');
        expect((yield* book.list).map((a) => a.about)).toEqual(['Trial ended']);
        // A list behind its session (its write failed, or another process is mid-save): where
        // and when come from the session file, written with it.
        yield* book.save(
          { ...entry, origin: 'https://staging.acme.dev', savedAt: '2026-11-11T13:00:00.000Z' },
          '{"cookies":[],"origins":[]}',
        );
        yield* fs.writeFileString(book.file, JSON.stringify({ version: 1, accounts: [entry] }));
        const behind = yield* book.find('trial-user');
        expect(behind?.entry.origin).toBe('https://staging.acme.dev');
        expect(behind?.entry.savedAt).toBe('2026-11-11T13:00:00.000Z');
        expect(behind?.session?.account.origin).toBe('https://staging.acme.dev');
        expect(yield* book.remove('trial-user')).toBe(true);
        expect(yield* book.list).toEqual([]);
        expect(yield* fs.exists(session)).toBe(false);
        expect(yield* book.remove('trial-user')).toBe(false);
      }).pipe(Effect.provide(AccountBookLocal(root)));
    }).pipe(Effect.scoped),
  );
});

/** A browser that records the inputs it gets and gives one frame. */
const fakeLive = (inputs: Array<SignInInput>): SignInBrowser => ({
  site: { title: 'Acme <Dashboard>', icons: [] },
  frame: (after) =>
    Effect.succeed(
      after < 1
        ? { seq: 1, jpeg: 'AAAA', width: 1280, height: 800, url: 'http://localhost:3000/login' }
        : undefined,
    ),
  input: (input) =>
    Effect.sync(() => {
      inputs.push(input);
      // A key the browser cannot press, to see the failure reach the page.
      return !(input.type === 'key' && input.key === 'Unplayable');
    }),
  save: (origin) => Effect.succeed(`{"cookies":[],"origins":[{"origin":"${origin}"}]}`),
});

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:41500';

layer(NodeServices.layer)('sign-in server', (it) => {
  const setup = Effect.gen(function* () {
    const inputs: Array<SignInInput> = [];
    const saves: Array<string> = [];
    const done = yield* Deferred.make<SignInOutcome>();
    /** Holds the browser's save until opened, for a cancel to arrive meanwhile. */
    const gate = yield* Deferred.make<void>();
    yield* Deferred.succeed(gate, undefined);
    let held: Deferred.Deferred<void> = gate;
    const holdSaves = Effect.gen(function* () {
      held = yield* Deferred.make<void>();
      return held;
    });
    const app = makeSignInApp({
      token: TOKEN,
      hosts: new Set([HOST]),
      request: {
        label: 'trial-user',
        about: 'On a trial',
        origin: 'http://localhost:3000',
        url: 'http://localhost:3000/',
      },
      live: {
        ...fakeLive(inputs),
        save: (origin) => Deferred.await(held).pipe(Effect.andThen(fakeLive(inputs).save(origin))),
      },
      site: { title: 'Acme <Dashboard>', icon: 'data:image/png;base64,iVBORw0KGgo=' },
      done,
      lock: yield* Semaphore.make(1),
      privateFile: true,
      seen: Effect.void,
      save: (session) => Effect.sync(() => void saves.push(session)),
    });
    const call = (
      route: string,
      options: {
        readonly method?: string;
        readonly headers?: Record<string, string>;
        readonly body?: string;
      } = {},
    ) =>
      Effect.gen(function* () {
        const method = options.method ?? 'GET';
        const request = HttpServerRequest.fromWeb(
          new Request(`http://${HOST}${route}`, {
            method,
            ...(options.body !== undefined ? { body: options.body } : {}),
          }),
        ).modify({
          headers: Headers.fromInput({
            host: HOST,
            ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
            ...options.headers,
          }),
        });
        const response = yield* app.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        );
        const web = HttpServerResponse.toWeb(response);
        return {
          status: web.status,
          headers: web.headers,
          text: yield* Effect.promise(() => web.text()),
        };
      }).pipe(Effect.provide(NodeHttpServer.layerHttpServices));
    return { inputs, saves, done, call, holdSaves };
  });

  it.effect('serves the live view only under its token and to its own host', () =>
    Effect.gen(function* () {
      const { call } = yield* setup;
      const page = yield* call(`/${TOKEN}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      expect(page.headers.get('content-security-policy')).toContain("connect-src 'self'");
      expect(page.headers.get('x-frame-options')).toBe('DENY');
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      expect(page.text).toContain('Sign in as trial-user');
      expect(page.text).toContain('On a trial');
      // It opens on what is going to happen, before any browser shows.
      expect(page.text).toContain('<body class="intro">');
      // It names the app as the sign-in browser read it: its title (escaped) and icon.
      expect(page.text).toContain('>Acme &lt;Dashboard&gt;</h1>');
      expect(appName('screw-bugs Cloud: share reports with a link')).toBe('screw-bugs Cloud');
      expect(appName('Sign in to GitHub · GitHub')).toBe('Sign in to GitHub');
      expect(appName('Acme | Dashboard')).toBe('Acme');
      expect(appName('X - Dashboard')).toBe('X - Dashboard');
      expect(appName('Plain')).toBe('Plain');
      expect(page.text).toContain('<p class="origin">http://localhost:3000</p>');
      expect(page.text).toContain('Your coding agent wants to test this app signed in as');
      expect(page.text).toContain('<title>Sign in to Acme &lt;Dashboard&gt; as trial-user');
      expect(page.text).toContain('<link rel="icon" href="data:image/png;base64,iVBORw0KGgo=" />');
      // Without them, the origin; and an icon that is not an image data URL is never put in.
      const plain = renderSignInPage({
        label: 'trial-user',
        about: undefined,
        origin: 'http://localhost:3000',
        privateFile: true,
        site: { title: undefined, icon: 'javascript:alert(1)' },
      });
      expect(plain).toContain('>localhost:3000</h1>');
      // Its own icon in the tab then: screw-bugs'.
      expect(plain).toMatch(/<link\s+rel="icon"\s+type="image\/svg\+xml"/);
      expect(plain).toContain('<title>Sign in to localhost:3000 as trial-user');
      expect(plain).not.toContain('javascript:');
      expect(page.text).toContain('.screw-bugs/accounts/trial-user.json');
      expect(page.text).toContain('id="start"');
      expect(page.text).toContain('readable only by you');
      expect(
        renderSignInPage({
          label: 'trial-user',
          about: undefined,
          origin: 'http://localhost:3000',
          privateFile: false,
        }),
      ).toContain('on Windows, screw-bugs cannot make the file private to you');
      // Start asks first whether the sign-in is still open.
      expect((yield* call(`/${TOKEN}/status`)).status).toBe(204);
      expect((yield* call(`/${'b'.repeat(64)}/`)).status).toBe(404);
      expect((yield* call('/')).status).toBe(404);
      expect((yield* call(`/${TOKEN}/`, { headers: { host: 'evil.test:41500' } })).status).toBe(
        403,
      );
      expect((yield* call(`/${TOKEN}`)).status).toBe(302);
    }),
  );

  it.effect('gives the next frame, then 204 when none came', () =>
    Effect.gen(function* () {
      const { call } = yield* setup;
      const first = yield* call(`/${TOKEN}/frame?after=0`);
      expect(first.status).toBe(200);
      expect(JSON.parse(first.text)).toMatchObject({ seq: 1, jpeg: 'AAAA', width: 1280 });
      expect((yield* call(`/${TOKEN}/frame?after=1`)).status).toBe(204);
    }),
  );

  it.effect('plays inputs, and refuses posts from other pages', () =>
    Effect.gen(function* () {
      const { call, inputs } = yield* setup;
      const body = JSON.stringify([
        { type: 'mouse', kind: 'down', x: 10, y: 20, button: 'left', clickCount: 1 },
        { type: 'text', text: 'ada@example.com' },
        { type: 'key', key: 'Enter', modifiers: [] },
      ]);
      expect((yield* call(`/${TOKEN}/input`, { method: 'POST', body })).status).toBe(204);
      expect(inputs.map((i) => i.type)).toEqual(['mouse', 'text', 'key']);
      const cross = yield* call(`/${TOKEN}/input`, {
        method: 'POST',
        body,
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      expect(cross.status).toBe(403);
      const otherOrigin = yield* call(`/${TOKEN}/input`, {
        method: 'POST',
        body,
        headers: { origin: 'http://evil.test' },
      });
      expect(otherOrigin.status).toBe(403);
      const form = yield* call(`/${TOKEN}/input`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'text/plain' },
      });
      expect(form.status).toBe(403);
      expect(
        (yield* call(`/${TOKEN}/input`, { method: 'POST', body: '[{"type":"eval"}]' })).status,
      ).toBe(400);
      expect(inputs).toHaveLength(3);
      const unplayable = yield* call(`/${TOKEN}/input`, {
        method: 'POST',
        body: JSON.stringify([{ type: 'key', key: 'Unplayable', modifiers: [] }]),
      });
      expect(unplayable.status).toBe(502);
    }),
  );

  it.effect('saves the session once, then every route says it ended', () =>
    Effect.gen(function* () {
      const { call, saves, done } = yield* setup;
      const saved = yield* call(`/${TOKEN}/save`, { method: 'POST', body: '{}' });
      expect(saved.status).toBe(200);
      expect(saves).toEqual(['{"cookies":[],"origins":[{"origin":"http://localhost:3000"}]}']);
      expect(yield* Deferred.await(done)).toBe('saved');
      expect((yield* call(`/${TOKEN}/`)).status).toBe(410);
      expect((yield* call(`/${TOKEN}/status`)).status).toBe(410);
      expect((yield* call(`/${TOKEN}/frame?after=0`)).status).toBe(410);
      expect((yield* call(`/${TOKEN}/save`, { method: 'POST', body: '{}' })).status).toBe(410);
      expect(saves).toHaveLength(1);
    }),
  );

  it.effect('a cancel waits for a save in progress, and a save after a cancel saves nothing', () =>
    Effect.gen(function* () {
      const first = yield* setup;
      const gate = yield* first.holdSaves;
      const saving = yield* Effect.forkChild(
        first.call(`/${TOKEN}/save`, { method: 'POST', body: '{}' }),
      );
      yield* Effect.yieldNow;
      const cancelling = yield* Effect.forkChild(
        first.call(`/${TOKEN}/cancel`, { method: 'POST', body: '{}' }),
      );
      yield* Effect.yieldNow;
      expect(yield* Deferred.isDone(first.done)).toBe(false);
      yield* Deferred.succeed(gate, undefined);
      expect((yield* Fiber.join(saving)).status).toBe(200);
      expect((yield* Fiber.join(cancelling)).status).toBe(410);
      expect(yield* Deferred.await(first.done)).toBe('saved');
      expect(first.saves).toHaveLength(1);

      const second = yield* setup;
      expect((yield* second.call(`/${TOKEN}/cancel`, { method: 'POST', body: '{}' })).status).toBe(
        200,
      );
      expect((yield* second.call(`/${TOKEN}/save`, { method: 'POST', body: '{}' })).status).toBe(
        410,
      );
      expect(second.saves).toEqual([]);
    }),
  );

  it.effect('cancels without saving', () =>
    Effect.gen(function* () {
      const { call, saves, done } = yield* setup;
      expect((yield* call(`/${TOKEN}/cancel`, { method: 'POST', body: '{}' })).status).toBe(200);
      expect(yield* Deferred.await(done)).toBe('cancelled');
      expect(saves).toEqual([]);
    }),
  );
});

layer(NodeServices.layer)('runs with and without an account', (it) => {
  it.effect('a job without an account starts signed out, even with accounts saved', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const log: Array<string> = [];
      const session = JSON.stringify({ cookies: [], origins: [] });
      yield* Effect.gen(function* () {
        yield* (yield* AccountBook).save(
          {
            label: 'paid-user',
            origin: 'https://a.dev',
            savedAt: new Date().toISOString(),
          },
          session,
        );
        const engine = yield* Engine;
        const signedOut = yield* engine.awaitRun(
          yield* engine.startRun({ version: 1, url: 'https://a.dev/' }),
        );
        expect(signedOut.sessions?.[0]?.account).toBeUndefined();
        expect(log.filter((line) => line.startsWith('session '))).toEqual([]);

        const signedIn = yield* engine.awaitRun(
          yield* engine.startRun({ version: 1, url: 'https://a.dev/', account: 'paid-user' }),
        );
        expect(signedIn.sessions?.[0]?.account).toBe('paid-user');
        const started = log.filter((line) => line.startsWith('session '));
        expect(started).toHaveLength(1);
        expect(JSON.parse(started[0]!.slice('session '.length)).account.label).toBe('paid-user');
      }).pipe(
        Effect.provide(
          Engine.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                browserWith({}, log),
                storageAt(root),
                AccountBookLocal(root),
                NotifierSilent,
                ReportRendererHtml,
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped),
  );
});
