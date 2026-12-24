# Contributing to earthkit

Thanks for helping. Contributions are welcome from people and from coding agents alike: bug reports, fixes, features,
docs, examples, skills. Whoever or whatever writes a pull request, it is reviewed by a maintainer before it is merged,
and held to the same bar.

earthkit is in **beta** (`0.1.0-beta.*`): public APIs can still change, so a pull request may rename or reshape
things when that makes the library clearer. Say so in its description.

## Before you start

- **Bugs**: open an [issue](https://github.com/Romainlg29/earthkit/issues/new/choose) with the steps to reproduce,
  the browser and GPU, WebGPU or WebGL2 (`prefersWebGLBackend()`), and `earth.inspect()` output when it helps. A
  playground URL (`?example=…`, `?fixtures`) or a small repository is the fastest way to a fix.
- **Features**: for anything larger than a small fix, open an issue first so we can agree on the shape of the API
  before you write it.
- **Read [AGENTS.md](AGENTS.md)**: the repository's layout, its rules (WebGPU first and TSL only, full names with SI
  units, `protected` over `#private`, a vanilla class for every React component, no network request of the library's
  own) and how the checks work. It is written for coding agents and applies to everyone.
- Big features ship as several small pull requests that each work on their own, not one large one.

## Set up

Node 22 or later and pnpm (the version is pinned in `package.json` under `packageManager`; `corepack enable` picks it up).

```sh
pnpm install
pnpm dev     # the playground on http://localhost:5173
```

The playground runs on the library's source. `?fixtures` serves synthetic tiles so it works offline, `?example=<name>`
opens a gallery example. Copy `apps/playground/.env.example` to `.env` to point it at your own terrain, imagery or map
style (`.env` is git-ignored).

## Run the checks

Run only what your change reaches. CI runs the full typecheck, unit tests, skill checks and build on every pull request,
so there is no need to run the whole suite locally again and again.

```sh
pnpm typecheck
pnpm test:changed                       # the unit tests your branch's changes reach (pnpm test runs them all, about 20 s)
pnpm validate:skills && pnpm check:examples   # when you touched a skill or a public name it mentions
pnpm build
```

### Browser checks (rendering changes)

The WebGPU browser checks are local only. Run them when you change anything that renders. They select themselves: a
check runs again only when a line it ran last time changed, so a fix round reruns the one check you are fixing.

```sh
npm i -g playwright@1.63.0 && npx playwright@1.63.0 install chromium   # once
pnpm dev &
NODE_PATH="$(npm root -g)" node apps/playground/tests/run.mjs --list    # what would run, and why
NODE_PATH="$(npm root -g)" xvfb-run -a node apps/playground/tests/run.mjs && node apps/playground/tests/assert-results.mjs
```

They need a headed Chromium (on Linux without a display, `xvfb-run`). `run.mjs labels` runs one area, `run.mjs
labels/top-down` one check. With a GPU, set `BROWSER_CHECKS_GPU=1` to run them about four times faster. Do not use
`--all` for a fix round; AGENTS.md explains when it is needed.

## Pull requests

- Branch from `master` and keep the pull request to one change.
- **Add a changeset** when the pull request changes what a published package does: run `pnpm changeset`, pick the
  packages and the bump, and write one line for the changelog. Docs-only, playground-only and test-only changes need
  none. See [.changeset/README.md](.changeset/README.md); only the maintainer releases.
- **Keep the skills current**: the agent skills in `packages/*/skills/` are part of the public API. When you change a
  public name, a default, a prop or a behaviour, update the skills that mention it.
- Public exports get doc comments: the docs site's reference pages are generated from them.
- Errors and warnings say how to fix the problem.
- Describe what changed and how you checked it (tests, browser checks, screenshots for visual changes).

### Coding agents

Agents are welcome to open pull requests. A few extra asks:

- Load [AGENTS.md](AGENTS.md) (it is also `CLAUDE.md`) before changing anything.
- Say in the pull request that an agent wrote it, and which checks you ran and which you did not.
- Do not invent APIs in docs or skills: `check:examples` typechecks every example against the source.
- Do not skip, disable or loosen a test to get CI green.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
