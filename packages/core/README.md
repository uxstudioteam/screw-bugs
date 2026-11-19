# @screw-bugs/core

The platform-free part of [screw-bugs](https://github.com/uxstudioteam/screw-bugs): the job and
report bundle schemas, the run engine with its service interfaces, and the report renderer. Its
only dependency is [`effect`](https://effect.website), and it runs anywhere modern JavaScript does,
Cloudflare Workers included: no Node built-ins or globals, no Playwright.

`screw-bugs` (the CLI and MCP server) depends on it and re-exports it; screw-bugs Cloud uses it to
render shared reports and run jobs with its own browser and storage. Both make the same report
bundle (`ReportBundle`), so a report looks the same wherever it was made.

```sh
npm i @screw-bugs/core
```

| Import                    | What it has                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `@screw-bugs/core/schema` | Schemas of every file a run reads or writes: `JobSpec`, `CaseLedger`, `ReportBundle`, `Findings`, ...               |
| `@screw-bugs/core/core`   | The engine (`runJob`, `runCase`) and the services it runs on (`Browser`, `Storage`, `ReportRenderer`, `Clock`, ...) |
| `@screw-bugs/core/report` | The renderers: `renderHtmlReport`, `renderWalkthrough`, `renderPrSummary`, `renderLivePage`, ...                    |
| `@screw-bugs/core`        | The same as `@screw-bugs/core/core`                                                                                 |

A host whose pages are already on screw-bugs Cloud renders them with `{ share: false }`
(`renderHtmlReport(bundle, { assetBaseUrl, share: false })`, and the same for
`renderWalkthrough`; for the engine, the layer `reportRendererHtml({ assetBaseUrl, share: false })`
in place of `ReportRendererHtml`), which leaves out the Share button: it puts a run on Cloud
through the local report server, so it has no use there.

Its version is always the screw-bugs version it was released with. A renderer reads every bundle of
its minor line (see `RELEASING.md` in the repository).

`pnpm --filter @screw-bugs/core check:workers` (part of the repository's `pnpm check`) bundles every
entry for a Workers target, failing on any Node built-in or other package, then renders a report in
a JavaScript context that has only the globals Workers have.
