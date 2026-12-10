// Keeps allowlist.json honest: it only shrinks. Run it with `pnpm lint:allowlist`; `--update` rewrites the file from the
// files that break each rule today (use it to drop the entries a PR fixed, never to add one).
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const allowlistUrl = new URL('./allowlist.json', import.meta.url)
const rootDirectory = new URL('../..', import.meta.url)
const prefix = 'earthkit('

const output = (() => {
  try {
    return execFileSync('npx', ['oxlint', '--format', 'json'], { cwd: rootDirectory, env: { ...process.env, EARTHKIT_LINT_IGNORE_ALLOWLIST: '1' }, encoding: 'utf8', maxBuffer: 1 << 28 })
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
  if (!broken.has(rule)) broken.set(rule, new Set())
  broken.get(rule).add(filename)
}

const current = JSON.parse(readFileSync(allowlistUrl, 'utf8'))

if (process.argv.includes('--update')) {
  const next = Object.fromEntries([...broken].sort(([a], [b]) => a.localeCompare(b)).map(([rule, files]) => [rule, [...files].sort()]))
  writeFileSync(allowlistUrl, `${JSON.stringify(next, null, 2)}\n`)
  console.log('allowlist.json rewritten from the current violations.')
} else {
  const stale = Object.entries(current).flatMap(([rule, files]) => files.filter((file) => !broken.get(rule)?.has(file)).map((file) => `${rule}: ${file}`))
  const unlisted = [...broken].flatMap(([rule, files]) => [...files].filter((file) => !current[rule]?.includes(file)).map((file) => `${rule}: ${file}`))
  if (stale.length > 0) console.error(`These files no longer break their rule: delete their lines from tools/oxlint-earthkit/allowlist.json (or run it with --update).\n${stale.join('\n')}`)
  if (unlisted.length > 0) console.error(`These files break a rule and are not allowlisted: fix them (the allowlist never grows).\n${unlisted.join('\n')}`)
  process.exit(stale.length + unlisted.length > 0 ? 1 : 0)
}
