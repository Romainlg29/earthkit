// Prints a GitHub release's notes from the packages' changelogs: what changed in several packages, once for all, then in
// each. `node scripts/releaseNotes.mjs 0.1.0-beta.1`
import { findVersion, readChangelogs, readEntries } from './changelogSections.mjs'

// GitHub refuses a release body over 125,000 characters
const MAXIMUM_CHARACTERS = 120_000
const HEADINGS = ['Major Changes', 'Minor Changes', 'Patch Changes']

const writeSection = (title, entries, headings) =>
  [
    `## ${title}`,
    ...headings.flatMap(heading => {
      const lines = entries.filter(entry => entry.heading === heading).map(({ text }) => text)

      return lines.length > 0 ? [`### ${heading}`, lines.join('\n')] : []
    }),
  ].join('\n\n')

/** The notes of `version`, from `[{ name, text }]`: each package's name and CHANGELOG.md. */
export const writeReleaseNotes = (changelogs, version) => {
  const packagesByEntry = new Map()

  for (const { name, text } of changelogs) {
    for (const entry of readEntries(findVersion(text, version) ?? '')) {
      const known = packagesByEntry.get(entry.text)

      if (known) {
        known.names.push(name)
        // The biggest of the packages' bumps
        if (HEADINGS.indexOf(entry.heading) < HEADINGS.indexOf(known.heading)) known.heading = entry.heading
      } else packagesByEntry.set(entry.text, { ...entry, names: [name] })
    }
  }

  const entries = [...packagesByEntry.values()]
  const shared = entries
    .filter(({ names }) => names.length > 1)
    .map(entry => ({
      ...entry,
      text: entry.text.replace(
        '- ',
        `- **${entry.names.length === changelogs.length ? 'All packages' : entry.names.map(name => name.replace('@earthkit/', '')).join(', ')}**: `,
      ),
    }))
  const sections = [
    { title: 'Several packages', entries: shared },
    ...changelogs.map(({ name }) => ({ title: name, entries: entries.filter(({ names }) => names.length === 1 && names[0] === name) })),
  ]
  const write = headings =>
    sections
      .map(section => ({ ...section, entries: section.entries.filter(({ heading }) => headings.includes(heading)) }))
      .filter(section => section.entries.length > 0)
      .map(section => writeSection(section.title, section.entries, headings))
      .join('\n\n')
  const notes = write(HEADINGS)

  if (notes.length <= MAXIMUM_CHARACTERS) return notes

  // The patch changes are the ones to leave out when not all fits
  const changes = write(HEADINGS.slice(0, 2)) || notes
  const end = changes.length <= MAXIMUM_CHARACTERS ? changes.length : changes.lastIndexOf('\n- ', MAXIMUM_CHARACTERS)

  return `${changes.slice(0, end)}\n\nThe rest is in each package's \`CHANGELOG.md\`.`
}

if (process.argv[1] === import.meta.filename) {
  const version = process.argv[2]
  const notes = writeReleaseNotes(readChangelogs(), version)

  if (notes === '') throw new Error(`No CHANGELOG.md has changes under "## ${version}": run \`pnpm version-packages\` first.`)

  console.log(notes)
}
