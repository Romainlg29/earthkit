// Bakes atmosphere.bin.gz from the running playground (`pnpm dev`) when this package's test says it is stale.
// Prefer BROWSER_CHECKS_GPU=1 on a machine with a GPU; see "Baking atmosphere.bin.gz" in docs/spike/SPIKE.md.
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// CommonJS resolution, so a global install found through NODE_PATH works (as for the browser checks).
const { chromium } = createRequire(import.meta.url)('playwright')

const BASE = process.env.PLAYGROUND_URL ?? 'http://localhost:5173'
const useGpu = process.env.BROWSER_CHECKS_GPU === '1'
const browser = await chromium.launch({
  headless: false, // headless drops the WebGPU device
  args: useGpu
    ? ['--enable-unsafe-webgpu']
    : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'],
})

try {
  const page = await browser.newPage()

  page.on('pageerror', error => console.error(String(error)))
  // The full demo map with the default parameters, generated in one go, never from the cache.
  await page.goto(`${BASE}/?fixtures&stats=0&nocache&atmosphereBudget=Infinity&webgpu`)
  // exportTextures needs the atmosphere installed: wait for the textures themselves.
  await page.waitForFunction(() => window.earth?.atmosphere?.generationTimeMilliseconds != null, null, { timeout: 300_000 })
  const base64 = await page.evaluate(async () => {
    const bytes = new Uint8Array(await window.earth.atmosphere.exportTextures())
    let text = ''

    for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000))

    return btoa(text)
  })
  const file = Buffer.from(base64, 'base64')

  writeFileSync(new URL('../atmosphere.bin.gz', import.meta.url), file)
  console.log(`atmosphere.bin.gz: ${(file.length / 1e6).toFixed(2)} MB`)
} finally {
  await browser.close()
}
