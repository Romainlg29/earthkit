// Fails (exit 1) when the browser checks in test-results/results.json fall outside the ranges in assertions/, which
// leave margin over the values measured on SwiftShader (docs/spike/SPIKE.md). Run after tests/run.mjs. Passing checks
// keep their record and skip until a line they ran changes; `--save-baseline` also writes tests/check-coverage.json.gz.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CoverageRecorder, mergeLines } from './coverage.mjs'
import { BASELINE, LOCAL, PENDING, checkRecord, readRecord, readRecords, writeRecord } from './selection.mjs'

// Started first, so the coverage of this script's top level is complete
const assertionModules = readdirSync(new URL('./assertions/', import.meta.url))
  .filter(name => name.endsWith('.mjs'))
  .map(name => fileURLToPath(new URL(`./assertions/${name}`, import.meta.url)))
const recorder = await new CoverageRecorder({ scripts: [import.meta.filename, ...assertionModules] }).start()

const results = JSON.parse(readFileSync(new URL('../test-results/results.json', import.meta.url), 'utf8'))
// A run of some checks (the default, or named ones) skips the others: only a full run reports them missing.
let selection = { every: true }

try {
  selection = JSON.parse(readFileSync(new URL('../test-results/selection.json', import.meta.url), 'utf8'))
} catch {}

/** check name → assertions on its result, each [description, passes], from every module in assertions/. */
const expectations = {}

for (const path of assertionModules) Object.assign(expectations, (await import(pathToFileURL(path).href)).EXPECTATIONS)

let failures = 0
let skipped = 0
/** result name → whether every assertion passed, and the lines of this script its assertions ran. */
const outcomes = new Map()

for (const [check, assertions] of Object.entries(expectations)) {
  const result = results.find(entry => entry.check === check)

  if (result === undefined && !selection.every) {
    skipped++
    continue
  }

  if (result === undefined) {
    console.error(`✗ ${check}: missing from results.json`)
    failures++
    continue
  }

  await recorder.beginCheck()
  const all = [...assertions(result, results), ['no console errors', result.errors.length === 0]]
  let passed = true

  for (const [description, passes] of all) {
    console.log(`${passes ? '✓' : '✗'} ${check}: ${description}`)
    if (!passes) failures++

    passed &&= Boolean(passes)
  }

  if (result.errors.length > 0) console.error(result.errors.join('\n'))

  outcomes.set(check, { passed, lines: await recorder.endCheck() })
}

// A check that threw pushed no result (or not all): fail it, whatever was selected, so it runs again next time.
const crashed = Object.entries(selection.crashed ?? {})

for (const [id, message] of crashed) {
  console.error(`✗ ${id}: threw before it finished (${message})`)
  failures++
}

if (skipped > 0) {
  console.log(
    `\n${skipped} result(s) outside the ${selection.checks?.length ?? 0} check(s) that ran skipped: no line they ran has changed since they last passed.`,
  )
}

// Keep the coverage of the checks that passed, with the lines of this script their assertions ran. Mark those that
// failed, so that they run again whatever the baseline says.
if (existsSync(PENDING)) {
  const pending = readRecord(PENDING)
  const local = readRecord(LOCAL)

  local.fingerprints = { ...local.fingerprints, ...pending.fingerprints }
  const names = Object.values(pending.checks).flatMap(record => record.results)

  for (const name of new Set(names.filter((name, index) => names.indexOf(name) !== index))) {
    console.error(`✗ ${name}: pushed more than once, so its results cannot be told apart: give each check its own result name`)
    failures++
  }

  for (const [id, record] of Object.entries(pending.checks)) {
    const asserted = record.results.filter(name => name in expectations).map(name => outcomes.get(name))

    if (asserted.some(outcome => outcome === undefined || !outcome.passed) || record.results.some(name => names.indexOf(name) !== names.lastIndexOf(name))) {
      local.checks[id] = { failed: true }
      continue
    }

    if (asserted.length === 0) console.log(`${id}: no expectation names its results, so only a crash fails it`)

    const lines = new Map()

    for (const outcome of asserted) mergeLines(lines, outcome.lines)

    const assertion = checkRecord([], lines, {}, local.fingerprints)

    local.checks[id] = { ...record, files: { ...record.files, ...assertion.files } }
    if (assertion.alwaysRun !== undefined) local.checks[id].alwaysRun ??= assertion.alwaysRun
  }

  for (const [id] of crashed) local.checks[id] = { failed: true }

  writeRecord(LOCAL, local)
}

if (process.argv.includes('--save-baseline')) {
  const records = readRecords({ passingOnly: true })

  writeRecord(BASELINE, records)
  console.log(`Saved the coverage of ${Object.keys(records.checks).length} check(s) to ${BASELINE}: commit it so other clones skip unchanged checks too.`)
}

if (failures > 0) {
  console.error(`\n${failures} browser check assertion(s) failed.`)
  process.exit(1)
}
