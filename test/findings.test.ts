import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Schema } from 'effect';
import {
  checkFindings,
  contentWithin,
  PASS_NOT_ALLOWED,
  elementBoxes,
  evidencePackOf,
  parseSelector,
  placeMarks,
  resolveHighlight,
  resolveTarget,
  videoProblemOf,
  webmDurationMs,
} from '../src/core/index.js';
import { schemaProblems } from '../src/cli/operations.js';
import {
  agentFailures,
  agentPasses,
  type Candidate,
  candidateKey,
  CaseLedger,
  Findings,
  type JobRecord,
  JobSpec,
  judgedLedger,
  ShotPage,
} from '../src/schema/index.js';

const job: JobRecord = {
  jobId: '20261030-100000-aaaaaaaa' as never,
  createdAt: '2026-10-30T10:00:00.000Z',
  spec: {
    version: 1,
    url: 'https://a.dev/',
    cases: [
      {
        id: 'login',
        title: 'Login works',
        success: 'The dashboard greets the user by name.',
        steps: [
          { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
          { action: 'click', target: { role: 'button', name: 'Sign in' } },
          { action: 'expectText', text: 'Welcome' },
        ],
      },
      { id: 'home', title: 'Home loads', steps: [{ action: 'goto', url: '/' }] },
    ],
  },
};

const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  sessions: [{ number: 1, startedAt: job.createdAt, video: 'video/session-1.webm' }],
  cases: [
    {
      id: 'login',
      title: 'Login works',
      status: 'failed',
      step: 3,
      reason: 'Step 3 (expectText "Welcome"): The text "Welcome" did not appear.',
      evidence: ['evidence/01/01-step2-click.png', 'evidence/01/02-step3-failed.png'],
      session: 1,
      startMs: 10,
      endMs: 7_000,
      steps: [
        { index: 0, startMs: 10, endMs: 400 },
        { index: 1, startMs: 400, endMs: 600 },
        { index: 2, startMs: 600, endMs: 1_100 },
        { index: 3, startMs: 1_100, endMs: 6_900 },
      ],
      shots: [
        {
          id: '01-01',
          path: 'evidence/01/01-step2-click.png',
          name: 'step2-click',
          kind: 'step',
          step: 2,
          fullPage: false,
          width: 1280,
          height: 800,
          page: 'evidence/01/01-step2-click.json',
        },
        {
          id: '01-02',
          path: 'evidence/01/02-step3-failed.png',
          name: 'step3-failed',
          kind: 'failure',
          step: 3,
          fullPage: true,
          width: 1280,
          height: 1600,
        },
      ],
    },
    {
      id: 'home',
      title: 'Home loads',
      status: 'passed',
      evidence: [],
      session: 1,
      startMs: 7_000,
      endMs: 7_500,
      steps: [{ index: 1, startMs: 7_000, endMs: 7_500 }],
    },
  ],
};

const pack = evidencePackOf(job, ledger);

const findings = (overrides: Partial<Findings> = {}): Findings => ({
  headline: 'Login is broken after sign-in.',
  fixes: [
    {
      title: 'Show the dashboard',
      severity: 'high',
      caseIds: ['login'],
      why: 'Users cannot get in.',
      video: { caseId: 'login', ms: 1_100 },
    },
  ],
  cases: [
    {
      id: 'login',
      did: ['Signed in with a valid email.'],
      highlights: [{ shot: '01-01', target: { role: 'button', name: 'Sign in' }, mark: 'green' }],
      keyMoments: [{ ms: 1_100, label: 'Waiting for the welcome' }],
    },
  ],
  ...overrides,
});

const decode = (input: unknown) =>
  Effect.runSync(Effect.exit(Schema.decodeUnknownEffect(Findings)(input, { errors: 'all' })));

describe('evidence pack', () => {
  it('gives per case its status, steps with timecodes, screenshot IDs and what success looks like', () => {
    const [login, home] = pack.cases;
    expect(login).toMatchObject({
      id: 'login',
      status: 'failed',
      step: 3,
      success: 'The dashboard greets the user by name.',
      startMs: 10,
      endMs: 7_000,
      timecodes: [10, 400, 600, 1_100, 7_000],
      shots: [
        { id: '01-01', kind: 'step', step: 2 },
        { id: '01-02', kind: 'failure', step: 3 },
      ],
    });
    expect(login?.steps.map((s) => [s.index, s.text, s.state])).toEqual([
      [0, 'goto https://a.dev/', 'ran'],
      [1, 'fill label "Email"', 'ran'],
      [2, 'click button "Sign in"', 'ran'],
      [3, 'expectText "Welcome"', 'decided'],
    ]);
    expect(home?.timecodes).toEqual([7_000, 7_500]);
    expect(pack.videos).toEqual([{ session: 1, path: 'video/session-1.webm' }]);
    expect(pack.sessionNote).toContain('one browser session');
  });
});

describe('findings', () => {
  it('takes findings that fit the run', () => {
    expect(Exit.isSuccess(decode(findings()))).toBe(true);
    expect(checkFindings(findings(), pack)).toEqual([]);
  });

  it('has no way to set a status', () => {
    const exit = decode({ ...findings(), cases: [{ id: 'login', status: 'passed' }] });
    // Unknown keys are dropped, never read: the decoded findings carry no status.
    expect(Exit.isSuccess(exit) && JSON.stringify(exit.value)).not.toContain('status');
    expect(Object.keys(Findings.fields)).not.toContain('status');
  });

  it("takes a case's failed verdict: one short line, for a case of the run", () => {
    const failed = findings({
      fixes: [],
      cases: [{ id: 'home', failed: 'The home page shows another user’s name.' }],
    });
    expect(Exit.isSuccess(decode(failed))).toBe(true);
    expect(checkFindings(failed, pack)).toEqual([]);
    const error = Effect.runSync(
      Effect.flip(
        Schema.decodeUnknownEffect(Findings)(
          {
            ...failed,
            cases: [
              { id: 'home', failed: 'x'.repeat(161) },
              { id: 'login', failed: ' ' },
              { id: 'home', failed: 'Wrong user\nSecond line' },
            ],
          },
          { errors: 'all' },
        ),
      ),
    );
    expect(schemaProblems(error.message)).toEqual([
      'cases[0].failed: Use at most 160 characters',
      'cases[1].failed: Must not be blank',
      'cases[2].failed: Use one line, with no line breaks',
    ]);
    expect(
      checkFindings(findings({ fixes: [], cases: [{ id: 'nope', failed: 'Wrong' }] }), pack),
    ).toEqual(['cases[0].id: "nope" is not a case of this run; use one of: login, home.']);
  });

  it("turns cases into failures: the agent's verdict wins, the code's status stays beside it", () => {
    const judged = judgedLedger(
      ledger,
      findings({
        cases: [
          { id: 'home', failed: 'Shows another user.', didnt: ['Slow'] },
          { id: 'login', failed: 'Never signs in.' },
        ],
      }),
    );
    expect(judged.cases.map((c) => [c.id, c.status, c.checkStatus, c.agentFailed])).toEqual([
      ['login', 'failed', 'failed', 'Never signs in.'],
      ['home', 'failed', 'passed', 'Shows another user.'],
    ]);
    // didnt alone never fails a case, and the ledger itself is left as the code wrote it.
    const listed = judgedLedger(ledger, findings({ cases: [{ id: 'home', didnt: ['Slow'] }] }));
    expect(listed.cases.map((c) => c.status)).toEqual(['failed', 'passed']);
    expect(ledger.cases.map((c) => c.status)).toEqual(['failed', 'passed']);
    expect(agentFailures(undefined).size).toBe(0);
    // A blocked case it marks failed shows failed, with the code's blocked beside it.
    const blocked: CaseLedger = {
      ...ledger,
      cases: [{ ...ledger.cases[1]!, status: 'blocked', reason: 'No account.' }],
    };
    const [one] = judgedLedger(
      blocked,
      findings({ cases: [{ id: 'home', failed: 'Broken.' }] }),
    ).cases;
    expect([one!.status, one!.checkStatus, one!.reason]).toEqual([
      'failed',
      'blocked',
      'No account.',
    ]);
  });

  it("takes a case's passed verdict only where the submit allows it, for a case the code failed or blocked", () => {
    const passed = findings({
      cases: [{ id: 'login', passed: 'The step expected the wrong text; the dashboard greets.' }],
    });
    expect(Exit.isSuccess(decode(passed))).toBe(true);
    // Off by default: never the agent's own choice.
    expect(checkFindings(passed, pack)).toEqual([`cases[0].passed: ${PASS_NOT_ALLOWED}`]);
    expect(checkFindings(passed, pack, { agentMayPass: false })).toEqual([
      `cases[0].passed: ${PASS_NOT_ALLOWED}`,
    ]);
    expect(PASS_NOT_ALLOWED).toContain('"review": {"agentMayPass": true} in screw-bugs.json');
    expect(checkFindings(passed, pack, { agentMayPass: true })).toEqual([]);
    // Nothing to overrule on a passed case, and never with failed.
    expect(
      checkFindings(findings({ fixes: [], cases: [{ id: 'home', passed: 'Fine.' }] }), pack, {
        agentMayPass: true,
      }),
    ).toEqual([
      'cases[0].passed: case "home" is passed, and only a case the checks failed or blocked ' +
        'can be marked passed; leave passed out.',
    ]);
    expect(
      checkFindings(
        findings({ cases: [{ id: 'login', failed: 'Broken.', passed: 'Fine.' }] }),
        pack,
        { agentMayPass: true },
      ),
    ).toEqual(['cases[0].passed: case "login" has both failed and passed; keep one.']);
    const notVerified = evidencePackOf(job, {
      ...ledger,
      cases: [{ ...ledger.cases[0]!, status: 'not_verified' }, ledger.cases[1]!],
    });
    expect(checkFindings(passed, notVerified, { agentMayPass: true })).toEqual([
      'cases[0].passed: case "login" is not verified, and only a case the checks failed or ' +
        'blocked can be marked passed; leave passed out.',
    ]);
    const blocked = evidencePackOf(job, {
      ...ledger,
      cases: [{ ...ledger.cases[0]!, status: 'blocked' }, ledger.cases[1]!],
    });
    expect(checkFindings(passed, blocked, { agentMayPass: true })).toEqual([]);
    const error = Effect.runSync(
      Effect.flip(
        Schema.decodeUnknownEffect(Findings)(
          { ...passed, cases: [{ id: 'login', passed: 'Right page\nSecond line' }] },
          { errors: 'all' },
        ),
      ),
    );
    expect(schemaProblems(error.message)).toEqual([
      'cases[0].passed: Use one line, with no line breaks',
    ]);
  });

  it("shows a case the agent passed as passed, the code's status and reason beside it", () => {
    const judged = judgedLedger(
      ledger,
      findings({ cases: [{ id: 'login', passed: 'The check expected the wrong text.' }] }),
    );
    expect(
      judged.cases.map((c) => [c.id, c.status, c.checkStatus, c.agentPassed, c.reason]),
    ).toEqual([
      [
        'login',
        'passed',
        'failed',
        'The check expected the wrong text.',
        'Step 3 (expectText "Welcome"): The text "Welcome" did not appear.',
      ],
      ['home', 'passed', 'passed', undefined, undefined],
    ]);
    // A saved passed never touches a case the code passed or could not verify, nor the ledger.
    const odd = judgedLedger(
      { ...ledger, cases: [{ ...ledger.cases[0]!, status: 'not_verified' }, ledger.cases[1]!] },
      findings({
        cases: [
          { id: 'login', passed: 'Wrong.' },
          { id: 'home', passed: 'Wrong.' },
        ],
      }),
    );
    expect(odd.cases.map((c) => [c.status, c.agentPassed])).toEqual([
      ['not_verified', undefined],
      ['passed', undefined],
    ]);
    expect(ledger.cases.map((c) => c.status)).toEqual(['failed', 'passed']);
    expect(agentPasses(undefined).size).toBe(0);
  });

  it('rejects text that is too long or blank, and too many items, one line per problem', () => {
    const error = Effect.runSync(
      Effect.flip(
        Schema.decodeUnknownEffect(Findings)(
          {
            headline: 'x'.repeat(161),
            fixes: [{ title: ' ', severity: 'urgent', caseIds: [], why: 'y' }],
            cases: [{ id: 'login', did: Array.from({ length: 9 }, () => 'z') }],
          },
          { errors: 'all' },
        ),
      ),
    );
    expect(schemaProblems(error.message)).toEqual([
      'headline: Use at most 160 characters',
      'fixes[0].title: Must not be blank',
      'fixes[0].severity: Expected "high" | "medium" | "low"',
      'fixes[0].caseIds: Name at least one case',
      'cases[0].did: Use at most 8 items',
    ]);
  });

  it('takes what was not tested and why, short and capped', () => {
    const notTested = [{ what: 'Exporting a portfolio', why: 'It needs a paid account.' }];
    expect(Exit.isSuccess(decode(findings({ notTested })))).toBe(true);
    // Older findings without it still read.
    expect(Exit.isSuccess(decode(findings()))).toBe(true);
    const problems = (input: unknown) =>
      schemaProblems(
        Effect.runSync(Effect.flip(Schema.decodeUnknownEffect(Findings)(input, { errors: 'all' })))
          .message,
      );
    expect(problems({ ...findings(), notTested: [{ what: 'x'.repeat(101), why: ' ' }] })).toEqual([
      'notTested[0].what: Use at most 100 characters',
      'notTested[0].why: Must not be blank',
    ]);
    expect(
      problems({ ...findings(), notTested: Array.from({ length: 9 }, () => notTested[0]) }),
    ).toEqual(['notTested: Use at most 8 areas not tested']);
  });

  it('rejects a highlight with coordinates instead of a target, or a mark color it does not know', () => {
    const exit = decode(
      findings({
        cases: [
          {
            id: 'login',
            highlights: [{ shot: '01-01', target: { x: 1, y: 2 } as never, mark: 'blue' as never }],
          },
        ],
      }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });

  it('rejects unknown case IDs, telling which ones the run has', () => {
    expect(
      checkFindings(
        findings({
          fixes: [
            { title: 'A', severity: 'low', caseIds: ['logn'], why: 'B', notShown: 'By hand.' },
          ],
          cases: [{ id: 'nope' }],
        }),
        pack,
      ),
    ).toEqual([
      'fixes[0].caseIds[0]: "logn" is not a case of this run; use one of: login, home.',
      'cases[0].id: "nope" is not a case of this run; use one of: login, home.',
    ]);
  });

  it("takes a fix's evidence on any case's screenshot, and links an untested area to a case", () => {
    const fine = findings({
      fixes: [
        {
          title: 'Show the dashboard',
          severity: 'high',
          caseIds: ['login'],
          why: 'Users cannot get in.',
          evidence: [
            { shot: '01-02', target: { text: 'Welcome' }, mark: 'red', note: 'No welcome' },
            {
              shot: '01-01',
              target: { role: 'button', name: 'Sign in' },
              mark: 'green',
              region: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 },
            },
          ],
        },
      ],
      notTested: [{ what: 'Signing out', why: 'Sign-in failed first.', caseId: 'login' }],
    });
    expect(Exit.isSuccess(decode(fine))).toBe(true);
    expect(checkFindings(fine, pack)).toEqual([]);
    // Screenshots and cases the run does not have are refused, saying which it has.
    expect(
      checkFindings(
        findings({
          fixes: [
            {
              title: 'A',
              severity: 'low',
              caseIds: ['login'],
              why: 'B',
              evidence: [{ shot: '09-09', target: { text: 'X' }, mark: 'red' }],
            },
          ],
          notTested: [{ what: 'C', why: 'D', caseId: 'nope' }],
        }),
        pack,
      ),
    ).toEqual([
      'fixes[0].evidence[0].shot: "09-09" is not a screenshot of this run; use one of: 01-01, 01-02.',
      'notTested[0].caseId: "nope" is not a case of this run; use one of: login, home.',
    ]);
    // A region is fractions of the element's box, from 0 to 1.
    const outside = {
      ...fine,
      fixes: [
        {
          ...fine.fixes[0]!,
          evidence: [
            {
              shot: '01-01',
              target: { text: 'X' },
              mark: 'red',
              region: { x: 0, y: 0, width: 1.5, height: 1 },
            },
          ],
        },
      ],
    };
    expect(Exit.isFailure(decode(outside))).toBe(true);
    // At most 4 marks of evidence per fix.
    const many = {
      ...fine,
      fixes: [
        {
          ...fine.fixes[0]!,
          evidence: Array.from({ length: 5 }, () => fine.fixes[0]!.evidence![0]!),
        },
      ],
    };
    expect(Exit.isFailure(decode(many))).toBe(true);
  });

  it('refuses a fix that says nothing about what shows it, listing the screenshots it can use', () => {
    const fix = { title: 'A', severity: 'low', why: 'B' } as const;
    const problems = checkFindings(
      findings({
        fixes: [
          { ...fix, caseIds: ['login'] },
          { ...fix, caseIds: ['login'], evidence: [] },
          { ...fix, caseIds: ['home'] },
        ],
        cases: [],
      }),
      pack,
    );
    expect(problems).toHaveLength(3);
    expect(problems[0]).toBe(
      'fixes[0]: nothing says what shows it. Give one of: evidence (marks on screenshots that ' +
        'show it; login has 01-01, 01-02), video (a caseId and one of its timecodes, when only ' +
        'the video shows it) or notShown (how you saw it, when this run does not show it). Never ' +
        'give a screenshot that does not show the problem.',
    );
    expect(problems[1]).toContain('fixes[1]: nothing says what shows it.');
    // A case without screenshots names none, but still has the other two ways.
    expect(problems[2]).toContain('evidence (marks on screenshots that show it; home has none)');
  });

  it('takes a moment of the video as what shows a fix, checked against its case', () => {
    const fix = { title: 'A', severity: 'low', why: 'B', caseIds: ['home'] } as const;
    const check = (video: { caseId: string; ms: number }) =>
      checkFindings(findings({ fixes: [{ ...fix, video }], cases: [] }), pack);
    expect(check({ caseId: 'home', ms: 7_000 })).toEqual([]);
    expect(check({ caseId: 'home', ms: 7_100 })).toEqual([
      'fixes[0].video.ms: 7100 is not a timecode of case "home"; use one of: 7000, 7500.',
    ]);
    expect(check({ caseId: 'hme', ms: 7_000 })).toEqual([
      'fixes[0].video.caseId: "hme" is not a case of this run; use one of: login, home.',
    ]);
  });

  it('takes no moment of a video the run does not have, or that ends before it', () => {
    const fix = { title: 'A', severity: 'low', why: 'B', caseIds: ['home'] } as const;
    const check = (session: object | undefined, ms: number) =>
      checkFindings(
        findings({ fixes: [{ ...fix, video: { caseId: 'home', ms } }], cases: [] }),
        evidencePackOf(job, {
          ...ledger,
          sessions:
            session === undefined ? [] : [{ number: 1, startedAt: job.createdAt, ...session }],
        }),
      );
    const none = [
      'fixes[0].video: the video of case "home" was not saved, so nobody can watch that moment; ' +
        'give evidence or notShown instead.',
    ];
    expect(check(undefined, 7_000)).toEqual(none);
    expect(check({ videoProblem: 'The video file was not saved.' }, 7_000)).toEqual(none);
    // Cut short: only the times it reached.
    const cut = { video: 'video/session-1.webm', videoDurationMs: 7_200 };
    expect(check(cut, 7_000)).toEqual([]);
    expect(check(cut, 7_500)).toEqual([
      'fixes[0].video.ms: the video of case "home" ends at 7200, before 7500; use one of: 7000.',
    ]);
    expect(check({ ...cut, videoDurationMs: 5_000 }, 7_000)).toEqual([
      'fixes[0].video.ms: the video of case "home" ends at 5000, before 7000; give evidence or ' +
        'notShown instead of video.',
    ]);
  });

  it('takes a fix the run does not show, said in one line, and never beside evidence of it', () => {
    const fix = {
      title: 'A',
      severity: 'low',
      why: 'B',
      caseIds: ['home'],
      notShown: 'Measured by hand on a slow device.',
    } as const;
    const check = (more: object) =>
      checkFindings(findings({ fixes: [{ ...fix, ...more }], cases: [] }), pack);
    expect(check({})).toEqual([]);
    const both =
      'fixes[0].notShown: it says this run does not show the problem, but the fix also gives ' +
      'evidence or video; keep the one that is true.';
    expect(check({ video: { caseId: 'home', ms: 7_000 } })).toEqual([both]);
    expect(
      check({ evidence: [{ shot: '01-01', target: { text: 'Welcome' }, mark: 'red' }] }),
    ).toEqual([both]);
    expect(Exit.isFailure(decode(findings({ fixes: [{ ...fix, notShown: 'Two\nlines' }] })))).toBe(
      true,
    );
    expect(
      Exit.isFailure(decode(findings({ fixes: [{ ...fix, notShown: 'x'.repeat(161) }] }))),
    ).toBe(true);
  });

  it('still reads findings saved before a fix had to say what shows it', () => {
    const { video: _, ...old } = findings().fixes[0]!;
    expect(Exit.isSuccess(decode(findings({ fixes: [old] })))).toBe(true);
  });

  it('rejects a case written up twice', () => {
    expect(
      checkFindings(findings({ fixes: [], cases: [{ id: 'home' }, { id: 'home' }] }), pack),
    ).toEqual(['cases[1].id: case "home" is written up twice; merge the two.']);
  });

  it("rejects screenshot IDs that are not the case's own", () => {
    expect(
      checkFindings(
        findings({
          fixes: [],
          cases: [
            { id: 'login', highlights: [{ shot: '02-01', target: { text: 'Hi' }, mark: 'red' }] },
            { id: 'home', highlights: [{ shot: '01-01', target: { text: 'Hi' }, mark: 'red' }] },
          ],
        }),
        pack,
      ),
    ).toEqual([
      'cases[0].highlights[0].shot: "02-01" is not a screenshot of case "login"; use one of: 01-01, 01-02.',
      'cases[1].highlights[0].shot: "01-01" is not a screenshot of case "home"; it has none, so leave its highlights out.',
    ]);
  });

  it('rejects timecodes the run did not return', () => {
    expect(
      checkFindings(
        findings({
          fixes: [],
          cases: [{ id: 'login', keyMoments: [{ ms: 1_000, label: 'Here' }] }],
        }),
        pack,
      ),
    ).toEqual([
      'cases[0].keyMoments[0].ms: 1000 is not a timecode of case "login"; use one of: 10, 400, 600, 1100, 7000.',
    ]);
  });
});

const box = (x: number, y = 0, width = 100, height = 20) => ({ x, y, width, height });

const page = (candidates: ReadonlyArray<Candidate>): ShotPage => ({
  version: 1,
  url: 'https://a.dev/',
  width: 1280,
  height: 800,
  scale: 1,
  candidates,
});

const shotPage = page([
  { tag: 'main', role: 'main', text: 'Sign in Email Sign in Forgot?', box: box(0, 0, 1280, 800) },
  { tag: 'h1', role: 'heading', name: 'Sign in', text: 'Sign in', box: box(10), parent: 0 },
  {
    tag: 'input',
    role: 'textbox',
    name: 'Email',
    label: 'Email',
    id: 'email',
    box: box(10, 40),
    parent: 0,
  },
  {
    tag: 'button',
    role: 'button',
    name: 'Sign in',
    text: 'Sign in',
    classes: ['btn', 'primary'],
    testId: 'submit',
    box: box(10, 80),
    parent: 0,
  },
  { tag: 'a', role: 'link', name: 'Forgot?', text: 'Forgot?', box: box(10, 120), parent: 0 },
  {
    tag: 'a',
    role: 'link',
    name: 'Help',
    text: 'Help',
    classes: ['nav'],
    box: box(10, 160),
    parent: 0,
  },
  {
    tag: 'a',
    role: 'link',
    name: 'Help center',
    text: 'Help center',
    classes: ['nav'],
    box: box(10, 200),
    parent: 0,
  },
  { tag: 'p', role: 'paragraph', text: 'Off screen', box: box(10, 900), parent: 0 },
]);

describe('placing highlights', () => {
  it('finds an element by role and name, label, text or CSS', () => {
    expect(resolveTarget({ role: 'button', name: 'sign in' }, shotPage)).toEqual({
      _tag: 'found',
      box: box(10, 80),
    });
    expect(resolveTarget({ label: 'Email' }, shotPage)).toEqual({
      _tag: 'found',
      box: box(10, 40),
    });
    expect(resolveTarget({ text: 'Forgot' }, shotPage)).toEqual({
      _tag: 'found',
      box: box(10, 120),
    });
    expect(resolveTarget({ css: '[data-testid="submit"]' }, shotPage)).toEqual({
      _tag: 'found',
      box: box(10, 80),
    });
    expect(resolveTarget({ css: 'button.primary.btn' }, shotPage)).toMatchObject({ _tag: 'found' });
    expect(resolveTarget({ css: '#email' }, shotPage)).toEqual({ _tag: 'found', box: box(10, 40) });
  });

  it('finds an image by its alt text, as a step does', () => {
    const logos = page([
      { tag: 'section', classes: ['clients'], text: 'Our clients', box: box(0, 0, 1280, 400) },
      {
        tag: 'img',
        role: 'img',
        name: 'Acme logo',
        alt: 'Acme logo',
        src: 'https://a.dev/acme.png',
        box: box(10, 40),
        parent: 0,
      },
      { tag: 'svg', role: 'img', name: 'Globex', alt: 'Globex', box: box(10, 80), parent: 0 },
    ]);
    expect(resolveTarget({ alt: 'acme' }, logos)).toEqual({ _tag: 'found', box: box(10, 40) });
    expect(resolveTarget({ alt: 'Globex' }, logos)).toEqual({ _tag: 'found', box: box(10, 80) });
    expect(resolveTarget({ alt: 'Initech' }, logos)).toMatchObject({ _tag: 'missing' });
  });

  it('prefers the innermost match, then an exact one', () => {
    // "Sign in" is the heading's, the button's and the page's text: the page holds both, so it
    // drops out; heading and button stay, and neither is more exact: ambiguous.
    expect(resolveTarget({ text: 'Sign in' }, shotPage)).toMatchObject({ _tag: 'ambiguous' });
    // "Help" matches two links, one of them exactly.
    expect(resolveTarget({ role: 'link', name: 'Help' }, shotPage)).toEqual({
      _tag: 'found',
      box: box(10, 160),
    });
  });

  it('reports what it cannot place in words, never a guessed box', () => {
    expect(resolveTarget({ text: 'Nowhere' }, shotPage)).toEqual({
      _tag: 'missing',
      reason: 'element not found on this screenshot',
    });
    expect(resolveTarget({ css: 'a.nav' }, shotPage)).toEqual({
      _tag: 'ambiguous',
      reason: '2 elements match on this screenshot; name it more precisely',
    });
    expect(resolveTarget({ css: 'main > a' }, shotPage)).toMatchObject({
      _tag: 'missing',
      reason: expect.stringContaining('names what the element is in'),
    });
    expect(resolveTarget({ css: 'a:hover' }, shotPage)).toMatchObject({
      _tag: 'missing',
      reason: expect.stringContaining('the CSS selector uses ":hover"'),
    });
    expect(resolveTarget({ text: 'Off screen' }, shotPage)).toEqual({
      _tag: 'missing',
      reason: 'the element is outside this screenshot',
    });
  });

  it('calls no match unique on a cut-short page unless no unsaved element can match too', () => {
    // Two identical "Save" buttons, at positions 1 and 401: only the first was saved.
    const save: Candidate = {
      tag: 'button',
      role: 'button',
      name: 'Save',
      text: 'Save',
      id: 'save-1',
      box: box(10, 40),
    };
    const kept = [save, { tag: 'button', role: 'button', name: 'Cancel', box: box(10, 80) }];
    const cut = (truncated: NonNullable<ShotPage['truncated']>): ShotPage => ({
      ...page(kept),
      truncated,
    });
    const twin = cut({
      found: 401,
      complete: true,
      unsaved: {
        [candidateKey.role('button')]: 399,
        [candidateKey.roleName('button', 'Save')]: 1,
        [candidateKey.text('Save')]: 1,
      },
      nested: [],
    });
    // Without the record, the one saved "Save" button would be taken for the only one.
    expect(resolveTarget({ role: 'button', name: 'Save' }, page(kept))).toMatchObject({
      _tag: 'found',
    });
    expect(resolveTarget({ role: 'button', name: 'Save' }, twin)).toEqual({
      _tag: 'ambiguous',
      reason:
        "only 2 of this page's 401 elements were saved with the screenshot, and 1 more element that was not saved matches too; name it more precisely",
    });
    expect(resolveTarget({ text: 'save' }, twin)).toMatchObject({ _tag: 'ambiguous' });
    expect(resolveTarget({ role: 'button' }, twin)).toMatchObject({ _tag: 'ambiguous' });
    // A partial match cannot be proven: an unsaved element could match exactly.
    expect(resolveTarget({ role: 'button', name: 'Canc' }, twin)).toEqual({
      _tag: 'ambiguous',
      reason:
        "only 2 of this page's 401 elements were saved with the screenshot, so only an exact name, text, label, alt text, #id or test ID can be told apart; name it exactly",
    });
    // No unsaved element has the key: proven.
    expect(resolveTarget({ role: 'button', name: 'Cancel' }, twin)).toEqual({
      _tag: 'found',
      box: box(10, 80),
    });
    expect(resolveTarget({ css: '#save-1' }, twin)).toMatchObject({ _tag: 'found' });
    // Not even a tag or class selector can be counted.
    expect(resolveTarget({ css: 'button' }, twin)).toMatchObject({ _tag: 'ambiguous' });
    // An unsaved button inside the saved one could be the innermost match.
    expect(
      resolveTarget(
        { role: 'button', name: 'Save' },
        cut({ found: 401, complete: true, unsaved: {}, nested: [0] }),
      ),
    ).toMatchObject({ _tag: 'ambiguous', reason: expect.stringContaining('inside it') });
    expect(
      resolveTarget(
        { role: 'button', name: 'Save' },
        cut({ found: 401, complete: true, unsaved: {}, nested: [] }),
      ),
    ).toMatchObject({ _tag: 'found' });
    // A page too big to look at whole proves nothing.
    expect(
      resolveTarget(
        { css: '#save-1' },
        cut({ found: 2, complete: false, unsaved: {}, nested: [] }),
      ),
    ).toEqual({
      _tag: 'ambiguous',
      reason:
        'this page was too big for all its elements to be looked at, so it cannot be told apart for sure',
    });
    expect(resolveTarget({ text: 'Nowhere' }, twin)).toEqual({
      _tag: 'missing',
      reason:
        'element not found among the 2 elements saved with this screenshot; the page had more',
    });
  });

  it('leaves out a copy outside a viewport screenshot when another match is on it, and says so', () => {
    const button = (y: number): Candidate => ({
      tag: 'button',
      role: 'button',
      name: 'Generate',
      text: 'Generate',
      box: box(10, y),
    });
    // The second "Generate" button is far below the 800 px tall image.
    const twice = page([button(80), button(2_400)]);
    expect(resolveTarget({ role: 'button', name: 'Generate' }, twice)).toEqual({
      _tag: 'found',
      box: box(10, 80),
      ignored: '1 more match outside this screenshot was ignored',
    });
    expect(
      resolveTarget(
        { role: 'button', name: 'Generate' },
        page([button(80), button(900), button(2_400)]),
      ),
    ).toMatchObject({ ignored: '2 more matches outside this screenshot were ignored' });
    // Two on the image are still two, whatever is outside it.
    expect(
      resolveTarget(
        { role: 'button', name: 'Generate' },
        page([button(80), button(300), button(2_400)]),
      ),
    ).toEqual({
      _tag: 'ambiguous',
      reason: '2 elements match on this screenshot; name it more precisely',
    });
    // Only outside: said as before.
    expect(resolveTarget({ role: 'button', name: 'Generate' }, page([button(2_400)]))).toEqual({
      _tag: 'missing',
      reason: 'the element is outside this screenshot',
    });
    // An exact match outside does not give way to a partial one on the image.
    expect(
      resolveTarget(
        { role: 'button', name: 'Generate' },
        page([{ ...button(80), name: 'Generate again' }, button(2_400)]),
      ),
    ).toEqual({ _tag: 'missing', reason: 'the element is outside this screenshot' });
    // A match that was not saved still keeps the one on the image from being proven unique.
    expect(
      resolveTarget(
        { role: 'button', name: 'Generate' },
        {
          ...twice,
          truncated: {
            found: 500,
            complete: true,
            unsaved: { [candidateKey.roleName('button', 'Generate')]: 1 },
            nested: [],
          },
        },
      ),
    ).toMatchObject({
      _tag: 'ambiguous',
      reason: expect.stringContaining('1 more element that was not saved matches too'),
    });
    // The legend gets the words with the box.
    const [mark] = placeMarks(
      findings({
        cases: [
          {
            id: 'login',
            highlights: [
              { shot: '01-01', target: { role: 'button', name: 'Generate' }, mark: 'red' },
            ],
          },
        ],
      }),
      new Map([['01-01', { shot: ledger.cases[0]!.shots![0]!, page: twice }]]),
    )['01-01']!;
    expect(mark).toMatchObject({
      box: box(10, 80),
      ignored: '1 more match outside this screenshot was ignored',
    });
  });

  it("places a fix's evidence with the case's highlights, once, and clips a region to its element", () => {
    const shots = new Map([
      ['01-01', { shot: ledger.cases[0]!.shots![0]!, page: shotPage }],
      [
        '01-02',
        {
          shot: ledger.cases[0]!.shots![1]!,
          page: page([{ tag: 'img', role: 'img', name: 'Logo', box: box(100, 200, 400, 100) }]),
        },
      ],
    ]);
    const placed = placeMarks(
      findings({
        fixes: [
          { title: 'A', severity: 'high', caseIds: ['login'], why: 'B' },
          {
            title: 'C',
            severity: 'low',
            caseIds: ['home'],
            why: 'D',
            evidence: [
              // The same element and colour as a highlight: one mark, now evidence too.
              { shot: '01-01', target: { role: 'button', name: 'Sign in' }, mark: 'green' },
              // Text inside a picture: a part of the image, in fractions of its box.
              {
                shot: '01-02',
                target: { role: 'img', name: 'Logo' },
                mark: 'red',
                note: 'The tagline',
                region: { x: 0.25, y: 0.5, width: 0.9, height: 0.25 },
              },
            ],
          },
        ],
      }),
      shots,
    );
    expect(placed['01-01']).toHaveLength(1);
    expect(placed['01-01']![0]).toMatchObject({ mark: 'green', fixes: [1] });
    expect(placed['01-01']![0]!.part).toBeUndefined();
    // Clipped to the element: 0.25 + 0.9 of its width goes past it, so it ends at its edge.
    expect(placed['01-02']).toEqual([
      {
        mark: 'red',
        target: 'img "Logo"',
        note: 'The tagline',
        fixes: [1],
        box: box(100, 200, 400, 100),
        part: box(200, 250, 300, 25),
      },
    ]);
    // Two targets that read alike but name different elements stay two marks.
    const alike = placeMarks(
      findings({
        cases: [
          {
            id: 'login',
            highlights: [
              {
                shot: '01-02',
                target: { text: 'Save" in iframe css "iframe.preview' },
                mark: 'red',
              },
            ],
          },
        ],
        fixes: [
          {
            title: 'C',
            severity: 'low',
            caseIds: ['login'],
            why: 'D',
            evidence: [
              {
                shot: '01-02',
                target: { frame: { css: 'iframe.preview' }, text: 'Save' },
                mark: 'red',
              },
            ],
          },
        ],
      }),
      shots,
    )['01-02']!;
    expect(alike).toHaveLength(2);
    expect(alike.map((m) => m.fixes)).toEqual([undefined, [0]]);
    // A region that leaves nothing of its element is not drawn, and never as the whole element.
    const empty = placeMarks(
      findings({
        fixes: [
          {
            title: 'C',
            severity: 'low',
            caseIds: ['login'],
            why: 'D',
            evidence: [
              {
                shot: '01-02',
                target: { role: 'img', name: 'Logo' },
                mark: 'red',
                region: { x: 1, y: 0, width: 0.2, height: 0.2 },
              },
            ],
          },
        ],
      }),
      shots,
    )['01-02']![0]!;
    expect(empty.box).toBeUndefined();
    expect(empty.part).toBeUndefined();
    expect(empty.problem).toBe(
      'its region leaves nothing of the element; give a part inside its box',
    );
  });

  it('refuses a mark on an element that was not visible when the screenshot was taken', () => {
    const shown: Candidate = { tag: 'p', text: 'Join 0+ UXers', box: box(10, 100, 300, 20) };
    // A counter in a section that fades in once scrolled to, before it did.
    const counter: Candidate = { ...shown, box: box(10, 600, 300, 20), visible: false };
    expect(resolveTarget({ text: 'Join' }, page([counter]))).toEqual({
      _tag: 'missing',
      reason: 'the element was not visible when the screenshot was taken',
    });
    // A visible match wins over one that was not, and the legend says so.
    expect(resolveTarget({ text: 'Join' }, page([counter, shown]))).toEqual({
      _tag: 'found',
      box: box(10, 100, 300, 20),
      ignored: '1 more match that was not visible was ignored',
    });
    expect(
      resolveTarget({ text: 'Join' }, page([counter, shown, { ...shown, box: box(10, 900) }])),
    ).toMatchObject({
      ignored: '1 more match outside this screenshot and 1 that was not visible were ignored',
    });
    const [mark] = placeMarks(
      findings({
        cases: [
          { id: 'login', highlights: [{ shot: '01-01', target: { text: 'Join' }, mark: 'red' }] },
        ],
      }),
      new Map([['01-01', { shot: ledger.cases[0]!.shots![0]!, page: page([counter]) }]]),
    )['01-01']!;
    expect(mark).toEqual({
      mark: 'red',
      target: 'text "Join"',
      problem: 'the element was not visible when the screenshot was taken',
    });
    // Sidecars from before visibility was saved still read; their elements count as visible.
    const old = Schema.decodeUnknownSync(ShotPage)({
      version: 1,
      url: 'https://a.dev/',
      width: 1280,
      height: 800,
      scale: 1,
      candidates: [{ tag: 'p', text: 'Join', box: box(10, 600) }],
    });
    expect(old.candidates[0]).not.toHaveProperty('visible');
    expect(resolveTarget({ text: 'Join' }, old)).toMatchObject({ _tag: 'found' });
  });

  it('reads page state saved before cut-short pages were recorded', () => {
    const old = {
      version: 1,
      url: 'https://a.dev/',
      width: 10,
      height: 10,
      scale: 1,
      candidates: [],
    };
    expect(Schema.decodeUnknownSync(ShotPage)(old).truncated).toBeUndefined();
  });

  it("carries where an element's text is, cut to the element and the image, into its mark", () => {
    const centred = page([
      {
        tag: 'p',
        role: 'status',
        text: 'Please enter a valid email address.',
        box: box(0, 254, 1280, 18),
        content: box(515, 255, 250, 16),
      },
      {
        tag: 'p',
        text: 'Past the edge',
        box: box(1000, 300, 280, 18),
        content: box(1100, 300, 400, 18),
      },
    ]);
    expect(resolveTarget({ role: 'status' }, centred)).toEqual({
      _tag: 'found',
      box: box(0, 254, 1280, 18),
      content: box(515, 255, 250, 16),
    });
    expect(resolveTarget({ text: 'Past the edge' }, centred)).toEqual({
      _tag: 'found',
      box: box(1000, 300, 280, 18),
      content: box(1100, 300, 180, 18),
    });
    const [mark] = placeMarks(
      findings({
        cases: [
          { id: 'login', highlights: [{ shot: '01-01', target: { role: 'status' }, mark: 'red' }] },
        ],
      }),
      new Map([['01-01', { shot: ledger.cases[0]!.shots![0]!, page: centred }]]),
    )['01-01']!;
    expect(mark).toMatchObject({ box: box(0, 254, 1280, 18), content: box(515, 255, 250, 16) });
    // Sidecars from before it was saved still read, with no content.
    expect(contentWithin(undefined, box(0, 0))).toBeUndefined();
    expect(resolveTarget({ css: '#email' }, shotPage)).not.toHaveProperty('content');
  });

  it('reads the CSS selectors steps use, and says in words which parts it cannot check', () => {
    expect(parseSelector('iframe[data-test="preview"]')).toEqual({
      _tag: 'selector',
      selector: [
        [
          {
            compound: {
              tag: 'iframe',
              ids: [],
              classes: [],
              attributes: [{ name: 'data-test', op: '=', value: 'preview' }],
              not: [],
            },
          },
        ],
      ],
    });
    for (const css of [
      'button.primary#go[data-testid=x]',
      "[data-testid='a b']",
      '[href]',
      'a[href^="https://" i]',
      'a > b',
      'section.clients img',
      '*',
      'a, button',
      'button:not(.ghost, [disabled])',
      String.raw`.md\:flex`,
      "iframe[title='Inner box']",
    ])
      expect(parseSelector(css)._tag, css).toBe('selector');
    const reasons = Object.fromEntries(
      ['li:nth-child(2)', 'a:hover', 'h2 + p', 'a >> text=Hi', '', '#', 'a[href'].map((css) => {
        const parsed = parseSelector(css);
        return [css, parsed._tag === 'unsupported' ? parsed.reason : parsed._tag];
      }),
    );
    expect(reasons).toEqual({
      'li:nth-child(2)':
        'the CSS selector uses ":nth-child(2)", which cannot be checked against the page state saved with the screenshot',
      'a:hover':
        'the CSS selector uses ":hover", which cannot be checked against the page state saved with the screenshot',
      'h2 + p':
        'the CSS selector uses the "+" combinator, which needs the element\'s siblings, and those are not saved with the screenshot',
      'a >> text=Hi':
        'the CSS selector uses ">>", which chains Playwright selectors and cannot be checked against the page state saved with the screenshot',
      '': 'the CSS selector is empty',
      '#': 'the CSS selector has an #id without a name',
      'a[href': 'the CSS selector has an attribute selector that does not end with ]',
    });
  });

  it('matches attributes, what an element is in, and selector lists, as steps do', () => {
    const portfolio: ShotPage = {
      ...page([
        {
          tag: 'h2',
          role: 'heading',
          name: 'Clients',
          text: 'Clients',
          up: 2,
          box: box(10, 10),
        },
        {
          tag: 'img',
          role: 'img',
          name: 'Acme logo',
          alt: 'Acme logo',
          attrs: { alt: 'Acme logo', src: '/acme.png', 'data-test': 'logo' },
          up: 3,
          box: box(10, 40),
        },
        {
          tag: 'a',
          role: 'link',
          name: 'LinkedIn',
          text: 'LinkedIn',
          href: 'https://www.linkedin.com/in/ada',
          attrs: { href: 'https://www.linkedin.com/in/ada', rel: 'me' },
          up: 4,
          box: box(10, 80),
        },
        {
          tag: 'a',
          role: 'link',
          name: 'Blog',
          text: 'Blog',
          classes: ['ghost'],
          attrs: { href: '/blog' },
          up: 4,
          box: box(10, 120),
        },
      ]),
      nodes: [
        { tag: 'html' },
        { tag: 'body', parent: 0 },
        {
          tag: 'section',
          classes: ['clients', 'grid'],
          attrs: { 'data-test': 'clients' },
          parent: 1,
        },
        { tag: 'div', classes: ['row'], parent: 2 },
        { tag: 'footer', parent: 1 },
      ],
    };
    const found = (css: string) => resolveTarget({ css }, portfolio);
    expect(found('img[data-test="logo"]')).toEqual({ _tag: 'found', box: box(10, 40) });
    expect(found('[alt*="acme" i]')).toEqual({ _tag: 'found', box: box(10, 40) });
    expect(found('.clients img')).toEqual({ _tag: 'found', box: box(10, 40) });
    expect(found('[data-test=clients] > .row > img')).toEqual({ _tag: 'found', box: box(10, 40) });
    expect(found('section > img')).toMatchObject({ _tag: 'missing' });
    expect(found('a[href*="linkedin.com/in/"]')).toEqual({ _tag: 'found', box: box(10, 80) });
    expect(found('footer a:not(.ghost)')).toEqual({ _tag: 'found', box: box(10, 80) });
    expect(found('a[rel~=me], .nothing')).toEqual({ _tag: 'found', box: box(10, 80) });
    expect(found('footer a')).toMatchObject({ _tag: 'ambiguous' });
    expect(found('li:nth-child(2)')).toEqual({
      _tag: 'missing',
      reason:
        'the CSS selector uses ":nth-child(2)", which cannot be checked against the page state saved with the screenshot; highlights take tags, #id, .class and [attribute] selectors (=, ~=, |=, ^=, $=, *=, with i), :not(), lists and the descendant and child combinators, or a role, text, label or alt',
    });
    // A sidecar from before ancestors were saved says so, rather than finding nothing.
    const { nodes: _, ...older } = portfolio;
    expect(resolveTarget({ css: '.clients img' }, older)).toEqual({
      _tag: 'missing',
      reason:
        "the CSS selector names what the element is in, which this screenshot's page state does not hold (it was saved by an older version); name the element itself",
    });
  });

  it('never takes a selector as matching or not when that depends on what was cut short', () => {
    const long = 'a'.repeat(120);
    const cut: ShotPage = page([
      {
        tag: 'div',
        text: 'Long',
        attrs: { 'data-x': long },
        cutAttrs: ['data-x'],
        omittedAttrs: ['style'],
        box: box(10, 10),
      },
      {
        tag: 'button',
        role: 'button',
        name: 'Go',
        text: 'Go',
        classes: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'],
        moreClasses: true,
        box: box(10, 40),
      },
    ]);
    // More attributes than were saved: any it may have had is in doubt, on it alone.
    const many: ShotPage = page([
      { tag: 'p', text: 'Plain', attrs: { 'data-y': 'b' }, moreAttrs: true, box: box(10, 80) },
      { tag: 'p', text: 'Other', box: box(10, 120) },
    ]);
    const sure = (css: string) => resolveTarget({ css }, cut);
    const notWhole = expect.stringContaining('was not saved whole with the screenshot');
    const none = 'element not found on this screenshot';
    // Equality: a value as long as what was kept is not it; one that goes on past it may be.
    expect(sure(`[data-x="${long}"]`)).toEqual({ _tag: 'missing', reason: none });
    expect(sure(`[data-x="${long}b"]`)).toEqual({ _tag: 'missing', reason: notWhole });
    expect(sure(`[data-x="b${long}"]`)).toEqual({ _tag: 'missing', reason: none });
    // Its end was cut away; its start was kept.
    expect(sure('[data-x$="b"]')).toEqual({ _tag: 'missing', reason: notWhole });
    expect(sure('[data-x^="aaa"]')).toMatchObject({ _tag: 'found' });
    expect(sure('[data-x^="b"]')).toEqual({ _tag: 'missing', reason: none });
    expect(sure('[data-x*="aaa"]')).toMatchObject({ _tag: 'found' });
    expect(sure('[data-x*="ab"]')).toEqual({ _tag: 'missing', reason: notWhole });
    // Negation of what was not saved: a class past the 8 kept, an attribute never saved.
    expect(sure('button:not(.c9)')).toEqual({ _tag: 'missing', reason: notWhole });
    expect(sure('button:not(.c1)')).toEqual({ _tag: 'missing', reason: none });
    expect(sure('div:not([style])')).toEqual({ _tag: 'missing', reason: notWhole });
    expect(resolveTarget({ css: 'p:not([data-z])' }, many)).toEqual({
      _tag: 'missing',
      reason: notWhole,
    });
    expect(resolveTarget({ css: 'p[data-y=b]' }, many)).toMatchObject({ _tag: 'found' });
  });

  it('compares attribute values with or without case as HTML does', () => {
    const fields: ShotPage = page([
      { tag: 'input', role: 'textbox', name: 'A', attrs: { type: 'TEXT' }, box: box(10, 10) },
      { tag: 'div', text: 'X', attrs: { 'data-kind': 'X', lang: 'EN-us' }, box: box(10, 40) },
      { tag: 'p', text: 'É', attrs: { 'data-name': 'É' }, box: box(10, 80) },
      {
        tag: 'svg',
        role: 'img',
        alt: 'E',
        attrs: { type: 'TEXT' },
        foreign: true,
        box: box(10, 120),
      },
    ]);
    const at = (css: string) => {
      const found = resolveTarget({ css }, fields);
      return found._tag === 'found' ? found.box.y : found._tag;
    };
    expect(at('input[type=text]')).toBe(10);
    expect(at('input[type="text" s]')).toBe('missing');
    expect(at('input[type=TEXT s]')).toBe(10);
    expect(at('[data-kind=x]')).toBe('missing');
    expect(at('[data-kind=x i]')).toBe(40);
    expect(at('[lang|=en]')).toBe(40);
    // `i` folds ASCII letters only.
    expect(at('[data-name="é" i]')).toBe('missing');
    // Not an HTML element: its type is compared as it is.
    expect(at('svg[type=text]')).toBe('missing');
    expect(at('svg[type=text i]')).toBe(120);
  });

  it('places every highlight of the findings on its screenshot, by number', () => {
    const placed = placeMarks(
      findings({
        cases: [
          {
            id: 'login',
            highlights: [
              {
                shot: '01-01',
                target: { role: 'button', name: 'Sign in' },
                mark: 'green',
                note: 'OK',
              },
              { shot: '01-01', target: { text: 'Gone' }, mark: 'red' },
              { shot: '01-02', target: { text: 'Gone' }, mark: 'red' },
            ],
          },
        ],
      }),
      new Map([
        ['01-01', { shot: ledger.cases[0]!.shots![0]!, page: shotPage }],
        ['01-02', { shot: ledger.cases[0]!.shots![1]!, page: undefined }],
      ]),
    );
    expect(placed).toEqual({
      '01-01': [
        { mark: 'green', target: 'button "Sign in"', note: 'OK', box: box(10, 80) },
        { mark: 'red', target: 'text "Gone"', problem: 'element not found on this screenshot' },
      ],
      '01-02': [
        {
          mark: 'red',
          target: 'text "Gone"',
          problem: 'this screenshot has no saved page state to look in',
        },
      ],
    });
  });
});

/** An EBML element: its ID bytes, a one-byte size and its body. */
const element = (id: ReadonlyArray<number>, body: ReadonlyArray<number>) => [
  ...id,
  0x80 | body.length,
  ...body,
];

const float64 = (value: number) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return [...bytes];
};

/** A WebM file's start, as a recorder writes it: header, then segment info with a duration. */
const webm = (durationMs: number | undefined, unknownSegmentSize = false) =>
  Uint8Array.from([
    ...element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], [0x77, 0x65, 0x62, 0x6d])),
    0x18,
    0x53,
    0x80,
    0x67,
    ...(unknownSegmentSize
      ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
      : [0x01, 0, 0, 0, 0, 0, 0, 0x40]),
    ...element([0xec], [0, 0, 0]),
    ...element(
      [0x15, 0x49, 0xa9, 0x66],
      [
        ...element([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]),
        ...(durationMs === undefined ? [] : element([0x44, 0x89], float64(durationMs))),
      ],
    ),
    ...element([0x1f, 0x43, 0xb6, 0x75], [0, 0]),
  ]);

describe('placing highlights in frames', () => {
  // A page with a heading and a preview iframe at (100, 200), 600×300 on the image, scrolled so
  // its document shows from its top; inside it a nested iframe, and a page of its own.
  const framed: ShotPage = {
    ...page([
      { tag: 'h1', role: 'heading', name: 'Editor', text: 'Editor', box: box(10) },
      { tag: 'button', role: 'button', name: 'Save', text: 'Save', box: box(10, 40) },
      // Inside the preview: two of them, so the page's own "Save" stays unique.
      {
        tag: 'h1',
        role: 'heading',
        name: "Hi, I'm Nadia",
        text: "Hi, I'm Nadia",
        box: box(120, 210),
        frame: 0,
      },
      { tag: 'section', text: 'About me', box: box(100, 240, 600, 400), frame: 0 },
      { tag: 'p', text: 'Below the fold', box: box(120, 560), parent: 3, frame: 0 },
      { tag: 'button', role: 'button', name: 'Save', text: 'Save', box: box(650, 480), frame: 0 },
      // Inside the frame inside the preview.
      {
        tag: 'a',
        role: 'link',
        name: 'Contact',
        text: 'Contact',
        box: box(420, 300, 60),
        frame: 1,
      },
      // Inside a second, plain preview.
      { tag: 'p', text: 'Other', box: box(900, 210), frame: 2 },
    ]),
    frames: [
      {
        tag: 'iframe',
        id: 'preview',
        classes: ['preview'],
        box: box(100, 200, 600, 300),
        url: 'https://a.dev/p',
      },
      { tag: 'iframe', name: 'Card', parent: 0, box: box(400, 280, 200, 100), url: 'about:srcdoc' },
      { tag: 'iframe', classes: ['other'], box: box(880, 200, 300, 300), url: 'https://b.dev/' },
    ],
  };
  const preview = { css: 'iframe.preview' };

  it('finds an element inside the frame a highlight names, and only there', () => {
    expect(resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, framed)).toEqual({
      _tag: 'found',
      box: box(120, 210),
    });
    expect(
      resolveHighlight({ frame: { css: '#preview' }, role: 'button', name: 'Save' }, framed),
    ).toEqual({ _tag: 'found', box: box(650, 480, 50, 20) });
    // The page's own button, not the one in the preview.
    expect(resolveHighlight({ role: 'button', name: 'Save' }, framed)).toEqual({
      _tag: 'found',
      box: box(10, 40),
    });
    // Frames inside frames, outermost first; a frame is found among those in the one before.
    expect(
      resolveHighlight(
        { frame: [preview, { css: 'iframe' }], role: 'link', name: 'Contact' },
        framed,
      ),
    ).toEqual({ _tag: 'found', box: box(420, 300, 60) });
    expect(resolveHighlight({ frame: { css: 'iframe.other' }, text: 'Other' }, framed)).toEqual({
      _tag: 'found',
      box: box(900, 210),
    });
  });

  it('finds frames by attributes and by what they are in, as steps do', () => {
    const withAttrs: ShotPage = {
      ...framed,
      frames: framed.frames!.map((f, i) =>
        i === 0
          ? {
              ...f,
              attrs: { 'data-test': 'preview', title: 'Portfolio preview' },
              ancestors: [{ tag: 'div', classes: ['pane'] }, { tag: 'body' }, { tag: 'html' }],
            }
          : { ...f, ancestors: [{ tag: 'body' }, { tag: 'html' }] },
      ),
    };
    for (const frame of [
      { css: 'iframe[data-test="preview"]' },
      { css: "iframe[title='Portfolio preview']" },
      { css: '.pane > iframe' },
      { css: 'body .pane iframe#preview' },
    ])
      expect(resolveHighlight({ frame, text: "Hi, I'm Nadia" }, withAttrs), frame.css).toEqual({
        _tag: 'found',
        box: box(120, 210),
      });
    expect(
      resolveHighlight({ frame: { css: 'body > iframe.preview' }, text: 'x' }, withAttrs),
    ).toEqual({ _tag: 'missing', reason: 'frame not found on this screenshot' });
  });

  it('cuts a box to where its frame shows, and says when none of it does', () => {
    // The section runs past the bottom of the preview.
    expect(resolveHighlight({ frame: preview, text: 'About me' }, framed)).toEqual({
      _tag: 'found',
      box: box(100, 240, 600, 260),
    });
    expect(resolveHighlight({ frame: preview, text: 'Below the fold' }, framed)).toEqual({
      _tag: 'missing',
      reason:
        'the element is outside the part of its frame css "iframe.preview" that shows on this screenshot',
    });
  });

  it('leaves out a copy outside where its frame shows when another one shows, per frame', () => {
    // A second "Hi, I'm Nadia" below the preview's first screen, and one that is not visible.
    const copy = (y: number, extra: Partial<Candidate> = {}): Candidate => ({
      tag: 'h1',
      role: 'heading',
      name: "Hi, I'm Nadia",
      text: "Hi, I'm Nadia",
      box: box(120, y),
      frame: 0,
      ...extra,
    });
    const twice: ShotPage = { ...framed, candidates: [...framed.candidates, copy(620)] };
    expect(resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, twice)).toEqual({
      _tag: 'found',
      box: box(120, 210),
      ignored:
        '1 more match outside the part of its frame css "iframe.preview" that shows on this screenshot was ignored',
    });
    // On the image, but cut away inside the frame: not visible, said so too.
    const hidden: ShotPage = {
      ...framed,
      candidates: [...framed.candidates, copy(300, { visible: false })],
    };
    expect(resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, hidden)).toMatchObject({
      _tag: 'found',
      ignored: '1 more match that was not visible was ignored',
    });
    // Two where the frame shows are still two.
    const both: ShotPage = { ...framed, candidates: [...framed.candidates, copy(300)] };
    expect(resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, both)).toEqual({
      _tag: 'ambiguous',
      reason: '2 elements match on this screenshot; name it more precisely',
    });
    // A match the frame did not save still keeps the one that shows from being proven unique,
    // whatever was left out; the page's own unsaved elements do not count in the frame.
    const unsaved = {
      found: 400,
      complete: true,
      unsaved: { [candidateKey.text("hi, i'm nadia")]: 1 },
      nested: [],
    };
    expect(
      resolveHighlight(
        { frame: preview, text: "Hi, I'm Nadia" },
        {
          ...twice,
          frames: twice.frames!.map((f, i) => (i === 0 ? { ...f, truncated: unsaved } : f)),
        },
      ),
    ).toMatchObject({
      _tag: 'ambiguous',
      reason: expect.stringContaining('1 more element that was not saved matches too'),
    });
    expect(
      resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, { ...twice, truncated: unsaved }),
    ).toMatchObject({ _tag: 'found' });
  });

  it('reports frames it cannot tell apart or find in words', () => {
    expect(resolveHighlight({ frame: { css: 'iframe' }, text: 'Other' }, framed)).toEqual({
      _tag: 'ambiguous',
      reason: '2 frames match on this screenshot; name the frame more precisely',
    });
    expect(resolveHighlight({ frame: { css: 'iframe.gone' }, text: 'Other' }, framed)).toEqual({
      _tag: 'missing',
      reason: 'frame not found on this screenshot',
    });
    expect(resolveHighlight({ frame: { css: 'body iframe' }, text: 'x' }, framed)).toMatchObject({
      _tag: 'missing',
      reason: expect.stringContaining("the frame's CSS selector names what the element is in"),
    });
    expect(
      resolveHighlight({ frame: { css: 'iframe:nth-of-type(2)' }, text: 'x' }, framed),
    ).toMatchObject({
      _tag: 'missing',
      reason: expect.stringContaining('the frame\'s CSS selector uses ":nth-of-type(2)"'),
    });
    // Text that is only inside a frame: the reason says to name the frame.
    expect(resolveHighlight({ text: "Hi, I'm Nadia" }, framed)).toEqual({
      _tag: 'missing',
      reason:
        'element not found on this screenshot; it is inside a frame, so name the frame too, such as "frame": {"css": "iframe"}',
    });
    // A frame saved without its elements, and a screenshot with more frames than were saved.
    const unread: ShotPage = {
      ...framed,
      frames: framed.frames!.map((f, i) =>
        i === 2 ? { ...f, unread: 'its document did not answer in time' } : f,
      ),
    };
    expect(resolveHighlight({ frame: { css: 'iframe.other' }, text: 'Other' }, unread)).toEqual({
      _tag: 'missing',
      reason: 'nothing in that frame was saved: its document did not answer in time',
    });
    expect(
      resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, { ...framed, framesFound: 9 }),
    ).toEqual({
      _tag: 'ambiguous',
      reason:
        "only 3 of this screenshot's 9 frames were saved, so the frame cannot be told apart for sure",
    });
    // A frame in the page that could not be described could match too: never unique.
    expect(
      resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, { ...framed, framesUnread: 1 }),
    ).toEqual({
      _tag: 'ambiguous',
      reason:
        '1 other frame beside it could not be read, so the frame cannot be told apart for sure',
    });
    expect(
      resolveHighlight(
        { frame: { css: 'iframe.gone' }, text: 'x' },
        { ...framed, framesUnread: 2 },
      ),
    ).toEqual({
      _tag: 'missing',
      reason: 'frame not found among the frames saved with this screenshot; 2 could not be read',
    });
    // Unread frames inside another frame say nothing about the page's own frames.
    const deeper: ShotPage = {
      ...framed,
      frames: framed.frames!.map((f, i) => (i === 2 ? { ...f, framesUnread: 3 } : f)),
    };
    expect(resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, deeper)._tag).toBe('found');
    // An older sidecar, without the field, resolves as before.
    expect(
      resolveHighlight(
        { frame: preview, text: "Hi, I'm Nadia" },
        Schema.decodeUnknownSync(ShotPage)(JSON.parse(JSON.stringify(framed))),
      )._tag,
    ).toBe('found');
  });

  it("judges a frame's elements against that frame's own truncation", () => {
    const truncated: ShotPage = {
      ...framed,
      frames: framed.frames!.map((f, i) =>
        i === 0
          ? {
              ...f,
              truncated: {
                found: 400,
                complete: true,
                unsaved: { [candidateKey.text("hi, i'm nadia")]: 1 },
                nested: [],
              },
            }
          : f,
      ),
    };
    expect(resolveHighlight({ frame: preview, text: "Hi, I'm Nadia" }, truncated)).toMatchObject({
      _tag: 'ambiguous',
      reason: expect.stringContaining('1 more element that was not saved matches'),
    });
    // The page's own elements are not affected by it.
    expect(resolveHighlight({ role: 'button', name: 'Save' }, truncated)).toMatchObject({
      _tag: 'found',
    });
  });

  it('places highlights with frames from findings, naming the frame', () => {
    const placed = placeMarks(
      {
        headline: 'The preview shows the portfolio.',
        fixes: [],
        cases: [
          {
            id: 'login',
            highlights: [
              { shot: '01-01', target: { frame: preview, text: "Hi, I'm Nadia" }, mark: 'green' },
            ],
          },
        ],
      },
      new Map([
        [
          '01-01',
          {
            shot: {
              id: '01-01',
              path: 'evidence/01/01-a.png',
              name: 'a',
              kind: 'named',
              step: 1,
              fullPage: false,
              width: 1280,
              height: 800,
            },
            page: framed,
          },
        ],
      ]),
    );
    expect(placed['01-01']).toEqual([
      {
        mark: 'green',
        target: 'text "Hi, I\'m Nadia" in iframe css "iframe.preview"',
        box: box(120, 210),
      },
    ]);
  });

  it('keeps labels off elements of frames only where those frames show', () => {
    const boxes = elementBoxes(framed);
    // The preview's button runs past its right edge; the paragraph is below it.
    expect(boxes).toContainEqual(box(650, 480, 50, 20));
    expect(boxes).not.toContainEqual(expect.objectContaining({ y: 560 }));
  });

  it('reads sidecars with frames, and older ones without', () => {
    expect(Schema.decodeUnknownSync(ShotPage)(framed)).toEqual(framed);
    expect(Schema.decodeUnknownSync(ShotPage)(page([]))).toEqual(page([]));
  });
});

describe('session video', () => {
  it('reads how long a WebM video is from its header', () => {
    expect(webmDurationMs(webm(12_960))).toBe(12_960);
    expect(webmDurationMs(webm(5_000.4, true))).toBe(5_000);
    expect(webmDurationMs(webm(undefined))).toBeUndefined();
    expect(webmDurationMs(new Uint8Array())).toBeUndefined();
    expect(webmDurationMs(new TextEncoder().encode('not a video at all'))).toBeUndefined();
  });

  it('is whole when it exists, is not empty and lasts about as long as the session', () => {
    expect(videoProblemOf({ size: 1000, durationMs: 12_900 }, 12_000)).toBeUndefined();
    expect(videoProblemOf({ size: 1000, durationMs: 10_500 }, 12_000)).toBeUndefined();
    expect(videoProblemOf(undefined, 12_000)).toBe('The video file was not saved.');
    expect(videoProblemOf({ size: 0, durationMs: undefined }, 12_000)).toBe(
      'The video file is empty.',
    );
    expect(videoProblemOf({ size: 10, durationMs: undefined }, 12_000)).toContain(
      'does not say how long it is',
    );
    expect(videoProblemOf({ size: 1000, durationMs: 4_000 }, 60_000)).toBe(
      'The video is 4.0 s long, but the session ran for 60.0 s.',
    );
  });
});

describe('ledgers and jobs from older versions', () => {
  it('still decode, without sessions, timings, shots or success sentences', () => {
    const old = {
      jobId: '20261029-104857-3f9a01c2',
      state: 'finished',
      startedAt: '2026-10-29T10:48:58.000Z',
      finishedAt: '2026-10-29T10:49:10.500Z',
      heartbeatAt: '2026-10-29T10:49:10.500Z',
      pid: 4242,
      deviceLabel: 'Desktop',
      cases: [
        {
          id: 'signup',
          title: 'Signing up works',
          status: 'failed',
          reason: 'Step 2 (click button "Go"): No visible element matched button "Go".',
          step: 2,
          evidence: ['evidence/01/01-step2-blocked.png'],
          evidenceNames: { 'evidence/01/01-step2-blocked.png': 'step2-blocked' },
        },
      ],
    };
    const decoded = Effect.runSync(Schema.decodeUnknownEffect(CaseLedger)(old));
    expect(decoded.sessions).toBeUndefined();
    expect(decoded.cases[0]?.shots).toBeUndefined();
    const oldJob = Effect.runSync(
      Schema.decodeUnknownEffect(JobSpec)({
        version: 1,
        url: 'https://a.dev/',
        cases: [{ id: 'a', title: 'A', steps: [{ action: 'goto', url: '/' }] }],
      }),
    );
    expect(oldJob.cases?.[0]?.success).toBeUndefined();
    // And their evidence pack still builds: no timecodes or screenshot IDs to refer to.
    const oldPack = evidencePackOf({ ...job, jobId: decoded.jobId }, decoded);
    expect(oldPack.cases[0]).toMatchObject({ id: 'signup', timecodes: [], shots: [] });
  });

  it('caps the success sentence of a case', () => {
    const exit = Effect.runSync(
      Effect.exit(
        Schema.decodeUnknownEffect(JobSpec)({
          version: 1,
          url: 'https://a.dev/',
          cases: [
            {
              id: 'a',
              title: 'A',
              success: 'x'.repeat(301),
              steps: [{ action: 'goto', url: '/' }],
            },
          ],
        }),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });
});
