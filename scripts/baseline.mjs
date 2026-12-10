// Runs jscpd (duplication) or knip (dead code) and compares the findings with a committed baseline that only shrinks:
// CI fails on a finding the baseline does not hold, and `--update` rewrites the baseline only when nothing was added.
//   node scripts/baseline.mjs duplication [--update]
//   node scripts/baseline.mjs dead-code [--update]
// Keys hold file paths: after renaming a file with a baselined finding, edit its key in the baseline by hand.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const run = (command, args) => {
  try {
    return execFileSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (error) {
    // knip exits non-zero when it finds something; its report is still on stdout
    if (error.stdout) return error.stdout

    throw error
  }
}

/** Clones per pair of files: stable when lines move or the cloned text is edited, grows only with a new clone. */
const findDuplication = () => {
  run('pnpm', ['exec', 'jscpd', '--config', '.jscpd.json'])
  const report = JSON.parse(readFileSync(resolve(root, 'node_modules/.cache/jscpd/jscpd-report.json'), 'utf8'))
  const counts = {}

  for (const clone of report.duplicates) {
    const key = [clone.firstFile.name, clone.secondFile.name].sort().join(' | ')

    counts[key] = (counts[key] ?? 0) + 1
  }

  return counts
}

/** One entry per unused file, dependency, export or type, without line numbers so edits above it do not move it. */
const findDeadCode = () => {
  const report = JSON.parse(run('pnpm', ['exec', 'knip', '--no-progress', '--reporter', 'json']))
  const counts = {}
  const kinds = [
    'files',
    'dependencies',
    'devDependencies',
    'optionalPeerDependencies',
    'unlisted',
    'unresolved',
    'binaries',
    'exports',
    'types',
    'enumMembers',
    'namespaceMembers',
    'duplicates',
    'catalog',
    'catalogReferences',
    'subpaths',
  ]

  for (const issue of report.issues) {
    for (const kind of kinds) {
      for (const finding of issue[kind]) {
        const names = Array.isArray(finding) ? finding.map(symbol => symbol.name) : [finding.name]
        const key = `${kind}: ${issue.file}: ${names.join(',')}`

        counts[key] = (counts[key] ?? 0) + 1
      }
    }
  }

  return counts
}

const checks = {
  duplication: {
    find: findDuplication,
    file: '.jscpd-baseline.json',
    fix: 'Remove the clone by sharing the code (one more than 8 lines or 70 tokens, repeated).',
  },
  'dead-code': { find: findDeadCode, file: '.knip-baseline.json', fix: 'Delete the unused code, or drop `export` when only its own file uses it.' },
}

const name = process.argv[2]
const check = checks[name]

if (!check) {
  console.error(`Usage: node scripts/baseline.mjs <${Object.keys(checks).join('|')}> [--update]`)
  process.exit(2)
}

const path = resolve(root, check.file)
let baseline = {}
let baselineExists = true

try {
  baseline = JSON.parse(readFileSync(path, 'utf8'))
} catch {
  baselineExists = false
}

const current = check.find()
const added = Object.keys(current).filter(key => current[key] > (baseline[key] ?? 0))
const fixed = Object.keys(baseline).filter(key => (current[key] ?? 0) < baseline[key])

if (process.argv.includes('--update')) {
  if (added.length > 0 && baselineExists) {
    console.error(`Refusing to grow ${check.file}; ${added.length} new finding(s):\n${added.map(key => `  ${key}`).join('\n')}\n${check.fix}`)
    process.exit(1)
  }

  mkdirSync(dirname(path), { recursive: true })
  const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => (a < b ? -1 : 1)))

  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(`${check.file}: ${Object.keys(sorted).length} entries`)
  process.exit(0)
}

if (added.length > 0) {
  console.error(`${added.length} new ${name} finding(s) not in ${check.file}:\n${added.map(key => `  ${key}`).join('\n')}\n${check.fix}`)
  process.exit(1)
}

if (fixed.length > 0) {
  console.log(
    `${fixed.length} baselined finding(s) are gone: run \`pnpm ${name === 'duplication' ? 'duplication' : 'dead-code'}:update\` to shrink ${check.file}.`,
  )
}

console.log(`${name}: no new findings (${Object.keys(current).length} baselined).`)
