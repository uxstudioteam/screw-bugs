import { NodeHttpClient, NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, FileSystem, Layer, Path } from 'effect';
import { ExitCode } from '../src/cli/exit-codes.js';
import { Failure } from '../src/cli/failure.js';
import { ShareFailed } from '../src/cli/share.js';
import {
  joinTicket,
  locateRun,
  ProjectShares,
  sharedSentence,
  shareFailure,
  shareWithTicket,
} from '../src/cli/share-ticket.js';
import { HIDDEN, scrubBundle } from '../src/core/index.js';
import { type ReportBundle, reportBundleOf } from '../src/schema/index.js';
import { tempRoot } from './fakes.js';
import { bundle, fakeCloud, job, ledger, PNG, TICKET, VIDEO } from './share-fixture.js';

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
