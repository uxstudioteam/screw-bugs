import { Console, Context, Duration, Effect, Layer, Schema } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';

/**
 * Tailscale, for the host settings (`SCREW_BUGS_REPORT_HOST`) when unset or `tailnet`: this
 * machine's MagicDNS name (its tailnet IPv4 when MagicDNS is off), read from `tailscale status
 * --json` once per process. Unset, reports and sign-ins go there whenever Tailscale is running
 * (not in CI); `SCREW_BUGS_REPORT_HOST=127.0.0.1` keeps them on this machine, and doctor says so
 * (see `checkTailnet`).
 */

/** The value of a host setting that means "this machine's name on the tailnet". */
export const TAILNET = 'tailnet';

/** The few fields of `tailscale status --json` screw-bugs reads; the rest is ignored. */
export const TailscaleStatus = Schema.Struct({
  BackendState: Schema.String,
  Self: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        DNSName: Schema.optionalKey(Schema.String),
        TailscaleIPs: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      }),
    ),
  ),
  CurrentTailnet: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ MagicDNSEnabled: Schema.optionalKey(Schema.Boolean) })),
  ),
});
export type TailscaleStatus = typeof TailscaleStatus.Type;

/** What the lookup found: this machine's host on the tailnet, or why there is none. */
export type TailnetStatus =
  | { readonly running: true; readonly host: string }
  | { readonly running: false; readonly why: string };

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * This machine's host on a running tailnet: its MagicDNS name without the trailing dot, lowercase,
 * unless the tailnet has MagicDNS off; otherwise its first tailnet IPv4.
 */
export const tailnetStatusOf = (status: TailscaleStatus): TailnetStatus => {
  if (status.BackendState !== 'Running')
    return { running: false, why: `Tailscale is ${status.BackendState.toLowerCase()}` };
  const name = status.Self?.DNSName?.trim().replace(/\.$/, '').toLowerCase() ?? '';
  const magicDns = status.CurrentTailnet?.MagicDNSEnabled !== false;
  if (magicDns && name !== '') return { running: true, host: name };
  const ipv4 = (status.Self?.TailscaleIPs ?? []).find((ip) => IPV4.test(ip));
  return ipv4 === undefined
    ? { running: false, why: 'Tailscale gave this machine no name or IPv4 address' }
    : { running: true, host: ipv4 };
};

/** How long `tailscale status` may take. */
export const LOOKUP_TIMEOUT = Duration.seconds(3);

/**
 * Where the Tailscale CLI may be: on the PATH, else the macOS app's own (the Mac App Store and
 * standalone apps do not put one on the PATH).
 */
const TAILSCALE_COMMANDS = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];

const decodeStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(TailscaleStatus));

/** Asks the Tailscale CLI for this machine's status; never fails. */
export const lookupTailnet: Effect.Effect<
  TailnetStatus,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  for (const command of TAILSCALE_COMMANDS) {
    const out = yield* spawner
      .string(ChildProcess.make(command, ['status', '--json'], { stdin: 'ignore' }))
      .pipe(Effect.timeout(LOOKUP_TIMEOUT), Effect.option);
    if (out._tag === 'None') continue;
    return yield* decodeStatus(out.value).pipe(
      Effect.map(tailnetStatusOf),
      Effect.orElseSucceed((): TailnetStatus => ({
        running: false,
        why: 'Tailscale gave a status screw-bugs cannot read',
      })),
    );
  }
  return { running: false, why: 'Tailscale is not installed or did not answer' } as TailnetStatus;
});

export interface TailnetLookup {
  /** What Tailscale said, the first time anything asked. */
  readonly status: Effect.Effect<TailnetStatus>;
  /**
   * The host for a setting of `tailnet`: Tailscale's, or undefined when it is not running. The
   * first time it is undefined, one line on stderr says the servers use 127.0.0.1 instead.
   */
  readonly host: Effect.Effect<string | undefined>;
}

/**
 * This machine's tailnet, looked up once per process (on first need) so every link a process gives
 * names the address its servers bound. Without `TailnetLive` (tests, and code with no process
 * around it), there is none.
 */
export const Tailnet = Context.Reference<TailnetLookup>('screw-bugs/Tailnet', {
  defaultValue: () => ({
    status: Effect.succeed({ running: false, why: 'Tailscale was not looked up' }),
    host: Effect.succeed(undefined),
  }),
});

/** The lookup through the Tailscale CLI, cached for the process. */
export const TailnetLive = Layer.effect(
  Tailnet,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const status = yield* Effect.cached(
      lookupTailnet.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    );
    const host = yield* Effect.cached(
      status.pipe(
        Effect.flatMap((found) =>
          found.running
            ? Effect.succeed<string | undefined>(found.host)
            : Console.error(
                `screw-bugs: a host setting is "${TAILNET}", but ${found.why}; ` +
                  'serving on 127.0.0.1 until screw-bugs restarts.',
              ).pipe(Effect.as<string | undefined>(undefined)),
        ),
      ),
    );
    return { status, host };
  }),
);
