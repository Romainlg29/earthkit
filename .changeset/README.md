# Changesets

Every pull request that changes what a published package does adds a changeset: run `pnpm changeset`, pick the
packages, the bump (patch, minor, major) and write one line for the changelog. Docs-only or playground-only changes
need none. CI refuses a change under a package's `src` without one: when it changes nothing for users (a refactor), add
an empty one with `pnpm changeset --empty`.

## Changelogs

Each package has its own `CHANGELOG.md`, shipped in its npm package. `pnpm version-packages` (what the "Version packages"
pull request runs) writes it from the changesets, each with a link to its pull request (`scripts/changelog.mjs`), and says
so where a package only took the others' version. The GitHub release's notes come from the same files, package by package,
with what several packages share listed once: `node scripts/releaseNotes.mjs <version>` prints them.

## Releasing

Only the maintainer publishes. The Release workflow (`.github/workflows/release.yml`) opens the version pull request, and publishes when you run it:

1. On every push to `master`, it opens or updates a "Version packages" pull request that applies the pending
   changesets: new versions and changelogs.
2. Merge that pull request when you want to release.
3. Run the Release workflow by hand (Actions → Release → Run workflow) on `master`. With no changeset left pending, its
   `build` job runs the checks and builds every package. It can only read the repository.
4. Approve the `publish` job in the `npm` environment. The built code is on the run's page (the `built` artifact) to look
   at first: nothing checks it but you. `scripts/publish.mjs` takes only the `dist` folders from it, and each package's
   `package.json`, skills and README from the repository, then publishes every package whose version is not on npm yet
   through npm's trusted publishing (OIDC, with provenance): no npm token is stored anywhere. Once they are on npm, the
   last job tags the commit `vX.Y.Z` and creates the GitHub release with the changelogs' notes, marked as a prerelease for any prerelease version
   (`-alpha.N`, `-beta.N`).

Nothing is published before the `publish` job, so a failed run can be run again. `scripts/publish.mjs` skips versions
already on npm, so re-running a `publish` job that failed halfway finishes the rest (within 7 days, while the build is kept).

Keep the `publish` job free of installs and caches: whatever code runs in it can publish under our name. The 2026 TanStack
compromise went through a poisoned dependency cache restored by such a job.

### One-time setup

Already done once; kept for a rebuild.

- **npm org**: `earthkit` on npmjs.com, with your account as owner and two-factor authentication on.
- **First version, by hand**: npm sets a trusted publisher only on a package that exists, so the very first version goes
  up from your machine. On the merged "Version packages" commit of `master`:

  ```sh
  npm login
  pnpm install && pnpm build
  node scripts/publish.mjs --dry-run   # what would publish, and under which dist-tag
  node scripts/publish.mjs
  ```

- **Trusted publishers**: on npmjs.com, in each package's settings, add a trusted publisher: GitHub Actions,
  `Romainlg29/earthkit`, workflow `release.yml`, environment `npm`. Then set publishing access to **Require two-factor
  authentication and disallow tokens**: trusted publishing still works, and nothing else can publish.
- **The `npm` environment**: Settings → Environments → New environment `npm`, with **Required reviewers** set to
  yourself and **Deployment branches and tags** limited to `master`.
- **The GitHub release of the first version**: `gh release create v0.1.0-alpha.0 --target master --prerelease
  --generate-notes --title "earthkit 0.1.0-alpha.0"`.

## Versions and peer ranges

The `@earthkit/*` packages are versioned in lockstep (`fixed` in `config.json`), so the same version of every package
works together, and `scripts/publish.mjs` refuses packages at different versions. Plugins take `@earthkit/globe` as a
peer dependency with a `>=0.1.0-alpha.0 <1.0.0` range (and `workspace:*` as a dev dependency for the build); move that
range to `^1.0.0` at 1.0. The range names a prerelease on purpose: a plain `0.x` does not match `0.1.0-alpha.0` in
semver, so changesets would treat the peer as out of range and bump every plugin to a major (`1.0.0-alpha.0`). A
prerelease only matches a range whose bound names the same version, so raise the lower bound (for example to
`>=0.2.0-alpha.0 <1.0.0`) in the same pull request that starts the next minor's prereleases. A plugin package added later
joins the group by its name alone, and needs its own trusted publisher once its first version is out.

## Adding a package

A new package joins the lockstep group by its name alone (`@earthkit/*`), with a changeset for it like any change. Before
the release that first publishes it, the package has to exist on npm, because npm sets a trusted publisher only on an
existing package. Publish a placeholder from an empty folder (a `package.json` with the package's name, version
`0.0.0`, license and repository), then set the trusted publisher and two-factor authentication, here for
`@earthkit/<name>`:

```sh
npm login
npm publish --access public --tag stage
npx -y npm@12.2.3 trust github "@earthkit/<name>" --file release.yml --repo Romainlg29/earthkit --env npm --allow-publish -y
npm access set mfa=publish "@earthkit/<name>"
npx -y npm@12.2.3 trust list "@earthkit/<name>"   # check
```

Then the Release workflow publishes the real version with provenance, like the other packages. Do not run
`scripts/publish.mjs` by hand for this: it would publish every package that is not on npm yet, without provenance.

## Prereleases (beta)

The repository is in changesets' pre mode with the `beta` tag (`.changeset/pre.json`). While it is, the "Version
packages" pull request produces `0.1.0-beta.0`, then `-beta.1` and so on, and publishing puts them on npm under the
`beta` dist-tag (`npm i @earthkit/globe@beta`). npm's `latest` still points at an early version (`0.0.0` or `0.1.0-alpha.0`), so
until a stable release, a plain `npm i @earthkit/globe` installs that: name the `beta` tag. Changesets stay
in the folder until pre mode ends; `pre.json` records which ones were already released (the alphas' included).

To switch to another prerelease tag, run `pnpm changeset pre exit` then `pnpm changeset pre enter <tag>`: that keeps
`pre.json`'s list of released changesets, so none is applied twice. Changesets counts on from the current version's
number whatever the tag (`0.1.0-alpha.7` would become `0.1.0-beta.8`), so the same pull request sets every
`@earthkit/*` version to `0.1.0-<tag>` with no number, which the next "Version packages" pull request turns into
`0.1.0-<tag>.0`. That version is never published, since the Release workflow refuses while changesets are pending.
To leave pre mode for a stable release, run `pnpm changeset pre exit` in a pull request; the next "Version packages"
pull request then produces `0.1.0`.
