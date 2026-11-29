import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Schema } from 'effect';
import {
  askedOf,
  CaseLedger,
  CaseStatus,
  casesOf,
  JobId,
  JobRecord,
  JobSpec,
  NewJobSpec,
  FrameTarget,
  framesOf,
  ReportBundle,
  Target,
  customTimeoutOf,
  loadTimeoutOf,
  Step,
  summaryOf,
  uploadFilesOf,
} from '../src/schema/index.js';

const decodeJob = (input: unknown) => Effect.exit(Schema.decodeUnknownEffect(JobSpec)(input));
const decodeStep = (input: unknown) => Effect.exit(Schema.decodeUnknownEffect(Step)(input));

describe('schema', () => {
  it('has exactly the four case statuses', () => {
    expect(CaseStatus.literals).toEqual(['passed', 'failed', 'blocked', 'not_verified']);
  });

  it.effect('reads step actions in new ledgers, and ledgers from before them', () =>
    Effect.gen(function* () {
      const ledger = (steps: unknown) => ({
        jobId: '20261103-101500-ab12',
        state: 'finished',
        cases: [{ id: 'a', title: 'A', status: 'passed', evidence: [], session: 1, steps }],
      });
      const decode = Schema.decodeUnknownEffect(CaseLedger);
      const old = yield* decode(ledger([{ index: 1, startMs: 100, endMs: 900 }]));
      expect(old.cases[0]?.steps?.[0]).not.toHaveProperty('action');
      const action = {
        kind: 'click',
        atMs: 420,
        point: { x: 60, y: 35 },
        target: { x: 10, y: 20, width: 100, height: 30 },
        viewport: { width: 1280, height: 800 },
      };
      const current = yield* decode(
        ledger([
          { index: 1, startMs: 100, endMs: 900, action },
          { index: 2, startMs: 900, endMs: 1200, action: { kind: 'press', atMs: 950 } },
        ]),
      );
      expect(current.cases[0]?.steps?.map((s) => s.action)).toEqual([
        action,
        { kind: 'press', atMs: 950 },
      ]);
      // One whose input was not seen has no time.
      const unseen = yield* decode(
        ledger([{ index: 1, startMs: 0, endMs: 1, action: { kind: 'click' } }]),
      );
      expect(unseen.cases[0]?.steps?.[0]?.action).toEqual({ kind: 'click' });
      // An action of a kind it does not know, or with a time that is not a number, does not fit.
      for (const bad of [
        { kind: 'drag', atMs: 1 },
        { kind: 'click', atMs: 'soon' },
      ])
        expect(
          Exit.isFailure(
            yield* Effect.exit(decode(ledger([{ index: 1, startMs: 0, endMs: 1, action: bad }]))),
          ),
        ).toBe(true);
    }),
  );

  it.effect('decodes a minimal job spec', () =>
    Effect.gen(function* () {
      const spec = yield* Schema.decodeUnknownEffect(JobSpec)({ version: 1, url: 'https://a.dev' });
      expect(spec.url).toBe('https://a.dev');
    }),
  );

  it.effect('rejects a job spec without a URL', () =>
    Effect.gen(function* () {
      expect(Exit.isFailure(yield* decodeJob({ version: 1 }))).toBe(true);
    }),
  );

  it.effect('takes only http and https job URLs, local servers included', () =>
    Effect.gen(function* () {
      for (const url of ['http://localhost:3000', 'http://192.168.1.20:8080/app', 'https://a.dev'])
        expect(Exit.isSuccess(yield* decodeJob({ version: 1, url }))).toBe(true);
      for (const url of [
        'file:///etc/hostname',
        'data:text/html,<p>hi</p>',
        'javascript:alert(1)',
        'view-source:https://a.dev',
        'chrome://version',
        'blob:https://a.dev/1234',
        'about:blank',
        'localhost:3000',
        '/relative',
      ]) {
        const exit = yield* decodeJob({ version: 1, url });
        expect(Exit.isFailure(exit)).toBe(true);
        expect(String(exit)).toContain('The URL must start with http:// or https://');
      }
    }),
  );

  it.effect('decodes every step in the vocabulary', () =>
    Effect.gen(function* () {
      const steps = [
        { action: 'goto', url: '/login' },
        { action: 'click', target: { role: 'button', name: 'Sign in' } },
        { action: 'click', target: { text: 'More' } },
        { action: 'hover', target: { text: 'Hi there' }, timeoutMs: 2_000 },
        { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
        { action: 'fill', target: { css: '#password' }, value: '' },
        { action: 'press', key: 'Enter' },
        { action: 'expectText', text: 'Welcome' },
        { action: 'expectUrl', includes: '/dashboard' },
        { action: 'screenshot', name: 'after-login' },
      ];
      const spec = yield* Schema.decodeUnknownEffect(JobSpec)({
        version: 1,
        url: 'https://a.dev',
        cases: [{ id: 'login', title: 'Login works', steps }],
      });
      expect(spec.cases?.[0]?.steps).toEqual(steps);
    }),
  );

  it.effect('rejects unknown actions and missing fields', () =>
    Effect.gen(function* () {
      expect(Exit.isFailure(yield* decodeStep({ action: 'drag', target: { text: 'x' } }))).toBe(
        true,
      );
      expect(Exit.isFailure(yield* decodeStep({ action: 'hover' }))).toBe(true);
      expect(Exit.isFailure(yield* decodeStep({ action: 'fill', target: { text: 'x' } }))).toBe(
        true,
      );
      expect(Exit.isFailure(yield* decodeStep({ action: 'goto' }))).toBe(true);
    }),
  );

  it.effect('takes an expected HTTP status on goto and reload only', () =>
    Effect.gen(function* () {
      expect(Exit.isSuccess(yield* decodeStep({ action: 'goto', url: '/x', status: 404 }))).toBe(
        true,
      );
      expect(Exit.isSuccess(yield* decodeStep({ action: 'reload', status: 500 }))).toBe(true);
      for (const status of [404.5, 199, 600, '404'])
        expect(Exit.isFailure(yield* decodeStep({ action: 'goto', url: '/x', status }))).toBe(true);
    }),
  );

  it.effect('needs exactly one way of finding a target', () =>
    Effect.gen(function* () {
      const click = (target: unknown) => decodeStep({ action: 'click', target });
      expect(Exit.isFailure(yield* click({}))).toBe(true);
      expect(Exit.isFailure(yield* click({ text: 'a', css: 'b' }))).toBe(true);
      expect(Exit.isFailure(yield* click({ name: 'Save' }))).toBe(true);
      expect(Exit.isSuccess(yield* click({ role: 'link' }))).toBe(true);
      expect(Exit.isSuccess(yield* click({ alt: 'Acme logo' }))).toBe(true);
      expect(Exit.isFailure(yield* click({ alt: 'Acme logo', text: 'Acme' }))).toBe(true);
      expect(Exit.isFailure(yield* click({ alt: '' }))).toBe(true);
    }),
  );

  it.effect('takes expectNoText with a frame or a target, not both', () =>
    Effect.gen(function* () {
      const step = { action: 'expectNoText', text: 'Acme' };
      const frame = { css: 'iframe.preview' };
      expect(Exit.isSuccess(yield* decodeStep(step))).toBe(true);
      expect(Exit.isSuccess(yield* decodeStep({ ...step, frame, timeoutMs: 20_000 }))).toBe(true);
      expect(
        Exit.isSuccess(yield* decodeStep({ ...step, target: { frame, css: '.clients' } })),
      ).toBe(true);
      const both = yield* decodeStep({ ...step, frame, target: { css: '.clients' } });
      expect(String(both)).toContain('With target, give the frame in the target itself');
      expect(Exit.isFailure(yield* decodeStep({ ...step, text: '' }))).toBe(true);
    }),
  );

  it.effect('takes expectLink with a target and an address, contains by default', () =>
    Effect.gen(function* () {
      const link = { action: 'expectLink', target: { role: 'link', name: 'LinkedIn' } };
      expect(Exit.isSuccess(yield* decodeStep({ ...link, href: 'linkedin.com/in/' }))).toBe(true);
      expect(
        Exit.isSuccess(
          yield* decodeStep({
            ...link,
            target: { frame: { css: 'iframe.preview' }, alt: 'Acme logo' },
            href: 'https://acme.example/',
            match: 'exact',
            timeoutMs: 10_000,
          }),
        ),
      ).toBe(true);
      expect(Exit.isFailure(yield* decodeStep({ ...link, href: '' }))).toBe(true);
      expect(Exit.isFailure(yield* decodeStep({ ...link, href: 'x', match: 'prefix' }))).toBe(true);
      expect(Exit.isFailure(yield* decodeStep({ action: 'expectLink', href: 'x' }))).toBe(true);
    }),
  );

  it.effect('keeps names that become file names safe', () =>
    Effect.gen(function* () {
      expect(Exit.isFailure(yield* decodeStep({ action: 'screenshot', name: '../x' }))).toBe(true);
      const caseWith = (id: string) =>
        decodeJob({
          version: 1,
          url: 'https://a.dev',
          cases: [{ id, title: 'T', steps: [{ action: 'press', key: 'Tab' }] }],
        });
      expect(Exit.isFailure(yield* caseWith('a/b'))).toBe(true);
      expect(Exit.isSuccess(yield* caseWith('a.b_c-1'))).toBe(true);
      expect(Schema.is(JobId)('../etc')).toBe(false);
      expect(Schema.is(JobId)('20261029-104857-3f9a')).toBe(true);
    }),
  );

  it.effect('rejects duplicate case IDs and cases without steps', () =>
    Effect.gen(function* () {
      const step = { action: 'press', key: 'Tab' };
      const job = (cases: unknown) => decodeJob({ version: 1, url: 'https://a.dev', cases });
      expect(
        Exit.isFailure(
          yield* job([
            { id: 'a', title: 'A', steps: [step] },
            { id: 'a', title: 'B', steps: [step] },
          ]),
        ),
      ).toBe(true);
      expect(Exit.isFailure(yield* job([{ id: 'a', title: 'A', steps: [] }]))).toBe(true);
    }),
  );

  it.effect('lets any case but the first continue from the one before it', () =>
    Effect.gen(function* () {
      const steps = [{ action: 'expectText', text: 'Ready' }];
      const job = (first: boolean) => ({
        version: 1,
        url: 'https://a.dev',
        cases: [
          { id: 'make', title: 'Make', steps, ...(first ? { continue: true } : {}) },
          { id: 'check', title: 'Check', continue: true, steps },
        ],
      });
      expect(Exit.isSuccess(yield* decodeJob(job(false)))).toBe(true);
      const exit = yield* decodeJob(job(true));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain(
        'The first case, "make", cannot continue: there is no case before it to continue from.',
      );
    }),
  );

  it.effect('rejects new jobs with case IDs that differ only in case, but reads old ones', () =>
    Effect.gen(function* () {
      const step = { action: 'press', key: 'Tab' };
      const job = {
        version: 1,
        url: 'https://a.dev',
        trigger: { source: 'local-agent', prompt: 'Check login.' },
        cases: [
          { id: 'Login', title: 'A', steps: [step] },
          { id: 'login', title: 'B', steps: [step] },
        ],
      };
      const exit = yield* Effect.exit(Schema.decodeUnknownEffect(NewJobSpec)(job));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain(
        'Case IDs "Login" and "login" differ only in case; make them unique ignoring case',
      );
      // A run recorded before the rule still reads.
      expect(Exit.isSuccess(yield* decodeJob(job))).toBe(true);
    }),
  );

  it.effect('takes reserved Windows names, since they never become file names', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Schema.decodeUnknownEffect(NewJobSpec)({
          version: 1,
          url: 'https://a.dev',
          trigger: { source: 'local-agent', prompt: 'Check the names.' },
          cases: ['CON', 'nul.txt', 'COM1', 'lpt1', 'a.'].map((id) => ({
            id,
            title: id,
            steps: [{ action: 'screenshot', name: id }],
          })),
        }),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
    }),
  );

  it.effect(
    'needs a trigger on a new job, from GitHub, Slack or a local agent, but reads old jobs without',
    () =>
      Effect.gen(function* () {
        const base = { version: 1, url: 'https://a.dev' };
        const decodeNew = (job: unknown) =>
          Effect.exit(Schema.decodeUnknownEffect(NewJobSpec)(job));
        expect(String(yield* decodeNew(base))).toContain('trigger');
        for (const source of ['github', 'slack', 'local-agent'])
          expect(
            Exit.isSuccess(yield* decodeNew({ ...base, trigger: { source, prompt: 'Check it.' } })),
          ).toBe(true);
        expect(
          Exit.isSuccess(
            yield* decodeNew({
              ...base,
              trigger: {
                source: 'github',
                prompt: 'Check it.',
                url: 'https://github.com/a/b/pull/1',
              },
            }),
          ),
        ).toBe(true);
        for (const trigger of [
          { source: 'email', prompt: 'Check it.' },
          { source: 'slack', prompt: '  ' },
          { source: 'slack' },
          { source: 'slack', prompt: 'Check it.', url: 'javascript:alert(1)' },
        ])
          expect(Exit.isFailure(yield* decodeNew({ ...base, trigger }))).toBe(true);
        // Runs recorded before triggers still read, with their request in `instructions`.
        const old = yield* Schema.decodeUnknownEffect(JobSpec)({ ...base, instructions: ' Hi ' });
        expect(askedOf(old)).toEqual({ prompt: 'Hi' });
        expect(askedOf({ ...old, instructions: ' ' })).toBeUndefined();
        expect(
          askedOf({
            ...old,
            trigger: { source: 'slack', prompt: 'From Slack', url: 'https://s.dev/1' },
          }),
        ).toEqual({ prompt: 'From Slack', source: 'slack', url: 'https://s.dev/1' });
      }),
  );

  it('gives a job without cases one "page loads" case', () => {
    expect(casesOf({ version: 1, url: 'https://a.dev' })).toEqual([
      {
        id: 'page-loads',
        title: 'Page loads',
        steps: [
          { action: 'goto', url: 'https://a.dev' },
          { action: 'screenshot', name: 'page' },
        ],
      },
    ]);
  });

  it.effect('carries instructions and summary from the job record into the report bundle', () =>
    Effect.gen(function* () {
      const spec = {
        version: 1,
        url: 'https://a.dev',
        instructions: 'make sure login still works',
        summary: 'Signing in with a test account reaches the dashboard.',
      };
      const record = { jobId: '20261029-104857-3f9a', spec, createdAt: '2026-10-29T10:48:57Z' };
      const job = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JobRecord))(
        JSON.stringify(record),
      );
      const ledger = { jobId: job.jobId, state: 'finished', cases: [] };
      const bundle = yield* Schema.decodeUnknownEffect(ReportBundle)({
        formatVersion: 1,
        jobId: job.jobId,
        spec: job.spec,
        ledger,
        startedAt: job.createdAt,
        summary: summaryOf(job.spec),
        device: { kind: 'desktop', label: 'Desktop' },
        files: { ledger: 'ledger.json', evidenceDir: 'evidence' },
      });
      expect(bundle.spec.instructions).toBe(spec.instructions);
      expect(bundle.summary).toEqual({ text: spec.summary, derived: false });
      expect(yield* Schema.encodeEffect(ReportBundle)(bundle)).toMatchObject({ spec });
    }),
  );

  it('derives a summary from the case titles when none is given', () => {
    const step = { action: 'expectText', text: 'Hi' } as const;
    expect(summaryOf({ version: 1, url: 'https://a.dev' })).toEqual({
      text: 'Checks: page loads',
      derived: true,
    });
    expect(
      summaryOf({
        version: 1,
        url: 'https://a.dev',
        summary: '  ',
        cases: [
          { id: 'home', title: 'Page loads', steps: [step] },
          { id: 'signup', title: 'Signup with a valid email.', steps: [step] },
          { id: 'taken', title: 'Error  on a\ntaken email', steps: [step] },
          { id: 'url', title: 'URL keeps the query', steps: [step] },
        ],
      }),
    ).toEqual({
      text: 'Checks: page loads; signup with a valid email; error on a taken email; URL keeps the query',
      derived: true,
    });
    expect(summaryOf({ version: 1, url: 'https://a.dev', summary: 'Signup works.' })).toEqual({
      text: 'Signup works.',
      derived: false,
    });
  });

  it('never plans from instructions or summary: they add no cases', () => {
    expect(
      casesOf({
        version: 1,
        url: 'https://a.dev',
        instructions: 'Test checkout and the cart.',
        summary: 'Checkout and the cart work.',
      }),
    ).toEqual(casesOf({ version: 1, url: 'https://a.dev' }));
  });

  describe('upload, reload and timeoutMs', () => {
    const upload = (files: unknown, extra: object = {}) =>
      decodeStep({ action: 'upload', target: { text: 'Upload' }, files, ...extra });
    const failsWith = (exit: Exit.Exit<unknown, unknown>, message: string) => {
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain(message);
    };

    it.effect('takes upload files as paths or as path and about', () =>
      Effect.gen(function* () {
        const files = [
          'fixtures/resume.pdf',
          { path: 'fixtures/photo.png', about: 'A square photo of a fictional designer.' },
          { path: './a b/ü.txt' },
        ];
        const step = yield* Schema.decodeUnknownEffect(Step)({
          action: 'upload',
          target: { role: 'button', name: 'Upload' },
          files,
          timeoutMs: 120_000,
        });
        expect(step).toEqual({
          action: 'upload',
          target: { role: 'button', name: 'Upload' },
          files,
          timeoutMs: 120_000,
        });
      }),
    );

    it.effect('rejects upload paths that are absolute or leave the project, as plain errors', () =>
      Effect.gen(function* () {
        for (const path of [
          '/etc/passwd',
          '\\\\server\\share\\a.pdf',
          'C:\\Users\\a.pdf',
          'C:a.pdf',
        ])
          failsWith(yield* upload([path]), 'is absolute; give a path relative to the project');
        for (const path of ['../secret.pdf', 'fixtures/../../x.pdf', 'a\\..\\..\\b.pdf'])
          failsWith(yield* upload([path]), 'leaves the project; ".." is not allowed');
        failsWith(yield* upload(['fixtures/']), 'is a folder; give the path of a file');
        failsWith(yield* upload([{ path: '/abs.pdf', about: 'x' }]), 'is absolute');
        expect(Exit.isFailure(yield* upload(['']))).toBe(true);
        expect(Exit.isSuccess(yield* upload(['fixtures/..pdf']))).toBe(true);
      }),
    );

    it.effect('takes 1 to 10 files, and an about of at most 200 characters', () =>
      Effect.gen(function* () {
        failsWith(yield* upload([]), 'Give 1-10 files');
        const eleven = Array.from({ length: 11 }, (_, i) => `f${i}.txt`);
        failsWith(yield* upload(eleven), 'Give 1-10 files');
        expect(Exit.isSuccess(yield* upload(eleven.slice(0, 10)))).toBe(true);
        failsWith(
          yield* upload([{ path: 'a.pdf', about: 'x'.repeat(201) }]),
          'Use at most 200 characters',
        );
        expect(Exit.isSuccess(yield* upload([{ path: 'a.pdf', about: 'x'.repeat(200) }]))).toBe(
          true,
        );
        expect(Exit.isFailure(yield* decodeStep({ action: 'upload', files: ['a.pdf'] }))).toBe(
          true,
        );
      }),
    );

    it.effect('takes reload, with or without timeoutMs', () =>
      Effect.gen(function* () {
        expect(Exit.isSuccess(yield* decodeStep({ action: 'reload' }))).toBe(true);
        expect(Exit.isSuccess(yield* decodeStep({ action: 'reload', timeoutMs: 60_000 }))).toBe(
          true,
        );
      }),
    );

    it.effect('takes timeoutMs from 100 to 180000 on every step that waits', () =>
      Effect.gen(function* () {
        const waiting = [
          { action: 'goto', url: '/' },
          { action: 'reload' },
          { action: 'click', target: { text: 'Go' } },
          { action: 'fill', target: { label: 'Name' }, value: 'Ada' },
          { action: 'upload', target: { text: 'Upload' }, files: ['a.pdf'] },
          { action: 'press', key: 'Enter' },
          { action: 'expectText', text: 'Ready' },
          { action: 'expectUrl', includes: '/done' },
          { action: 'waitFor', target: { css: '.busy' }, state: 'detached' },
          { action: 'scroll', target: { text: 'Footer' } },
        ];
        for (const step of waiting) {
          for (const timeoutMs of [100, 10_000, 180_000])
            expect(Exit.isSuccess(yield* decodeStep({ ...step, timeoutMs }))).toBe(true);
          for (const timeoutMs of [99, 180_001, 1.5, -1, 0])
            failsWith(
              yield* decodeStep({ ...step, timeoutMs }),
              'timeoutMs must be a whole number of milliseconds from 100 to 180000 (180 s)',
            );
          expect(Exit.isFailure(yield* decodeStep({ ...step, timeoutMs: '5000' }))).toBe(true);
        }
      }),
    );

    it('gives page loads at least the default time, and names only non-default timeouts', () => {
      expect(loadTimeoutOf({ action: 'goto', url: '/' })).toBe(15_000);
      expect(loadTimeoutOf({ action: 'goto', url: '/', timeoutMs: 1_000 })).toBe(1_000);
      expect(loadTimeoutOf({ action: 'reload', timeoutMs: 90_000 })).toBe(90_000);
      expect(loadTimeoutOf({ action: 'press', key: 'Enter', timeoutMs: 60_000 })).toBe(60_000);
      expect(loadTimeoutOf({ action: 'click', target: { text: 'a' }, timeoutMs: 1_000 })).toBe(
        15_000,
      );
      expect(loadTimeoutOf({ action: 'expectText', text: 'a', timeoutMs: 120_000 })).toBe(120_000);
      expect(loadTimeoutOf({ action: 'screenshot', name: 'a' })).toBe(15_000);
      expect(loadTimeoutOf(undefined)).toBe(15_000);
      expect(
        customTimeoutOf({ action: 'expectText', text: 'a', timeoutMs: 5_000 }),
      ).toBeUndefined();
      expect(customTimeoutOf({ action: 'expectText', text: 'a', timeoutMs: 120_000 })).toBe(
        120_000,
      );
      expect(customTimeoutOf({ action: 'goto', url: '/', timeoutMs: 15_000 })).toBeUndefined();
      expect(customTimeoutOf({ action: 'goto', url: '/', timeoutMs: 5_000 })).toBe(5_000);
    });

    it('lists each upload file of a job once, keeping an about', () => {
      const step = (files: ReadonlyArray<unknown>) =>
        ({ action: 'upload', target: { text: 'Up' }, files }) as Step;
      expect(
        uploadFilesOf([
          { id: 'a', title: 'A', steps: [step(['f/a.pdf', 'f/b.png'])] },
          { id: 'b', title: 'B', steps: [step([{ path: 'f/a.pdf', about: 'A résumé' }])] },
        ]),
      ).toEqual([{ path: 'f/a.pdf', about: 'A résumé' }, { path: 'f/b.png' }]);
    });
  });
  describe('frames, waitFor, scroll and allowMismatch', () => {
    const failsWith = (exit: Exit.Exit<unknown, unknown>, message: string) => {
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain(message);
    };
    const decodeTarget = (input: unknown) => Effect.exit(Schema.decodeUnknownEffect(Target)(input));

    it.effect('takes a frame on a target: one iframe, or a list outermost first', () =>
      Effect.gen(function* () {
        const one = { frame: { css: 'iframe.preview' }, text: "Hi, I'm Nadia" };
        expect(yield* Schema.decodeUnknownEffect(Target)(one)).toEqual(one);
        const nested = {
          frame: [{ css: '#outer' }, { role: 'region', name: 'Preview' }],
          role: 'button',
          name: 'Save',
        };
        expect(yield* Schema.decodeUnknownEffect(Target)(nested)).toEqual(nested);
        expect(framesOf(one.frame)).toEqual([{ css: 'iframe.preview' }]);
        expect(framesOf(nested.frame)).toEqual(nested.frame);
        expect(framesOf(undefined)).toEqual([]);
        expect(
          Exit.isSuccess(
            yield* decodeTarget({ frame: [1, 2, 3, 4].map((n) => ({ css: `#f${n}` })), text: 'a' }),
          ),
        ).toBe(true);
      }),
    );

    it.effect('rejects frames that are not one way of finding an element, or too deep', () =>
      Effect.gen(function* () {
        failsWith(
          yield* decodeTarget({ frame: { css: 'iframe', text: 'x' }, text: 'a' }),
          'Set exactly one of role, text, label, alt or css',
        );
        failsWith(
          yield* decodeTarget({ frame: { name: 'Preview' }, text: 'a' }),
          'Set exactly one of role, text, label, alt or css',
        );
        failsWith(
          yield* decodeTarget({ frame: { css: '#inner', frame: { css: '#outer' } }, text: 'a' }),
          'A frame cannot have its own frame; give frames inside frames as a list, outermost first',
        );
        failsWith(yield* decodeTarget({ frame: [], text: 'a' }), 'Give 1-4 frames');
        failsWith(
          yield* decodeTarget({
            frame: [1, 2, 3, 4, 5].map((n) => ({ css: `#f${n}` })),
            text: 'a',
          }),
          'Give 1-4 frames',
        );
        // A frame alone does not say which element.
        failsWith(
          yield* decodeTarget({ frame: { css: 'iframe' } }),
          'Set exactly one of role, text, label, alt or css',
        );
        expect(
          Exit.isFailure(yield* Effect.exit(Schema.decodeUnknownEffect(FrameTarget)({}))),
        ).toBe(true);
      }),
    );

    it.effect('takes a frame on expectText, and on the targets of every step', () =>
      Effect.gen(function* () {
        const frame = { css: 'iframe.preview' };
        for (const step of [
          { action: 'expectText', text: 'Hi', frame },
          { action: 'expectText', text: 'Hi', frame: [frame, { css: '#inner' }] },
          { action: 'click', target: { frame, text: 'Contact' } },
          { action: 'hover', target: { frame, text: 'Contact' } },
          { action: 'fill', target: { frame, label: 'Name' }, value: 'Ada' },
          { action: 'upload', target: { frame, label: 'CV' }, files: ['a.pdf'] },
          { action: 'waitFor', target: { frame, css: '.ready' } },
          { action: 'scroll', target: { frame, text: 'Footer' } },
        ])
          expect(yield* Schema.decodeUnknownEffect(Step)(step)).toEqual(step);
        failsWith(
          yield* decodeStep({ action: 'expectText', text: 'Hi', frame: { text: 'x', css: 'y' } }),
          'Set exactly one of role, text, label, alt or css',
        );
      }),
    );

    it.effect('takes waitFor with a state, visible by default', () =>
      Effect.gen(function* () {
        for (const state of ['visible', 'hidden', 'attached', 'detached'])
          expect(
            Exit.isSuccess(yield* decodeStep({ action: 'waitFor', target: { css: '.x' }, state })),
          ).toBe(true);
        expect(
          yield* Schema.decodeUnknownEffect(Step)({ action: 'waitFor', target: { text: 'Done' } }),
        ).toEqual({ action: 'waitFor', target: { text: 'Done' } });
        expect(
          Exit.isFailure(
            yield* decodeStep({ action: 'waitFor', target: { css: '.x' }, state: 'gone' }),
          ),
        ).toBe(true);
        expect(Exit.isFailure(yield* decodeStep({ action: 'waitFor', state: 'visible' }))).toBe(
          true,
        );
        expect(customTimeoutOf({ action: 'waitFor', target: { css: '.x' } })).toBeUndefined();
        expect(
          customTimeoutOf({ action: 'waitFor', target: { css: '.x' }, timeoutMs: 30_000 }),
        ).toBe(30_000);
      }),
    );

    it.effect('takes scroll with exactly one of target, to and by, by bounded', () =>
      Effect.gen(function* () {
        for (const step of [
          { action: 'scroll', target: { text: 'Footer' } },
          { action: 'scroll', to: 'bottom' },
          { action: 'scroll', to: 'top', frame: { css: 'iframe' } },
          { action: 'scroll', by: 800 },
          { action: 'scroll', by: -20_000, frame: [{ css: '#a' }, { css: '#b' }] },
          { action: 'scroll', by: 20_000, timeoutMs: 10_000 },
        ])
          expect(yield* Schema.decodeUnknownEffect(Step)(step)).toEqual(step);
        for (const step of [
          { action: 'scroll' },
          { action: 'scroll', frame: { css: 'iframe' } },
          { action: 'scroll', to: 'top', by: 10 },
          { action: 'scroll', target: { text: 'a' }, to: 'bottom' },
        ])
          failsWith(yield* decodeStep(step), 'Set exactly one of target, to or by');
        failsWith(
          yield* decodeStep({ action: 'scroll', target: { text: 'a' }, frame: { css: 'iframe' } }),
          'With target, give the frame in the target itself',
        );
        for (const by of [0, 20_001, -20_001, 1.5])
          failsWith(
            yield* decodeStep({ action: 'scroll', by }),
            'by must be a whole number of pixels from -20000 to 20000, not 0',
          );
        expect(Exit.isFailure(yield* decodeStep({ action: 'scroll', to: 'middle' }))).toBe(true);
      }),
    );

    it.effect('takes allowMismatch only on a file object', () =>
      Effect.gen(function* () {
        const step = {
          action: 'upload',
          target: { text: 'Upload' },
          files: [{ path: 'fixtures/fake.pdf', about: 'Text named .pdf', allowMismatch: true }],
        };
        expect(yield* Schema.decodeUnknownEffect(Step)(step)).toEqual(step);
        expect(
          Exit.isFailure(
            yield* decodeStep({ ...step, files: [{ path: 'a.pdf', allowMismatch: 'yes' }] }),
          ),
        ).toBe(true);
        expect(
          uploadFilesOf([
            { id: 'a', title: 'A', steps: [step as Step] },
            {
              id: 'b',
              title: 'B',
              steps: [
                {
                  action: 'upload',
                  target: { text: 'Up' },
                  files: [{ path: 'fixtures/fake.pdf', allowMismatch: true }],
                },
              ],
            },
          ]),
        ).toEqual([{ path: 'fixtures/fake.pdf', about: 'Text named .pdf', allowMismatch: true }]);
      }),
    );
  });
});
