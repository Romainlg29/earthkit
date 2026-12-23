import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { getReleaseLine } from './changelog.mjs'
import { writeReleaseNotes } from './releaseNotes.mjs'

const changelog = (name, body) => ({ name, text: `# ${name}\n\n## 1.1.0\n\n${body}\n\n## 1.0.0\n\n### Patch Changes\n\n- Old\n` })

void test('lists each package, and once what several packages share', () => {
  const notes = writeReleaseNotes(
    [
      changelog('@earthkit/globe', '### Minor Changes\n\n- Shared\n\n  Second paragraph\n- Globe only\n\n### Patch Changes\n\n- Fix'),
      changelog('@earthkit/water', '### Minor Changes\n\n- Shared\n\n  Second paragraph'),
      changelog('@earthkit/boats', 'No changes: released with the other `@earthkit` packages.'),
    ],
    '1.1.0',
  )

  assert.equal(
    notes,
    '## Several packages\n\n### Minor Changes\n\n- **globe, water**: Shared\n\n  Second paragraph\n\n' +
      '## @earthkit/globe\n\n### Minor Changes\n\n- Globe only\n\n### Patch Changes\n\n- Fix',
  )
})

void test('is empty for a version no changelog has', () => {
  assert.equal(writeReleaseNotes([changelog('@earthkit/globe', '- Fix')], '2.0.0'), '')
})

void test('stays under the size GitHub accepts, cut between two entries', () => {
  const entries = Array.from({ length: 200 }, (_value, index) => `- ${index} ${'x'.repeat(1000)}`).join('\n')
  const notes = writeReleaseNotes([changelog('@earthkit/globe', `### Patch Changes\n\n${entries}`)], '1.1.0')

  assert.ok(notes.length < 125_000)
  assert.match(notes, /x\n\nThe rest is in each package's `CHANGELOG\.md`\.$/)
})

void test('indents a changeset under its bullet', () => {
  assert.equal(getReleaseLine({ summary: 'One\nline\n\n- item\n' }), '- One\n  line\n\n  - item')
})

void test('lists a shared entry under its biggest bump', () => {
  const notes = writeReleaseNotes(
    [changelog('@earthkit/globe', '### Patch Changes\n\n- Shared'), changelog('@earthkit/water', '### Minor Changes\n\n- Shared')],
    '1.1.0',
  )

  assert.equal(notes, '## Several packages\n\n### Minor Changes\n\n- **All packages**: Shared')
})

void test('leaves out patch changes first when the notes are too long', () => {
  const body = `### Minor Changes\n\n- Feature\n\n### Patch Changes\n\n- ${'x'.repeat(125_000)}`

  assert.equal(
    writeReleaseNotes([changelog('@earthkit/globe', body)], '1.1.0'),
    "## @earthkit/globe\n\n### Minor Changes\n\n- Feature\n\nThe rest is in each package's `CHANGELOG.md`.",
  )
})

void test('links on the first paragraph, never on a code fence or a list', () => {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const link = String.raw` \(\[.+\]\(https://.+\)\)`

  assert.match(
    getReleaseLine({ summary: 'One\ntwo:\n```ts\ncode\n\nmore\n```\n\nEnd', commit }),
    new RegExp(`^- One\\n  two:${link}\\n  \`\`\`ts\\n  code\\n\\n  more\\n  \`\`\`\\n\\n  End$`),
  )
  assert.match(getReleaseLine({ summary: 'One\n**two**', commit }), new RegExp(`^- One\\n  \\*\\*two\\*\\*${link}$`))
  assert.match(getReleaseLine({ summary: 'One\ntwo:\n- item', commit }), new RegExp(`^- One\\n  two:${link}\\n  - item$`))
})
