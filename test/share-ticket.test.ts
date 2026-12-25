import { NodeHttpClient, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, Fiber, FileSystem, Layer, Path } from 'effect';
import { TestClock } from 'effect/testing';
import { appLayer } from '../src/cli/app.js';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Failure } from '../src/cli/failure.js';
import { challengeOf, SHARE_WAIT_MS, ShareFailed } from '../src/cli/share.js';
import {
  joinTicket,
  locateRun,
  ProjectShares,
  shareByPairing,
  sharedSentence,
  shareFailure,
  shareWithTicket,
} from '../src/cli/share-ticket.js';
import { HIDDEN, scrubBundle } from '../src/core/index.js';
import { type ReportBundle, reportBundleOf, runFiles } from '../src/schema/index.js';
import { tempRoot } from './fakes.js';
import { bundle, fakeCloud, job, ledger, PNG, TICKET, tick, VIDEO } from './share-fixture.js';

// `screw-bugs share <run> --ticket <ticket>`: a run shared with a ticket an agent got from Cloud's
// MCP tool, through the Share button's own upload.

/** A project with the fixture's run in `.screw-bugs/runs`, its screenshot and video on disk. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* tempRoot;
  const runs = path.join(root, '.screw-bugs', 'runs');
  const dir = path.join(runs, job.jobId);
  yield* fs.makeDirectory(path.join(dir, 'evidence', '01'), { recursive: true });
  yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
  yield* fs.writeFile(path.join(dir, 'evidence', '01', '01-step4-failed.png'), PNG);
  yield* fs.writeFile(path.join(dir, 'video', 'session-1.webm'), VIDEO);
  return { root, runs: yield* fs.realPath(runs), dir };
});

/** The projects' runs: the fixture's run, as `run`. */
const shares = (root: string, run: ReportBundle = bundle) =>
  Layer.succeed(ProjectShares, {
    projectRoot: root,
    bundle: (_project, id) =>
      id === job.jobId ? Effect.succeed(run) : Effect.fail(new Error('no such run')),
  });

/** Shares the fixture's run of `root` on `cloud` with the ticket; the failure when it fails. */
const shareOn = (root: string, cloud: string, run: ReportBundle = bundle) =>
  locateRun(job.jobId, root).pipe(
    Effect.flatMap((location) => shareWithTicket({ location, ticket: TICKET, cloud })),
    Effect.provide(shares(root, run)),
  );

/**
 * Shares the fixture's run of `root` on `cloud` through the pairing hand-off, in the background;
 * the request it announced, once it did.
 */
const pairOn = (root: string, cloud: string, run: ReportBundle = bundle) =>
  Effect.gen(function* () {
    const announced: Array<{ code: string; confirmUrl: string }> = [];
    let approved = 0;
    const fiber = yield* locateRun(job.jobId, root).pipe(
      Effect.flatMap((location) =>
        shareByPairing({
          location,
          cloud,
          announce: (request) => Effect.sync(() => void announced.push(request)),
          approved: Effect.sync(() => void approved++),
        }),
      ),
      Effect.provide(shares(root, run)),
      Effect.forkChild,
    );
    return { fiber, announced, approved: () => approved };
  });

layer(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp))(
  'sharing a run with a ticket',
  (it) => {
    it.effect('uploads the scrubbed bundle and its files with the ticket, and gives the link', () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { root } = yield* project;
        const done = yield* shareOn(root, cloud.origin);
        expect(done.url).toBe('https://reports.screwbugs.dev/abc/');
        expect(done.resultUrl).toBe(`${cloud.origin}/shares/abc`);

        const calls = cloud.received.map((r) => `${r.method} ${r.path}`);
        expect(calls[0]).toBe('POST /api/shares');
        expect(calls.slice(1, -1).toSorted()).toEqual([
          'PUT /api/shares/abc/files/evidence/01/01-step4-failed.png',
          'PUT /api/shares/abc/files/video/session-1.webm',
        ]);
        expect(calls.at(-1)).toBe('POST /api/shares/abc/complete');
        expect(cloud.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);

        // The Share button's bundle, scrubbed by the same code: nothing typed into a secret
        // field, and no secret in a URL.
        const started = cloud.received[0]!.body as Record<string, unknown>;
        expect(started).toEqual({
          generator: { name: 'screw-bugs', version: '0.1.0' },
          bundle: JSON.parse(JSON.stringify(scrubBundle(bundle))),
          // Only files the bundle links to, inside the run: not `../outside.png` or JSON.
          files: [
            { path: 'evidence/01/01-step4-failed.png', size: PNG.length },
            { path: 'video/session-1.webm', size: VIDEO.length },
          ],
        });
        const text = JSON.stringify(started);
        expect(text).not.toContain('hunter2');
        expect(text).not.toContain('s3cr3t');
        expect(text).toContain(HIDDEN);

        const put = (file: string) =>
          cloud.received.find((r) => r.path === `/api/shares/abc/files/${file}`)!.bytes;
        expect(put('evidence/01/01-step4-failed.png')).toEqual(PNG);
        expect(put('video/session-1.webm')).toEqual(VIDEO);
      }),
    );

    it.effect('says why in one sentence when Cloud does not take the ticket or the share', () =>
      Effect.gen(function* () {
        const { root } = yield* project;
        const cases = [
          ['unknown-ticket', 'ticket_rejected', 'did not take the upload ticket: it expired'],
          ['used-ticket', 'ticket_used', 'This upload ticket was already used for a share; get'],
          ['refuse', 'cloud_refused', 'You can share 10 reports a day.'],
        ] as const;
        for (const [mode, reason, message] of cases) {
          const cloud = yield* fakeCloud(mode);
          const failure = yield* Effect.flip(shareOn(root, cloud.origin));
          expect(failure).toBeInstanceOf(Failure);
          expect(failure).toMatchObject({ code: ExitCode.ShareFailed, reason });
          expect(failure.message).toContain(message);
          expect(failure.message.split('. ').length).toBe(1);
          // Nothing went up after Cloud refused the start.
          expect(cloud.received.map((r) => r.method)).toEqual(['POST']);
        }
      }),
    );

    it.effect('says when Cloud cannot be reached', () =>
      Effect.gen(function* () {
        const { root } = yield* project;
        // Port 9 (discard) is closed on a machine running tests.
        const failure = yield* Effect.flip(shareOn(root, 'http://127.0.0.1:9'));
        expect(failure).toMatchObject({ code: ExitCode.ShareFailed, reason: 'share_failed' });
        expect(failure.message).toMatch(
          /^Could not reach Screw Bugs Cloud at http:\/\/127.0.0.1:9: /,
        );
      }),
    );

    it.effect('shares only a run that has ended, and sends nothing before', () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { root } = yield* project;
        const running = reportBundleOf(job, { ...ledger, state: 'running' }, {}, '0.1.0');
        const failure = yield* Effect.flip(shareOn(root, cloud.origin, running));
        expect(failure).toMatchObject({ code: ExitCode.Usage, reason: 'run_not_ended' });
        expect(cloud.received).toEqual([]);
      }),
    );

    it.effect(
      'without a ticket, announces the pairing code, claims with its secret, and uploads once approved',
      () =>
        Effect.gen(function* () {
          const cloud = yield* fakeCloud();
          const { root } = yield* project;
          const { fiber, announced, approved } = yield* pairOn(root, cloud.origin);
          while (cloud.pairing.claims.length < 2) yield* tick;
          expect(announced).toMatchObject([
            {
              code: 'K7QM-4MDX',
              confirmUrl: `${cloud.origin}/share/new?request=${'R'.repeat(43)}`,
            },
          ]);
          // Only the secret behind the request's challenge claims it; nothing goes up before.
          expect(challengeOf(cloud.pairing.claims[0]!)).toBe(cloud.pairing.challenge);
          expect(new Set(cloud.pairing.claims).size).toBe(1);
          expect(cloud.received).toEqual([]);
          expect(approved()).toBe(0);
          cloud.pairing.approved = true;
          while (cloud.received.length === 0) yield* tick;
          const done = yield* Fiber.join(fiber);
          expect(approved()).toBe(1);
          expect(done.url).toBe('https://reports.screwbugs.dev/abc/');
          expect(cloud.received.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
            'POST /api/shares',
            'POST /api/shares/abc/complete',
            'PUT /api/shares/abc/files/evidence/01/01-step4-failed.png',
            'PUT /api/shares/abc/files/video/session-1.webm',
          ]);
          expect(cloud.received.every((r) => r.auth === `Bearer ${TICKET}`)).toBe(true);
          // The scrubbed bundle, as with a ticket.
          expect(JSON.stringify(cloud.received[0]!.body)).not.toContain('hunter2');
        }),
    );

    it.effect('without a ticket, ends on Cloud refusing the request, and uploads nothing', () =>
      Effect.gen(function* () {
        const { root } = yield* project;
        const expired = yield* fakeCloud('expire');
        const claimed = yield* pairOn(root, expired.origin);
        while (expired.pairing.claims.length === 0) yield* tick;
        const failure = yield* Effect.flip(Fiber.join(claimed.fiber));
        expect(failure).toMatchObject({
          code: ExitCode.ShareFailed,
          reason: 'share_not_approved',
          message: 'This code expired.',
        });
        expect(expired.received).toEqual([]);

        // A Cloud without share requests yet: one sentence, before any code is shown.
        const old = yield* fakeCloud('old');
        const unsupported = yield* pairOn(root, old.origin);
        const refused = yield* Effect.flip(Fiber.join(unsupported.fiber));
        expect(refused).toMatchObject({ code: ExitCode.ShareFailed, reason: 'cloud_refused' });
        expect(refused.message).toContain('cannot take a share from the command line');
        expect(unsupported.announced).toEqual([]);

        // Unreachable.
        const away = yield* pairOn(root, 'http://127.0.0.1:9');
        const unreachable = yield* Effect.flip(Fiber.join(away.fiber));
        expect(unreachable).toMatchObject({ code: ExitCode.ShareFailed, reason: 'share_failed' });
      }),
    );

    it.effect('without a ticket, stops waiting for the approval after a while', () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { root } = yield* project;
        const { fiber } = yield* pairOn(root, cloud.origin);
        while (cloud.pairing.claims.length === 0) yield* tick;
        yield* TestClock.adjust(SHARE_WAIT_MS);
        const failure = yield* Effect.flip(Fiber.join(fiber));
        expect(failure).toMatchObject({ code: ExitCode.ShareFailed, reason: 'share_not_approved' });
        expect(failure.message).toContain('not approved on Screw Bugs Cloud in time');
        expect(cloud.received).toEqual([]);
      }),
    );

    it.effect(
      'without a ticket, takes no ticket from a claim still in flight at the deadline',
      () =>
        Effect.gen(function* () {
          const cloud = yield* fakeCloud('hold-claim');
          const { root } = yield* project;
          const { fiber, approved } = yield* pairOn(root, cloud.origin);
          while (cloud.pairing.claims.length === 0) yield* tick;
          // Close to the deadline, the person approves, and the claim that gets the ticket hangs.
          yield* TestClock.adjust(SHARE_WAIT_MS - 30_000);
          cloud.pairing.approved = true;
          while (cloud.pairing.held === 0) yield* tick;
          yield* TestClock.adjust('30 seconds');
          const failure = yield* Effect.flip(Fiber.join(fiber));
          expect(failure).toMatchObject({
            code: ExitCode.ShareFailed,
            reason: 'share_not_approved',
          });
          expect(approved()).toBe(0);
          yield* cloud.release;
          expect(cloud.received).toEqual([]);
        }),
    );

    it.effect('without a ticket, never sleeps past the deadline between claims', () =>
      Effect.gen(function* () {
        // Claims 10 seconds apart.
        const cloud = yield* fakeCloud('ok', { interval: 10 });
        const { root } = yield* project;
        const { fiber } = yield* pairOn(root, cloud.origin);
        while (cloud.pairing.claims.length === 0) yield* tick;
        // The next claim, still pending, 5 seconds before the deadline (10 s after the first).
        yield* TestClock.adjust(SHARE_WAIT_MS - 15_000);
        while (cloud.pairing.claims.length < 2)
          yield* TestClock.withLive(Effect.sleep('10 millis'));
        yield* TestClock.withLive(Effect.sleep('50 millis'));
        // The wait after it ends at the deadline, not a whole interval later.
        yield* TestClock.adjust('5 seconds');
        yield* TestClock.withLive(Effect.sleep('50 millis'));
        const ended = yield* Fiber.await(fiber).pipe(
          Effect.timeoutOption('1 second'),
          TestClock.withLive,
        );
        expect(ended._tag).toBe('Some');
        const failure = yield* Effect.flip(Fiber.join(fiber));
        expect(failure).toMatchObject({ code: ExitCode.ShareFailed, reason: 'share_not_approved' });
      }),
    );

    it.effect('without a ticket, asks Cloud nothing for a run that has not ended', () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud();
        const { root } = yield* project;
        const running = reportBundleOf(job, { ...ledger, state: 'running' }, {}, '0.1.0');
        const { fiber, announced } = yield* pairOn(root, cloud.origin, running);
        const failure = yield* Effect.flip(Fiber.join(fiber));
        expect(failure).toMatchObject({ code: ExitCode.Usage, reason: 'run_not_ended' });
        expect(cloud.pairing.challenge).toBe('');
        expect(announced).toEqual([]);
      }),
    );

    it.effect('finds the run by its folder, a job ID or a link to it, and nothing else', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, runs, dir } = yield* project;
        const found = { projectRoot: path.dirname(path.dirname(runs)), runs, jobId: job.jobId };
        expect(yield* locateRun(dir, root)).toEqual(found);
        expect(yield* locateRun(`.screw-bugs/runs/${job.jobId}`, root)).toEqual(found);
        expect(yield* locateRun(job.jobId, root)).toEqual(found);
        // From another folder, by its path: the run's own project.
        const elsewhere = yield* tempRoot;
        expect(yield* locateRun(dir, elsewhere)).toEqual(found);
        const link = path.join(elsewhere, 'the-run');
        yield* fs.symlink(dir, link);
        expect(yield* locateRun(link, elsewhere)).toEqual(found);

        const missing = yield* Effect.flip(locateRun(path.join(root, 'nope'), root));
        expect(missing).toMatchObject({ code: ExitCode.Usage, reason: 'run_not_found' });
        expect(missing.message).toBe(`There is no run folder at ${path.join(root, 'nope')}.`);
        // A job ID of another project is not looked for here.
        const notHere = yield* Effect.flip(locateRun(job.jobId, elsewhere));
        expect(notHere).toMatchObject({ reason: 'run_not_found' });
        // A folder that is not `<project>/.screw-bugs/runs/<job-id>`.
        for (const folder of [path.join(dir, 'video'), runs, root]) {
          const wrong = yield* Effect.flip(locateRun(folder, root));
          expect(wrong).toMatchObject({ code: ExitCode.Usage, reason: 'not_a_run_folder' });
        }
        const file = yield* Effect.flip(locateRun(path.join(dir, 'video', 'session-1.webm'), root));
        expect(file).toMatchObject({ reason: 'run_not_found' });
      }),
    );

    // The CLI's own wiring, with nothing faked: it has built the engine of the project it runs in.
    it.effect('reads a run of another project with that project’s engine, not the CLI’s own', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const saved = (title: string, run: Effect.Success<typeof project>) =>
          Effect.gen(function* () {
            const spec = { ...job.spec, title };
            yield* fs.writeFileString(
              path.join(run.dir, runFiles.job),
              JSON.stringify({ ...job, spec }),
            );
            yield* fs.writeFileString(path.join(run.dir, runFiles.ledger), JSON.stringify(ledger));
          });
        const other = yield* project;
        yield* saved('The other project', other);
        const read = (dir: string, cwd: string) =>
          Effect.gen(function* () {
            const { projectRoot, jobId } = yield* locateRun(dir, cwd);
            const { bundle: bundleOf } = yield* ProjectShares;
            return yield* bundleOf(projectRoot, jobId);
          }).pipe(Effect.provide(appLayer(cwd)));

        // From a project without that run.
        const without = yield* tempRoot;
        expect((yield* read(other.dir, without)).spec.title).toBe('The other project');

        // From a project with a run of the same ID: never the CLI's own one.
        const own = yield* project;
        yield* saved('The CLI’s project', own);
        expect((yield* read(other.dir, own.root)).spec.title).toBe('The other project');
        expect((yield* read(own.dir, own.root)).spec.title).toBe('The CLI’s project');
      }),
    );
  },
);

describe('what share says', () => {
  it('maps Cloud refusals and other failures to one sentence each', () => {
    const cloud = 'https://screwbugs.dev';
    const rejected = shareFailure(
      new ShareFailed({
        message: 'This upload ticket has expired.',
        status: 401,
        code: 'unauthorized',
      }),
      cloud,
    );
    expect(rejected).toMatchObject({
      code: ExitCode.ShareFailed,
      reason: 'ticket_rejected',
      details: { status: 401, cloudError: 'unauthorized' },
    });
    expect(rejected.message).toBe(
      "Screw Bugs Cloud at https://screwbugs.dev did not take the upload ticket: it expired (a ticket lasts 30 minutes), was already used, or is from another Screw Bugs Cloud (give its api with --api); get a new one with Screw Bugs Cloud's create_upload_ticket and run the command again.",
    );
    const limit = shareFailure(
      new ShareFailed({ message: 'You have 50 live shares.', status: 429, code: 'live_limit' }),
      cloud,
    );
    expect(limit).toMatchObject({ reason: 'cloud_refused', message: 'You have 50 live shares.' });
    // A ticket the pairing hand-off claimed: no --ticket to replace, so the command again.
    const claimed = shareFailure(
      new ShareFailed({ message: 'Used.', status: 409, code: 'ticket_used' }),
      cloud,
      'claimed',
    );
    expect(claimed).toMatchObject({ reason: 'ticket_rejected' });
    expect(claimed.message).toBe(
      'Screw Bugs Cloud at https://screwbugs.dev did not take the upload ticket it gave; run the command again.',
    );
    const changed = shareFailure(new ShareFailed({ message: 'x changed.' }), cloud);
    expect(changed).toMatchObject({ reason: 'share_failed', message: 'x changed.', details: {} });
  });

  it("joins share's --ticket with its value, which may start with -", () => {
    expect(joinTicket(['share', 'r', '--ticket', '-vT', '--json'])).toEqual([
      'share',
      'r',
      '--ticket=-vT',
      '--json',
    ]);
    expect(joinTicket(['share', 'r', '--ticket=-vT'])).toEqual(['share', 'r', '--ticket=-vT']);
    expect(joinTicket(['share', 'r', '--ticket'])).toEqual(['share', 'r', '--ticket']);
    expect(joinTicket(['run', '--ticket', '-v'])).toEqual(['run', '--ticket', '-v']);
  });

  it('says how long the link lasts', () => {
    const completed = {
      slug: 'abc',
      url: 'https://reports.screwbugs.dev/abc/report',
      resultUrl: 'https://screwbugs.dev/shares/abc',
      expiresAt: '2026-12-06T10:00:00.000Z',
    };
    expect(sharedSentence('r1', completed)).toBe(
      'Shared run r1 on Screw Bugs Cloud: anyone with the link can open it until 2026-12-06 10:00 UTC.',
    );
    expect(sharedSentence('r1', { ...completed, permanent: true })).toBe(
      'Shared run r1 on Screw Bugs Cloud: anyone with the link can open it, and it does not expire.',
    );
  });
});
