// Reads the packages' CHANGELOG.md files, as changesets writes them.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packagesDirectory = fileURLToPath(new URL('../packages', import.meta.url))

/** Every public package that has a changelog, `@earthkit/globe` first, then by name. */
export const readChangelogs = () =>
  readdirSync(packagesDirectory)
    .map(folder => join(packagesDirectory, folder))
    .filter(directory => existsSync(join(directory, 'CHANGELOG.md')))
    .map(directory => ({
      name: JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).name,
      path: join(directory, 'CHANGELOG.md'),
      text: readFileSync(join(directory, 'CHANGELOG.md'), 'utf8'),
    }))
    .sort((first, second) => Number(second.name === '@earthkit/globe') - Number(first.name === '@earthkit/globe') || first.name.localeCompare(second.name))

/** What a changelog says under `## <version>`, without the heading; null when it has no such version. */
export const findVersion = (text, version) => {
  const lines = text.split(/\r?\n/)
  const start = lines.indexOf(`## ${version}`)

  if (start === -1) return null

  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '))

  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim()
}

/** The entries of a version, each with its `### ` heading (`Minor Changes`). */
export const readEntries = section => {
  const entries = []
  let heading = ''

  for (const line of section.split('\n')) {
    if (line.startsWith('### ')) heading = line.slice(4)
    else if (line.startsWith('- ')) entries.push({ heading, text: line })
    else if (entries.length > 0) entries.at(-1).text += `\n${line}`
  }

  return entries.map(({ heading: kind, text }) => ({ heading: kind, text: text.trimEnd() }))
}
