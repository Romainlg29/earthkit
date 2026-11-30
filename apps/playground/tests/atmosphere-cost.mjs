// Measures what the atmosphere costs on the GPU: the frame's GPU time with the atmosphere and without it, in a
// few views, while the globe redraws every frame. Prints JSON. Needs `pnpm dev` running.
// Usage: node tests/atmosphere-cost.mjs [--live] [--seconds=8]
//   --live      real tiles instead of `?fixtures` (needs network access to the tile hosts)
//   --seconds   how long each view redraws before it is read, 8 by default
// On SwiftShader (the default without BROWSER_CHECKS_GPU=1) the numbers show proportions, not a device's frame
// times: run it with BROWSER_CHECKS_GPU=1 on a machine with a GPU for those.
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const BASE = process.env.PLAYGROUND_URL ?? 'http://localhost:5173'
const gpu = process.env.BROWSER_CHECKS_GPU === '1'
const live = process.argv.includes('--live')
const seconds = Number(process.argv.find(argument => argument.startsWith('--seconds='))?.split('=')[1] ?? 8)

// `?camera=longitude,latitude,height,distance,heading,pitch`. The haze covers most pixels in the first two.
const VIEWS = [
  { name: 'ground, looking at the horizon', camera: '-90,0,0,20000,270,-4' },
  { name: 'flight, 10 km up', camera: '-90,0,0,40000,0,-15' },
  { name: 'orbit, whole globe', camera: '-90,0,0,15000000,0,-90' },
]

const browser = await chromium.launch({
  headless: false,
  args: gpu
    ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan']
    : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'],
})
// One profile for every page, so that the lookup textures are generated once and then loaded from the cache.
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })

async function measure(camera, atmosphere) {
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  // `stats` creates the renderer with timestamp queries and shows the overlay this reads.
  await page.goto(`${BASE}/?${live ? '' : 'fixtures&'}stats&atmosphere=${atmosphere ? 1 : 0}&atmosphereBudget=Infinity&camera=${camera}`)
  await page.waitForFunction(() => {
    const inspection = window.earth?.inspect()
    return inspection?.loaded === true && (inspection.atmosphere?.ready ?? true)
  }, null, { timeout: 600_000, polling: 500 })
  // Redraw every frame, as while the camera moves: `frameloop="demand"` draws nothing on an idle globe.
  await page.evaluate(() => {
    const redraw = () => {
      window.earth.requestFrame()
      requestAnimationFrame(redraw)
    }
    redraw()
  })
  const readings = []
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    await page.waitForTimeout(500)
    const text = await page.evaluate(() => document.querySelector('pre')?.textContent ?? '')
    const match = /GPU ([\d.]+) ms/.exec(text)
    if (match) readings.push(Number(match[1]))
  }
  await page.close()
  // The first readings can predate the view settling: keep the second half.
  const settled = readings.slice(readings.length >> 1).sort((a, b) => a - b)
  return { gpuMillisecondsMedian: settled.length === 0 ? null : settled[settled.length >> 1], readings: settled.length, errors }
}

const results = []
for (const view of VIEWS) {
  const withAtmosphere = await measure(view.camera, true)
  const without = await measure(view.camera, false)
  const cost = withAtmosphere.gpuMillisecondsMedian !== null && without.gpuMillisecondsMedian !== null ? withAtmosphere.gpuMillisecondsMedian - without.gpuMillisecondsMedian : null
  results.push({
    view: view.name,
    camera: view.camera,
    gpuMillisecondsWithAtmosphere: withAtmosphere.gpuMillisecondsMedian,
    gpuMillisecondsWithout: without.gpuMillisecondsMedian,
    atmosphereMilliseconds: cost,
    atmosphereShare: cost === null ? null : Math.round((cost / withAtmosphere.gpuMillisecondsMedian) * 100) / 100,
    errors: [...withAtmosphere.errors, ...without.errors],
  })
}
console.log(JSON.stringify({ renderer: gpu ? 'gpu' : 'swiftshader', data: live ? 'live' : 'fixtures', results }, null, 1))
await browser.close()
