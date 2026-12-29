import { NodeHttpClient, NodeHttpServer, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import {
  ConfigProvider,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Scope,
} from 'effect';
import { TestClock } from 'effect/testing';
import { createHash } from 'node:crypto';
import { Agent, createServer, request as httpRequest } from 'node:http';
import { Agent as TlsAgent, request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import {
  CERTIFICATE_REFRESH,
  CERTIFICATE_RETRY,
  CERTIFICATE_WAIT,
  dualServer,
  type HostSetting,
  shortNameOf,
} from '../src/cli/https.js';
import {
  folderOf,
  listen,
  proofOf,
  serveOnPreferredPort,
  startReportServer,
} from '../src/cli/report-server.js';
import { SHARE_PATHS, ShareSource, ShareUnavailable } from '../src/cli/share.js';
import { SignIns } from '../src/cli/sign-in.js';
import {
  NoCertificate,
  Tailnet,
  type TailnetCertificate,
  TailnetCertificates,
} from '../src/cli/tailnet.js';
import { AccountBookLocal } from '../src/store-local/index.js';
import { browserWith, tempRoot } from './fakes.js';

// For localhost and 127.0.0.1, made for these tests alone; it protects nothing.
const CERT = `-----BEGIN CERTIFICATE-----
MIIBsTCCAVegAwIBAgIUDkFo+xDiKhjzzM+x0dCe6RuCVxAwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUc2NyZXctYnVncyB0ZXN0IG9ubHkwIBcNMjYxMjI1MDkxMzI0
WhgPMjEyNjEyMDEwOTEzMjRaMB8xHTAbBgNVBAMMFHNjcmV3LWJ1Z3MgdGVzdCBv
bmx5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE5jjXg33vmd8/DxdIgl3AtUs9
Z4/bbH03I1zpaJ5+CGIrcNUVqRtNl4WJm8m+HZe6riwfHBU2sY8o9HgsHrRGuqNv
MG0wHQYDVR0OBBYEFLSBzmboOZ5PEzl7BYRsrQGGvjCjMB8GA1UdIwQYMBaAFLSB
zmboOZ5PEzl7BYRsrQGGvjCjMA8GA1UdEwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJ
bG9jYWxob3N0hwR/AAABMAoGCCqGSM49BAMCA0gAMEUCIQDOdlZHI3aX90zxIdso
uPTGzd/+Pdg9+p9ob6U3iTsCSAIgJf9b3o+adYW5qk19rAA2zCg/S2PBoDpNQlEX
jkYmasY=
-----END CERTIFICATE-----
`;
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg2wnut9QAHUMjtzKD
QRCenE9wvuY2HDVWuX7TOqpnboShRANCAATmONeDfe+Z3z8PF0iCXcC1Sz1nj9ts
fTcjXOlonn4IYitw1RWpG02XhYmbyb4dl7quLB8cFTaxjyj0eCwetEa6
-----END PRIVATE KEY-----
`;
const CERTIFICATE: TailnetCertificate = { cert: CERT, key: Redacted.make(KEY) };

/**
 * A plain Node client, as a browser would connect: over TLS it checks the certificate, and it says
 * how a connection failed. (Effect's client takes no certificate authority per request.)
 */
const send = (
  url: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: Uint8Array;
    readonly agent?: Agent;
  } = {},
) =>
  Effect.callback<{ readonly status: number; readonly text: string }, Error>((resume) => {
    const { body, ...rest } = options;
    const secure = url.startsWith('https:');
    const sent = (secure ? httpsRequest : httpRequest)(
      url,
      { agent: false, ...rest, ...(secure ? { ca: CERT, servername: 'localhost' } : {}) },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString(),
            }),
          ),
        );
      },
    );
    sent.on('error', (error) => resume(Effect.fail(error)));
    sent.end(body);
  });

const withEnv = (env: Record<string, string>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

/** The address `localhost` binds here (127.0.0.1 or ::1), standing in for the tailnet IP. */
const localAddress = Effect.scoped(
  NodeHttpServer.make(createServer, { port: 0, host: 'localhost' }).pipe(
    Effect.map((server) => ('address' in server.address ? String(server.address.address) : '')),
  ),
);

/**
 * A tailnet whose name for this machine is `localhost` and that gives certificates, and the
 * certificates `get` gives.
 */
const onTailnet =
  (
    get: Effect.Effect<TailnetCertificate, NoCertificate>,
    env: Record<string, string> = {},
    https = true,
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const address = yield* localAddress;
      return yield* effect.pipe(
        Effect.provideService(Tailnet, {
          status: Effect.succeed({
            running: true as const,
            host: 'localhost',
            ...(https ? { https: { address } } : {}),
          }),
          host: Effect.succeed('localhost'),
        }),
        Effect.provideService(TailnetCertificates, {
          get: () => get,
          denied: Effect.succeed(false),
        }),
        withEnv(env),
      );
    });

const portOf = (base: string) => Number(new URL(base).port);
const urlAddress = (address: string) => (address.includes(':') ? `[${address}]` : address);

/** A runs folder with one report. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* tempRoot;
  const runs = path.join(root, '.screw-bugs', 'runs');
  yield* fs.makeDirectory(path.join(runs, 'job-1'), { recursive: true });
  yield* fs.writeFileString(path.join(runs, 'job-1', 'report.html'), '<title>r</title>');
  return { root, runs };
});

const REPORT = '/job-1/report.html';

layer(NodeServices.layer)('https on the tailnet', (it) => {
  it.effect('the short name is only that of this machine on its tailnet', () =>
    Effect.gen(function* () {
      const variable = 'SCREW_BUGS_REPORT_HOST';
      const name = 'pop-os.tail1234.ts.net';
      const short = (setting: HostSetting, host: string | undefined) =>
        shortNameOf(setting).pipe(
          Effect.provideService(Tailnet, {
            status: Effect.succeed(
              host === undefined
                ? { running: false as const, why: 'stopped' }
                : { running: true as const, host },
            ),
            host: Effect.succeed(host),
          }),
        );
      expect(yield* short({ host: name, variable, fromTailnet: true }, name)).toBe('pop-os');
      expect(yield* short({ host: name, variable }, name)).toBe('pop-os');
      // Set by the person to anything else, off, or with MagicDNS off.
      expect(yield* short({ host: 'pop-os', variable }, name)).toBeUndefined();
      expect(yield* short({ host: '127.0.0.1', variable }, name)).toBeUndefined();
      expect(yield* short({ host: 'other.tail1234.ts.net', variable }, name)).toBeUndefined();
      expect(yield* short({ host: name, variable }, undefined)).toBeUndefined();
      const ip = '100.64.0.7';
      expect(yield* short({ host: ip, variable, fromTailnet: true }, ip)).toBeUndefined();
    }),
  );

  it.effect('answers https and http on one port, and links to https', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const { base } = yield* startReportServer(runs, { port: 0 });
      const port = portOf(base);
      expect(base).toBe(`https://localhost:${port}`);
      for (const scheme of ['https', 'http']) {
        const origin = `${scheme}://localhost:${port}`;
        expect(yield* send(`${origin}${REPORT}`)).toEqual({
          status: 200,
          text: '<title>r</title>',
        });
        // The Host check is the same over both.
        for (const host of [`evil.example:${port}`, 'localhost', `localhost:${port + 1}`])
          expect([host, (yield* send(`${origin}${REPORT}`, { headers: { host } })).status]).toEqual(
            [host, 403],
          );
      }
    }).pipe(Effect.scoped, onTailnet(Effect.succeed(CERTIFICATE))),
  );

  it.effect("a post's Origin must have the scheme it came over, whatever a header says", () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const { base } = yield* startReportServer(runs, { port: 0 }).pipe(
        Effect.provideService(ShareSource, {
          bundle: () => Effect.fail(new ShareUnavailable({ cause: 'none' })),
        }),
      );
      const http = base.replace('https:', 'http:');
      const start = (to: string, origin: string) =>
        send(`${to}${SHARE_PATHS.start}?run=20261225-013621-3b7f72f5`, {
          method: 'POST',
          headers: { origin, 'x-forwarded-proto': 'https' },
        }).pipe(Effect.map(({ status }) => status));
      expect(yield* start(base, 'https://evil.example')).toBe(403);
      expect(yield* start(base, http)).toBe(403);
      expect(yield* start(http, base)).toBe(403);
      // Past the check: this test's share source has no runs to give (`ShareUnavailable`).
      expect(yield* start(base, base)).toBe(503);
      expect(yield* start(http, http)).toBe(503);
      // What the page asks before it shows its Share button over https.
      const ready = (to: string, origin: string) =>
        send(`${to}${SHARE_PATHS.ready}?origin=${encodeURIComponent(origin)}`, {
          headers: { 'x-forwarded-proto': 'https' },
        }).pipe(Effect.map(({ status }) => status));
      expect(yield* ready(base, base)).toBe(200);
      expect(yield* ready(base, http)).toBe(404);
      expect(yield* ready(http, base)).toBe(404);
    }).pipe(Effect.scoped, onTailnet(Effect.succeed(CERTIFICATE))),
  );

  it.effect('without a certificate, links use the tailnet IP over http', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const address = urlAddress(yield* localAddress);
      const { base } = yield* startReportServer(runs, { port: 0 });
      const port = portOf(base);
      expect(base).toBe(`http://${address}:${port}`);
      expect((yield* send(`${base}${REPORT}`)).status).toBe(200);
      expect((yield* send(`http://localhost:${port}${REPORT}`)).status).toBe(200);
      // A TLS connection is closed, not left waiting.
      yield* send(`https://localhost:${port}${REPORT}`).pipe(Effect.flip);
    }).pipe(Effect.scoped, onTailnet(Effect.fail(new NoCertificate()))),
  );

  it.effect('a certificate Node cannot read is none', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const { base } = yield* startReportServer(runs, { port: 0 });
      expect(base).toMatch(/^http:/);
      expect((yield* send(`${base}${REPORT}`)).status).toBe(200);
    }).pipe(
      Effect.scoped,
      onTailnet(Effect.succeed({ cert: 'nonsense', key: Redacted.make('nonsense') })),
    ),
  );

  it.effect('stays on http, asking for no certificate, when off or without HTTPS', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const address = urlAddress(yield* localAddress);
      let asked = 0;
      const get = Effect.suspend(() => {
        asked += 1;
        return Effect.succeed(CERTIFICATE);
      });
      const base = Effect.scoped(startReportServer(runs, { port: 0 })).pipe(
        Effect.map((served) => served.base),
      );
      // Off, by the IP: a browser may still insist on https for the name.
      expect(yield* base.pipe(onTailnet(get, { SCREW_BUGS_HTTPS: '0' }))).toContain(
        `http://${address}:`,
      );
      expect(yield* base.pipe(onTailnet(get, {}, false))).toMatch(/^http:\/\/localhost:/);
      expect(yield* base.pipe(onTailnet(get, { SCREW_BUGS_REPORT_HOST: '127.0.0.1' }))).toMatch(
        /^http:\/\/127\.0\.0\.1:/,
      );
      expect(asked).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect('off, links to a server that answers https use http and the IP too', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const address = urlAddress(yield* localAddress);
      const port = portOf((yield* startReportServer(runs, { port: 0 })).base);
      expect(
        yield* startReportServer(runs, { preferred: port }).pipe(
          withEnv({ SCREW_BUGS_HTTPS: '0' }),
        ),
      ).toEqual({ base: `http://${address}:${port}`, on: 'reused' });
    }).pipe(Effect.scoped, onTailnet(Effect.succeed(CERTIFICATE))),
  );

  it.effect('does not wait long for a first certificate, and answers https once it comes', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const issued = yield* Deferred.make<TailnetCertificate, NoCertificate>();
      yield* Effect.gen(function* () {
        const starting = yield* Effect.forkChild(startReportServer(runs, { port: 0 }));
        // Moves the clock until the server gives up waiting; it may not have started to yet.
        while (starting.pollUnsafe() === undefined) {
          yield* Effect.promise(() => new Promise((done) => setTimeout(done, 5)));
          yield* TestClock.adjust(CERTIFICATE_WAIT);
        }
        const { base } = yield* Fiber.join(starting);
        const port = portOf(base);
        expect(base).toMatch(/^http:/);
        yield* Deferred.succeed(issued, CERTIFICATE);
        yield* Effect.promise(() => new Promise((done) => setTimeout(done, 20)));
        expect((yield* send(`https://localhost:${port}${REPORT}`)).status).toBe(200);
        // The next process to use this server links to https.
        expect(yield* startReportServer(runs, { preferred: port })).toEqual({
          base: `https://localhost:${port}`,
          on: 'reused',
        });
      }).pipe(onTailnet(Deferred.await(issued)));
    }).pipe(Effect.scoped),
  );

  it.effect('asks for the certificate again while it runs: renewed, or given none before', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      let asked = 0;
      const get = Effect.suspend(() => {
        asked += 1;
        return asked === 1 ? Effect.fail(new NoCertificate()) : Effect.succeed(CERTIFICATE);
      });
      const { base } = yield* startReportServer(runs, { port: 0 }).pipe(onTailnet(get));
      expect([asked, new URL(base).protocol]).toEqual([1, 'http:']);
      yield* TestClock.adjust(CERTIFICATE_RETRY);
      expect(asked).toBe(2);
      expect((yield* send(`https://localhost:${portOf(base)}${REPORT}`)).status).toBe(200);
      yield* TestClock.adjust(CERTIFICATE_REFRESH);
      expect(asked).toBe(3);
      expect((yield* send(`https://localhost:${portOf(base)}${REPORT}`)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect('never links to https on a server of an older screw-bugs', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const address = yield* localAddress;
      const folder = yield* folderOf(runs);
      const secret = Option.getOrThrow(folder.secret);
      // It proves itself, and says nothing of https.
      let port = 0;
      const old = yield* NodeHttpServer.make(
        () =>
          createServer((request, response) => {
            const nonce = new URL(request.url ?? '', 'http://x').searchParams.get('nonce') ?? '';
            response.setHeader('content-type', 'application/json');
            response.end(
              JSON.stringify({
                app: 'screw-bugs-report-server',
                root: folder.rootId,
                proof: proofOf(secret, nonce, folder.rootId, port),
              }),
            );
          }),
        { port: 0, host: 'localhost' },
      );
      if ('port' in old.address) port = old.address.port;
      expect(yield* serveOnPreferredPort(runs, port, folder)).toEqual({
        base: `http://${urlAddress(address)}:${port}`,
        on: 'reused',
      });
    }).pipe(Effect.scoped, onTailnet(Effect.succeed(CERTIFICATE))),
  );

  it.effect('a server made only to see whether the port is free asks for no certificate', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      yield* listen(runs, 0, undefined, { https: false });
    }).pipe(Effect.scoped, onTailnet(Effect.die('asked for a certificate'))),
  );

  it.effect('takes a large body whole over both', () =>
    Effect.gen(function* () {
      const dual = dualServer();
      dual.use(CERTIFICATE);
      dual.server.on('request', (request, response) => {
        const hash = createHash('sha256');
        request.on('data', (chunk: Buffer) => hash.update(chunk));
        request.on('end', () => response.end(hash.digest('hex')));
      });
      yield* Effect.acquireRelease(
        Effect.callback<void>((resume) => {
          dual.server.listen(0, 'localhost', () => resume(Effect.void));
        }),
        () => Effect.callback<void>((resume) => void dual.server.close(() => resume(Effect.void))),
      );
      const address = dual.server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const body = Uint8Array.from({ length: 5_000_000 }, (_, i) => (i * 31) % 251);
      const hash = createHash('sha256').update(body).digest('hex');
      for (const scheme of ['http', 'https'])
        expect([
          scheme,
          yield* send(`${scheme}://localhost:${port}/`, { method: 'POST', body }),
        ]).toEqual([scheme, { status: 200, text: hash }]);
    }).pipe(Effect.scoped),
  );
});

describe('https on the tailnet, on the real clock', () => {
  it.live('closes at once with connections open that carry no request', () =>
    Effect.gen(function* () {
      const { runs } = yield* project;
      const scope = yield* Scope.make();
      const { base } = yield* startReportServer(runs, { port: 0 }).pipe(Scope.provide(scope));
      const port = portOf(base);
      // As a browser leaves them: kept alive after an answer, or opened early and never used.
      const agents = [new TlsAgent({ keepAlive: true }), new Agent({ keepAlive: true })] as const;
      yield* send(`https://localhost:${port}${REPORT}`, { agent: agents[0] });
      yield* send(`http://localhost:${port}${REPORT}`, { agent: agents[1] });
      for (const first of [undefined, Uint8Array.of(0x16, 3, 1)])
        yield* Effect.callback<void>((resume) => {
          const socket = connect(port, 'localhost', () => {
            if (first !== undefined) socket.write(first);
            resume(Effect.void);
          });
          socket.on('error', () => {});
        });
      yield* Effect.sleep(Duration.millis(50));
      const closed = yield* Scope.close(scope, Exit.void).pipe(Effect.timeoutOption('3 seconds'));
      expect(Option.isSome(closed)).toBe(true);
      for (const agent of agents) agent.destroy();
    }).pipe(
      Effect.scoped,
      onTailnet(Effect.succeed(CERTIFICATE)),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.live('the sign-in link is https, and takes posts from its own page', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const live = {
        site: { title: 'Acme', icons: [] },
        frame: () => Effect.succeed(undefined),
        input: () => Effect.succeed(true),
        save: () => Effect.succeed('{"cookies":[],"origins":[]}'),
      };
      const signIns = SignIns.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            browserWith({}, [], { signIn: () => Effect.succeed(live) }),
            AccountBookLocal(root),
            NodeHttpClient.layerNodeHttp,
          ),
        ),
        Layer.provide(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        const handle = yield* (yield* SignIns).begin({
          label: 'trial-user',
          about: undefined,
          origin: 'http://localhost:3000',
          url: 'http://localhost:3000/',
        });
        const link = new URL(handle.link);
        expect(link.origin).toBe(`https://localhost:${link.port}`);
        expect((yield* send(handle.link)).status).toBe(200);
        expect((yield* send(handle.link.replace('https:', 'http:'))).status).toBe(200);
        const save = (origin: string) =>
          send(`${handle.link}save`, {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: new TextEncoder().encode('{}'),
          }).pipe(Effect.map(({ status }) => status));
        expect(yield* save(`http://localhost:${link.port}`)).toBe(403);
        expect(yield* save(link.origin)).toBe(200);
        expect(yield* handle.done).toBe('saved');
      }).pipe(Effect.provide(signIns));
    }).pipe(
      Effect.scoped,
      onTailnet(Effect.succeed(CERTIFICATE)),
      Effect.provide(NodeServices.layer),
    ),
  );
});
