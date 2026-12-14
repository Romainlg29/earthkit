# oxlint-earthkit

The earthkit rules no published oxlint plugin has, loaded from `.oxlintrc.json` through `jsPlugins` (alpha in oxlint). The rule list
and the review checklist for comments are in the root `AGENTS.md`, under Lint.

- `rules/`: one file per rule, each built with `defineRule`, which gives the rule the file's path from the root.
- `test/`: fixtures, and `rules.test.mjs` with the lines each must report (`pnpm test:lint-plugin`).

The rules read syntax only (no types), so `no-object-dictionaries` follows an object's declaration in the same file: a `Record<string, …>`,
an index signature, `{}` or `Object.create(null)`.
