import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { ConfigProvider, Effect, FileSystem, Path } from 'effect';
import {
  LAUNCHD_LABEL,
  launchdPlist,
  LoginService,
  SYSTEMD_UNIT,
  systemdUnit,
} from '../src/cli/login-service.js';
import { tempRoot } from './fakes.js';

const program = {
  command: ['/opt/no de/bin/node', '/home/a/$x/100%/ma"in.js', '__serve-links', 'back\\slash'],
  environment: { PATH: '/bin:/usr/bin', HTTPS_PROXY: 'http://u:p%40$s@proxy' },
};

describe('the service files', () => {
  it('quotes each word for systemd, so nothing in it is expanded', () => {
    const unit = systemdUnit(program);
    expect(unit).toContain(
      'ExecStart="/opt/no de/bin/node" "/home/a/$$x/100%%/ma\\"in.js" "__serve-links" "back\\\\slash"\n',
    );
    // Only the command line expands `$`.
    expect(unit).toContain('Environment="HTTPS_PROXY=http://u:p%%40$s@proxy"\n');
    expect(unit).toContain('Restart=always\n');
    expect(unit).toContain('WantedBy=default.target\n');
  });

  it('escapes each word for launchd', () => {
    const plist = launchdPlist({ command: ['/a&b/<node>'], environment: { A: '1&2' } });
    expect(plist).toContain('<string>/a&amp;b/&lt;node&gt;</string>');
    expect(plist).toContain('<key>A</key><string>1&amp;2</string>');
    expect(plist).toContain(`<key>Label</key><string>${LAUNCHD_LABEL}</string>`);
  });
});

/**
 * Service managers of a machine that has them: scripts that write down what they were asked, with
 * `loaded` there while the service is.
 */
const machine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* tempRoot;
  const log = path.join(home, 'asked');
  const loaded = path.join(home, 'loaded');
  const script = (name: string, body: string) =>
    Effect.gen(function* () {
      const file = path.join(home, name);
      yield* fs.writeFileString(file, `#!/bin/sh\necho "$*" >> '${log}'\n${body}\n`);
      yield* fs.chmod(file, 0o755);
      return file;
    });
  const commands = {
    systemctl: yield* script(
      'systemctl',
      `case "$*" in
        *restart*) if [ -e '${home}/refuse' ]; then echo 'no such luck' >&2; exit 1; fi; touch '${loaded}';;
        *disable*) rm -f '${loaded}';;
        *is-active*) [ -e '${loaded}' ];;
      esac`,
    ),
    loginctl: yield* script('loginctl', 'echo Linger=no'),
    launchctl: yield* script(
      'launchctl',
      `case "$1" in
        bootstrap) touch '${loaded}';;
        bootout) rm -f '${loaded}';;
        print) case "$2" in *${LAUNCHD_LABEL}) [ -e '${loaded}' ] && echo '	state = running';; esac;;
      esac`,
    ),
  };
  const on = (platform: string) =>
    LoginService.use(Effect.succeed).pipe(
      Effect.provide(LoginService.layer(platform, commands)),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: { HOME: home } }),
      ),
    );
  const asked = fs.readFileString(log).pipe(
    Effect.map((text) => text.trim().split('\n')),
    Effect.tap(() => fs.remove(log)),
  );
  return { fs, path, home, on, asked };
});

layer(NodeServices.layer)('the login service', (it) => {
  it.effect.skipIf(process.platform === 'win32')('is a systemd user service on Linux', () =>
    Effect.gen(function* () {
      const { fs, path, home, on, asked } = yield* machine;
      const service = yield* on('linux');
      const file = path.join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT);
      expect(yield* service.available).toBe(true);
      expect(yield* service.running).toBe(false);
      yield* asked;

      yield* service.install(program);
      expect(yield* asked).toEqual([
        '--user daemon-reload',
        `--user enable --quiet ${SYSTEMD_UNIT}`,
        `--user restart ${SYSTEMD_UNIT}`,
      ]);
      expect(yield* fs.readFileString(file)).toBe(systemdUnit(program));
      expect(Number((yield* fs.stat(file)).mode) & 0o777).toBe(0o600);
      expect(yield* service.running).toBe(true);
      expect(yield* service.lingerCommand).toBe('loginctl enable-linger');

      yield* service.remove;
      expect(yield* fs.exists(file)).toBe(false);
      expect(yield* service.running).toBe(false);
      yield* asked;
      // Nothing there: nothing is asked of systemd.
      yield* service.remove;
      expect(yield* Effect.flip(asked)).toBeDefined();
    }),
  );

  it.effect.skipIf(process.platform === 'win32')('says what systemd refused', () =>
    Effect.gen(function* () {
      const { fs, path, home, on } = yield* machine;
      yield* fs.writeFileString(path.join(home, 'refuse'), '');
      const error = yield* (yield* on('linux')).install(program).pipe(Effect.flip);
      expect(error.message).toContain(`--user restart ${SYSTEMD_UNIT}\` failed: no such luck`);
    }),
  );

  it.effect.skipIf(process.platform === 'win32')('is a launchd agent on macOS', () =>
    Effect.gen(function* () {
      const { fs, path, home, on, asked } = yield* machine;
      const service = yield* on('darwin');
      const file = path.join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
      expect(yield* service.available).toBe(true);
      yield* service.install(program);
      expect((yield* asked).at(-1)).toMatch(/^bootstrap gui\/\d+ /);
      expect(yield* fs.readFileString(file)).toBe(launchdPlist(program));
      expect(yield* service.running).toBe(true);

      // Again, as an update does: launchd reads the file only when it loads the agent.
      yield* service.install(program);
      const again = (yield* asked).map((line) => line.split(' ')[0]);
      expect(again.indexOf('bootout')).toBeGreaterThan(-1);
      expect(again.indexOf('bootout')).toBeLessThan(again.indexOf('bootstrap'));

      yield* service.remove;
      expect(yield* fs.exists(file)).toBe(false);
      expect(yield* service.running).toBe(false);
    }),
  );

  it.effect('is not there elsewhere', () =>
    Effect.gen(function* () {
      const { on } = yield* machine;
      const service = yield* on('win32');
      expect(yield* service.available).toBe(false);
      expect(yield* service.running).toBe(false);
      yield* service.remove;
    }),
  );
});
