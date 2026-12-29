import {
  baseName,
  type CaseEntry,
  type CaseLedger,
  casesOf,
  type EvidenceCase,
  type EvidencePack,
  type EvidenceStep,
  type Findings,
  type JobRecord,
  mayPassByAgent,
  uploadFileOf,
} from '../schema/index.js';
import { describeStep, withStartPage } from './steps.js';

/** What every report and evidence pack says once about how cases ran. */
export const SESSION_NOTE =
  'Cases ran one after another, in job order, in one browser session: cookies and storage ' +
  'carried over from one case to the next.';

const stepState = (entry: CaseEntry, index: number, ran: boolean): EvidenceStep['state'] => {
  if (entry.status === 'passed') return 'ran';
  if (entry.step !== undefined && (entry.status === 'failed' || entry.status === 'blocked'))
    return index < entry.step ? 'ran' : index === entry.step ? 'decided' : 'not-run';
  return ran ? 'ran' : 'not-run';
};

/** The timecodes key moments of a case may use: its start, each step's start, and its end. */
const timecodesOf = (entry: CaseEntry): ReadonlyArray<number> => {
  const all = [entry.startMs, ...(entry.steps ?? []).map((s) => s.startMs), entry.endMs].flatMap(
    (ms) => (ms === undefined ? [] : [Math.round(ms)]),
  );
  return [...new Set(all)].toSorted((a, b) => a - b);
};

/**
 * The evidence pack of a run: per case what an agent needs to write it up (status, deciding step,
 * reason, step timecodes, screenshot IDs, page facts), and the IDs its findings may use. Built
 * from the job and ledger alone, so it is the same whoever builds it.
 */
export const evidencePackOf = (job: JobRecord, ledger: CaseLedger): EvidencePack => {
  const specs = new Map(casesOf(job.spec).map((spec) => [spec.id, spec]));
  const cases = ledger.cases.map((entry): EvidenceCase => {
    const spec = specs.get(entry.id);
    const steps = spec ? withStartPage(spec, job.spec.url) : [];
    const offset = spec ? steps.length - spec.steps.length : 0;
    const timings = new Map((entry.steps ?? []).map((s) => [s.index, s]));
    // Each step's own screenshot, taken as it ran (not the one when the case stopped).
    const stepShots = new Map(
      (entry.shots ?? []).filter((s) => s.kind === 'step').map((s) => [s.step, s.id]),
    );
    return {
      id: entry.id,
      title: entry.title,
      status: entry.status,
      ...(entry.step !== undefined ? { step: entry.step } : {}),
      ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
      ...(spec?.success?.trim() ? { success: spec.success } : {}),
      ...(entry.continuedFrom !== undefined ? { continuedFrom: entry.continuedFrom } : {}),
      ...(entry.session !== undefined ? { session: entry.session } : {}),
      ...(entry.startMs !== undefined ? { startMs: Math.round(entry.startMs) } : {}),
      ...(entry.endMs !== undefined ? { endMs: Math.round(entry.endMs) } : {}),
      steps: steps.map((step, i) => {
        const index = i + 1 - offset;
        const timing = timings.get(index);
        return {
          index,
          text: describeStep(step),
          state: stepState(entry, index, timing !== undefined),
          ...(step.action === 'upload'
            ? { files: step.files.map((file) => baseName(uploadFileOf(file).path)) }
            : {}),
          ...(timing
            ? { startMs: Math.round(timing.startMs), endMs: Math.round(timing.endMs) }
            : {}),
          ...(timing?.onScreen !== undefined ? { onScreen: timing.onScreen } : {}),
          ...(stepShots.has(index) ? { shot: stepShots.get(index)! } : {}),
        };
      }),
      timecodes: timecodesOf(entry),
      shots: (entry.shots ?? []).map((shot) => ({
        id: shot.id,
        name: shot.name,
        kind: shot.kind,
        step: shot.step,
        path: shot.path,
        ...(shot.page !== undefined ? { page: shot.page } : {}),
      })),
      ...(entry.facts !== undefined ? { facts: entry.facts } : {}),
    };
  });
  return {
    version: 1,
    jobId: ledger.jobId,
    state: ledger.state,
    sessionNote: SESSION_NOTE,
    videos: (ledger.sessions ?? []).map((session) => ({
      session: session.number,
      ...(session.video !== undefined ? { path: session.video } : {}),
      ...(session.videoDurationMs !== undefined ? { durationMs: session.videoDurationMs } : {}),
      ...(session.videoProblem !== undefined ? { problem: session.videoProblem } : {}),
    })),
    cases,
  };
};

const list = (values: ReadonlyArray<string | number>, max = 12) => {
  const shown = values.slice(0, max).join(', ');
  return values.length > max ? `${shown}, …` : shown;
};

/**
 * What a submit of findings allows. `agentMayPass` lets a case's `passed` turn a case the code
 * failed or blocked into a pass; never the agent's own choice, but its caller's (a project's
 * `review.agentMayPass`, or a hosted service that reviews its runs). Off by default.
 */
export interface FindingsOptions {
  readonly agentMayPass?: boolean;
}

/** The line a `passed` gets where passing is not allowed: what to do instead, and how to allow it. */
export const PASS_NOT_ALLOWED =
  "an agent's review may not mark cases passed in this project; leave passed out (the code's " +
  'status stands, and didnt or observed can say why the test was wrong), or ask the user to set ' +
  '"review": {"agentMayPass": true} in screw-bugs.json.';

/** A time that is not one of the case's timecodes: the ones it has, or `without` when none. */
const notTimecode = (where: string, ms: number, of: EvidenceCase, without: string) =>
  `${where}: ${ms} is not a timecode of case "${of.id}"; ` +
  (of.timecodes.length > 0 ? `use one of: ${list(of.timecodes)}.` : `it has none, so ${without}.`);

/**
 * Why a fix's `video` moment shows nothing: its case's session has no video, the time is not one
 * of the case's, or the video ends before it (one cut short). Undefined when it can be watched.
 */
const videoMoment = (
  where: string,
  ms: number,
  of: EvidenceCase,
  pack: EvidencePack,
): string | undefined => {
  const recording = pack.videos.find((v) => v.session === (of.session ?? 1));
  if (recording?.path === undefined)
    return (
      `${where}: the video of case "${of.id}" was not saved, so nobody can watch that moment; ` +
      'give evidence or notShown instead.'
    );
  const end = recording.durationMs ?? Infinity;
  const timecodes = of.timecodes.filter((t) => t <= end);
  if (!of.timecodes.includes(ms))
    return notTimecode(`${where}.ms`, ms, { ...of, timecodes }, 'leave video out');
  if (ms <= end) return undefined;
  return (
    `${where}.ms: the video of case "${of.id}" ends at ${end}, before ${ms}; ` +
    (timecodes.length > 0
      ? `use one of: ${list(timecodes)}.`
      : 'give evidence or notShown instead of video.')
  );
};

/** What a fix that says nothing about what shows it gets: the ways to say it, and its cases' shots. */
const unseenFix = (caseIds: ReadonlyArray<string>, cases: ReadonlyMap<string, EvidenceCase>) => {
  const shots = [...new Set(caseIds)].flatMap((id) => {
    const found = cases.get(id);
    if (found === undefined) return [];
    return [`${id} has ${found.shots.length > 0 ? list(found.shots.map((s) => s.id)) : 'none'}`];
  });
  return (
    'nothing says what shows it. Give one of: evidence (marks on screenshots that show it' +
    `${shots.length > 0 ? `; ${shots.join('; ')}` : ''}), video (a caseId and one of its ` +
    'timecodes, when only the video shows it) or notShown (how you saw it, when this run does ' +
    'not show it). Never give a screenshot that does not show the problem.'
  );
};

/**
 * Everything in `findings` that does not fit the run, one plain line each, saying what to change:
 * case IDs, screenshot IDs and timecodes it does not have, a fix that does not say what shows it
 * (`evidence`, `video` or `notShown`), and a `passed` that may not be given (see
 * `FindingsOptions`). Empty when the findings fit.
 */
export const checkFindings = (
  findings: Findings,
  pack: EvidencePack,
  options: FindingsOptions = {},
): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const cases = new Map(pack.cases.map((c) => [c.id, c]));
  const ids = list(pack.cases.map((c) => c.id));
  const unknownCase = (where: string, id: string) =>
    problems.push(`${where}: "${id}" is not a case of this run; use one of: ${ids}.`);

  const allShots = pack.cases.flatMap((c) => c.shots.map((s) => s.id));
  findings.fixes.forEach((fix, i) => {
    fix.caseIds.forEach((id, j) => {
      if (!cases.has(id)) unknownCase(`fixes[${i}].caseIds[${j}]`, id);
    });
    (fix.evidence ?? []).forEach((evidence, j) => {
      if (allShots.includes(evidence.shot)) return;
      problems.push(
        `fixes[${i}].evidence[${j}].shot: "${evidence.shot}" is not a screenshot of this run; ` +
          (allShots.length > 0
            ? `use one of: ${list(allShots)}.`
            : 'it has none, so leave the evidence out.'),
      );
    });
    const { video } = fix;
    if (video !== undefined) {
      const of = cases.get(video.caseId);
      if (of === undefined) unknownCase(`fixes[${i}].video.caseId`, video.caseId);
      else {
        const problem = videoMoment(`fixes[${i}].video`, video.ms, of, pack);
        if (problem !== undefined) problems.push(problem);
      }
    }
    const shown = (fix.evidence ?? []).length > 0 || video !== undefined;
    if (fix.notShown !== undefined && shown)
      problems.push(
        `fixes[${i}].notShown: it says this run does not show the problem, but the fix also gives ` +
          'evidence or video; keep the one that is true.',
      );
    if (fix.notShown === undefined && !shown)
      problems.push(`fixes[${i}]: ${unseenFix(fix.caseIds, cases)}`);
  });
  (findings.notTested ?? []).forEach((item, i) => {
    if (item.caseId !== undefined && !cases.has(item.caseId))
      unknownCase(`notTested[${i}].caseId`, item.caseId);
  });
  const seen = new Set<string>();
  findings.cases.forEach((entry, i) => {
    const evidence = cases.get(entry.id);
    if (evidence === undefined) return unknownCase(`cases[${i}].id`, entry.id);
    if (seen.has(entry.id))
      problems.push(`cases[${i}].id: case "${entry.id}" is written up twice; merge the two.`);
    seen.add(entry.id);
    if (entry.passed !== undefined) {
      const where = `cases[${i}].passed`;
      if (options.agentMayPass !== true) problems.push(`${where}: ${PASS_NOT_ALLOWED}`);
      else if (entry.failed !== undefined)
        problems.push(`${where}: case "${entry.id}" has both failed and passed; keep one.`);
      else if (!mayPassByAgent(evidence.status))
        problems.push(
          `${where}: case "${entry.id}" is ${evidence.status.replace('_', ' ')}, and only a case ` +
            'the checks failed or blocked can be marked passed; leave passed out.',
        );
    }
    const shots = evidence.shots.map((s) => s.id);
    (entry.highlights ?? []).forEach((highlight, j) => {
      if (shots.includes(highlight.shot)) return;
      problems.push(
        `cases[${i}].highlights[${j}].shot: "${highlight.shot}" is not a screenshot of case ` +
          `"${entry.id}"; ` +
          (shots.length > 0
            ? `use one of: ${list(shots)}.`
            : 'it has none, so leave its highlights out.'),
      );
    });
    (entry.keyMoments ?? []).forEach((moment, j) => {
      if (evidence.timecodes.includes(moment.ms)) return;
      problems.push(
        notTimecode(
          `cases[${i}].keyMoments[${j}].ms`,
          moment.ms,
          evidence,
          'leave its key moments out',
        ),
      );
    });
  });
  return problems;
};
