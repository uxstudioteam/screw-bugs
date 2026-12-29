import { describe, expect, it } from '@effect/vitest';
import { ConfigProvider, Effect, Layer, PlatformError, Redacted, Sink, Stream } from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { checkHttps, checkTailnet, httpsCheck, tailnetCheck } from '../src/cli/doctor.js';
import { reportHost } from '../src/cli/report-server.js';
import { signInHost, signInHostOf } from '../src/cli/sign-in.js';
import {
  certificateOf,
  lookupTailnet,
  Tailnet,
  TailnetCertificates,
  TailnetLive,
  tailnetStatusOf,
  type TailnetStatus,
} from '../src/cli/tailnet.js';

const RUNNING = {
  BackendState: 'Running',
  Self: {
    DNSName: 'Pop-OS.tail4433c7.ts.net.',
    TailscaleIPs: ['100.97.114.24', 'fd7a:115c:a1e0::7c01:72d3'],
  },
  CurrentTailnet: { MagicDNSEnabled: true },
};

/** A spawner whose commands print `outputs[command]`; a command not there is not installed. */
const fakeSpawner = (outputs: Record<string, string>, calls: Array<string> = []) =>
  ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== 'StandardCommand') return yield* Effect.die('a plain command');
      calls.push(command.command);
      const out = outputs[command.command];
      if (out === undefined)
        return yield* Effect.fail(
          PlatformError.systemError({
            _tag: 'NotFound',
            module: 'ChildProcess',
            method: 'spawn',
            description: `${command.command} not found`,
          }),
        );
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(out)),
        stderr: Stream.empty,
        all: Stream.make(new TextEncoder().encode(out)),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );

const withSpawner = (outputs: Record<string, string>, calls?: Array<string>) =>
  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fakeSpawner(outputs, calls));

const withEnv = (env: Record<string, string>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

const withTailnet = (status: TailnetStatus) =>
  Effect.provideService(Tailnet, {
    status: Effect.succeed(status),
    host: Effect.succeed(status.running ? status.host : undefined),
  });

describe('tailnetStatusOf', () => {
  it('gives the MagicDNS name, without its trailing dot and in lowercase', () => {
    expect(tailnetStatusOf(RUNNING)).toEqual({
      running: true,
      host: 'pop-os.tail4433c7.ts.net',
    });
  });

  it('gives the tailnet IPv4 when MagicDNS is off or there is no name', () => {
    const ip = { running: true, host: '100.97.114.24' };
    expect(tailnetStatusOf({ ...RUNNING, CurrentTailnet: { MagicDNSEnabled: false } })).toEqual(ip);
    expect(tailnetStatusOf({ ...RUNNING, Self: { ...RUNNING.Self, DNSName: '' } })).toEqual(ip);
    expect(
      tailnetStatusOf({
        BackendState: 'Running',
        Self: { TailscaleIPs: ['fd7a::1', '100.64.0.7'] },
      }),
    ).toEqual({ running: true, host: '100.64.0.7' });
  });

  it('says when Tailscale gives certificates for the name, with the IPv4', () => {
    const certified = { ...RUNNING, CertDomains: ['pop-os.tail4433c7.ts.net'] };
    expect(tailnetStatusOf(certified)).toEqual({
      running: true,
      host: 'pop-os.tail4433c7.ts.net',
      https: { address: '100.97.114.24' },
    });
    // None with HTTPS off for the tailnet, for another name, or without the name.
    for (const status of [
      { ...RUNNING, CertDomains: null },
      { ...RUNNING, CertDomains: ['other.tail4433c7.ts.net'] },
      { ...certified, CurrentTailnet: { MagicDNSEnabled: false } },
    ])
      expect(tailnetStatusOf(status)).not.toHaveProperty('https');
  });

  it('is not running unless Tailscale says Running, or without a name or IPv4', () => {
    expect(tailnetStatusOf({ ...RUNNING, BackendState: 'Stopped' })).toEqual({
      running: false,
      why: 'Tailscale is stopped',
    });
    expect(tailnetStatusOf({ BackendState: 'NeedsLogin', Self: null })).toMatchObject({
      running: false,
    });
    expect(
      tailnetStatusOf({ BackendState: 'Running', Self: { TailscaleIPs: ['fd7a::1'] } }),
    ).toMatchObject({ running: false });
  });
});

describe('lookupTailnet', () => {
  it.effect('reads `tailscale status --json`', () =>
    Effect.gen(function* () {
      const found = yield* lookupTailnet.pipe(
        withSpawner({ tailscale: JSON.stringify({ ...RUNNING, Peer: { x: {} }, Version: '1' }) }),
      );
      expect(found).toEqual({ running: true, host: 'pop-os.tail4433c7.ts.net' });
    }),
  );

  it.effect("falls back to the macOS app's CLI, and is not running without either", () =>
    Effect.gen(function* () {
      const mac = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
      expect(yield* lookupTailnet.pipe(withSpawner({ [mac]: JSON.stringify(RUNNING) }))).toEqual({
        running: true,
        host: 'pop-os.tail4433c7.ts.net',
      });
      expect(yield* lookupTailnet.pipe(withSpawner({}))).toEqual({
        running: false,
        why: 'Tailscale is not installed or did not answer',
      });
    }),
  );

  it.effect('is not running when the status cannot be read', () =>
    Effect.gen(function* () {
      const found = yield* lookupTailnet.pipe(withSpawner({ tailscale: 'not json' }));
      expect(found).toMatchObject({ running: false });
    }),
  );

  it.effect('TailnetLive asks Tailscale once per process, on first need', () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const layer = TailnetLive.pipe(
        Layer.provide(
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            fakeSpawner({ tailscale: JSON.stringify(RUNNING) }, calls),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        expect(calls).toEqual([]);
        expect(yield* reportHost).toBe('pop-os.tail4433c7.ts.net');
        expect(yield* signInHost).toBe('pop-os.tail4433c7.ts.net');
        expect(yield* reportHost).toBe('pop-os.tail4433c7.ts.net');
        expect(calls).toEqual(['tailscale']);
      }).pipe(Effect.provide(layer), withEnv({ SCREW_BUGS_REPORT_HOST: 'tailnet' }));
    }),
  );
});

describe('host settings', () => {
  it.effect('read `tailnet` (any case) as the tailnet host, or 127.0.0.1 without one', () =>
    Effect.gen(function* () {
      const running = withTailnet({ running: true, host: 'pop-os.tail4433c7.ts.net' });
      expect(
        yield* reportHost.pipe(running, withEnv({ SCREW_BUGS_REPORT_HOST: ' TailNet ' })),
      ).toBe('pop-os.tail4433c7.ts.net');
      expect(
        yield* reportHost.pipe(
          withTailnet({ running: false, why: 'Tailscale is stopped' }),
          withEnv({ SCREW_BUGS_REPORT_HOST: 'tailnet' }),
        ),
      ).toBe('127.0.0.1');
      // Without the lookup (no `TailnetLive`), there is no tailnet.
      expect(yield* reportHost.pipe(withEnv({ SCREW_BUGS_REPORT_HOST: 'tailnet' }))).toBe(
        '127.0.0.1',
      );
      // Unset, the tailnet too when Tailscale is running, but never in CI.
      expect(yield* reportHost.pipe(running, withEnv({}))).toBe('pop-os.tail4433c7.ts.net');
      expect(yield* signInHost.pipe(running, withEnv({}))).toBe('pop-os.tail4433c7.ts.net');
      expect(yield* reportHost.pipe(running, withEnv({ CI: 'true' }))).toBe('127.0.0.1');
      expect(
        yield* reportHost.pipe(
          withTailnet({ running: false, why: 'Tailscale is stopped' }),
          withEnv({}),
        ),
      ).toBe('127.0.0.1');
      // 127.0.0.1 turns it off, for both.
      const off = withEnv({ SCREW_BUGS_REPORT_HOST: '127.0.0.1' });
      expect(yield* reportHost.pipe(running, off)).toBe('127.0.0.1');
      expect(yield* signInHost.pipe(running, off)).toBe('127.0.0.1');
    }),
  );

  it.effect('the sign-in host follows SCREW_BUGS_REPORT_HOST when unset or empty', () =>
    Effect.gen(function* () {
      const read = (env: Record<string, string>) => signInHostOf.pipe(withEnv(env));
      expect(yield* read({ SCREW_BUGS_REPORT_HOST: '100.64.0.7' })).toEqual({
        host: '100.64.0.7',
        variable: 'SCREW_BUGS_REPORT_HOST',
      });
      expect(
        yield* read({ SCREW_BUGS_REPORT_HOST: '100.64.0.7', SCREW_BUGS_SIGN_IN_HOST: ' ' }),
      ).toEqual({ host: '100.64.0.7', variable: 'SCREW_BUGS_REPORT_HOST' });
      expect(
        yield* read({ SCREW_BUGS_REPORT_HOST: '100.64.0.7', SCREW_BUGS_SIGN_IN_HOST: 'localhost' }),
      ).toEqual({ host: 'localhost', variable: 'SCREW_BUGS_SIGN_IN_HOST' });
      expect(yield* read({})).toEqual({ host: '127.0.0.1', variable: 'SCREW_BUGS_REPORT_HOST' });
      // A bad report host it follows fails as the sign-in host's, naming the variable read.
      const failure = yield* read({ SCREW_BUGS_REPORT_HOST: '0.0.0.0' }).pipe(Effect.flip);
      expect(failure.reason).toBe('sign_in_host');
      expect(failure.message).toContain('SCREW_BUGS_REPORT_HOST is "0.0.0.0"');
    }),
  );
});

describe('checkTailnet', () => {
  const running: TailnetStatus = { running: true, host: 'pop-os.tail4433c7.ts.net' };
  const stopped: TailnetStatus = { running: false, why: 'Tailscale is stopped' };
  const unset = { report: '', signIn: '' };

  it('says nothing when Tailscale is not running and nothing asks for it', () => {
    expect(checkTailnet(stopped, unset)).toBeUndefined();
    expect(checkTailnet(stopped, { report: '100.64.0.7', signIn: '' })).toBeUndefined();
  });

  it('says the tailnet is on by default, and how to turn it off', () => {
    const check = checkTailnet(running, unset);
    expect(check).toMatchObject({ id: 'tailnet', ok: true });
    expect(check?.detail).toContain('pop-os.tail4433c7.ts.net');
    expect(check?.detail).toContain('SCREW_BUGS_REPORT_HOST=127.0.0.1');
    // Not in CI, where it stays on 127.0.0.1.
    expect(checkTailnet(running, unset, true)).toBeUndefined();
  });

  it('says nothing when a host is set otherwise', () => {
    expect(checkTailnet(running, { report: 'pop-os', signIn: '' })).toBeUndefined();
    // The reports still go to the tailnet when only the sign-in host is set otherwise.
    const reports = checkTailnet(running, { report: '', signIn: '127.0.0.1' });
    expect(reports).toMatchObject({ id: 'tailnet', ok: true });
    expect(reports?.detail).toContain('so reports are served at pop-os.tail4433c7.ts.net');
  });

  it('passes when set to tailnet and running, warns when Tailscale is not', () => {
    expect(checkTailnet(running, { report: 'tailnet', signIn: '' })).toMatchObject({
      id: 'tailnet',
      ok: true,
    });
    expect(checkTailnet(stopped, { report: '', signIn: 'TAILNET' })).toMatchObject({
      id: 'tailnet',
      ok: false,
      severity: 'warning',
      fix: { command: 'tailscale up' },
    });
  });

  it.effect('reads the process lookup and environment', () =>
    Effect.gen(function* () {
      const check = yield* tailnetCheck.pipe(withTailnet(running), withEnv({}));
      expect(check).toMatchObject({ id: 'tailnet', ok: true });
      expect(yield* tailnetCheck.pipe(withEnv({}))).toBeUndefined();
    }),
  );
});

describe('TailnetCertificates', () => {
  const HOST = 'pop-os.tail4433c7.ts.net';
  const CHAIN =
    '-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----\n' +
    '-----BEGIN CERTIFICATE-----\nBB\n-----END CERTIFICATE-----\n';
  const KEY = '-----BEGIN EC PRIVATE KEY-----\nCC\n-----END EC PRIVATE KEY-----\n';

  const liveWith = (outputs: Record<string, string>) =>
    Effect.provide(
      TailnetLive.pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fakeSpawner(outputs))),
      ),
    );
  const get = Effect.gen(function* () {
    return yield* (yield* TailnetCertificates).get(HOST);
  });
  const denied = Effect.gen(function* () {
    return yield* (yield* TailnetCertificates).denied;
  });

  it('reads the chain and the key, which never shows when printed', () => {
    const found = certificateOf(CHAIN + KEY);
    expect(found?.cert).toBe(CHAIN);
    expect(Redacted.value(found!.key)).toBe(KEY);
    expect(`${JSON.stringify(found)}${String(found?.key)}`).not.toContain('PRIVATE KEY');
    expect(certificateOf(CHAIN)).toBeUndefined();
    expect(certificateOf(KEY)).toBeUndefined();
  });

  it.effect('gives what `tailscale cert` prints, or none', () =>
    Effect.gen(function* () {
      expect((yield* get.pipe(liveWith({ tailscale: CHAIN + KEY }))).cert).toBe(CHAIN);
      expect((yield* get.pipe(liveWith({ tailscale: '' }), Effect.flip))._tag).toBe(
        'NoCertificate',
      );
      expect((yield* get.pipe(liveWith({}), Effect.flip))._tag).toBe('NoCertificate');
      // Without the live layer, too.
      expect((yield* get.pipe(Effect.flip))._tag).toBe('NoCertificate');
    }),
  );

  it.effect('says when Tailscale refuses this user', () =>
    Effect.gen(function* () {
      expect(yield* denied.pipe(liveWith({ tailscale: 'Access denied: cert access denied' }))).toBe(
        true,
      );
      expect(
        yield* denied.pipe(liveWith({ tailscale: '500 Internal Server Error: invalid domain' })),
      ).toBe(false);
      expect(yield* denied.pipe(liveWith({}))).toBe(false);
    }),
  );
});

describe('checkHttps', () => {
  const HOST = 'pop-os.tail4433c7.ts.net';

  it('says links are https, off, or why they are not', () => {
    expect(checkHttps(HOST, { enabled: true, denied: false })).toMatchObject({
      id: 'https',
      ok: true,
      detail: expect.stringContaining('SCREW_BUGS_HTTPS=0'),
    });
    expect(checkHttps(HOST, { enabled: false, denied: false })).toMatchObject({
      id: 'https',
      ok: true,
    });
    expect(checkHttps(HOST, { enabled: true, denied: true })).toMatchObject({
      id: 'https',
      ok: false,
      severity: 'warning',
      fix: { command: 'sudo tailscale set --operator=$USER' },
    });
  });

  it.effect('comes only when something is served at the certified name', () =>
    Effect.gen(function* () {
      const certified = withTailnet({
        running: true,
        host: HOST,
        https: { address: '100.97.114.24' },
      });
      const check = (env: Record<string, string>) =>
        httpsCheck.pipe(
          certified,
          Effect.provideService(TailnetCertificates, {
            get: () => Effect.die('doctor never has a certificate issued'),
            denied: Effect.succeed(true),
          }),
          withEnv(env),
        );
      expect(yield* check({})).toMatchObject({ id: 'https', ok: false });
      expect(yield* check({ SCREW_BUGS_HTTPS: 'off' })).toMatchObject({ ok: true });
      expect(yield* check({ SCREW_BUGS_REPORT_HOST: HOST })).toMatchObject({ id: 'https' });
      expect(yield* check({ SCREW_BUGS_REPORT_HOST: '127.0.0.1' })).toBeUndefined();
      expect(yield* check({ CI: 'true' })).toBeUndefined();
      expect(
        yield* httpsCheck.pipe(withTailnet({ running: true, host: HOST }), withEnv({})),
      ).toBeUndefined();
    }),
  );
});
