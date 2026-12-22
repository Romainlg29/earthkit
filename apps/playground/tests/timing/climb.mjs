// node climb.mjs <name> [query] [seconds]: frame times while the camera climbs from 0.5 to 12 km and comes back down.
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
const load = createRequire(import.meta.url)
let playwright
try { playwright = load('playwright') } catch { playwright = createRequire(execSync('npm root -g').toString().trim() + '/')('playwright') }
const [, , name = 'climb', query = 'example=weather&preset=fair', seconds = '20'] = process.argv
const gpu = process.env.BROWSER_CHECKS_GPU === '1'
const args = gpu ? ['--enable-unsafe-webgpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion', '--force_high_performance_gpu'] : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-background-timer-throttling']
const browser = await playwright.chromium.launch({ headless: false, args })
const page = await browser.newPage({ viewport: gpu ? { width: 1920, height: 1080 } : { width: 320, height: 180 } })
page.on('console', m => { if (m.type() === 'error' || m.text().includes('Clouds')) console.log('console:', m.text().slice(0, 250)) })
await page.goto((process.env.PLAYGROUND_URL ?? 'http://localhost:5173') + '/?fixtures&details=0&camera=-60,-7.5,500,500,0,-3&' + query)
await page.waitForFunction(() => { const i = window.earth?.inspect(); return i?.atmosphere?.ready && i.terrain?.tilesLoaded > 4 && i.shadersCompiling === 0 }, null, { timeout: 400000, polling: 500 })
const result = await page.evaluate(async ({ seconds, gpu }) => {
  const { earth } = window
  const at = height => { earth.camera.jumpTo({ center: [-60, -7.5, height], distanceMeters: 500, headingDegrees: 0, pitchDegrees: -3 }); earth.requestFrame() }
  const next = () => new Promise(resolve => requestAnimationFrame(resolve))
  let registered = 0
  earth.renderPasses.subscribe(() => registered++)
  const adapter = await navigator.gpu?.requestAdapter()
  const frames = []
  const fly = async (from, to, leg) => {
    const start = performance.now(); let last = start
    while (true) {
      const share = gpu ? (performance.now() - start) / 1000 / seconds : frames.filter(f => f.leg === leg).length / seconds
      if (share >= 1) break
      const height = from + (to - from) * share
      at(height); await next()
      const now = performance.now()
      frames.push({ leg, height, milliseconds: now - last, compiling: earth.inspect().shadersCompiling, registered }); last = now
    }
  }
  at(500); await new Promise(r => setTimeout(r, gpu ? 8000 : 3000))
  await fly(500, 12000, 'up'); await fly(12000, 500, 'down'); await fly(500, 12000, 'up2'); await fly(12000, 500, 'down2')
  const report = { adapter: adapter?.info?.description || adapter?.info?.vendor }
  for (const leg of ['up', 'down', 'up2', 'down2']) {
    const own = frames.filter(f => f.leg === leg), sorted = own.map(f => f.milliseconds).sort((a, b) => a - b)
    report[leg] = {
      frames: own.length, median: +sorted[sorted.length >> 1].toFixed(1), p99: +sorted[Math.floor(sorted.length * 0.99)].toFixed(1), worst: +sorted.at(-1).toFixed(1),
      long: own.filter(f => f.milliseconds > 2 * sorted[sorted.length >> 1]).map(f => `${Math.round(f.height)}m:${f.milliseconds.toFixed(0)}`).slice(0, 60),
      compilingMilliseconds: Math.round(own.reduce((sum, f) => sum + (f.compiling > 0 ? f.milliseconds : 0), 0)),
      compilingFrom: own.filter((f, i) => f.compiling > 0 && !(own[i - 1]?.compiling > 0)).map(f => Math.round(f.height)),
      passesChanged: own.at(-1).registered - own[0].registered,
      medianByKilometre: Array.from({ length: 12 }, (_, k) => { const t = own.filter(f => Math.floor(f.height / 1000) === k).map(f => f.milliseconds).sort((a, b) => a - b); return t.length ? +t[t.length >> 1].toFixed(1) : null }),
    }
  }
  return report
}, { seconds: +seconds, gpu })
console.log(name, JSON.stringify(result, null, 1))
await browser.close()
