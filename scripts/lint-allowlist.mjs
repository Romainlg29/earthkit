// The shrinking allowlist of `.oxlint-allowlist.json`: for each strict rule whose violations are not all cleared yet,
// the files that still break it. A rule stays on for every other file, so a new violation fails `pnpm lint`.
//
//   node scripts/lint-allowlist.mjs          fails when a listed file no longer breaks its rule (delete its line)
//   node scripts/lint-allowlist.mjs --update removes those lines; it never adds a file
//   node scripts/lint-allowlist.mjs --init   rewrites the whole list from today's violations (one time, or a new rule)
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const allowlistPath = resolve(root, '.oxlint-allowlist.json')
const probePath = resolve(root, '.oxlint-probe.json')
const mode = process.argv[2] ?? '--check'

// The rule key an override turns off: `eslint(id-length)` is `id-length`, `typescript(no-unsafe-call)` is `typescript/no-unsafe-call`.
const ruleKey = code => {
  const [plugin, name] = code.replace(')', '').split('(')
  return plugin === 'eslint' ? name : `${plugin === 'jsdoc-js' ? 'jsdoc-js' : plugin}/${name}`
}

// A file name with brackets (a Next.js route) is a character class in a glob: `?` matches any one character instead.
const toGlob = file => file.replaceAll(/[[\]]/g, '?')

const stripComments = text => text.replaceAll(/^\s*\/\/.*$/gm, '')
const config = JSON.parse(stripComments(readFileSync(resolve(root, '.oxlintrc.json'), 'utf8')))
const allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8'))

// The base config without the allowlist, so every violation shows.
delete config.extends
writeFileSync(probePath, JSON.stringify(config))
const result = spawnSync('pnpm', ['exec', 'oxlint', '-c', probePath, '-f', 'json'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
rmSync(probePath)
const report = JSON.parse(result.stdout)

const violations = new Map()
for (const diagnostic of report.diagnostics) {
  const rule = ruleKey(diagnostic.code)
  const file = relative(root, resolve(root, diagnostic.filename)).replaceAll('\\', '/')
  if (!violations.has(rule)) violations.set(rule, new Set())
  violations.get(rule).add(toGlob(file))
}

const listed = new Map(allowlist.overrides.map(override => [Object.keys(override.rules)[0], override.files]))
const next = new Map()
const stale = []
const rules = mode === '--init' ? [...violations.keys()].filter(rule => !(rule in (config.rules ?? {})) || config.rules[rule] !== 'off') : [...listed.keys()]
for (const rule of rules) {
  const current = violations.get(rule) ?? new Set()
  const files = mode === '--init' ? [...current] : listed.get(rule)
  const kept = files.filter(file => current.has(file))
  for (const file of files) if (!current.has(file)) stale.push(`${rule}: ${file}`)
  if (kept.length > 0) next.set(rule, kept.toSorted())
}

if (mode === '--init' || mode === '--update') {
  const overrides = [...next].toSorted(([a], [b]) => a.localeCompare(b)).map(([rule, files]) => ({ files, rules: { [rule]: 'off' } }))
  writeFileSync(allowlistPath, `${JSON.stringify({ overrides }, null, 2)}\n`)
  console.log(`${next.size} rules, ${[...next.values()].reduce((sum, files) => sum + files.length, 0)} entries written`)
} else if (stale.length > 0) {
  console.error(`These files no longer break the rule they are allowed to. Run \`pnpm lint:allowlist:update\` to remove them:\n${stale.join('\n')}`)
  process.exit(1)
}
