import { writeFileSync } from 'node:fs'

import { OUT, analyse, analysePair, open, results } from './harness.mjs'

/** The stand-in sky against the generated one, run in the page by `analysePair`. */
const standInComparison = () => `
let black = 0,
  difference = 0,
  realSky = 0,
  standInSky = 0
const isSky = (px, i) => px[i + 2] > px[i] + 15 && px[i + 2] > px[i + 1]
// The sky: the top tenth of the view, above the horizon whether the terrain has loaded or not.
const skyEnd = Math.floor(firstPixels.length / 4 / 10) * 4

for (let i = 0; i < firstPixels.length; i += 4) {
  if (i < skyEnd && isSky(firstPixels, i)) standInSky++

  if (isSky(secondPixels, i)) realSky++

  if (firstPixels[i] + firstPixels[i + 1] + firstPixels[i + 2] < 15) black++

  if (i < skyEnd)
    difference +=
      (Math.abs(firstPixels[i] - secondPixels[i]) +
        Math.abs(firstPixels[i + 1] - secondPixels[i + 1]) +
        Math.abs(firstPixels[i + 2] - secondPixels[i + 2])) /
      3
}

const pixelCount = firstPixels.length / 4

return {
  standInTopBlueShare: +(standInSky / (skyEnd / 4)).toFixed(3),
  realBlueSkyShare: +(realSky / pixelCount).toFixed(3),
  standInBlackShare: +(black / pixelCount).toFixed(3),
  skyDifferenceLevels: +(difference / (skyEnd / 4)).toFixed(1),
}
`

/** The generated atmosphere against the one loaded from precomputed textures, run in the page by `analysePair`. */
const atmosphereComparison = () => `
let differing = 0,
  sky = 0

for (let i = 0; i < firstPixels.length; i += 4) {
  if (
    Math.abs(firstPixels[i] - secondPixels[i]) + Math.abs(firstPixels[i + 1] - secondPixels[i + 1]) + Math.abs(firstPixels[i + 2] - secondPixels[i + 2]) >
    12
  )
    differing++

  if (secondPixels[i + 2] > secondPixels[i] + 15 && secondPixels[i + 2] > secondPixels[i + 1]) sky++
}

return { differingShare: +(differing / (firstPixels.length / 4)).toFixed(4), blueSkyShare: +(sky / (firstPixels.length / 4)).toFixed(3) }
`

/**
 * The stand-in sky (on by default, `<Atmosphere standInSky={false}>` turns it off): an approximate sky and haze from the first frames, while the lookup
 * textures generate slowly, then faded into the real ones once they are ready.
 */
export const standInSky = async () => {
  // A 1 ms budget keeps generation running for a while, even on a GPU: look once the stand-in has filled, terrain loaded
  // or not (the stand-in draws the missing ground too).
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=1&nocache&atmosphereBudget=1')

  await page.waitForFunction(
    () => window.earth?.atmosphere?.generating === true && window.earth.atmosphere.context.standInSky.radiusKilometers.value > 0,
    null,
    { timeout: 120_000, polling: 100 },
  )
  await page.waitForTimeout(500) // the filled texture uploads and draws
  const before = await page.evaluate(() => ({ ready: window.earth.inspect().atmosphere.ready, share: window.earth.atmosphere.context.standInSky.share.value }))
  const standInPng = await page.screenshot()

  writeFileSync(new URL('map-stand-in-sky.png', OUT), standInPng)
  // Then the real sky, once generated and faded in.
  await page.waitForFunction(() => window.earth.inspect().atmosphere.ready === true && window.earth.atmosphere.context.standInSky.share.value === 0, null, {
    timeout: 600_000,
    polling: 500,
  })
  await page.waitForTimeout(1000)
  const realPng = await page.screenshot()

  writeFileSync(new URL('map-stand-in-sky-after.png', OUT), realPng)
  const comparison = await analysePair(page, standInPng, realPng, standInComparison())

  await page.close()
  results.push({ check: 'stand-in sky', readyBefore: before.ready, shareBefore: before.share, ...comparison, errors })
}

/**
 * A terrain shading added once the tiles are on screen (`earth.terrainShadings.register`, as `<Water>` does): the tiles
 * keep their shader while the new one compiles in the background (`Terrain.warmUps.start`), then take it over. Counts
 * the terrain pipelines created after the change, synchronously and asynchronously, and the darkening it applies.
 */
export const shadingAfterDraw = async () => {
  // Without the atmosphere, whose haze would hide the darkening.
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0', undefined, page =>
    page.addInitScript(() => {
      window.__pipelines = []
      const prototype = globalThis.GPUDevice?.prototype

      if (prototype === undefined) return

      for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) {
        const create = prototype[name]

        prototype[name] = function (descriptor) {
          window.__pipelines.push({ name, label: descriptor.label ?? '' })

          return create.call(this, descriptor)
        }
      }
    }),
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return terrain && terrain.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  await page.waitForTimeout(3000) // tiles fade in
  const beforePng = await page.screenshot()
  const centre = `
    let sum = 0, count = 0
    for (let y = Math.floor(height * 0.6); y < Math.floor(height * 0.9); y += 4) for (let x = Math.floor(width * 0.2); x < Math.floor(width * 0.8); x += 4) { const i = (y * width + x) * 4; sum += (px[i] + px[i + 1] + px[i + 2]) / 3; count++ }
    return Math.round(sum / count)
  `
  const before = await analyse(page, beforePng, centre)
  const pipelinesBefore = await page.evaluate(() => {
    window.earth.terrainShadings.register({ name: 'darken', shade: ({ color }) => ({ color: color.mul(0.25) }) })

    return window.__pipelines.length
  })

  await page.waitForFunction(() => !window.earth.terrain.warmUps.pending, null, {
    timeout: 120_000,
    polling: 250,
  })
  await page.waitForTimeout(1000)
  const afterPng = await page.screenshot()

  writeFileSync(new URL('map-shading-after-draw.png', OUT), afterPng)
  const after = await analyse(page, afterPng, centre)
  const created = await page.evaluate(
    count => window.__pipelines.slice(count).filter(pipeline => pipeline.label.includes('MeshStandardNodeMaterial')),
    pipelinesBefore,
  )

  await page.close()
  results.push({
    check: 'terrain shading added after the first draw',
    before,
    after,
    synchronousTerrainPipelines: created.filter(pipeline => pipeline.name === 'createRenderPipeline').length,
    asynchronousTerrainPipelines: created.filter(pipeline => pipeline.name === 'createRenderPipelineAsync').length,
    errors,
  })
}

/**
 * Precomputed atmosphere textures (`<Atmosphere precomputedTextures>`): textures generated in one page and exported with
 * `atmosphere.exportTextures()` load in a second page instead of being generated, and draw the same sky and haze.
 */
export const precomputedAtmosphere = async () => {
  const query = '/?fixtures&stats=0&atmosphere=1&atmosphereBudget=Infinity&nocache'
  const ready = page =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        return terrain && terrain.tilesLoaded > 20 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && inspection?.atmosphere?.ready === true
      },
      null,
      { timeout: 240_000, polling: 500 },
    )
  const generated = await open(query)

  await ready(generated.page)
  await generated.page.waitForTimeout(3000) // overlays compose and tiles fade in
  const generatedPng = await generated.page.screenshot()
  const file = Buffer.from(
    await generated.page.evaluate(async () => {
      const bytes = new Uint8Array(await window.earth.atmosphere.exportTextures())
      let text = ''

      for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000))

      return btoa(text)
    }),
    'base64',
  )
  const generatedTiming = await generated.page.evaluate(() => ({ milliseconds: window.earth.atmosphere.generationTimeMilliseconds }))

  await generated.page.close()

  const loaded = await open(`${query}&precomputedAtmosphere=/precomputed-atmosphere.bin`, undefined, async page => {
    await page.route(
      url => url.pathname === '/precomputed-atmosphere.bin',
      route => route.fulfill({ body: file, contentType: 'application/octet-stream' }),
    )
  })

  await ready(loaded.page)
  await loaded.page.waitForTimeout(3000)
  const loadedPng = await loaded.page.screenshot()

  writeFileSync(new URL('map-precomputed-atmosphere.png', OUT), loadedPng)
  const atmosphere = await loaded.page.evaluate(() => ({
    fromPrecomputed: window.earth.atmosphere.loadedFromPrecomputed,
    milliseconds: window.earth.atmosphere.generationTimeMilliseconds,
    frames: window.earth.atmosphere.generationFrames,
  }))
  // Both screenshots in one canvas: the share of pixels that differ by more than a few levels.
  const comparison = await analysePair(loaded.page, generatedPng, loadedPng, atmosphereComparison())

  await loaded.page.close()
  results.push({
    check: 'precomputed atmosphere textures',
    fileBytes: file.length,
    generatedMilliseconds: Math.round(generatedTiming.milliseconds),
    loadedMilliseconds: Math.round(atmosphere.milliseconds),
    loadedFrames: atmosphere.frames,
    fromPrecomputed: atmosphere.fromPrecomputed,
    ...comparison,
    errors: [...generated.errors, ...loaded.errors],
  })
}

/** Height fog (`?fog=`) pooled in the relief fixture's lowlands at noon: lit white by the sky, the hill tops above it. */
export const heightFog = async () => {
  const { page, errors } = await open(
    '/?fixtures&terrain=dem-hills&map=relief&stats=0&atmosphereBudget=Infinity&camera=-90,0,0,6000,30,-12&date=2024-06-21T16:00:00Z&fog=300,3300,150',
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return terrain && terrain.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && inspection?.atmosphere?.ready === true
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(3000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL('map-height-fog.png', OUT), png)
  const stats = await analyse(
    page,
    png,
    `
    // The lower third is fog: bright and nearly grey. Fog turns no pixel black or invalid.
    let fog = 0, lower = 0, black = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r + g + b < 15) black++
      if (i / 4 / width > height * 2 / 3) {
        lower++
        if (Math.min(r, g, b) > 200 && Math.max(r, g, b) - Math.min(r, g, b) < 20) fog++
      }
    }
    return { fogShare: +(fog / lower).toFixed(3), blackShare: +(black / (px.length / 4)).toFixed(3) }
  `,
  )

  await page.close()
  results.push({ check: 'map with fixtures, height fog', ...stats, errors })
}
