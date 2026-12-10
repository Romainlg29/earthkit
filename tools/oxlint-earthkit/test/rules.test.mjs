import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../..', import.meta.url))

// Each fixture lists the [line, rule] pairs it must report, and nothing else
const expected = {
  'jsx.tsx': [
    [1, 'no-glsl'],
    [1, 'no-glsl'],
  ],
  'more.ts': [
    [6, 'no-allocation-in-hot-code'],
    [10, 'no-new-in-render'],
    [13, 'no-dotted-compound-parts'],
    [16, 'no-object-dictionaries'],
    [19, 'comment-length'],
  ],
  'private.ts': [
    [2, 'no-private-fields'],
    [4, 'no-private-fields'],
  ],
  'glsl.ts': [
    [1, 'no-glsl'],
    [2, 'no-glsl'],
  ],
  'render.tsx': [
    [4, 'no-new-in-render'],
    [5, 'no-new-in-render'],
  ],
  'names.ts': [
    [2, 'no-abbreviations'],
    [3, 'no-abbreviations'],
    [3, 'no-abbreviations'],
    [4, 'no-abbreviations'],
    [4, 'no-abbreviations'],
    [6, 'no-abbreviations'],
    [7, 'no-abbreviations'],
    [12, 'no-abbreviations'],
    [15, 'no-abbreviations'],
    [15, 'no-abbreviations'],
  ],
  'packages/demo/src/urls.ts': [
    [1, 'no-hardcoded-urls'],
    [3, 'no-hardcoded-urls'],
  ],
  'compound.tsx': [[3, 'no-dotted-compound-parts']],
  'dictionaries.ts': [
    [7, 'no-object-dictionaries'],
    [8, 'no-object-dictionaries'],
    [9, 'no-object-dictionaries'],
    [11, 'no-object-dictionaries'],
  ],
  'comments.ts': [
    [6, 'comment-length'],
    [17, 'comment-length'],
    [23, 'comment-length'],
  ],
  'filler.ts': [1, 3, 5, 7, 9, 11, 13, 17, 19].map(line => [line, 'no-filler-comments']),
  'hotTask.ts': [
    [7, 2],
    [8, 1],
    [9, 1],
    [10, 2],
    [11, 1],
    [12, 1],
    [13, 1],
    [14, 1],
    [16, 1],
    [17, 1],
    [27, 1],
    [28, 2],
  ].flatMap(([line, count]) => Array.from({ length: count }, () => [line, 'no-allocation-in-hot-code'])),
  'hotTag.ts': [
    [4, 'no-allocation-in-hot-code'],
    [16, 'no-allocation-in-hot-code'],
    [27, 'no-allocation-in-hot-code'],
  ],
}

const report = JSON.parse(
  (() => {
    try {
      return execFileSync(
        'npx',
        ['oxlint', '-c', 'tools/oxlint-earthkit/test/oxlintrc.json', '--no-ignore', '--format', 'json', 'tools/oxlint-earthkit/test/fixtures'],
        { cwd: root, shell: process.platform === 'win32', encoding: 'utf8', env: { ...process.env, EARTHKIT_LINT_IGNORE_ALLOWLIST: '' } },
      )
    } catch (error) {
      return error.stdout
    }
  })(),
)

const found = new Map()

for (const { code, filename, labels } of report.diagnostics) {
  const file = filename.replaceAll('\\', '/').split('fixtures/')[1]

  if (!found.has(file)) found.set(file, [])

  found.get(file).push([labels[0].span.line, code.slice('earthkit('.length, -1)])
}

for (const [file, pairs] of Object.entries(expected)) {
  void test(file, () => {
    const key = pair => pair.join(' ')

    assert.deepEqual((found.get(file) ?? []).map(pair => key(pair)).sort(), pairs.map(pair => key(pair)).sort())
  })
}

void test('no fixture is left untested', () => {
  assert.deepEqual(
    [...found.keys()].filter(file => !(file in expected)),
    [],
  )
})
