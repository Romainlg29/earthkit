// Says so in the changelog of each package that only took the others' version: they are released together, and changesets
// leaves an empty heading. Runs after `changeset version` (`pnpm version-packages`).
import { readFileSync, writeFileSync } from 'node:fs'

import { findVersion, readChangelogs } from './changelogSections.mjs'

const { version } = JSON.parse(readFileSync(new URL('../packages/react-three-earth/package.json', import.meta.url), 'utf8'))

for (const { path, text } of readChangelogs()) {
  if (findVersion(text, version) !== '') continue

  writeFileSync(path, text.replace(`## ${version}\n`, `## ${version}\n\nNo changes: released with the other \`@earthkit\` packages.\n`))
}
