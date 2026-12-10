// Keeps allowlist.json honest: it only shrinks. It maps each rule to the files that break it today and how many times.
// `pnpm lint:allowlist` fails when a file breaks a rule more often than listed (or is not listed), or less often (lower its
// count). `--update` rewrites the counts after a fix. `--base <ref>` (CI) also fails on any entry or count the base lacks.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { sep } from 'node:path'

const allowlistUrl = new URL('./allowlist.json', import.meta.url)
const rootDirectory = new URL('../..', import.meta.url)
const prefix = 'earthkit('
const windows = process.platform === 'win32'

const output = (() => {
  try {
    return execFileSync('npx', ['oxlint', '--format', 'json'], {
      cwd: rootDirectory,
      shell: windows,
      env: { ...process.env, EARTHKIT_LINT_IGNORE_ALLOWLIST: '1' },
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    })
  } catch (error) {
    // oxlint exits with 1 when it reports anything: the report is still on stdout
    if (typeof error.stdout === 'string' && error.stdout.startsWith('{')) return error.stdout

    throw error
  }
})()

const broken = new Map()

for (const { code, filename } of JSON.parse(output).diagnostics) {
  if (!code?.startsWith(prefix)) continue

  const rule = code.slice(prefix.length, -1)
  const file = filename.split(sep).join('/')

  if (!broken.has(rule)) broken.set(rule, new Map())

  broken.get(rule).set(file, (broken.get(rule).get(file) ?? 0) + 1)
}

const current = JSON.parse(readFileSync(allowlistUrl, 'utf8'))
const sorted = entries => Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)))

if (process.argv.includes('--update')) {
  const next = sorted([...broken].map(([rule, counts]) => [rule, sorted([...counts])]))

  writeFileSync(allowlistUrl, `${JSON.stringify(next, null, 2)}\n`)
  console.log('allowlist.json rewritten from the current violations.')
  process.exit(0)
}

const problems = []

for (const [rule, counts] of broken) {
  for (const [file, count] of counts) {
    const listed = current[rule]?.[file] ?? 0

    if (count > listed) problems.push(`${rule}: ${file} breaks it ${count} times, ${listed} allowed: fix the new violations (the allowlist never grows).`)
  }
}

for (const [rule, counts] of Object.entries(current)) {
  for (const [file, listed] of Object.entries(counts)) {
    const count = broken.get(rule)?.get(file) ?? 0

    if (count < listed) problems.push(`${rule}: ${file} breaks it ${count} times, ${listed} listed: run \`pnpm lint:allowlist --update\` to lower it.`)
  }
}

const baseIndex = process.argv.indexOf('--base')

if (baseIndex !== -1) {
  // The branch that adds the allowlist has nothing to compare with
  const baseText = (() => {
    try {
      return execFileSync('git', ['show', `${process.argv[baseIndex + 1]}:tools/oxlint-earthkit/allowlist.json`], {
        cwd: rootDirectory,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    } catch {
      return '{}'
    }
  })()
  const base = JSON.parse(baseText)

  for (const [rule, counts] of baseText === '{}' ? [] : Object.entries(current)) {
    for (const [file, listed] of Object.entries(counts)) {
      const allowed = base[rule]?.[file] ?? 0

      if (listed > allowed) problems.push(`${rule}: ${file} is listed ${listed} times, ${allowed} on the base branch: the allowlist only shrinks.`)
    }
  }
}

if (problems.length > 0) console.error(problems.join('\n'))

process.exit(problems.length > 0 ? 1 : 0)
