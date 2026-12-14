// Browser checks on real WebGPU (Chromium, SwiftShader adapter), needing `pnpm dev`: correctness only, frame times here
// measure a CPU rasteriser. The checks are modules by area in checks/ (list*.mjs hold the ids in running order); by
// default only the checks a change can reach run: see selection.mjs for the options (--list, --all, names).
import { readdirSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { BASE, OUT, crashed, results, session } from './checks/harness.mjs'
import { CoverageRecorder } from './coverage.mjs'
import { PENDING, checkRecord, emptyRecord, environmentHashes, selectChecks, writeRecord } from './selection.mjs'

const checksDirectory = new URL('checks/', import.meta.url)
const scripts = [
  import.meta.filename,
  ...readdirSync(checksDirectory)
    .filter(name => name.endsWith('.mjs'))
    .map(name => fileURLToPath(new URL(name, checksDirectory))),
]

// Started before the check registry loads; V8 still records the blocks of harness.mjs, imported above
const recorder = await new CoverageRecorder({ origin: new URL(BASE).origin, scripts }).start()
const { CHECKS } = await import('./checks/index.mjs')

// The pre-installed Playwright resolves through require (NODE_PATH), not ESM import.
const { chromium } = createRequire(import.meta.url)('playwright')

const useGpu = process.env.BROWSER_CHECKS_GPU === '1'
const GPU_ARGUMENTS = [
  '--enable-unsafe-webgpu',
  '--force_high_performance_gpu',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
]
const SWIFTSHADER_ARGUMENTS = [
  '--enable-unsafe-webgpu',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
]

const arguments_ = process.argv.slice(2)
const selected = selectChecks(
  arguments_,
  CHECKS.map(([id]) => id),
)

/** Writes the results and the checks they cover: assert-results.mjs tells the checks a run skipped from missing ones. */
const writeResults = finished => {
  writeFileSync(new URL('selection.json', OUT), JSON.stringify({ checks: [...selected.keys()], every: selected.size === CHECKS.length, crashed }, null, 2))
  writeFileSync(new URL('results.json', OUT), JSON.stringify(finished, null, 2))
}

/** Launches the instrumented Chromium; run again after a check crashes the browser, so the next checks still run. */
const launchBrowser = async () => recorder.instrument(await chromium.launch({ headless: false, args: useGpu ? GPU_ARGUMENTS : SWIFTSHADER_ARGUMENTS }))

/** One check that throws must not lose the results of every other: note it, close its pages and go on. */
const recoverFromCrash = async (id, error) => {
  console.error(`✗ ${id} threw: ${error?.stack ?? error}`)
  crashed[id] = String(error?.message ?? error).split('\n')[0]
  recorder.abandonCheck()
  if (session.browser.isConnected()) {
    for (const context of session.browser.contexts()) await context.close().catch(() => {})

    return
  }

  console.error('The browser closed: starting a new one for the next checks')
  const lost = session.browser

  session.browser = await launchBrowser()
  await lost.close().catch(() => {})
}

const runSelectedChecks = async pending => {
  const environment = environmentHashes()

  for (const [id, run] of CHECKS) {
    if (!selected.has(id)) continue

    console.error(`▸ ${id}`)
    await recorder.beginCheck()
    const first = results.length

    try {
      await run()
    } catch (error) {
      await recoverFromCrash(id, error)
      continue
    }

    pending.checks[id] = checkRecord(
      results.slice(first).map(result => result.check),
      await recorder.endCheck(),
      environment,
      pending.fingerprints,
    )
  }
}

if (arguments_.includes('--list')) {
  for (const [id, reason] of selected) console.log(`${id.padEnd(36)} ${reason}`)

  console.log(`${selected.size} of ${CHECKS.length} checks would run`)
  process.exit(0)
}

mkdirSync(OUT, { recursive: true })
// A run that crashes leaves no results, so assert-results.mjs fails instead of reading an earlier run's.
rmSync(new URL('results.json', OUT), { force: true })
rmSync(new URL('selection.json', OUT), { force: true })
rmSync(PENDING, { force: true })
console.error(
  selected.size === CHECKS.length
    ? 'Browser checks: every check'
    : `Browser checks: ${selected.size} of ${CHECKS.length}${selected.size === 0 ? ', no change reaches them since they last passed' : ''}`,
)
for (const [id, reason] of selected) if (selected.size < CHECKS.length) console.error(`  ${id}: ${reason}`)

if (selected.size === 0) {
  writeResults([])
  process.exit(0)
}

// WebGPU needs a headed Chromium on SwiftShader's Vulkan here: in headless mode, presenting a WebGPU
// canvas drops the GPU instance. Run under xvfb-run on machines without a display.
// `BROWSER_CHECKS_GPU=1` runs on the machine's own GPU instead (much faster; proves the same correctness).
session.browser = await launchBrowser()

const pending = emptyRecord()

try {
  await runSelectedChecks(pending)
} finally {
  await session.browser.close()
  // assert-results.mjs keeps the checks that passed: next time, only a change to a line they ran runs them again.
  writeRecord(PENDING, pending)
}

writeResults(results)
console.log(JSON.stringify(results, null, 2))
