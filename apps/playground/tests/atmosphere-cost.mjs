// Measures what the atmosphere costs on the GPU: the frame's GPU time with the atmosphere and without it, in a
// few views, frame by frame from the renderer's timestamp queries. Prints JSON. Needs `pnpm dev` running.
// Usage: node tests/atmosphere-cost.mjs [--live] [--frames=20]
//   --live      real tiles instead of `?fixtures` (needs network access to the tile hosts)
//   --frames    frames timed per view and setting, 20 by default
//   --query     more playground parameters for both pages, e.g. --query=antialiasing=none&dithering=0
// The atmosphere's share includes FXAA and the dithering, which the pipeline runs only with an atmosphere.
// On SwiftShader (the default without BROWSER_CHECKS_GPU=1) the numbers show proportions, not a device's frame
// times: run it with BROWSER_CHECKS_GPU=1 on a machine with a GPU for those.
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const BASE = process.env.PLAYGROUND_URL ?? 'http://localhost:5173'
const gpu = process.env.BROWSER_CHECKS_GPU === '1'
const live = process.argv.includes('--live')
const extraQuery = process.argv.find(argument => argument.startsWith('--query='))?.slice('--query='.length) ?? ''
const frames = Number(process.argv.find(argument => argument.startsWith('--frames='))?.split('=')[1] ?? 20)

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

const measure = async (camera, atmosphere) => {
  const page = await context.newPage()
  const errors = []

  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.goto(
    `${BASE}/?${live ? '' : 'fixtures&'}stats=0&timestamps&atmosphere=${atmosphere ? 1 : 0}&atmosphereBudget=Infinity&camera=${camera}${extraQuery ? `&${extraQuery}` : ''}`,
  )
  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()

      return inspection?.loaded === true && (inspection.atmosphere?.ready ?? true)
    },
    null,
    { timeout: 600_000, polling: 500 },
  )
  // Draw one frame at a time and read its GPU time (three returns the last resolved frame's).
  const times = await page.evaluate(async count => {
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const result = []

    for (let frame = 0; frame < count + 3; frame++) {
      window.earth.requestFrame()
      await nextFrame()
      await nextFrame()
      const milliseconds = await window.renderer.resolveTimestampsAsync('render')

      // The first frames compile pipelines.
      if (frame >= 3 && typeof milliseconds === 'number' && milliseconds > 0) result.push(milliseconds)
    }

    return result
  }, frames)

  await page.close()
  times.sort((a, b) => a - b)

  return { gpuMillisecondsMedian: times.length === 0 ? null : times[(times.length - 1) >> 1], frames: times.length, errors }
}

const round = value => (value === null ? null : Math.round(value * 100) / 100)
const results = []

for (const [index, view] of VIEWS.entries()) {
  // Alternate which setting goes first, so that warming up does not favour one.
  const first = await measure(view.camera, index % 2 === 0)
  const second = await measure(view.camera, index % 2 !== 0)
  const [withAtmosphere, without] = index % 2 === 0 ? [first, second] : [second, first]
  const cost =
    withAtmosphere.gpuMillisecondsMedian !== null && without.gpuMillisecondsMedian !== null
      ? withAtmosphere.gpuMillisecondsMedian - without.gpuMillisecondsMedian
      : null

  results.push({
    view: view.name,
    camera: view.camera,
    gpuMillisecondsWithAtmosphere: round(withAtmosphere.gpuMillisecondsMedian),
    gpuMillisecondsWithout: round(without.gpuMillisecondsMedian),
    atmosphereMilliseconds: round(cost),
    atmosphereShare: cost === null ? null : round(cost / withAtmosphere.gpuMillisecondsMedian),
    framesTimed: [withAtmosphere.frames, without.frames],
    errors: [...withAtmosphere.errors, ...without.errors],
  })
}

console.log(JSON.stringify({ renderer: gpu ? 'gpu' : 'swiftshader', data: live ? 'live' : 'fixtures', results }, null, 1))
await browser.close()
