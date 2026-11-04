# Releasing

screw-bugs is published to npm as `screw-bugs`. Versions are bumped by hand and every release has
a section in `CHANGELOG.md`. Run each command from the repository root on an up-to-date `main`.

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
