# Releasing

screw-bugs is published to npm as `screw-bugs`. Versions are bumped by hand and every release has
a section in `CHANGELOG.md`. Run each command from the repository root on an up-to-date `main`.

## Versions and the report bundle

screw-bugs Cloud renders shared reports with the renderer of the version line that built them, so
the version number tells it whether it can read a bundle (`ReportBundle` in
`src/schema/ledger.ts`; every bundle records the version that built it in `generator`):

- A patch release (`0.1.x`) may change how the report looks, but never the bundle's data: fields
  may only be added, as optional ones, and `formatVersion` stays the same.
- Any breaking change to `ReportBundle` (a field removed, renamed, made required or given another
  meaning) bumps the minor version (the major one from 1.0 on) and `formatVersion`.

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

## Every later release

1. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [<x.y.z>] - <YYYY-MM-DD>`, add a new empty
   `## [Unreleased]` above it, and update the links at the bottom. Commit it:

   ```sh
   git commit -am "Prepare <x.y.z>"
   ```

2. Bump the version; this commits and tags `v<x.y.z>`:

   ```sh
   npm version <x.y.z> -m "Release %s"
   ```

3. Push the commit and the tag:

   ```sh
   git push origin main v<x.y.z>
   ```

4. Start the release workflow on the tag. It runs `pnpm check` and `pnpm build`, checks that the
   tag matches `package.json` and that `CHANGELOG.md` has the version's section, publishes with
   provenance and creates the GitHub Release:

   ```sh
   gh workflow run Release -R uxstudioteam/screw-bugs --ref v<x.y.z>
   ```

5. If the `npm` environment requires reviewers, approve the run (or in the run's page on GitHub):

   ```sh
   gh run list -R uxstudioteam/screw-bugs --workflow Release --limit 1
   gh run view <run-id> -R uxstudioteam/screw-bugs --web
   ```

If the workflow fails before publishing, fix it on `main`, move the tag
(`git tag -f v<x.y.z> && git push -f origin v<x.y.z>`) and start it again. A version that reached
npm can never be published again; release the next patch version instead.

## Next builds (every merge to main)

Every push to `main` runs `.github/workflows/next.yml`, the one workflow that runs automatically.
It runs `pnpm check`, sets the version to the next patch with the run number and the commit
(`0.1.0` → `0.1.1-next.57.gfa82ee8`; nothing is committed or tagged), packs the tarball once,
installs that tarball in an empty folder and runs its `screw-bugs --version` and
`screw-bugs doctor --json` (the version and commit must show), then publishes it with
`npm publish <tarball> --tag next`. It never moves `latest`, so `npx screw-bugs` and
`npm i screw-bugs` still get the stable release. It can also be started by hand on `main`:

```sh
gh workflow run Next -R uxstudioteam/screw-bugs --ref main
```

`package.json`'s version must be a plain `x.y.z` (the last stable release); the workflow fails on
a prerelease version. After a stable release, `next` builds count from the new version. A re-run
of the same workflow run has the same run number, so it cannot publish again once that run's
version reached npm; push again (or start it by hand) for a new one.

### Set up publishing `next` (once)

A new trusted publisher must publish successfully within 2 days, or it expires. So merge
`next.yml` to `main`, do these steps, and then let a push (or a manual start) publish right away.

1. On npmjs.com, open the package's **Settings → Trusted publishing**
   (https://www.npmjs.com/package/screw-bugs/access) and add a **second** GitHub Actions
   configuration, next to the one for `release.yml`:
   - Organization or user: `uxstudioteam`
   - Repository: `screw-bugs`
   - Workflow filename: `next.yml`
   - Environment name: `npm-next`
   - **Allowed actions**: allow direct publishing with `npm publish`, not only staging. A staged
     package waits for someone to approve it by hand.

   Add it on the website, not with `npm trust`: its documentation still says a package has one
   configuration.

2. In GitHub, open **Settings → Environments**
   (https://github.com/uxstudioteam/screw-bugs/settings/environments) and create `npm-next`:
   - No required reviewers (every merge publishes on its own).
   - **Deployment branches and tags**: "Selected branches and tags", with only `main`. Then no
     other branch can publish, even if someone edits the workflow there.

If npm ever refuses a second configuration: give the package one configuration, for `release.yml`
without an environment, and move the `next` job into `release.yml` (keeping its push trigger and
its `main`-only guard) so both publish from that one workflow file.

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
