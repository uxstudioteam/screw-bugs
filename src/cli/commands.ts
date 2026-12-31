import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient';
import { Console, Data, Duration, Effect, Option, Path, Schema } from 'effect';
import { Argument, Command, Flag, Prompt } from 'effect/cli';
import {
  type CaseStatus,
  type DoctorReport,
  Findings,
  JobSpec,
  JobTrigger,
  type JudgedLedger,
  judgedLedger,
  ShareTicket,
  summaryOf,
  askedOf,
  triggerName,
} from '../schema/index.js';
import { renderPrSummary } from '../report/index.js';
import { readFindingsFile, readSpecFile } from './config.js';
import { isCi, isNonInteractive } from './environment.js';
import { ExitCode } from './exit-codes.js';
import { Failure } from './failure.js';
import {
  allPassed,
  countsSentence,
  formatEvidence,
  formatFindings,
  serveMcp,
  type WalkthroughLink,
} from './mcp.js';
import { Operations } from './operations.js';
import { SIGN_IN_IDLE } from './sign-in.js';
import { ReportLinks } from './report-links.js';
import { ServeAgain, serveAgainLine } from './serve-again.js';
import { fileUrl, startReportServer } from './report-server.js';
import { AGENT_IDS, type Change, DOWNLOAD_NAMES, Setup, type SetupResult } from './setup.js';
import { cloudOrigin, originOf } from './share.js';
import {
  locateRun,
  ProjectShares,
  shareByPairing,
  sharedSentence,
  shareWithTicket,
} from './share-ticket.js';
import {
  type Activation,
  type InstallResult,
  type LinksResult,
  pathLine,
  UserInstall,
} from './user-install.js';

/** Ends the command with this exit code; anything worth saying has already been printed. */
export class ExitWith extends Data.TaggedError('ExitWith')<{ readonly code: ExitCode }> {}

const json = Flag.Boolean('json').pipe(
  Flag.withDescription('Print machine-readable JSON to stdout'),
  Flag.withDefault(false),
);

const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));

/** Prints a failure (to stderr, or as JSON on stdout with --json) and exits with its code. */
const handle =
  (asJson: boolean) =>
  <A, R>(effect: Effect.Effect<A, Failure | ExitWith, R>): Effect.Effect<A, ExitWith, R> =>
    effect.pipe(
      Effect.catchTag('Failure', (failure) =>
        (asJson
          ? printJson({
              ok: false,
              error: {
                reason: failure.reason,
                message: failure.message,
                exitCode: failure.code,
                ...failure.details,
              },
            })
          : Console.error([`screw-bugs: ${failure.message}`, ...(failure.paths ?? [])].join('\n'))
        ).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: failure.code })))),
      ),
    );

const usage = (message: string) =>
  Effect.fail(new Failure({ code: ExitCode.Usage, reason: 'usage', message }));

const formatDoctorHuman = (report: DoctorReport): string =>
  report.checks
    .flatMap((check) => [
      `${check.ok ? '✓' : check.severity === 'warning' ? '!' : '✗'} ${check.id.padEnd(9)} ${check.detail}`,
      ...(check.fix
        ? [
            `            Fix: ${check.fix.action}`,
            ...(check.fix.command ? [`            Run: ${check.fix.command}`] : []),
            `            Why: ${check.fix.why}`,
          ]
        : []),
    ])
    .join('\n');

const doctor = Command.make('doctor', { json }, (flags) =>
  Effect.gen(function* () {
    const report = yield* (yield* Operations).doctor;
    yield* flags.json ? printJson(report) : Console.log(formatDoctorHuman(report));
    if (!report.ok) return yield* new ExitWith({ code: ExitCode.NotReady });
  }),
).pipe(
  Command.withDescription(
    'Check that this machine can run screw-bugs. Reports what is missing and how to fix it; installs nothing.',
  ),
);

const statusMark: Record<CaseStatus, string> = {
  passed: '✓',
  failed: '✗',
  blocked: '!',
  not_verified: '-',
};

/** How the output gives a page: its URL on the project's report server, else its path. */
interface PageLink {
  readonly path: string;
  readonly url: string | undefined;
  readonly link: string;
  readonly kind: WalkthroughLink;
}

/**
 * A page's URL on the project's report server, starting one when needed (see `ReportLinks`), or
 * its path when there is no URL.
 */
const pageLink = (file: string | undefined): Effect.Effect<PageLink | undefined> =>
  file === undefined
    ? Effect.succeed(undefined)
    : Effect.serviceOption(ReportLinks).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(undefined),
            onSome: (links) => links.urlOf(file),
          }),
        ),
        Effect.map((url) =>
          url === undefined
            ? { path: file, url, link: file, kind: 'path' as const }
            : { path: file, url, link: url, kind: 'url' as const },
        ),
      );

/** The report's link and the walkthrough's. */
const pageLinks = (paths: {
  readonly reportPath: string | undefined;
  readonly walkthroughPath: string | undefined;
}) =>
  Effect.all({ report: pageLink(paths.reportPath), walkthrough: pageLink(paths.walkthroughPath) });

/**
 * How to serve a job's pages again when their links stop answering (see `ServeAgain`), when any
 * of `pages` is given as a URL: the `--json` field (`serveAgain`) and, for text output, one stderr
 * line after it, so a command's stdout stays as it was (`report` and `walkthrough` print one URL).
 */
const serveAgainFor = (jobId: string, pages: ReadonlyArray<PageLink | undefined>) =>
  Effect.gen(function* () {
    if (!pages.some((page) => page?.kind === 'url')) {
      return { fields: {}, note: Effect.void };
    }
    const command = (yield* ServeAgain).command(jobId);
    return { fields: { serveAgain: command }, note: Console.error(serveAgainLine(command)) };
  });

/** The `--json` fields for the links: the URLs, when there are. */
const urlFields = (links: {
  readonly report: PageLink | undefined;
  readonly walkthrough: PageLink | undefined;
}) => ({ reportUrl: links.report?.url, walkthroughUrl: links.walkthrough?.url });

/**
 * The counts line (naming the walkthrough as where to watch the run, when there is one), then one
 * line per case; reasons only for cases that did not pass.
 */
const formatLedgerHuman = (
  ledger: JudgedLedger,
  walkthrough: WalkthroughLink | undefined,
): string =>
  [
    countsSentence(ledger, walkthrough),
    ...(ledger.error ? [ledger.error] : []),
    ...ledger.cases.map(
      (c) =>
        `${statusMark[c.status]} ${c.id} ${c.status.replace('_', ' ')}` +
        (c.agentFailed !== undefined
          ? ` by the agent's review: ${c.agentFailed} (checks ${c.checkStatus.replace('_', ' ')})`
          : c.agentPassed !== undefined
            ? ` by the agent's review: ${c.agentPassed} (checks ${c.checkStatus.replace('_', ' ')})`
            : '') +
        ((c.status !== 'passed' || c.agentPassed !== undefined) && c.reason ? `: ${c.reason}` : ''),
    ),
  ].join('\n');

/**
 * The `--json` field `cases`: each case's status as results show it (after the agent's findings,
 * see `judgedLedger`), beside the code's (`checkStatus`, as `ledger` keeps it).
 */
const caseResults = (ledger: JudgedLedger) =>
  ledger.cases.map((c) => ({
    id: c.id,
    status: c.status,
    checkStatus: c.checkStatus,
    ...(c.agentFailed !== undefined ? { agentFailed: c.agentFailed } : {}),
    ...(c.agentPassed !== undefined ? { agentPassed: c.agentPassed } : {}),
  }));

const run = Command.make(
  'run',
  {
    json,
    spec: Flag.String('spec').pipe(
      Flag.withDescription(
        'JSON file with the job: {"version":1,"url":"http://localhost:3000","cases":[{"id":"home-loads","title":"Home page loads","steps":[{"action":"goto","url":"/"},{"action":"expectText","text":"Welcome"}]}]}. `screw-bugs schema job` prints its full JSON Schema: every field and step',
      ),
      Flag.optional,
    ),
    url: Flag.String('url').pipe(
      Flag.withDescription('URL of the app to test (overrides the URL in --spec)'),
      Flag.optional,
    ),
    device: Flag.ChoiceWithValue('device', [
      ['desktop', 'desktop'],
      ['mobile', 'mobile'],
    ] as const).pipe(Flag.optional),
    title: Flag.String('title').pipe(
      Flag.withDescription(
        'A short name for this run, shown as the report heading, never interpreted (overrides title in --spec)',
      ),
      Flag.optional,
    ),
    trigger: Flag.ChoiceWithValue('trigger', [
      ['github', 'github'],
      ['slack', 'slack'],
      ['local-agent', 'local-agent'],
    ] as const).pipe(
      Flag.withDescription(
        'Where the request came from: github (a comment), slack (a message) or local-agent (the user asked their coding agent); every job needs one, here or as trigger.source in --spec',
      ),
      Flag.optional,
    ),
    prompt: Flag.String('prompt').pipe(
      Flag.withDescription(
        "The request in the requester's own words, verbatim when possible; shown at the top of the report, never interpreted (overrides trigger.prompt in --spec)",
      ),
      Flag.optional,
    ),
    triggerUrl: Flag.String('trigger-url').pipe(
      Flag.withDescription(
        'Link to the GitHub comment or Slack message the request came from, which the report links to (overrides trigger.url in --spec)',
      ),
      Flag.optional,
    ),
    summary: Flag.String('summary').pipe(
      Flag.withDescription(
        'What these cases test and why, for a human reader; shown at the top of the report, never interpreted (overrides summary in --spec; derived from the case titles when absent)',
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const ops = yield* Operations;
        const spec = Option.isSome(flags.spec) ? yield* readSpecFile(flags.spec.value) : undefined;
        const { jobId, runDir } = yield* ops.startRun(
          {
            spec,
            url: Option.getOrUndefined(flags.url),
            device: Option.getOrUndefined(flags.device),
            title: Option.getOrUndefined(flags.title),
            trigger: {
              source: Option.getOrUndefined(flags.trigger),
              prompt: Option.getOrUndefined(flags.prompt),
              url: Option.getOrUndefined(flags.triggerUrl),
            },
            summary: Option.getOrUndefined(flags.summary),
          },
          { requireConfig: yield* isNonInteractive },
        );
        if (!flags.json) yield* Console.log(`Running job ${jobId}...`);
        const { ledger, judged, reportPath, walkthroughPath } = yield* ops.awaitRun(jobId).pipe(
          // Stops the run here rather than when the engine shuts down, so the message can give
          // the report path once the final report is written.
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              const stopped = yield* ops.stopRun(jobId).pipe(Effect.option);
              const reportPath = Option.getOrUndefined(stopped)?.reportPath;
              const message =
                `Interrupted. Job ${jobId} is marked errored and cases it did not finish are not ` +
                `verified; see \`screw-bugs status ${jobId}\`.`;
              yield* flags.json
                ? printJson({
                    ok: false,
                    jobId,
                    runDir,
                    reportPath,
                    error: { reason: 'interrupted', message, exitCode: ExitCode.Interrupted },
                  })
                : Console.error(
                    [`screw-bugs: ${message}`, ...(reportPath ? [reportPath] : [])].join('\n'),
                  );
            }),
          ),
        );
        const passed = allPassed(judged);
        const links = yield* pageLinks({ reportPath, walkthroughPath });
        const again = yield* serveAgainFor(jobId, [links.report, links.walkthrough]);
        yield* flags.json
          ? printJson({
              ok: passed,
              jobId,
              runDir,
              reportPath,
              walkthroughPath,
              ...urlFields(links),
              ...again.fields,
              cases: caseResults(judged),
              ledger,
            })
          : Console.log(
              [
                formatLedgerHuman(judged, links.walkthrough?.kind),
                runDir,
                links.report?.link ??
                  `report.html could not be written; try \`screw-bugs report ${jobId}\`.`,
                ...(links.walkthrough ? [links.walkthrough.link] : []),
              ].join('\n'),
            ).pipe(Effect.andThen(again.note));
        if (!passed) return yield* new ExitWith({ code: ExitCode.TestsFailed });
      }),
    ),
).pipe(
  Command.withDescription(
    'Run QA cases in a headless browser and wait for the result (exit 1 unless every case passed)',
  ),
);

/** Free text on one line, cut to a length that fits a terminal row. */
const oneLine = (text: string, max = 100): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

const status = Command.make('status', { json, jobId: Argument.String('job-id') }, (flags) =>
  handle(flags.json)(
    Effect.gen(function* () {
      const {
        ledger,
        judged,
        job,
        runDir,
        reportPath,
        walkthroughPath,
        livePath,
        evidence,
        evidencePath,
      } = yield* (yield* Operations).runStatus(flags.jobId);
      const { title } = job.spec;
      const asked = askedOf(job.spec);
      const summary = summaryOf(job.spec);
      const links = yield* pageLinks({ reportPath, walkthroughPath });
      // While the run is going: the page to follow it on.
      const live = yield* pageLink(livePath);
      const again = yield* serveAgainFor(flags.jobId, [links.report, links.walkthrough, live]);
      // A queued or running run gives its ledger.json after its folder, as run_status does.
      const going = ledger.state === 'queued' || ledger.state === 'running';
      const ledgerPath = going ? (yield* Path.Path).join(runDir, 'ledger.json') : undefined;
      yield* flags.json
        ? printJson({
            ok: true,
            title,
            summary,
            ...(job.spec.trigger !== undefined ? { trigger: job.spec.trigger } : {}),
            ...(job.spec.instructions !== undefined ? { instructions: job.spec.instructions } : {}),
            cases: caseResults(judged),
            ledger,
            evidence,
            runDir,
            evidencePath,
            reportPath,
            walkthroughPath,
            ...urlFields(links),
            livePath,
            liveUrl: live?.url,
            ...again.fields,
          })
        : Console.log(
            [
              ...(title?.trim() ? [`Title: ${oneLine(title)}`] : []),
              `Summary: ${oneLine(summary.text)}`,
              ...(asked
                ? [
                    `Asked${asked.source ? ` (${triggerName[asked.source]})` : ''}: ${oneLine(asked.prompt)}`,
                  ]
                : []),
              countsSentence(judged, links.walkthrough?.kind, live?.kind),
              ...(ledger.error ? [ledger.error] : []),
              ...formatEvidence(judged, evidence),
              runDir,
              ...(ledgerPath ? [ledgerPath] : []),
              ...(evidencePath ? [evidencePath] : []),
              ...(links.report ? [links.report.link] : []),
              ...(links.walkthrough ? [links.walkthrough.link] : []),
              ...(live ? [live.link] : []),
            ].join('\n'),
          ).pipe(Effect.andThen(again.note));
    }),
  ),
).pipe(Command.withDescription('Show the state and case results of a run'));

const portFlag = Flag.Int('port').pipe(
  Flag.withDescription(
    "Port for --serve, which fails if it is taken (default: the project's port in 41000-41999, else a free one)",
  ),
  Flag.optional,
);

/**
 * Serves the run folders on the report host (`reportHost`: the tailnet, 127.0.0.1 or
 * `SCREW_BUGS_REPORT_HOST`'s; the project's port, see
 * `startReportServer`) and prints the URL of `path`, a page in a run folder; runs until Ctrl+C,
 * unless another screw-bugs process already serves them. `report --serve` and `walkthrough --serve` share it.
 */
const serve = (
  path: string,
  portOption: Option.Option<number>,
  asJson: boolean,
  /** More `--json` fields, such as `report`'s `cases`. */
  extra: Record<string, unknown> = {},
) =>
  Effect.gen(function* () {
    const port = Option.getOrUndefined(portOption);
    if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
      return yield* usage(`--port must be 0-65535, not ${port}.`);
    }
    const paths = yield* Path.Path;
    // The run folder's parent: every run of the project is served, so links between them work.
    const root = paths.dirname(paths.dirname(path));
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const served = yield* startReportServer(root, { port });
        const { base } = served;
        const reused = served.on === 'reused';
        const url = fileUrl(paths, base, root, path) ?? base;
        yield* asJson
          ? printJson({ url, ok: true, path, reused, ...extra })
          : Console.log(
              reused
                ? `${url}\nAnother screw-bugs process already serves ${root} on ${base}; ` +
                    'the link works while it runs.'
                : `${url}\nServing ${root} on ${base} until Ctrl+C.`,
            );
        // Nothing to hold when another process serves the folder.
        if (reused) return;
        // Interrupted by Ctrl+C or SIGTERM, which closes the server with the scope.
        return yield* Effect.never;
      }),
    );
  });

const report = Command.make(
  'report',
  {
    json,
    jobId: Argument.String('job-id'),
    format: Flag.ChoiceWithValue('format', [
      ['html', 'html'],
      ['markdown', 'markdown'],
    ] as const).pipe(
      Flag.withDescription(
        'html prints the path of the report; markdown prints a pull request summary',
      ),
      Flag.withDefault('html' as const),
    ),
    serve: Flag.Boolean('serve').pipe(
      Flag.withDescription(
        "Serve the run folders (on this machine's tailnet name when Tailscale runs, else 127.0.0.1; SCREW_BUGS_REPORT_HOST sets it) and print the report URL, for browsers that cannot open files (such as those built into coding tools); runs until Ctrl+C",
      ),
      Flag.withDefault(false),
    ),
    port: portFlag,
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const { path, bundle, walkthroughPath } = yield* (yield* Operations).report(flags.jobId);
        const cases = caseResults(judgedLedger(bundle.ledger, bundle.findings));
        if (flags.serve) {
          if (flags.format === 'markdown') {
            return yield* usage('--serve serves the html report; leave out --format markdown.');
          }
          return yield* serve(path, flags.port, flags.json, { cases });
        }
        if (flags.format === 'markdown') {
          const markdown = renderPrSummary(bundle);
          return yield* flags.json
            ? printJson({ ok: true, path, markdown, cases })
            : Console.log(markdown.trimEnd());
        }
        const links = yield* pageLinks({ reportPath: path, walkthroughPath });
        const again = yield* serveAgainFor(flags.jobId, [links.report, links.walkthrough]);
        yield* flags.json
          ? printJson({
              ok: true,
              path,
              walkthroughPath,
              ...urlFields(links),
              ...again.fields,
              cases,
            })
          : Console.log(links.report?.link ?? path).pipe(Effect.andThen(again.note));
      }),
    ),
).pipe(
  Command.withDescription(
    "Write a run's report and print its path, print a Markdown summary for a pull request, or serve it over http with --serve",
  ),
);

const walkthrough = Command.make(
  'walkthrough',
  {
    json,
    jobId: Argument.String('job-id'),
    serve: Flag.Boolean('serve').pipe(
      Flag.withDescription(
        "Serve the run folders (on this machine's tailnet name when Tailscale runs, else 127.0.0.1; SCREW_BUGS_REPORT_HOST sets it) and print the walkthrough URL, as report --serve does; runs until Ctrl+C",
      ),
      Flag.withDefault(false),
    ),
    port: portFlag,
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const { path, reportPath } = yield* (yield* Operations).walkthrough(flags.jobId);
        if (flags.serve) return yield* serve(path, flags.port, flags.json);
        const links = yield* pageLinks({ reportPath, walkthroughPath: path });
        const again = yield* serveAgainFor(flags.jobId, [links.report, links.walkthrough]);
        yield* flags.json
          ? printJson({ ok: true, path, reportPath, ...urlFields(links), ...again.fields })
          : Console.log(links.walkthrough?.link ?? path).pipe(Effect.andThen(again.note));
      }),
    ),
).pipe(
  Command.withDescription(
    "Write an ended run's walkthrough (its video with every step as a clickable script) and print its path, or serve it over http with --serve; leaves the report as it is",
  ),
);

const findings = Command.make(
  'findings',
  { json, jobId: Argument.String('job-id'), file: Argument.String('file') },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const input = yield* readFindingsFile(flags.file);
        const result = yield* (yield* Operations).submitFindings(flags.jobId, input);
        const links = yield* pageLinks(result);
        const again = yield* serveAgainFor(result.jobId, [links.report, links.walkthrough]);
        yield* flags.json
          ? printJson({
              ok: true,
              jobId: result.jobId,
              path: result.path,
              reportPath: result.reportPath,
              walkthroughPath: result.walkthroughPath,
              ...urlFields(links),
              ...again.fields,
              cases: caseResults(result.judged),
              annotated: result.annotated,
              marks: result.marks,
            })
          : Console.log(
              [
                formatFindings(result, links.walkthrough?.kind),
                result.path,
                ...(links.report ? [links.report.link] : []),
                ...(links.walkthrough ? [links.walkthrough.link] : []),
                ...result.annotated,
              ].join('\n'),
            ).pipe(Effect.andThen(again.note));
      }),
    ),
).pipe(
  Command.withDescription(
    "Submit an agent's write-up of an ended run (a JSON file, or - for standard input; `screw-bugs schema findings` prints its JSON Schema; every fix needs evidence, or says the run does not show it); it is checked, saved and shown in the report (exit 6 if it does not fit the run)",
  ),
);

const init = Command.make(
  'init',
  {
    json,
    url: Flag.String('url').pipe(
      Flag.withDescription('Default URL to test (baseUrl), used when run gets no URL'),
      Flag.optional,
    ),
    force: Flag.Boolean('force').pipe(
      Flag.withDescription('Overwrite an existing screw-bugs.json'),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const { path } = yield* (yield* Operations).init({
          baseUrl: Option.getOrUndefined(flags.url),
          force: flags.force,
        });
        yield* flags.json ? printJson({ ok: true, path }) : Console.log(`Wrote ${path}`);
      }),
    ),
).pipe(Command.withDescription('Set up screw-bugs in this project (writes screw-bugs.json)'));

const changeText: Record<Change, (file: string) => string> = {
  added: (file) => `added to ${file}`,
  updated: (file) => `updated in ${file}`,
  unchanged: (file) => `already in ${file}`,
  unreadable: (file) =>
    `${file} left alone: setup cannot edit it safely (comments, or an unusual layout)`,
  failed: (file) => `${file} could not be read or written`,
};

/** Agents named in the closing hint, joined as a list. */
const listed = (names: ReadonlyArray<string>) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

const formatSetupHuman = (result: SetupResult): string => {
  const width = Math.max(
    ...result.agents.map((agent) => agent.name.length),
    'screw-bugs.json'.length,
  );
  const set = result.agents.filter((agent) => agent.entry === undefined);
  return [
    `MCP server: ${result.launch}`,
    ...result.agents.flatMap((agent) => [
      `${agent.entry === undefined ? '✓' : '✗'} ${agent.name.padEnd(width)} ${changeText[agent.change](agent.file)}`,
      ...(agent.entry === undefined
        ? []
        : [
            `  Add this to ${agent.file} yourself:`,
            ...agent.entry.split('\n').map((l) => `    ${l}`),
          ]),
    ]),
    result.config.change === 'failed'
      ? `✗ ${'screw-bugs.json'.padEnd(width)} ${result.config.message ?? 'could not be written'}`
      : `✓ ${'screw-bugs.json'.padEnd(width)} ${result.config.change === 'written' ? 'written' : 'already there, kept'}`,
    ...result.downloads.map(
      (download) =>
        `${download.ok ? '✓' : '✗'} Downloaded ${DOWNLOAD_NAMES[download.what]}${download.ok ? '' : ': failed'}`,
    ),
    '',
    formatDoctorHuman(result.doctor),
    ...(set.length > 0
      ? [
          '',
          `Restart ${listed(set.map((agent) => agent.name))} in this project (or reload their MCP servers) so they start screw-bugs.` +
            (set.some((agent) => agent.id === 'claude')
              ? ' Claude Code asks once to approve the servers in .mcp.json.'
              : '') +
            (set.some((agent) => agent.id === 'codex')
              ? ' Codex reads .codex/config.toml only in a project it trusts.'
              : '') +
            (set.some((agent) => agent.id === 'antigravity')
              ? ' Antigravity loads .agents/mcp_config.json when you refresh its MCP servers (/mcp in agy); its entry names this folder by its full path, so run setup again on another machine or after moving the project.'
              : ''),
        ]
      : []),
    ...(result.detected
      ? [`To choose the agents yourself: setup --agent <${AGENT_IDS.join('|')}>, repeatable.`]
      : []),
  ].join('\n');
};

const setup = Command.make(
  'setup',
  {
    json,
    agent: Flag.ChoiceWithValue(
      'agent',
      AGENT_IDS.map((id) => [id, id] as const),
    ).pipe(
      Flag.withDescription(
        'An agent to set up (repeatable). Default: the ones found in this project or on the PATH',
      ),
      Flag.atLeast(0),
    ),
    url: Flag.String('url').pipe(
      Flag.withDescription('Default URL to test, for a new screw-bugs.json'),
      Flag.optional,
    ),
    noDownloads: Flag.Boolean('no-downloads').pipe(
      Flag.withDescription("Download nothing; doctor's report says what is missing"),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const result = yield* (yield* Setup).run({
        agents: flags.agent,
        baseUrl: Option.getOrUndefined(flags.url),
        downloads: !flags.noDownloads,
        quiet: flags.json,
      });
      const incomplete = result.agents.some((agent) => agent.entry !== undefined);
      const configFailed = result.config.change === 'failed';
      yield* flags.json
        ? printJson({ ok: result.doctor.ok && !incomplete && !configFailed, ...result })
        : Console.log(formatSetupHuman(result));
      if (!result.doctor.ok) return yield* new ExitWith({ code: ExitCode.NotReady });
      if (configFailed) return yield* new ExitWith({ code: ExitCode.Config });
      if (incomplete) return yield* new ExitWith({ code: ExitCode.SetupIncomplete });
    }),
).pipe(
  Command.withDescription(
    "Set up screw-bugs in this project with one command: registers the MCP server with the project's coding agents (Claude Code, Codex, Cursor, VS Code, OpenCode, Antigravity), writes screw-bugs.json and downloads Playwright's ffmpeg when missing",
  ),
);

const pathHint = (launcher: InstallResult['launcher'], folder: string): ReadonlyArray<string> => {
  if (launcher.change === 'kept')
    return [`! ${launcher.path} is something else, so it was left alone.`];
  if (launcher.change === 'failed') return [`! Could not make the command ${launcher.path}.`];
  if (launcher.onPath) return [];
  return launcher.shadowedBy
    ? [`! Typing \`screw-bugs\` runs another copy, ${launcher.shadowedBy}: remove that one.`]
    : [
        `! ${folder} is not on your PATH. Add this line to your shell's startup file:`,
        `  ${pathLine(folder)}`,
      ];
};

/** What an install says about the link service. */
const linksText = (links: LinksResult): ReadonlyArray<string> => {
  switch (links.state) {
    case 'on':
      return [
        'Report links: kept open by a background service, also after a restart.',
        ...(links.lingerCommand
          ? [`  It stops while you are logged out; \`${links.lingerCommand}\` changes that.`]
          : []),
      ];
    case 'off':
      return [
        'Report links: open for a while only. `screw-bugs install --keep-links` keeps them open.',
      ];
    case 'undecided':
      return [
        'Report links: open for a while only. A background service can keep them open; ask the ' +
          'user, then run `screw-bugs install --keep-links` (or `--no-keep-links`).',
        `  ${KEEP_LINKS_MEANS}`,
      ];
    case 'unavailable':
      return [
        'Report links: open for a while only, as there is no user service manager to keep them ' +
          'open here (systemd or launchd; never in CI).',
      ];
  }
};

/** What keeping links open means for who can see a run. */
const KEEP_LINKS_MEANS =
  'With Tailscale, anyone allowed on your tailnet who has or finds a link can read that run and ' +
  'start sharing it; without it, only this computer can.';

const formatInstallHuman = (result: InstallResult, folder: string): string =>
  [
    `screw-bugs ${result.version} is installed` +
      `${result.previous ? ` (it was ${result.previous})` : ''}: ${result.launcher.path}`,
    ...pathHint(result.launcher, folder),
    ...linksText(result.links),
    ...result.downloads
      .filter(({ ok }) => !ok)
      .map(({ what }) => `! Could not download ${DOWNLOAD_NAMES[what]}.`),
    '',
    formatDoctorHuman(result.doctor),
    '',
    'To set up a project for your coding agents, run `screw-bugs setup` in its folder.',
    'Later: `screw-bugs update` for a newer version, `screw-bugs uninstall` to remove it.',
  ].join('\n');

/** What the version being installed does and says (`ACTIVATE_COMMAND`). */
export const activate = (input: Activation) =>
  handle(input.json)(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const result = yield* (yield* UserInstall).activate(input);
      yield* input.json
        ? printJson({ ok: result.doctor.ok, ...result })
        : Console.log(formatInstallHuman(result, path.dirname(result.launcher.path)));
      if (!result.doctor.ok) return yield* new ExitWith({ code: ExitCode.NotReady });
    }),
  );

const keepLinksFlag = Flag.Boolean('keep-links').pipe(
  Flag.withDescription(
    'Keep report links open with a background service of your user (systemd or launchd); --no-keep-links removes it. Default: as before, else asked in a terminal',
  ),
  Flag.optional,
);
const noDownloadsFlag = Flag.Boolean('no-downloads').pipe(
  Flag.withDescription("Do not download Playwright's ffmpeg or Chromium when missing"),
  Flag.withDefault(false),
);

const install = Command.make(
  'install',
  { json, keepLinks: keepLinksFlag, noDownloads: noDownloadsFlag },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const user = yield* UserInstall;
        let links = Option.getOrUndefined(flags.keepLinks);
        // Asked once, by the person at the terminal; an agent is told to ask them.
        if (
          links === undefined &&
          !flags.json &&
          !(yield* isNonInteractive) &&
          (yield* user.undecided)
        ) {
          yield* Console.log(
            'screw-bugs can keep the links to your test reports open with a small background ' +
              `service, so they work after your agent or computer restarts.\n${KEEP_LINKS_MEANS}\n`,
          );
          links = yield* Prompt.run(
            Prompt.Confirm({ message: 'Keep report links open?', initial: true }),
          ).pipe(Effect.catch(() => new ExitWith({ code: ExitCode.Interrupted })));
        }
        const done = yield* user.install({
          ...(links === undefined ? {} : { links }),
          downloads: !flags.noDownloads,
          json: flags.json,
        });
        if ('code' in done && done.code !== ExitCode.Ok)
          return yield* new ExitWith({ code: done.code });
      }),
    ),
).pipe(
  Command.withDescription(
    'Install screw-bugs for your user (macOS, Linux): the `screw-bugs` command, what recording needs, and, if you want, a background service that keeps report links open',
  ),
);

const update = Command.make('update', { json, noDownloads: noDownloadsFlag }, (flags) =>
  handle(flags.json)(
    Effect.gen(function* () {
      const done = yield* (yield* UserInstall).install({
        update: true,
        downloads: !flags.noDownloads,
        json: flags.json,
      });
      if ('upToDate' in done)
        return yield* flags.json
          ? printJson({ ok: true, version: done.upToDate, upToDate: true })
          : Console.log(`screw-bugs ${done.upToDate} is the newest version.`);
      if (done.code !== ExitCode.Ok) return yield* new ExitWith({ code: done.code });
    }),
  ),
).pipe(
  Command.withDescription(
    'Update what `screw-bugs install` installed to the newest version; when that fails, the old one stays',
  ),
);

const uninstall = Command.make('uninstall', { json }, (flags) =>
  handle(flags.json)(
    Effect.gen(function* () {
      const result = yield* (yield* UserInstall).uninstall;
      if (flags.json) return yield* printJson({ ok: true, ...result });
      if (!result.installed)
        return yield* Console.log('`screw-bugs install` installed nothing here to remove.');
      yield* Console.log(
        [
          `Removed screw-bugs${result.version ? ` ${result.version}` : ''}:`,
          ...result.removed.map((file) => `  ${file}`),
          'Your runs, test accounts and project configs were kept, in each project.',
          ...(result.projects.length > 0
            ? [
                'Links to the runs of these projects no longer open; the reports are still in ' +
                  'their .screw-bugs/runs:',
                ...result.projects.map((project) => `  ${project}`),
              ]
            : []),
        ].join('\n'),
      );
    }),
  ),
).pipe(
  Command.withDescription(
    'Remove what `screw-bugs install` installed; runs, test accounts and project configs stay',
  ),
);

const runs = Command.make(
  'runs',
  {
    json,
    limit: Flag.Int('limit').pipe(
      Flag.withDescription('How many runs to show'),
      Flag.withDefault(10),
    ),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const list = yield* (yield* Operations).listRuns(flags.limit);
        if (flags.json) {
          return yield* printJson({
            ok: true,
            runs: list.map(({ job, judged }) => ({
              jobId: job.jobId,
              url: job.spec.url,
              createdAt: job.createdAt,
              state: judged?.state,
              cases: judged && caseResults(judged),
            })),
          });
        }
        if (list.length === 0) return yield* Console.log('No runs yet in this project.');
        yield* Console.log(
          list
            .map(({ job, judged }) => {
              const passed = judged?.cases.filter((c) => c.status === 'passed').length ?? 0;
              const total = judged?.cases.length ?? 0;
              const state = (judged?.state ?? 'unknown').replaceAll('_', ' ');
              return `${job.jobId}  ${state.padEnd(10)} ${passed}/${total} passed  ${job.spec.url}`;
            })
            .join('\n'),
        );
      }),
    ),
).pipe(Command.withDescription('List recent runs in this project'));

const answer = Command.make(
  'answer',
  {
    json,
    jobId: Argument.String('job-id'),
    questionId: Argument.String('question-id'),
    text: Argument.String('answer'),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        yield* (yield* Operations).answer(flags);
        yield* flags.json ? printJson({ ok: true }) : Console.log('Answer sent.');
      }),
    ),
).pipe(Command.withDescription('Answer a question a waiting run has asked'));

const accountsList = Command.make('accounts', { json }, (flags) =>
  handle(flags.json)(
    Effect.gen(function* () {
      const { file, accounts } = yield* (yield* Operations).accounts;
      if (flags.json) return yield* printJson({ ok: true, file, accounts });
      if (accounts.length === 0)
        return yield* Console.log(
          'No test accounts yet. Sign in to one with `npx screw-bugs accounts sign-in <label> --url <url> --about "<what kind of user>"`.',
        );
      const width = Math.max(...accounts.map((a) => a.label.length));
      yield* Console.log(
        [
          ...accounts.map(
            (a) =>
              `${a.label.padEnd(width)}  ${a.origin}  saved ${a.savedAt.slice(0, 16).replace('T', ' ')} UTC` +
              (a.about !== undefined ? `  ${a.about}` : ''),
          ),
          file,
        ].join('\n'),
      );
    }),
  ),
);

const accountSignIn = Command.make(
  'sign-in',
  {
    json,
    label: Argument.String('label'),
    url: Flag.String('url').pipe(
      Flag.withDescription('URL of the app to sign in on; the account is saved for its origin'),
    ),
    about: Flag.String('about').pipe(
      Flag.withDescription(
        'What kind of user this is, such as "On a 14-day trial", for agents picking an account',
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        if (yield* isCi)
          return yield* new Failure({
            code: ExitCode.Usage,
            reason: 'sign_in_in_ci',
            message: 'Signing in to a test account needs a person, so it never runs in CI.',
          });
        const { link, done } = yield* (yield* Operations).signIn({
          label: flags.label,
          url: flags.url,
          about: Option.getOrUndefined(flags.about),
        });
        // The link goes out before the wait, also with --json (to stderr, so stdout stays JSON).
        const lines = [
          `Open this link, sign in as ${flags.label} and press Save sign-in. It closes after ` +
            `${Duration.toMinutes(SIGN_IN_IDLE)} minutes without use, or with Ctrl+C.`,
          link,
        ].join('\n');
        yield* flags.json ? Console.error(lines) : Console.log(lines);
        const outcome = yield* done;
        if (outcome !== 'saved')
          return yield* new Failure({
            code: ExitCode.SignInNeeded,
            reason: 'sign_in_not_saved',
            message:
              outcome === 'idle'
                ? `Nothing was saved: the sign-in page was not used for ${Duration.toMinutes(SIGN_IN_IDLE)} minutes.`
                : 'Nothing was saved: the sign-in was cancelled.',
          });
        const { file } = yield* (yield* Operations).accounts;
        yield* flags.json
          ? printJson({ ok: true, label: flags.label, file })
          : Console.log(`Saved test account ${flags.label}.\n${file}`);
      }),
    ),
).pipe(
  Command.withDescription(
    'Sign in to a test account in a live view of a browser (any browser that reaches this machine), and save its session',
  ),
);

const accountRemove = Command.make('remove', { json, label: Argument.String('label') }, (flags) =>
  handle(flags.json)(
    Effect.gen(function* () {
      const removed = yield* (yield* Operations).removeAccount(flags.label);
      if (!removed)
        return yield* new Failure({
          code: ExitCode.Usage,
          reason: 'account_not_found',
          message: `There is no test account ${flags.label}.`,
        });
      yield* flags.json
        ? printJson({ ok: true, label: flags.label })
        : Console.log(`Removed test account ${flags.label} and its session.`);
    }),
  ),
).pipe(Command.withDescription('Remove a test account and its saved session'));

const accounts = accountsList.pipe(
  Command.withDescription(
    'List the test accounts runs can start signed in as; sign in to one, or remove one',
  ),
  Command.withSubcommands([accountSignIn, accountRemove]),
);

/**
 * A `--spec` file as `run` reads it: `run` fills in `version` itself, the URL may come from
 * `--url` or `baseUrl` in screw-bugs.json instead and the trigger from `--trigger` and `--prompt`,
 * so none of them is required here.
 */
const SpecFile = Schema.Struct({
  ...JobSpec.fields,
  version: Schema.optionalKey(JobSpec.fields.version),
  url: Schema.optionalKey(
    JobSpec.fields.url.annotate({
      description:
        'http or https URL of the app to test. Optional here when run gets --url, or screw-bugs.json has baseUrl.',
    }),
  ),
  trigger: Schema.optionalKey(
    JobTrigger.annotate({
      description:
        'What started this run: where the request came from ("github", "slack" or ' +
        '"local-agent") and the request itself, verbatim. Every job needs one: here, or from ' +
        "run's --trigger and --prompt (which replace its parts).",
    }),
  ),
});

/** The JSON files a caller writes for the CLI, by the name `schema` takes. */
const FILE_SCHEMAS = {
  job: SpecFile.annotate({
    description:
      'A job for `screw-bugs run --spec`. Checked when it runs, beyond this schema: case IDs are ' +
      'unique, also ignoring case; url is http or https; upload paths stay inside the project; ' +
      'lengths count UTF-16 code units, as JavaScript does, so an emoji can count as 2. An error ' +
      'names the field to fix.',
  }),
  findings: Findings.annotate({
    description:
      'A write-up for `screw-bugs findings`. Checked against the run when it is submitted, beyond ' +
      'this schema: case IDs, screenshot IDs and timecodes must be ones run_status gave; every ' +
      'fix must say what shows it, by evidence, video or notShown; ' +
      'lengths count UTF-16 code units, as JavaScript does, so an emoji can count as 2. An error ' +
      'lists what to fix.',
  }),
} as const;

const schema = Command.make(
  'schema',
  {
    json,
    file: Argument.Literals('job|findings', ['job', 'findings'] as const),
  },
  // Always JSON, on one line (it is long, and read mostly by agents): --json is accepted like
  // every command's, and changes nothing.
  (flags) =>
    Console.log(
      JSON.stringify(
        Schema.toStandardJSONSchemaV1(FILE_SCHEMAS[flags.file])['~standard'].jsonSchema.input({
          target: 'draft-2020-12',
        }),
      ),
    ),
).pipe(
  Command.withDescription(
    'Print the JSON Schema of a file you write: job (for run --spec) or findings (for findings)',
  ),
);

const share = Command.make(
  'share',
  {
    json,
    run: Argument.String('run').pipe(
      Argument.withDescription(
        "The run folder (<project>/.screw-bugs/runs/<job-id>), or a job ID of this project's runs",
      ),
    ),
    ticket: Flag.String('ticket').pipe(
      Flag.withDescription(
        "The upload ticket Screw Bugs Cloud's MCP tool create_upload_ticket gave (43 characters, for one share within 30 minutes). Without it, the command prints a pairing code and a link to confirm the share on Screw Bugs Cloud, and waits for that",
      ),
      Flag.optional,
    ),
    api: Flag.String('api').pipe(
      Flag.withDescription(
        "The Screw Bugs Cloud to share on: the ticket's api (default: SCREW_BUGS_CLOUD_URL, else https://screwbugs.dev)",
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    handle(flags.json)(
      Effect.gen(function* () {
        const ticket = Option.map(flags.ticket, (given) =>
          Schema.decodeUnknownOption(ShareTicket)(given.trim()),
        );
        if (Option.isSome(ticket) && Option.isNone(ticket.value))
          return yield* usage(
            "--ticket must be the 43-character ticket Screw Bugs Cloud's create_upload_ticket gave.",
          );
        const cloud = Option.isSome(flags.api)
          ? originOf(flags.api.value.trim())
          : yield* cloudOrigin.pipe(Effect.orElseSucceed(() => undefined));
        if (cloud === undefined)
          return yield* usage(
            Option.isSome(flags.api)
              ? `--api must be the origin of a Screw Bugs Cloud, such as https://screwbugs.dev (http: only on this machine), not ${flags.api.value}.`
              : 'SCREW_BUGS_CLOUD_URL must be the origin of a Screw Bugs Cloud, such as https://screwbugs.dev (http: only on this machine).',
          );
        const location = yield* locateRun(flags.run, (yield* ProjectShares).projectRoot);
        const given = Option.flatten(ticket);
        if (Option.isNone(given) && (yield* isCi))
          return yield* new Failure({
            code: ExitCode.Usage,
            reason: 'share_in_ci',
            message:
              "Sharing without --ticket needs a person to confirm it on Screw Bugs Cloud, so it never runs in CI; give a ticket from Screw Bugs Cloud's create_upload_ticket.",
          });
        // What a person reads while it waits: on stdout, or on stderr with --json, so stdout stays
        // JSON. The link goes out before the wait.
        const say = (lines: ReadonlyArray<string>) =>
          flags.json ? Console.error(lines.join('\n')) : Console.log(lines.join('\n'));
        const completed = yield* (
          Option.isSome(given)
            ? shareWithTicket({ location, ticket: given.value, cloud })
            : shareByPairing({
                location,
                cloud,
                announce: (request) =>
                  say([
                    `To share run ${location.jobId} on Screw Bugs Cloud, open this link, check that it shows the code ${request.code} and confirm there. Waiting for that (Ctrl+C stops).`,
                    request.confirmUrl,
                  ]),
                approved: say(['Confirmed on Screw Bugs Cloud; uploading the run.']),
              })
        ).pipe(Effect.provide(NodeHttpClient.layerNodeHttp));
        yield* flags.json
          ? printJson({
              ok: true,
              jobId: location.jobId,
              url: completed.url,
              resultUrl: completed.resultUrl,
              slug: completed.slug,
              expiresAt: completed.expiresAt,
              ...(completed.permanent === undefined ? {} : { permanent: completed.permanent }),
            })
          : Console.log([sharedSentence(location.jobId, completed), completed.url].join('\n'));
      }),
    ),
).pipe(
  Command.withDescription(
    "Share an ended run on Screw Bugs Cloud: scrubs it here as the report's Share button does, uploads it once you confirm on Cloud (or with a ticket from Cloud's MCP tool create_upload_ticket) and prints the report link",
  ),
);

const mcp = Command.make('mcp', {}, () => serveMcp).pipe(
  Command.withDescription('Serve the screw-bugs MCP server over stdio, for coding agents'),
);

export const root = Command.make('screw-bugs').pipe(
  Command.withDescription(
    'Local browser QA for coding agents, people and CI. screw-bugs is in beta.',
  ),
  Command.withSubcommands([
    doctor,
    run,
    status,
    answer,
    mcp,
    install,
    update,
    uninstall,
    setup,
    init,
    accounts,
    report,
    walkthrough,
    findings,
    schema,
    share,
    runs,
  ]),
);
