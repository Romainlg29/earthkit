# Changesets

Every pull request that changes what a published package does adds a changeset: run `pnpm changeset`, pick the
packages, the bump (patch, minor, major) and write one line for the changelog. Docs-only or playground-only changes
need none.

Releasing (see `.github/workflows/release.yml`):

1. On every push to `master`, the Release workflow opens or updates a "Version packages" pull request that applies
   the pending changesets: new versions and changelogs.
2. Merge that pull request when you want to release.
3. Run the Release workflow by hand (Actions → Release → Run workflow) on `master`. With no changeset left pending, it
   builds and publishes every package whose version is not on npm yet, then tags it. It needs the `NPM_TOKEN`
   repository secret (an npm automation token with publish rights on the `@earthkit` scope).

The `@earthkit/*` packages are versioned in lockstep (`fixed` in `config.json`), so the same version of every package
works together. Plugins take `@earthkit/globe` as a peer dependency with a `>=0.1.0-alpha.0 <1.0.0` range (and `workspace:*` as a dev
dependency for the build); move that range to `^1.0.0` at 1.0. The range names a prerelease on purpose: a plain `0.x`
does not match `0.1.0-alpha.0` in semver, so changesets would treat the peer as out of range and bump every plugin to
a major (`1.0.0-alpha.0`). A prerelease only matches a range whose bound names the same version, so raise the
lower bound (for example to `>=0.2.0-alpha.0 <1.0.0`) in the same pull request that starts the next minor's alphas. A plugin package added later (for example
`@earthkit/terrain-style`) joins the group by its name alone.

## Prereleases (alpha)

The repository is in changesets' pre mode with the `alpha` tag (`.changeset/pre.json`). While it is, the "Version
packages" pull request produces `0.1.0-alpha.0`, then `-alpha.1` and so on, and publishing puts them on npm under the
`alpha` dist-tag (`npm i @earthkit/globe@alpha`). npm also points `latest` at a package's very first version, so
until a stable release, a plain `npm i @earthkit/globe` installs the first alpha too. Changesets stay in the folder until pre
mode ends; `pre.json` records which ones were already released. To leave it for a stable release, run
`pnpm changeset pre exit` in a pull request; the next "Version packages" pull request then produces `0.1.0`.
