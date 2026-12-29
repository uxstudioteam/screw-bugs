import * as NodeHttpServerRequest from '@effect/platform-node/NodeHttpServerRequest';
// Boundary: one Node `http.Server` that also answers TLS on its port (see `dualServer`); there is
// no Effect service that serves both on one listener.
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import {
  createServer as createTlsServer,
  type Server as TlsServer,
  type TLSSocket,
} from 'node:tls';
import { Config, Deferred, Duration, Effect, Redacted } from 'effect';
import type { HttpServerRequest } from 'effect/http';
import { IPV4, Tailnet, type TailnetCertificate, TailnetCertificates } from './tailnet.js';

/*
 * HTTPS for the pages screw-bugs serves on the tailnet (reports and sign-ins), with this machine's
 * own Tailscale certificate.
 *
 * Why: a browser that once opened any https service of this machine that sends
 * `Strict-Transport-Security` (HSTS) turns every `http://<MagicDNS name>:<port>` link into https,
 * whatever the port, and a server that only speaks http cannot answer. So the servers answer both
 * on the same port: https links work, and http links keep working, in browsers that upgrade them
 * and in those that do not. When Tailscale gives no certificate, or https is off, links use the
 * tailnet IP instead of the name, since HSTS never applies to an IP address.
 */

/** `SCREW_BUGS_HTTPS=0` (or false, no, off) keeps tailnet links on http and asks no certificate. */
export const httpsEnabled = Config.String('SCREW_BUGS_HTTPS').pipe(
  Config.map((value) => !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase())),
  Config.withDefault(true),
  Effect.orDie,
);

/** A host setting as read (`hostSettingOf`). */
export interface HostSetting {
  readonly host: string;
  /** The variable it was read from. */
  readonly variable: string;
  /** Whether Tailscale gave the host (the setting was unset or `tailnet`). */
  readonly fromTailnet?: true;
}

/**
 * The tailnet IPv4 beside this host, when it is this machine's MagicDNS name on a tailnet with
 * HTTPS certificates, so a browser may insist on https for it; undefined for any other host.
 */
const certifiedName = (setting: HostSetting) =>
  Effect.gen(function* () {
    // Tailscale is asked only when the host can be its name.
    if (setting.fromTailnet !== true && !setting.host.endsWith('.ts.net')) return undefined;
    const status = yield* (yield* Tailnet).status;
    return status.running && status.host === setting.host ? status.https : undefined;
  });

/**
 * Whether servers on this host speak https too: only for this machine's MagicDNS name, on a
 * tailnet with HTTPS certificates, unless `SCREW_BUGS_HTTPS` is off.
 */
export const speaksHttps = (setting: HostSetting) =>
  Effect.gen(function* () {
    return (yield* httpsEnabled) && (yield* certifiedName(setting)) !== undefined;
  });

/**
 * This machine's short name on the tailnet (`pop-os` for `pop-os.tail1234.ts.net`), when servers on
 * this host are at its MagicDNS name; undefined for any other host. Devices on the tailnet resolve
 * it too, so people type it; no certificate has it, so links never use it.
 */
export const shortNameOf = (setting: HostSetting) =>
  Effect.gen(function* () {
    if (setting.fromTailnet !== true && !setting.host.endsWith('.ts.net')) return undefined;
    const status = yield* (yield* Tailnet).status;
    if (!status.running || status.host !== setting.host || IPV4.test(status.host)) return undefined;
    const dot = status.host.indexOf('.');
    return dot > 0 ? status.host.slice(0, dot) : undefined;
  });

/** A host as it goes in a URL: an IPv6 address in brackets. */
export const urlHost = (host: string) => (host.includes(':') ? `[${host}]` : host);

/**
 * The origin for links to a server on `port` of this host: https when the server has its
 * certificate (`secure`) and https is not off; http otherwise, and then by the tailnet IP when a
 * browser may insist on https for the name (the tailnet has certificates), if the server answers
 * there (`answersAt`). A host the person set is always used as they set it.
 */
export const linkOrigin = <R>(
  setting: HostSetting,
  port: number,
  secure: boolean,
  answersAt: (address: string) => Effect.Effect<boolean, never, R>,
) =>
  Effect.gen(function* () {
    const named = `${urlHost(setting.host)}:${port}`;
    if (secure && (yield* speaksHttps(setting))) return `https://${named}`;
    const address = (yield* certifiedName(setting))?.address;
    if (setting.fromTailnet !== true || address === undefined) return `http://${named}`;
    return (yield* answersAt(address)) ? `http://${urlHost(address)}:${port}` : `http://${named}`;
  });

/** The scheme a request came over, from its own socket, never from a header. */
export const schemeOf = (request: HttpServerRequest.HttpServerRequest): 'http' | 'https' => {
  const { socket } = NodeHttpServerRequest.toIncomingMessage(request);
  return (socket as Partial<TLSSocket> | undefined)?.encrypted === true ? 'https' : 'http';
};

/** The first byte of every TLS connection (a handshake record); no HTTP request starts with it. */
const TLS_HANDSHAKE = 0x16;

/** How long a connection may take to send its first byte, and then to finish a TLS handshake. */
const OPENING_MS = 60_000;

/**
 * A Node `http.Server` that also answers https on the port it listens on, once it has a
 * certificate (`use`). Each connection's first byte says which it is; a TLS one is decrypted here
 * and handed to the same server, so its requests, timeouts and shutdown are one server's. Until
 * there is a certificate, TLS connections are closed.
 */
export const dualServer = () => {
  const server = createServer();
  const answer = server.listeners('connection') as Array<(socket: Socket) => void>;
  let tls: TlsServer | undefined;
  /** Connections the http server does not know yet, so its `close` would wait for them. */
  const opening = new Set<Socket>();

  /** Gives a connection (plain, or decrypted) to the http server. */
  const hand = (socket: Socket) => {
    for (const listener of answer) listener.call(server, socket);
  };

  server.removeAllListeners('connection');
  server.on('connection', (socket: Socket) => {
    opening.add(socket);
    const drop = () => socket.destroy();
    socket.once('close', () => opening.delete(socket));
    socket.on('error', drop);
    socket.setTimeout(OPENING_MS, drop);
    socket.once('readable', () => {
      const first = socket.read(1) as Buffer | null;
      if (first === null) return drop();
      socket.unshift(first);
      const secure = first[0] === TLS_HANDSHAKE;
      if (secure && tls === undefined) return drop();
      // From here the TLS or http server has its own timeouts and error handling.
      socket.setTimeout(0, drop);
      socket.off('error', drop);
      // A TLS one is still opening until its handshake is done.
      if (secure) return void tls!.emit('connection', socket);
      opening.delete(socket);
      hand(socket);
    });
  });

  // Browsers open connections they may never use: closing must not wait for them.
  const close = server.close.bind(server);
  server.close = (done) => {
    const closed = close(done);
    for (const socket of opening) socket.destroy();
    return closed;
  };

  return {
    server,
    /** Whether it answers https. */
    secure: () => tls !== undefined,
    /** Answers https with this certificate from now on (also in place of an earlier one). */
    use: ({ cert, key }: TailnetCertificate) => {
      const context = { cert, key: Redacted.value(key) };
      if (tls !== undefined) return tls.setSecureContext(context);
      tls = createTlsServer(
        { ...context, ALPNProtocols: ['http/1.1'], handshakeTimeout: OPENING_MS },
        (decrypted) => {
          // The connection it came over, which only its address and port tell.
          for (const socket of opening)
            if (
              socket.remotePort === decrypted.remotePort &&
              socket.remoteAddress === decrypted.remoteAddress
            )
              opening.delete(socket);
          hand(decrypted);
        },
      );
      tls.on('tlsClientError', (_error, socket) => socket.destroy());
    },
  };
};
export type DualServer = ReturnType<typeof dualServer>;

/**
 * How long a server waits for its certificate before it starts answering: enough for one
 * Tailscale has. The first for a machine takes longer, and is used once it comes.
 */
export const CERTIFICATE_WAIT = Duration.millis(750);

/** How often a running server asks for its certificate again, which Tailscale renews. */
export const CERTIFICATE_REFRESH = Duration.hours(12);

/** How long after Tailscale gave none a running server asks again. */
export const CERTIFICATE_RETRY = Duration.hours(1);

/**
 * Gives `dual` this machine's certificate for `host`, now and again while the scope is open.
 * Resolves once the first answer is in, or after `CERTIFICATE_WAIT`. Never fails: without a
 * certificate the server answers http alone.
 */
export const keepSecure = (dual: DualServer, host: string) =>
  Effect.gen(function* () {
    const certificates = yield* TailnetCertificates;
    const asked = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      while (true) {
        const used = yield* certificates.get(host).pipe(
          // A certificate Node cannot read is none.
          Effect.flatMap((certificate) => Effect.try(() => dual.use(certificate))),
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        );
        yield* Deferred.succeed(asked, undefined);
        yield* Effect.sleep(used ? CERTIFICATE_REFRESH : CERTIFICATE_RETRY);
      }
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(asked).pipe(Effect.timeoutOption(CERTIFICATE_WAIT));
  });
