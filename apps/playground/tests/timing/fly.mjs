// node fly.mjs <seconds per leg> <example[&query]> [...]: every pipeline and shader built, and long frames, while the camera flies the same route twice.
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
const load = createRequire(import.meta.url)
let playwright
try { playwright = load('playwright') } catch { playwright = createRequire(execSync('npm root -g').toString().trim() + '/')('playwright') }
const [, , seconds = '4', ...examples] = process.argv
const gpu = process.env.BROWSER_CHECKS_GPU === '1'
const args = gpu ? ['--enable-unsafe-webgpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-background-timer-throttling']
const browser = await playwright.chromium.launch({ headless: false, args })
const watch = () => {
  const built = (window.__built = [])
  const wrap = (prototype, name) => {
    const own = prototype[name]
    prototype[name] = function (descriptor) {
      const start = performance.now(), result = own.call(this, descriptor)
      built.push({ kind: name.replace('create', ''), label: String(descriptor?.label ?? '').slice(0, 80), at: start, took: performance.now() - start, size: descriptor?.code?.length })
      return result
    }
  }
  if (window.GPUDevice) for (const name of ['createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync', 'createShaderModule']) wrap(GPUDevice.prototype, name)
}
const fly = async ({ seconds, gpu }) => {
  const { earth } = window
  const next = () => new Promise(resolve => requestAnimationFrame(resolve))
  const settle = async ms => { const end = performance.now() + ms; while (performance.now() < end || earth.inspect().shadersCompiling > 0) { earth.requestFrame(); await next() } }
  let passes = 0
  earth.renderPasses.subscribe(() => passes++)
  const home = earth.camera.getView(), center = [home.center[0], home.center[1]]
  const mix = (a, b, t) => a + (b - a) * t, distance = Math.max(home.distanceMeters ?? 5000, 300)
  const orbit = { center, distanceMeters: 1.5e7, headingDegrees: 0, pitchDegrees: -90 }
  const near = { center, distanceMeters: distance, headingDegrees: home.headingDegrees ?? 0, pitchDegrees: home.pitchDegrees ?? -30 }
  const legs = [
    ['turn', near, { ...near, headingDegrees: near.headingDegrees + 360 }],
    ['tilt', { ...near, pitchDegrees: -89 }, { ...near, pitchDegrees: -4 }],
    ['pan 200 km', near, { ...near, center: [center[0] + 2, center[1] + 0.5] }],
    ['climb 0.3-15 km, level', { center: [...center, 300], distanceMeters: 400, headingDegrees: 60, pitchDegrees: -4 }, { center: [...center, 15000], distanceMeters: 400, headingDegrees: 60, pitchDegrees: -4 }],
    ['out to orbit', near, orbit], ['orbit, spin to night side', orbit, { ...orbit, center: [center[0] + 180, -center[1]] }], ['back in', orbit, near],
  ]
  const log = {}
  for (const pass of [1, 2]) for (const [name, from, to] of legs) {
    const at = t => {
      const c = from.center.map((v, i) => mix(v, to.center[i], t))
      earth.camera.jumpTo({ center: c, distanceMeters: from.distanceMeters * (to.distanceMeters / from.distanceMeters) ** t, headingDegrees: mix(from.headingDegrees, to.headingDegrees, t), pitchDegrees: mix(from.pitchDegrees, to.pitchDegrees, t) }); earth.requestFrame()
    }
    at(0); await settle(gpu ? 1200 : 1500)
    const first = window.__built.length, before = passes, start = performance.now(), frames = []; let last = start, count = 0
    while (true) {
      const t = gpu ? (performance.now() - start) / 1000 / seconds : count++ / (seconds * 4)
      if (t > 1) break
      at(t); await next(); const now = performance.now(); frames.push([now - last, t, now]); last = now
    }
    const sorted = frames.map(f => f[0]).sort((a, b) => a - b), median = sorted[sorted.length >> 1]
    const own = window.__built.slice(first), kinds = {}
    for (const b of own) { const k = `${b.kind} ${b.label.replace(/\d+/g, '#')}`; (kinds[k] ??= { n: 0, ms: 0, first: ((b.at - start) / (last - start)).toFixed(2), size: b.size }).n++; kinds[k].ms = +(kinds[k].ms + b.took).toFixed(1) }
    log[`${pass} ${name}`] = { median: +median.toFixed(1), worst: +sorted.at(-1).toFixed(0), long: frames.filter(f => f[0] > Math.max(34, 2 * median)).map(f => `${f[1].toFixed(2)}:${f[0].toFixed(0)}`).slice(0, 12), passes: passes - before, built: own.length, kinds }
  }
  return log
}
for (const example of examples) {
  const context = await browser.newContext({ viewport: gpu ? { width: 1920, height: 1080 } : { width: 320, height: 180 } })
  const page = await context.newPage(), errors = []
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text().slice(0, 200)) })
  page.on('pageerror', e => errors.push('page: ' + String(e).slice(0, 200)))
  await page.addInitScript(watch)
  try {
    await page.goto(`${process.env.PLAYGROUND_URL ?? 'http://localhost:5173'}/?${process.env.LIVE ? '' : 'fixtures&'}details=0&example=${example}`)
    await page.waitForFunction(() => { const i = window.earth?.inspect(); return i?.terrain?.tilesLoaded > 2 && i.shadersCompiling === 0 && (!i.atmosphere || i.atmosphere.ready) }, null, { timeout: gpu ? 60000 : 300000, polling: 500 })
    await page.waitForTimeout(gpu ? 4000 : 3000)
    const log = await page.evaluate(fly, { seconds: +seconds, gpu })
    console.log(`\n## ${example} (built since load, flights included: ${await page.evaluate(() => window.__built.length)})`)
    for (const [leg, r] of Object.entries(log)) console.log(`${leg}: median ${r.median} worst ${r.worst} passes ${r.passes} built ${r.built}${r.long.length ? ' long ' + r.long.join(' ') : ''}${leg[0] === '2' && r.built ? '\n    AGAIN ' + JSON.stringify(r.kinds) : ''}`)
    if (process.env.OUT) appendFileSync(process.env.OUT, JSON.stringify({ example, log, errors }) + '\n')
  } catch (error) { console.log(`\n## ${example} FAILED ${String(error).slice(0, 300)}`) }
  if (errors.length) console.log('console:', [...new Set(errors)].slice(0, 5).join(' | '))
  await context.close()
}
await browser.close()
