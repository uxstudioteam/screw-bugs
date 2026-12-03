# Releasing

screw-bugs is published to npm as two packages, always at one version:

- `@screw-bugs/core` (`packages/core`): the platform-free part (`schema`, `core`, `report`), which
  depends only on `effect`. screw-bugs Cloud depends on it.
- `screw-bugs` (the repository root): the CLI and MCP server. It depends on `@screw-bugs/core` at
  exactly its own version (`workspace:*` in `package.json`, which `pnpm pack` turns into that
  version) and re-exports it as `screw-bugs/schema`, `screw-bugs/core` and `screw-bugs/report`.

So `@screw-bugs/core` is always published first, and both packages are packed with pnpm, never
with `npm pack` or `npm publish` from a folder (npm would leave `workspace:*` in the tarball).
Versions are bumped by hand and every release has a section in `CHANGELOG.md`. Run each command
from the repository root on an up-to-date `main`.

## Versions and the report bundle

Every bundle records the screw-bugs version that built it in `generator` (`ReportBundle` in
`packages/core/src/schema/ledger.ts`; the bundle schema and the renderer are in
`@screw-bugs/core`, so a local run and Cloud make the same bundle). Screw Bugs Cloud keeps a renderer for each release
from 0.1.10 on (the first with `@screw-bugs/core`) and, apart from them, runs its own jobs on one
release, the newest (step 6 of "Every later release" updates both). It shows a shared report in
two ways:

- `https://reports.screwbugs.dev/<slug>/report` (and `/latest/<slug>/report`): with the newest
  renderer of the report's line, so a 0.1.10 report shows with 0.1.11 once Cloud has 0.1.11.
- `https://reports.screwbugs.dev/v0-1-10/<slug>/report`: with the renderer of the release that
  built it, for good. A report of a release Cloud has no renderer for (0.1.9 and older) shows the
  not-found page there.

So a renderer must read every bundle of its line, including ones older releases built:

- A patch release (`0.1.x`) may change how the report looks, but never the bundle's data: fields
  may only be added, as optional ones, and `formatVersion` stays the same. The newest 0.1.x
  renders every 0.1.x bundle, and an older bundle simply lacks the newer fields.
- Any breaking change to `ReportBundle` (a field removed, renamed, made required or given another
  meaning) bumps the minor version (the major one from 1.0 on) and `formatVersion`. That starts a
  new line, which Cloud renders apart from the old one.

## First release (once, from your machine)

The first version is published by hand to claim the package name. Trusted publishing can only be
set up for a package that exists.

1. Log in to npm (opens the browser):

   ```sh
   npm login
   ```

2. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [0.1.0] - <today, YYYY-MM-DD>`, add a new
   empty `## [Unreleased]` above it, and update the links at the bottom. Commit it:

   ```sh
   git commit -am "Prepare 0.1.0"
   ```

3. Bump the version (commits and tags `v0.1.0`), check, and publish:

   ```sh
   npm version 0.1.0 -m "Release %s"
   pnpm check
   npm publish --access public
   ```

4. Push the commit and the tag, then create the GitHub Release from the changelog section:

   ```sh
   git push origin main v0.1.0
   gh release create v0.1.0 -R uxstudioteam/screw-bugs --title v0.1.0 --notes "$(awk '/^## /{if(f)exit;if(index($0,"## [0.1.0]")==1){f=1;next}}f' CHANGELOG.md)" --verify-tag
   ```

## Set up trusted publishing (once, right before the second release)

A new trusted publisher must publish successfully within 2 days, or it expires and can no longer
be used or edited. So set it up only when the next release is ready, then do the steps under
"Every later release" straight away.

1. On npmjs.com, open the package's **Settings → Trusted publishing**:
   https://www.npmjs.com/package/screw-bugs/access. Choose **GitHub Actions** and enter:
   - Organization or user: `uxstudioteam`
   - Repository: `screw-bugs`
   - Workflow filename: `release.yml`
   - Environment name: `npm`
   - **Allowed actions**: also allow direct publishing with `npm publish`. Only
     `npm stage publish` is allowed otherwise, and the workflow runs `npm publish`.
2. On the same page, set **Publishing access** to "Require two-factor authentication and disallow
   tokens", so only the workflow (and you, with 2FA) can publish.
3. Optional: require an approval before each publish. In GitHub, open **Settings → Environments →
   npm** (https://github.com/uxstudioteam/screw-bugs/settings/environments; the environment
   appears after the workflow first runs, or create it there) and add yourself under **Required
   reviewers**.

If the configuration expired before its first publish, delete it on the same page, create it again
with the values above, and release within 2 days.

## First release of `@screw-bugs/core` (once, from your machine)

`@screw-bugs/core` is new in the release after 0.1.9. Like `screw-bugs` once, its first version is
published by hand, to claim the name, and only then can trusted publishing be set up for it. Do
this for the first release that has `packages/core`, between steps 3 and 4 of "Every later
release" below (once the tag is pushed); the release workflow then sees that version on npm and
publishes only `screw-bugs`.

1. The scope needs an npm organization named `screw-bugs`. If https://www.npmjs.com/org/screw-bugs
   does not exist, create it (https://www.npmjs.com/org/create; free for public packages).
2. Pack it from the release tag, and publish that tarball (`npm login` first if needed):

   ```sh
   git checkout v<x.y.z>
   pnpm install --frozen-lockfile
   pnpm --filter @screw-bugs/core pack --pack-destination /tmp/screw-bugs-core
   npm publish /tmp/screw-bugs-core/screw-bugs-core-<x.y.z>.tgz --access public
   git checkout main
   ```

3. Set up trusted publishing for it as for `screw-bugs` (the next two sections), on
   https://www.npmjs.com/package/@screw-bugs/core/access, with the same publishing access: the
   configuration for `release.yml` (environment `npm`) right before the next release, and the one
   for `next.yml` (environment `npm-next`) right before the next `next` build. Each must publish
   within 2 days of being made, or it expires. Until it exists, that workflow fails when it
   publishes `@screw-bugs/core`.

Until it is published, releases and `next` builds of a commit with `packages/core` fail: npm has
no `@screw-bugs/core` at their version.

## Every later release

1. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [<x.y.z>] - <YYYY-MM-DD>`, add a new empty
   `## [Unreleased]` above it, and update the links at the bottom. Set `@screw-bugs/core` to the
   same version, and commit both:

   ```sh
   (cd packages/core && npm pkg set version=<x.y.z>)
   git commit -am "Prepare <x.y.z>"
   ```

2. Bump screw-bugs' version; this commits and tags `v<x.y.z>`:

   ```sh
   npm version <x.y.z> -m "Release %s"
   ```

3. Push the commit and the tag:

   ```sh
   git push origin main v<x.y.z>
   ```

4. Start the release workflow on the tag. It runs `pnpm check` and `pnpm build`, checks that the
   tag matches `package.json` (and `packages/core/package.json`) and that `CHANGELOG.md` has the
   version's section, packs both packages with pnpm, publishes `@screw-bugs/core` (skipped when
   npm has that version already) and then `screw-bugs` (without provenance: npm adds it only for a
   public repository) and creates the GitHub Release:

   ```sh
   gh workflow run Release -R uxstudioteam/screw-bugs --ref v<x.y.z>
   ```

5. If the `npm` environment requires reviewers, approve the run (or in the run's page on GitHub):

   ```sh
   gh run list -R uxstudioteam/screw-bugs --workflow Release --limit 1
   gh run view <run-id> -R uxstudioteam/screw-bugs --web
   ```

6. Add the release to Screw Bugs Cloud (`uxstudioteam/screw-bugs-cloud`; its `docs/deploy.md`,
   "Adding a renderer", has the details) with one PR. Cloud uses `@screw-bugs/core` in two
   different ways, and the PR updates both:

   - **The renderer** (one per release): it adds the alias
     `"report-<x>-<y>-<z>": "npm:@screw-bugs/core@<x.y.z>"` to `apps/web/package.json` and the
     `'<x.y.z>'` entry to `apps/web/src/server/renderers.ts`. `@screw-bugs/core` has the same
     `./report` and `./schema` entries as `screw-bugs`, so the renderer imports
     (`report-<x>-<y>-<z>/report`) stay the same, and it brings no Playwright or Node code into
     Cloud. Always alias `@screw-bugs/core`, never `screw-bugs`: Cloud has no renderer for
     releases before it existed (0.1.9 and older), whose reports show with the line's newest
     renderer and whose `/v<x>-<y>-<z>/` links show the not-found page. Adding one leaves the older
     aliases as they are, so older reports keep their own renderer (Cloud drops a release's only
     once its shares have expired, as its `docs/deploy.md` says).
   - **The engine** (one, always the newest release): Cloud's planner, runner and reviewer import
     the plain `@screw-bugs/core` (`"@screw-bugs/core": "catalog:"` in `apps/web/package.json`),
     pinned in the `catalog` of Cloud's `pnpm-workspace.yaml`. The PR moves that entry to
     `<x.y.z>`, and fixes whatever the new version needs in Cloud's engine code (its planner,
     runner and reviewer, such as `apps/web/src/server/jobs/planner.ts`): the version's `Cloud:`
     notes in `CHANGELOG.md` say what. Adding a renderer never moves the engine: until this entry
     moves, Cloud keeps running jobs on an older release.
   - **`effect`**: Cloud keeps one `effect` for its whole workspace, the renderers included (the
     `effect` entry in its `catalog`, applied everywhere by its `overrides`), so their schemas are
     the same classes. When a release raises `@screw-bugs/core`'s `effect` dependency
     (`packages/core/package.json`), the PR moves Cloud's `effect` to a version it allows.

   A release under a day old (and a new `effect` under a day old) also goes in Cloud's
   `pnpm-workspace.yaml` under `minimumReleaseAgeExclude`, and the PR updates Cloud's lockfile.
   Until that PR is deployed, a release of a line Cloud already has still shares, but its reports
   show with the line's newest renderer Cloud has, and their `/v<x>-<y>-<z>/` links show the
   not-found page. The first release of a new line (0.2.0) cannot share at all until then: Cloud
   refuses it as an unsupported version. The PR's description lists every `Cloud:` note in the
   version's CHANGELOG section: changes Cloud should act on, such as a step field its planner
   should start using.

If the workflow fails before publishing, fix it on `main`, move the tag
(`git tag -f v<x.y.z> && git push -f origin v<x.y.z>`) and start it again. A version that reached
npm can never be published again; release the next patch version instead. If it published
`@screw-bugs/core` but failed on `screw-bugs`, start it again on the same tag: it skips core.

## Next builds (the `next` tag)

`.github/workflows/next.yml` publishes a prerelease of a commit on `main` to npm under the
dist-tag `next`, `@screw-bugs/core` first and then `screw-bugs`, at the same version. It runs when someone moves the git tag `next` to a commit (only repository admins
can), or by hand on `main`. It first checks that the commit is on `main` as `main` is on GitHub
then, and fails before installing anything when it is not. Then it runs `pnpm check`, sets the
version to the next patch with the run number and the commit (`0.1.0` → `0.1.1-next.57.gfa82ee8`;
nothing is committed, and no version tag is made) in both `package.json` files, packs each
package once with pnpm, installs the two tarballs in an empty folder and runs its `screw-bugs
--version` and `screw-bugs doctor --json` (the version and commit must show), then publishes them
with `npm publish <tarball> --tag next`, `@screw-bugs/core` first (skipped when a re-run of the
same run published it already). It never moves
`latest`, so `npx screw-bugs` and `npm i screw-bugs` still get the stable release. The repository
is private, so npm adds no provenance to `next` builds.

The git tag `next` marks the commit that the newest `screw-bugs@next` was built from (once its run
published), unless a later build was started by hand on `main`, which leaves the tag where it is.

### Publish a next build

Publish the head of `main`:

```sh
git fetch origin && git tag -f next origin/main && git push -f origin next
```

Or a specific commit on `main`:

```sh
git fetch origin && git tag -f next <commit> && git push -f origin next
```

A commit that is not on `main` fails the run and publishes nothing. Or start it by hand on `main`
(this builds the head of `main` and leaves the tag where it is):

```sh
gh workflow run Next -R uxstudioteam/screw-bugs --ref main
```

Moving the tag to the commit it already points to pushes nothing, so no run starts. Re-run the
last run instead, on its page under **Actions** or with:

```sh
gh run list -R uxstudioteam/screw-bugs --workflow Next --limit 1
gh run rerun <run-id> -R uxstudioteam/screw-bugs
```

A re-run keeps its run number, and so its version, so it only works when that run did not publish
already: a version that reached npm can never be published again. To publish the same commit
again, start the workflow by hand on `main` (when `main`'s head is that commit).

Screw Bugs Cloud has no renderers for `next` builds, so their shares have one link only,
`https://reports.screwbugs.dev/<slug>/report`: no `/latest/` and no `/v…/` one. When Cloud has a
renderer of their line, that link shows them with its newest one; otherwise Cloud refuses them as
an unsupported version.

`package.json`'s version must be a plain `x.y.z` (the last stable release); the workflow fails on
a prerelease version. After a stable release, `next` builds count from the new version.

### Set up publishing `next` (once)

A new trusted publisher must publish successfully within 2 days, or it expires. So merge
`next.yml` to `main`, do these steps, and then publish a next build right away.

1. On npmjs.com, open the package's **Settings → Trusted publishing**
   (https://www.npmjs.com/package/screw-bugs/access, and the same for
   https://www.npmjs.com/package/@screw-bugs/core/access) and add a **second** GitHub Actions
   configuration, next to the one for `release.yml`:
   - Organization or user: `uxstudioteam`
   - Repository: `screw-bugs`
   - Workflow filename: `next.yml`
   - Environment name: `npm-next`
   - **Allowed actions**: allow direct publishing with `npm publish`, not only staging. A staged
     package waits for someone to approve it by hand.

   Add it on the website, not with `npm trust`: its documentation still says a package has one
   configuration. npm checks only the workflow file name and the environment, so it works for
   runs started by the tag and by hand.

2. In GitHub, open **Settings → Environments**
   (https://github.com/uxstudioteam/screw-bugs/settings/environments) and create `npm-next`:
   - No required reviewers (moving the tag is the approval).
   - **Deployment branches and tags**: "Selected branches and tags", with the branch `main` and
     the tag `next` (add it as a tag rule, not a branch rule). No other branch or tag can publish.

3. In GitHub, open **Settings → Rules → Rulesets**
   (https://github.com/uxstudioteam/screw-bugs/settings/rules) and add a tag ruleset named
   "next tag":
   - Enforcement status: Active.
   - Target tags: include the pattern `next` (only `refs/tags/next`).
   - Rules: **Restrict creations**, **Restrict updates** and **Restrict deletions**.
   - Bypass list: **Repository admin** only.

   A tag push runs `next.yml` as it is in the tagged commit, not as it is on `main`. Without this
   rule anyone who can push could tag a commit of their own branch whose `next.yml` skips the
   on-main check, and the environment would let it publish.

If npm ever refuses a second configuration: give the package one configuration, for `release.yml`
without an environment, and move the `next` job into `release.yml` (keeping its tag trigger, its
`next`-tag-or-`main`-only guard and its on-main check) so both publish from that one workflow
file.

### Try a next build

```sh
npx -y screw-bugs@next mcp          # in the MCP config, e.g.:
claude mcp add screw-bugs -- npx -y screw-bugs@next mcp
npm i -g screw-bugs@next            # or install it globally
npx -y screw-bugs@next --version    # prints the version and its commit
```

See what is published under each tag, and every version:

```sh
npm view screw-bugs dist-tags
npm view screw-bugs versions --json
```
