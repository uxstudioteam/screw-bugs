import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Schema } from 'effect';
import {
  CaseStatus,
  casesOf,
  JobId,
  JobRecord,
  JobSpec,
  NewJobSpec,
  ReportBundle,
  Step,
  summaryOf,
} from '../src/schema/index.js';

const decodeJob = (input: unknown) => Effect.exit(Schema.decodeUnknownEffect(JobSpec)(input));
const decodeStep = (input: unknown) => Effect.exit(Schema.decodeUnknownEffect(Step)(input));

describe('schema', () => {
  it('has exactly the four case statuses', () => {
    expect(CaseStatus.literals).toEqual(['passed', 'failed', 'blocked', 'not_verified']);
  });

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
      expect(Exit.isFailure(yield* decodeStep({ action: 'hover', target: { text: 'x' } }))).toBe(
        true,
      );
      expect(Exit.isFailure(yield* decodeStep({ action: 'fill', target: { text: 'x' } }))).toBe(
        true,
      );
      expect(Exit.isFailure(yield* decodeStep({ action: 'goto' }))).toBe(true);
    }),
  );

  it.effect('needs exactly one way of finding a target', () =>
    Effect.gen(function* () {
      const click = (target: unknown) => decodeStep({ action: 'click', target });
      expect(Exit.isFailure(yield* click({}))).toBe(true);
      expect(Exit.isFailure(yield* click({ text: 'a', css: 'b' }))).toBe(true);
      expect(Exit.isFailure(yield* click({ name: 'Save' }))).toBe(true);
      expect(Exit.isSuccess(yield* click({ role: 'link' }))).toBe(true);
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

  it.effect('rejects new jobs with case IDs that differ only in case, but reads old ones', () =>
    Effect.gen(function* () {
      const step = { action: 'press', key: 'Tab' };
      const job = {
        version: 1,
        url: 'https://a.dev',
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
});
