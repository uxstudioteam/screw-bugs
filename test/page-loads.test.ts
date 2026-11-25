import { describe, expect, it } from '@effect/vitest';
import { SHOWN_WINDOW_MS, shownAt, type VideoFrame, withShown } from '../src/core/index.js';
import { renderHtmlReport, renderWalkthrough } from '../src/report/index.js';
import { pageLoads } from '../packages/core/src/report/view.js';
import {
  type CaseLedger,
  type JobRecord,
  reportBundleOf,
  type StepTiming,
} from '../src/schema/index.js';

const frames = (list: ReadonlyArray<readonly [number, number]>): ReadonlyArray<VideoFrame> =>
  list.map(([ms, bytes]) => ({ ms, bytes }));

/*
 * Case 2 of a screw-bugs Cloud staging run (1280×800): "Go to /shares" ran from 8641 to 8819 ms.
 * The video showed case 1's page until 8849, then only the app's header and footer (the app draws
 * its list in the browser) until the list came at 9152, then the search typed in it filtered the
 * list. Sizes are of those frames as JPEG.
 */
const staging = frames([
  [8678, 77_600],
  [8849, 13_500],
  [8917, 13_600],
  [8938, 13_800],
  [8999, 13_800],
  [9016, 13_800],
  [9069, 13_800],
  [9117, 13_800],
  [9152, 76_000],
  [9253, 76_400],
  [9317, 76_200],
  [9333, 76_300],
  [9384, 76_400],
  [9401, 78_200],
  [9571, 78_100],
  [9666, 43_000],
  [9736, 43_000],
  [9785, 43_000],
  [9834, 43_000],
  [10_269, 43_100],
]);

describe('when a loaded page showed its content (shownAt)', () => {
  it('is the first frame with content after the blank page, not the load event', () => {
    expect(shownAt(staging, 8641, 8819 + SHOWN_WINDOW_MS)).toBe(9152);
  });

  it('is the first frame no longer blank: a spinner or a sparse page, not what came after it', () => {
    const spinner = frames([
      [100, 50_000],
      [300, 9_000],
      [500, 9_400],
      [700, 12_000],
      [1_000, 61_000],
    ]);
    expect(shownAt(spinner, 0, 2_000)).toBe(700);
    // A sparse search page, then the results of a search a later step typed in it.
    const search = frames([
      [300, 13_000],
      [500, 20_000],
      [900, 80_000],
    ]);
    expect(shownAt(search, 0, 2_000)).toBe(500);
  });

  it('is undefined for a page that stayed blank, so its blankness is never hidden', () => {
    expect(
      shownAt(
        frames([
          [100, 60_000],
          [300, 9_000],
          [400, 9_200],
        ]),
        0,
        2_000,
      ),
    ).toBeUndefined();
  });

  it('is undefined when the page showed no blank moment, or grew too little to tell', () => {
    // Painted whole at once over the page before it.
    expect(
      shownAt(
        frames([
          [100, 60_000],
          [300, 58_000],
        ]),
        0,
        2_000,
      ),
    ).toBeUndefined();
    // A page with little on it: never twice a blank one.
    expect(
      shownAt(
        frames([
          [300, 9_000],
          [500, 15_000],
        ]),
        0,
        2_000,
      ),
    ).toBeUndefined();
    expect(shownAt([], 0, 2_000)).toBeUndefined();
  });

  it('looks only between its bounds', () => {
    // The content came after the window: nothing to say.
    expect(shownAt(staging, 8641, 9100)).toBeUndefined();
  });
});

describe("a case's step timings with when each page showed (withShown)", () => {
  const goto = (startMs: number, endMs: number, index = 1): StepTiming => ({
    index,
    startMs,
    endMs,
    action: { kind: 'goto', atMs: startMs },
  });

  it('measures gotos and reloads only', () => {
    const steps: ReadonlyArray<StepTiming> = [
      goto(8641, 8819),
      { index: 2, startMs: 8819, endMs: 10_441, action: { kind: 'fill' } },
    ];
    expect(withShown(steps, staging, 16_000)).toEqual([{ ...steps[0], shownMs: 9152 }, steps[1]]);
    const reload: StepTiming = { ...goto(8641, 8819), action: { kind: 'reload', atMs: 8641 } };
    expect(withShown([reload], staging, 16_000)[0]?.shownMs).toBe(9152);
  });

  it('stops looking at the next input, the next navigation and the case end', () => {
    const click: StepTiming = {
      index: 2,
      startMs: 8819,
      endMs: 9200,
      action: { kind: 'click', atMs: 9100 },
    };
    expect(withShown([goto(8641, 8819), click], staging, 16_000)[0]?.shownMs).toBeUndefined();
    expect(
      withShown([goto(8641, 8819), goto(9000, 9100, 2)], staging, 16_000)[0]?.shownMs,
    ).toBeUndefined();
    expect(withShown([goto(8641, 8819)], staging, 9_000)[0]?.shownMs).toBeUndefined();
    // A fill has no input time: it bounds the look with its end. A sparse page that stays as
    // small as a blank one is not followed into the results the fill brought.
    const fill: StepTiming = { index: 2, startMs: 200, endMs: 600, action: { kind: 'fill' } };
    const sparse = frames([
      [250, 13_000],
      [400, 13_200],
      [900, 60_000],
    ]);
    expect(withShown([goto(100, 200), fill], sparse, 5_000)[0]?.shownMs).toBeUndefined();
    // Results that paint before the fill's step ends, while its screenshot is taken, but after the
    // fill returned, do not count either.
    const filled: StepTiming = {
      index: 2,
      startMs: 200,
      endMs: 1_000,
      action: { kind: 'fill', doneMs: 600 },
    };
    const early = frames([
      [250, 13_000],
      [400, 13_200],
      [800, 60_000],
    ]);
    expect(withShown([goto(100, 200), filled], early, 5_000)[0]?.shownMs).toBeUndefined();
  });
});

const job: JobRecord = {
  jobId: '20261125-101500-ab12' as never,
  createdAt: '2026-11-25T10:15:00.000Z',
  spec: {
    version: 1,
    url: 'https://app.test/',
    cases: [
      {
        id: 'list',
        title: 'The list loads',
        steps: [
          { action: 'goto', url: '/shares' },
          { action: 'fill', target: { role: 'searchbox' }, value: 'usage' },
        ],
      },
      {
        id: 'again',
        title: 'Reloading keeps the search',
        steps: [{ action: 'goto', url: '/shares?q=usage' }, { action: 'reload' }],
      },
      {
        id: 'broken',
        title: 'A page that does not load',
        steps: [{ action: 'goto', url: '/missing' }],
      },
    ],
  },
};

const ledger: CaseLedger = {
  jobId: job.jobId,
  state: 'finished',
  startedAt: '2026-11-25T10:15:01.000Z',
  finishedAt: '2026-11-25T10:15:20.000Z',
  sessions: [
    {
      number: 1,
      startedAt: '2026-11-25T10:15:01.000Z',
      video: 'video/session-1.webm',
      durationMs: 9_000,
      videoDurationMs: 9_000,
    },
  ],
  cases: [
    {
      id: 'list',
      title: 'The list loads',
      status: 'passed',
      session: 1,
      startMs: 700,
      endMs: 3_000,
      steps: [
        { index: 1, startMs: 790, endMs: 2_330, action: { kind: 'goto' }, shownMs: 2_650 },
        { index: 2, startMs: 2_330, endMs: 3_000, action: { kind: 'fill' } },
      ],
      evidence: [],
    },
    {
      id: 'again',
      title: 'Reloading keeps the search',
      status: 'passed',
      session: 1,
      startMs: 3_000,
      endMs: 6_000,
      // An older run: no `shownMs`, so each load lasts until its step ended.
      steps: [
        { index: 1, startMs: 3_100, endMs: 3_400 },
        { index: 2, startMs: 4_000, endMs: 4_500 },
      ],
      evidence: [],
      facts: { url: 'https://app.test/shares?q=usage', httpErrors: [] },
    },
    {
      id: 'broken',
      title: 'A page that does not load',
      status: 'failed',
      reason: 'Step 1 (goto /missing): the page answered 404.',
      step: 1,
      session: 1,
      startMs: 6_000,
      endMs: 7_000,
      steps: [{ index: 1, startMs: 6_100, endMs: 6_900, action: { kind: 'goto' } }],
      evidence: [],
    },
  ],
};

const bundle = reportBundleOf(job, ledger);

describe("the players' page loads (pageLoads)", () => {
  it('spans each goto and reload that ran, until its page showed, else until it ended', () => {
    expect(pageLoads(bundle)).toEqual([
      // The session's first step: the tab is blank from the start of the video.
      { session: 1, fromMs: 0, toMs: 2_650, url: 'https://app.test/shares' },
      { session: 1, fromMs: 3_100, toMs: 3_400, url: 'https://app.test/shares?q=usage' },
      // A reload goes to the address the page had.
      { session: 1, fromMs: 4_000, toMs: 4_500, url: 'https://app.test/shares?q=usage' },
      // The goto that failed is left out: its page is what the case is about.
    ]);
  });

  it('is nothing for a run whose steps were not timed', () => {
    expect(
      pageLoads(
        reportBundleOf(job, {
          ...ledger,
          cases: ledger.cases.map((c) => ({ ...c, steps: [] })),
        }),
      ),
    ).toEqual([]);
  });
});

describe('the overlay in the pages', () => {
  it('the report and the walkthrough carry the loads and the card for their script', () => {
    for (const [prefix, page] of [
      ['rp', renderHtmlReport(bundle)],
      ['wt', renderWalkthrough(bundle)],
    ] as const) {
      expect(page).toContain(`id="${prefix}-loading"`);
      expect(page).toContain('Navigating to a new page…');
      expect(page).toMatch(
        /data-load-s="1"\s+data-load-a="0"\s+data-load-b="2\.65"\s+data-load-url="https:\/\/app\.test\/shares"/,
      );
    }
  });

  it('a run without loads has no card', () => {
    const none = reportBundleOf(job, {
      ...ledger,
      cases: ledger.cases.map((c) => ({ ...c, steps: [] })),
    });
    expect(renderHtmlReport(none)).not.toContain('class="loading"');
    expect(renderWalkthrough(none)).not.toContain('class="loading"');
  });
});
