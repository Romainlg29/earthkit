// Browser checks on real WebGPU (Chromium, SwiftShader adapter). Needs `pnpm dev` running.
// Frame times here measure a CPU rasteriser, not a GPU: correctness only.
// By default only the checks a change can reach run: see selection.mjs for the options (--list, --all, names).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { CoverageRecorder } from './coverage.mjs'
import { PENDING, checkRecord, emptyRecord, environmentHashes, selectChecks, writeRecord } from './selection.mjs'

const BASE = process.env.PLAYGROUND_URL ?? 'http://localhost:5173'
// Started first, so the coverage of this script's top level is complete
const recorder = await new CoverageRecorder({ origin: new URL(BASE).origin, scripts: [import.meta.filename] }).start()

// The pre-installed Playwright resolves through require (NODE_PATH), not ESM import.
const { chromium } = createRequire(import.meta.url)('playwright')

const OUT = new URL('../test-results/', import.meta.url)

/** Checks that threw (a timeout, a closed page): the run goes on without them, and assert-results.mjs fails them. */
const crashed = {}

/** Writes the results and the checks they cover: assert-results.mjs tells the checks a run skipped from missing ones. */
const writeResults = results => {
  writeFileSync(new URL('selection.json', OUT), JSON.stringify({ checks: [...selected.keys()], every: selected.size === CHECKS.length, crashed }, null, 2))
  writeFileSync(new URL('results.json', OUT), JSON.stringify(results, null, 2))
}

const results = []

const open = async (path, viewport = { width: 800, height: 600 }, beforeNavigation = null) => {
  const page = await browser.newPage({ viewport })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  if (beforeNavigation !== null) await beforeNavigation(page)

  await page.goto(BASE + path)

  return { page, errors }
}

/** Pixel statistics of a PNG, computed in the browser with a 2D canvas. */
const analyse = async (page, png, script) => {
  return page.evaluate(
    async ({ data, script }) => {
      const image = new Image()

      image.src = `data:image/png;base64,${data}`
      await image.decode()
      const canvas = document.createElement('canvas')

      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')

      context.drawImage(image, 0, 0)
      const { data: px } = context.getImageData(0, 0, image.width, image.height)

      // The script comes from this runner's own check files, to run in the page's scope
      // oxlint-disable-next-line typescript/no-implied-eval
      return new Function('px', 'width', 'height', script)(px, image.width, image.height)
    },
    { data: png.toString('base64'), script },
  )
}

const CENTROIDS = `
  const sum = { red: [0, 0, 0], blue: [0, 0, 0] }
  for (let i = 0; i < px.length; i += 4) {
    const x = (i / 4) % width, y = Math.floor(i / 4 / width)
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 150 && g < 80 && b < 80) { sum.red[0] += x; sum.red[1] += y; sum.red[2]++ }
    if (b > 150 && r < 80 && g < 80) { sum.blue[0] += x; sum.blue[1] += y; sum.blue[2]++ }
  }
  const c = s => s[2] === 0 ? null : [s[0] / s[2], s[1] / s[2], s[2]]
  return { red: c(sum.red), blue: c(sum.blue) }
`

const precision = async highPrecision => {
  const { page, errors } = await open(`/?test=precision&highPrecision=${highPrecision ? 1 : 0}`)

  await page.waitForFunction(() => (window.precision?.frames ?? 0) > 5, null, { timeout: 60_000 })
  const errorsPx = []
  const steps = []

  for (let step = 0; step < 6; step++) {
    if (step > 0) {
      await page.evaluate(() => window.precision.nudge(0.0005)) // 0.5 mm per step
      const target = await page.evaluate(() => window.precision.frames + 3)

      await page.waitForFunction(t => window.precision.frames >= t, target)
    }

    const png = await page.screenshot()

    if (step === 0) writeFileSync(new URL(`precision-${highPrecision ? 'on' : 'off'}.png`, OUT), png)

    const seen = await analyse(page, png, CENTROIDS)
    const expected = await page.evaluate(() => window.precision.expected())
    const error = c => (seen[c] === null ? Infinity : Math.hypot(seen[c][0] - expected[c][0], seen[c][1] - expected[c][1]))

    errorsPx.push(error('red'), error('blue'))
    steps.push({ seen, expected })
  }

  await page.close()
  const maxErrorPx = Math.max(...errorsPx)
  const separationPx = steps[0].expected.blue[0] - steps[0].expected.red[0]

  results.push({
    check: `precision, highPrecision ${highPrecision ? 'on' : 'off'}`,
    maxErrorPx: Number(maxErrorPx.toFixed(2)),
    separationPx: Number(separationPx.toFixed(1)),
    errors,
  })
}

const map = async (atmosphere, view = '3d') => {
  // SwiftShader rasterises on the CPU, so paced generation would take minutes: generate in one go.
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=${atmosphere ? 1 : 0}&atmosphereBudget=Infinity&view=${view}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain
      const atmosphereReady = inspection?.atmosphere === null || inspection?.atmosphere?.ready === true
      const settledView = inspection?.view.morph === (inspection?.view.mode === '2d' ? 1 : 0)

      return t && t.tilesLoaded > 20 && t.tilesDownloading === 0 && t.tilesParsing === 0 && atmosphereReady && settledView
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(3000) // overlays compose and tiles fade in
  const png = await page.screenshot()
  const name = `map${view === '2d' ? '-2d' : ''}-atmosphere-${atmosphere ? 'on' : 'off'}`

  writeFileSync(new URL(`${name}.png`, OUT), png)
  const inspection = await page.evaluate(() => window.earth.inspect())
  const stats = await analyse(
    page,
    png,
    `
    let green = 0, black = 0, sky = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (g > r + 20 && g > b + 20) green++
      if (r + g + b < 15) black++
      if (b > r + 15 && b > g) sky++
    }
    const n = px.length / 4
    return { greenShare: +(green / n).toFixed(3), blackShare: +(black / n).toFixed(3), blueSkyShare: +(sky / n).toFixed(3) }
  `,
  )

  await page.close()
  results.push({
    check: `map with fixtures, ${view === '3d' ? '' : `${view}, `}atmosphere ${atmosphere ? 'on' : 'off'}`,
    ...stats,
    view: inspection.view,
    tilesLoaded: inspection.terrain.tilesLoaded,
    tilesVisible: inspection.terrain.tilesVisible,
    errors,
  })
}

/**
 * The stand-in sky (on by default, `<Atmosphere standInSky={false}>` turns it off): an approximate sky and haze from the first frames, while the lookup
 * textures generate slowly, then faded into the real ones once they are ready.
 */
const standInSky = async () => {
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
  const comparison = await page.evaluate(
    async ({ first, second }) => {
      const decode = async data => {
        const image = new Image()

        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
        const context = canvas.getContext('2d')

        context.drawImage(image, 0, 0)

        return context.getImageData(0, 0, image.width, image.height).data
      }
      const [a, b] = [await decode(first), await decode(second)]
      let black = 0,
        difference = 0,
        realSky = 0,
        standInSky = 0
      const isSky = (px, i) => px[i + 2] > px[i] + 15 && px[i + 2] > px[i + 1]
      // The sky: the top tenth of the view, above the horizon whether the terrain has loaded or not.
      const skyEnd = Math.floor(a.length / 4 / 10) * 4

      for (let i = 0; i < a.length; i += 4) {
        if (i < skyEnd && isSky(a, i)) standInSky++

        if (isSky(b, i)) realSky++

        if (a[i] + a[i + 1] + a[i + 2] < 15) black++

        if (i < skyEnd) difference += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3
      }

      const n = a.length / 4

      return {
        standInTopBlueShare: +(standInSky / (skyEnd / 4)).toFixed(3),
        realBlueSkyShare: +(realSky / n).toFixed(3),
        standInBlackShare: +(black / n).toFixed(3),
        skyDifferenceLevels: +(difference / (skyEnd / 4)).toFixed(1),
      }
    },
    { first: standInPng.toString('base64'), second: realPng.toString('base64') },
  )

  await page.close()
  results.push({ check: 'stand-in sky', readyBefore: before.ready, shareBefore: before.share, ...comparison, errors })
}

/**
 * A terrain shading added once the tiles are on screen (`earth.terrainShadings.register`, as `<Water>` does): the tiles
 * keep their shader while the new one compiles in the background (`Terrain.warmUpShadings`), then take it over. Counts
 * the terrain pipelines created after the change, synchronously and asynchronously, and the darkening it applies.
 */
const shadingAfterDraw = async () => {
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
      const t = inspection?.terrain

      return t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0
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

  await page.waitForFunction(() => window.earth.terrain.shadingWarmUp === null && window.earth.terrain.retiredWarmUp === null, null, {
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
const precomputedAtmosphere = async () => {
  const query = '/?fixtures&stats=0&atmosphere=1&atmosphereBudget=Infinity&nocache'
  const ready = page =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const t = inspection?.terrain

        return t && t.tilesLoaded > 20 && t.tilesDownloading === 0 && t.tilesParsing === 0 && inspection?.atmosphere?.ready === true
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
  }))
  // Both screenshots in one canvas: the share of pixels that differ by more than a few levels.
  const comparison = await loaded.page.evaluate(
    async ({ first, second }) => {
      const decode = async data => {
        const image = new Image()

        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
        const context = canvas.getContext('2d')

        context.drawImage(image, 0, 0)

        return context.getImageData(0, 0, image.width, image.height).data
      }
      const [a, b] = [await decode(first), await decode(second)]
      let differing = 0,
        sky = 0

      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) differing++

        if (b[i + 2] > b[i] + 15 && b[i + 2] > b[i + 1]) sky++
      }

      return { differingShare: +(differing / (a.length / 4)).toFixed(4), blueSkyShare: +(sky / (a.length / 4)).toFixed(3) }
    },
    { first: generatedPng.toString('base64'), second: loadedPng.toString('base64') },
  )

  await loaded.page.close()
  results.push({
    check: 'precomputed atmosphere textures',
    fileBytes: file.length,
    generatedMilliseconds: Math.round(generatedTiming.milliseconds),
    loadedMilliseconds: Math.round(atmosphere.milliseconds),
    fromPrecomputed: atmosphere.fromPrecomputed,
    ...comparison,
    errors: [...generated.errors, ...loaded.errors],
  })
}

/** Height fog (`?fog=`) pooled in the relief fixture's lowlands at noon: lit white by the sky, the hill tops above it. */
const heightFog = async () => {
  const { page, errors } = await open(
    '/?fixtures&terrain=dem-hills&map=relief&stats=0&atmosphereBudget=Infinity&camera=-90,0,0,6000,30,-12&date=2024-06-21T16:00:00Z&fog=300,3300,150',
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain

      return t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0 && inspection?.atmosphere?.ready === true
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

/**
 * Light shafts (`?shafts`): under the clouds at sunset, looking towards the sun, the clouds shade the haze and the sky's
 * sunlit air. From 300 m up under an overcast (shaded wherever the clouds' pattern puts them), the same view without and with them, each built so from the start, in a small viewport
 * (twelve shadow reads per pixel are slow on the CPU rasteriser): with them, the haze over the ground comes out darker.
 */
const lightShafts = async () => {
  const shot = async (name, query) => {
    const { page, errors } = await open(
      `/?fixtures&example=clouds&atmosphereBudget=Infinity&date=2026-06-21T22:20:00Z&camera=-75,-3,300,100,293,2&cloudQuality=high&details=0${query}`,
      { width: 480, height: 300 },
    )

    await page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        // Overcast and still: the haze is shaded wherever the camera looks, whatever the clouds' pattern. The clouds leave the
        // atmosphere's overcast alone (`overcast: false`), which would grey the haze already and leave the shafts nothing.
        if (window.clouds && (window.clouds.state.windMetersPerSecond || window.clouds.state.coverage < 1 || window.clouds.state.overcast)) {
          window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 1, overcast: false })
        }

        return window.clouds && inspection?.atmosphere?.ready && terrain?.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
      },
      null,
      { timeout: 480_000, polling: 500 },
    )
    await page.waitForTimeout(3000)
    const png = await page.screenshot({ timeout: 240_000 })

    writeFileSync(new URL(`light-shafts-${name}.png`, OUT), png)
    const stats = await analyse(
      page,
      png,
      `
      // The haze over the ground, below the horizon.
      let sum = 0, count = 0, black = 0
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (px[i] + px[i + 1] + px[i + 2] < 15) black++
        if (y > height * 0.45 && y < height * 0.8) { sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; count++ }
      }
      return { luminance: sum / count, blackShare: black / (width * height) }
    `,
    )
    const sunShadows = await page.evaluate(() => window.earth.inspect().sunShadows)

    await page.close()

    return { ...stats, sunShadows, errors }
  }
  const without = await shot('off', '')
  const withShafts = await shot('on', '&shafts')

  results.push({
    check: 'light shafts under the clouds',
    withoutLuminance: +without.luminance.toFixed(1),
    withLuminance: +withShafts.luminance.toFixed(1),
    blackShare: +withShafts.blackShare.toFixed(3),
    sunShadows: withShafts.sunShadows,
    errors: [...without.errors, ...withShafts.errors],
  })
}

/** A MapLibre style (synthetic vector tiles: water, roads, places) draped through the GPU compositor. */
const vectorMap = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector${query}`)
  const warnings = []

  page.on('console', m => {
    if (m.type() === 'warning') warnings.push(m.text())
  })
  await page.waitForFunction(
    () => {
      const t = window.earth?.inspect()?.terrain

      return t && t.tilesLoaded > 20 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000) // remaining compositions and fades
  const png = await page.screenshot()

  writeFileSync(new URL(`map-vector-${name}.png`, OUT), png)
  const inspection = await page.evaluate(() => window.earth.inspect())
  const stats = await analyse(
    page,
    png,
    `
    // By hue, since the terrain is lit: water is blue, primary roads orange, land a warm grey.
    let water = 0, road = 0, land = 0, dark = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (b > r * 1.5 && b > g * 1.1 && b > 60) water++
      else if (r > b * 1.6 && r > g * 1.15 && r > 60) road++
      else if (r >= g && g >= b && r - b < 30 && r > 50) land++
      if (r + g + b < 60) dark++
    }
    const n = px.length / 4
    return { waterShare: +(water / n).toFixed(3), primaryRoadShare: +(road / n).toFixed(4), landShare: +(land / n).toFixed(3), darkShare: +(dark / n).toFixed(4) }
  `,
  )

  await page.close()
  results.push({
    check: `vector map style with fixtures, ${name}`,
    ...stats,
    tilesLoaded: inspection.terrain.tilesLoaded,
    imageryTilesCompositedTotal: inspection.terrain.imageryTilesCompositedTotal,
    errors,
    warnings,
  })
}

/** The attribution control: its DOM, its links, its compact mode, and a style's own attribution. */
const attribution = async () => {
  const read = page =>
    page.evaluate(() => {
      const element = document.querySelector('.earthkit-attribution')
      const button = element?.querySelector('button')
      const text = element?.querySelector('.earthkit-attribution-text')
      const links = [...(element?.querySelectorAll('a') ?? [])].map(a => ({ text: a.textContent, href: a.href, target: a.target, rel: a.rel }))
      const visible = node => node !== null && node !== undefined && node.getBoundingClientRect().width > 0
      const box = element?.getBoundingClientRect()

      return {
        present: element != null,
        text: text?.textContent ?? '',
        links,
        buttonVisible: visible(button),
        textVisible: visible(text),
        earthAttributions: window.earth?.getAttributions() ?? [],
        bottomRight: box ? { right: Math.round(innerWidth - box.right), bottom: Math.round(innerHeight - box.bottom) } : null,
      }
    })
  const waitForControl = (page, needle) =>
    page.waitForFunction(needle => document.querySelector('.earthkit-attribution-text')?.textContent.includes(needle), needle, { timeout: 120_000 })

  // Wide window: full text, no button
  const wide = await open('/?fixtures&stats=0&atmosphere=0', { width: 1000, height: 600 })

  await waitForControl(wide.page, 'OpenStreetMap')
  const wideState = await read(wide.page)

  // Narrow window: compact, the button expands it
  await wide.page.setViewportSize({ width: 400, height: 600 })
  await wide.page.waitForFunction(() => document.querySelector('.earthkit-attribution-toggle')?.getBoundingClientRect().width > 0, null, { timeout: 30_000 })
  const compactState = await read(wide.page)

  await wide.page.click('.earthkit-attribution-toggle')
  const expandedState = await read(wide.page)

  writeFileSync(new URL('attribution-compact-expanded.png', OUT), await wide.page.screenshot())
  await wide.page.close()

  // A style's source attribution arrives once the style has loaded
  const vector = await open('/?fixtures&stats=0&atmosphere=0&map=vector', { width: 1000, height: 600 })

  await waitForControl(vector.page, 'Fixture map')
  const vectorState = await read(vector.page)

  await vector.page.close()

  results.push({
    check: 'attribution control',
    wide: wideState,
    compact: compactState,
    expanded: expandedState,
    vector: vectorState,
    errors: [...wide.errors, ...vector.errors],
  })
}

/** The map controls: zoom, compass, view, scale, geolocate and fullscreen, on a desktop and on a phone-sized touch screen. */
const controls = async () => {
  const openIn = async (contextOptions, size) => {
    const context = await browser.newContext({ viewport: size, ...contextOptions })
    const page = await context.newPage()
    const errors = []

    page.on('console', m => {
      if (m.type() === 'error') errors.push(m.text())
    })
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(`${BASE}/?fixtures&stats=0&atmosphere=0`)
    await page.waitForFunction(() => window.earth?.camera.ready === true && document.querySelector('.map-control-button'), null, { timeout: 120_000 })

    return { page, context, errors }
  }
  const buttonSelector = label => `button[aria-label="${label}"]`
  const view = page => page.evaluate(() => ({ ...window.earth.camera.getView(), mode: window.earth.view.mode }))
  // Idle includes loading: terrain tiles arriving under the centre change the zoom, which is measured from the ground
  const settle = page =>
    page.waitForFunction(() => !window.earth.camera.animating && !window.earth.view.transitioning && window.earth.idle, null, { timeout: 120_000 })

  // Desktop, with a position to find
  const desktop = await openIn({ permissions: ['geolocation'], geolocation: { longitude: -90, latitude: 0.02, accuracy: 60 } }, { width: 1000, height: 640 })
  const { page } = desktop
  const result = {}

  result.labels = await page.evaluate(() => [...document.querySelectorAll('.map-corner button')].map(b => b.getAttribute('aria-label')))
  result.corner = await page.evaluate(() => {
    const box = document.querySelector('.map-corner-top-right').getBoundingClientRect()

    return { right: Math.round(innerWidth - box.right), top: Math.round(box.top) }
  })

  await settle(page)
  const startZoom = (await view(page)).zoom

  await page.click(buttonSelector('Zoom in'))
  await settle(page)
  result.zoomInDelta = (await view(page)).zoom - startZoom
  await page.click(buttonSelector('Zoom out'))
  await page.click(buttonSelector('Zoom out'))
  await settle(page)
  result.zoomOutDelta = (await view(page)).zoom - startZoom

  await page.evaluate(() => window.earth.camera.jumpTo({ headingDegrees: 45, pitchDegrees: -50 }))
  await page.waitForFunction(() => document.querySelector('.map-compass-needle')?.style.transform.includes('rotateZ(-45'), null, { timeout: 10_000 })
  result.compassTurned = await page.evaluate(() => document.querySelector('.map-compass-needle').style.transform)
  await page.click(buttonSelector('Reset bearing to north and look straight down'))
  await settle(page)
  const reset = await view(page)

  result.resetHeading = reset.headingDegrees
  result.resetPitch = reset.pitchDegrees

  result.scaleText = await page.evaluate(() => document.querySelector('.map-scale')?.textContent ?? null)
  result.scaleWidth = await page.evaluate(() => document.querySelector('.map-scale')?.getBoundingClientRect().width ?? 0)
  const scaleBefore = result.scaleText

  await page.click(buttonSelector('Zoom in'))
  await page.click(buttonSelector('Zoom in'))
  await settle(page)
  await page.waitForFunction(before => document.querySelector('.map-scale')?.textContent !== before, scaleBefore, { timeout: 10_000 })
  result.scaleAfterZoom = await page.evaluate(() => document.querySelector('.map-scale').textContent)

  await page.click(buttonSelector('Switch to the flat map'))
  await settle(page)
  result.flat = { mode: (await view(page)).mode, text: await page.textContent(buttonSelector('Switch to the globe')) }
  await page.click(buttonSelector('Switch to the globe'))
  await settle(page)
  result.globe = { mode: (await view(page)).mode, text: await page.textContent(buttonSelector('Switch to the flat map')) }

  // A press on a control is not a click on the map
  await page.evaluate(() => {
    window.mapClicks = 0
    window.earth.addEventListener('click', () => window.mapClicks++)
  })
  await page.click(buttonSelector('Zoom out'))
  result.mapClicksFromControls = await page.evaluate(() => window.mapClicks)

  // Geolocate: follows the user, dot on the map, a second press stops
  await page.click(buttonSelector('Show my location'))
  await page.waitForFunction(() => document.querySelector('.map-user-dot') !== null, null, { timeout: 20_000 })
  await settle(page)
  const found = await view(page)

  result.geolocate = {
    longitude: found.center[0],
    latitude: found.center[1],
    pressed: await page.getAttribute('.map-control-button[aria-label="Stop following my location"]', 'aria-pressed'),
    circle: await page.evaluate(() => document.querySelector('.map-accuracy-circle') !== null),
  }
  await page.click(buttonSelector('Stop following my location'))
  result.geolocate.dotAfterStop = await page.evaluate(() => document.querySelector('.map-user-dot') !== null)
  writeFileSync(new URL('controls-desktop.png', OUT), await page.screenshot())

  // Fullscreen (a user gesture is needed, a click is one)
  await page.click(buttonSelector('Enter fullscreen'))
  await page.waitForFunction(
    () =>
      document.fullscreenElement !== null ||
      (() => {
        const target = document.querySelector('canvas')?.parentElement

        return target?.style.position === 'fixed'
      })(),
    null,
    { timeout: 10_000 },
  )
  result.fullscreen = await page.evaluate(() => ({
    native: document.fullscreenElement !== null,
    pseudo: (() => {
      const target = document.querySelector('canvas')?.parentElement

      return target?.style.position === 'fixed'
    })(),
    pressed: document.querySelector('button[aria-label="Exit fullscreen"]')?.getAttribute('aria-pressed'),
  }))
  await page.click(buttonSelector('Exit fullscreen'))
  await page.waitForFunction(
    () =>
      document.fullscreenElement === null &&
      !(() => {
        const target = document.querySelector('canvas')?.parentElement

        return target?.style.position === 'fixed'
      })(),
    null,
    { timeout: 10_000 },
  )
  result.fullscreenExited = true
  await desktop.context.close()

  // A phone: touch, 390 × 700. Buttons are 44 pixels and a tap works
  const phone = await openIn({ isMobile: true, hasTouch: true, deviceScaleFactor: 3 }, { width: 390, height: 700 })

  result.phone = await phone.page.evaluate(() => {
    const sizes = [...document.querySelectorAll('.map-corner button')].map(b =>
      Math.round(Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)),
    )
    const inside = [...document.querySelectorAll('.map-corner')].every(c => {
      const r = c.getBoundingClientRect()

      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    })

    return { sizes, inside }
  })
  await settle(phone.page)
  const phoneStart = (await view(phone.page)).zoom

  await phone.page.tap(buttonSelector('Zoom in'))
  await settle(phone.page)
  result.phone.zoomInDelta = (await view(phone.page)).zoom - phoneStart
  writeFileSync(new URL('controls-phone.png', OUT), await phone.page.screenshot())
  await phone.context.close()

  results.push({ check: 'map controls', ...result, errors: [...desktop.errors, ...phone.errors] })
}

const LAKE_COLOURS = `
  // Lakes start blue (the style's colour) and turn pink once their tiles change and are redrawn.
  let blue = 0, pink = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (b > r * 1.5 && b > g * 1.1 && b > 60) blue++
    else if (r > g * 1.8 && b > g * 1.2 && r > 80) pink++
  }
  const n = px.length / 4
  return { blueShare: +(blue / n).toFixed(4), pinkShare: +(pink / n).toFixed(4) }
`

/**
 * `MapStyleSource.invalidate`: the fixture server recolours the lakes, the page invalidates their bounds, and
 * the redrawn regions show the new colour. Screenshots taken while regions redraw must never lose the lakes
 * (no frame of missing texture): every region keeps its old texture until the new one is drawn over it.
 */
const vectorInvalidate = async () => {
  const setWaterColor = value => fetch(`${BASE}/fixtures/vector-live/water-color?value=${encodeURIComponent(value)}`)

  await setWaterColor('')
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&map=vector&test=invalidate')
  const settled = () =>
    page.waitForFunction(
      () => {
        const t = window.earth?.inspect()?.terrain

        return (
          t &&
          t.tilesLoaded > 20 &&
          t.tilesDownloading === 0 &&
          t.tilesParsing === 0 &&
          t.imageryCompositionsPending === 0 &&
          t.imageryRecompositionsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 200 },
    )

  await settled()
  await page.waitForTimeout(4000) // remaining compositions and fades
  const beforePng = await page.screenshot()

  writeFileSync(new URL('map-vector-invalidate-before.png', OUT), beforePng)
  const before = await analyse(page, beforePng, LAKE_COLOURS)
  const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

  await setWaterColor('#e0457b')
  // In the same task as the call, so no frame runs between: regions marked, and regions held in total.
  const { pendingAfterCall, regionsHeld } = await page.evaluate(() => {
    window.mapStyleSource.invalidate({ westDegrees: 138.4, southDegrees: 35.3, eastDegrees: 139.1, northDegrees: 35.65 })
    const overlays = [...window.mapStyleSource.overlays] // protected, read for the check only

    return {
      pendingAfterCall: window.earth.inspect().terrain.imageryRecompositionsPending,
      regionsHeld: overlays.reduce((sum, overlay) => sum + overlay.regionTextures.regions.size, 0),
    }
  })
  const during = []
  const startMilliseconds = Date.now()

  while (Date.now() - startMilliseconds < 120_000) {
    const pending = await page.evaluate(() => window.earth.inspect().terrain.imageryRecompositionsPending)
    const shares = await analyse(page, await page.screenshot(), LAKE_COLOURS)

    during.push({ ...shares, pending })
    if (pending === 0) break
  }

  await settled()
  await page.waitForTimeout(1000)
  const afterPng = await page.screenshot()

  writeFileSync(new URL('map-vector-invalidate-after.png', OUT), afterPng)
  const after = await analyse(page, afterPng, LAKE_COLOURS)
  const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

  await page.close()
  await setWaterColor('')
  const lakeShares = during.map(frame => frame.blueShare + frame.pinkShare)

  results.push({
    check: 'vector map style with fixtures, invalidate',
    before,
    after,
    pendingAfterCall,
    regionsHeld,
    framesDuringRedraw: during.length,
    minimumLakeShareDuringRedraw: Math.min(...lakeShares),
    regionsRedrawn: composedAfter - composedBefore,
    errors,
  })
}

/**
 * The runtime style API on fixture tiles: a paint change recolours the lakes, hiding the layer removes them, and
 * feature-state highlights one lake through an added layer, by redrawing regions without processing tiles again.
 */
const vectorStyleRuntime = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&map=vector')
  const settled = () =>
    page.waitForFunction(
      () => {
        const t = window.earth?.inspect()?.terrain

        return (
          t &&
          t.tilesLoaded > 20 &&
          t.tilesDownloading === 0 &&
          t.tilesParsing === 0 &&
          t.imageryCompositionsPending === 0 &&
          t.imageryRecompositionsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 100 },
    )
  const shot = async name => {
    await settled()
    await page.waitForTimeout(1500) // tile fades
    const png = await page.screenshot()

    writeFileSync(new URL(`map-vector-style-${name}.png`, OUT), png)

    return analyse(page, png, LAKE_COLOURS)
  }
  // Waits for the change to reach the regions: pending recompositions appear, then settle
  const change = async script => {
    const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)
    const startMilliseconds = await page.evaluate(script)

    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 30_000, polling: 'raf' }).catch(() => {})
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, { timeout: 120_000, polling: 'raf' })
    const settledMilliseconds = await page.evaluate(start => performance.now() - start, startMilliseconds)
    const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

    return { settledMilliseconds, regionsRedrawn: composedAfter - composedBefore }
  }

  await settled()
  const before = await shot('before')
  const recolour = await change(() => {
    window.mapStyleSource.setPaintProperty('water', 'fill-color', '#e0457b')

    return performance.now()
  })
  const recoloured = await shot('recoloured')

  await change(() => {
    window.mapStyleSource.setLayerVisibility('water', false)

    return performance.now()
  })
  const hidden = await shot('hidden')

  await change(() => {
    const source = window.mapStyleSource

    source.setLayerVisibility('water', true)
    source.setPaintProperty('water', 'fill-color', '#5fa8e8')
    source.addLayer(
      {
        id: 'water-hover',
        type: 'fill',
        source: 'fixture',
        'source-layer': 'water',
        paint: { 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#e0457b', 'rgba(0, 0, 0, 0)'] },
      },
      'road-casing',
    )

    return performance.now()
  })
  const restored = await shot('restored')

  // Hover: Lake Kawaguchi (id 1) only
  // Counts tiles sent for processing from here (the backend is protected, wrapped for the check only)
  await page.evaluate(() => {
    window.tilesProcessed = 0
    for (const overlay of window.mapStyleSource.overlays) {
      const backend = overlay.backend
      const processTile = backend.processTile.bind(backend)

      backend.processTile = (...args) => {
        window.tilesProcessed++

        return processTile(...args)
      }
    }
  })
  const hover = await change(() => {
    window.mapStyleSource.setFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }, { hover: true })

    return performance.now()
  })
  const hovered = await shot('hover')
  const featureState = await page.evaluate(() => window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }))
  const tilesProcessedDuringHover = await page.evaluate(() => window.tilesProcessed)

  await page.close()
  results.push({
    check: 'vector map style with fixtures, runtime style',
    before,
    recoloured,
    hidden,
    restored,
    hovered,
    recolour,
    hover,
    featureState,
    tilesProcessedDuringHover,
    errors,
  })
}

/**
 * Feature querying and layer events on fixture tiles (`?hover`): `queryRenderedFeatures` at the screen position of
 * a lake and of a road returns them, a real mouse click reaches a layer `click` listener with the lake, hovering
 * the lake sets its feature-state (it turns pink) and the pointer cursor, leaving clears both, and a whole-screen
 * query and `querySourceFeatures` list the lakes.
 */
const featureQueries = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&map=vector&hover')
  const settled = () =>
    page.waitForFunction(
      () => {
        const t = window.earth?.inspect()?.terrain

        return (
          t &&
          t.tilesLoaded > 20 &&
          t.tilesDownloading === 0 &&
          t.tilesParsing === 0 &&
          t.imageryCompositionsPending === 0 &&
          t.imageryRecompositionsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 200 },
    )

  await settled()
  await page.waitForTimeout(3000) // tile fades
  const lakeShare = async name => {
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, { timeout: 120_000, polling: 'raf' })
    await page.waitForTimeout(500)
    const png = await page.screenshot()

    writeFileSync(new URL(`map-vector-query-${name}.png`, OUT), png)

    return analyse(page, png, LAKE_COLOURS)
  }
  const before = await lakeShare('before')
  // Screen positions of a point of Lake Kawaguchi (id 1) and of East Road 6, on the terrain
  const screenOf = (longitudeDegrees, latitudeDegrees) =>
    page.evaluate(
      ([longitudeDegrees, latitudeDegrees]) => {
        const heightMeters = window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees]) ?? 0

        return window.earth.project([longitudeDegrees, latitudeDegrees, heightMeters])
      },
      [longitudeDegrees, latitudeDegrees],
    )
  const lake = await screenOf(138.76, 35.515)
  const road = await screenOf(138.6, 35.3575)
  const lakeQuery = await page.evaluate(
    async screen =>
      (await window.earth.queryRenderedFeatures(screen)).map(feature => ({
        layer: feature.layer.id,
        id: feature.id ?? null,
        name: feature.properties.name ?? null,
        geometry: feature.geometry.type,
      })),
    lake,
  )
  const roadQuery = await page.evaluate(
    async screen =>
      (await window.earth.queryRenderedFeatures(screen, { tolerancePixels: 3 })).map(feature => ({
        layer: feature.layer.id,
        name: feature.properties.name ?? null,
      })),
    road,
  )

  await page.mouse.click(lake.xPixels, lake.yPixels)
  await page.waitForFunction(() => (window.layerClicks?.length ?? 0) > 0, null, { timeout: 30_000 }).catch(() => {})
  const clicked = await page.evaluate(() =>
    (window.layerClicks ?? []).map(features => features.map(feature => ({ layer: feature.layer.id, id: feature.id ?? null }))),
  )

  // The click left the pointer on the lake: it is hovered
  await page
    .waitForFunction(() => window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }).hover === true, null, { timeout: 30_000 })
    .catch(() => {})
  await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 10_000, polling: 'raf' }).catch(() => {})
  const hovered = await lakeShare('hover')
  const hover = await page.evaluate(() => ({
    state: window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }),
    cursor: window.earth.pointerEventsElement?.style.cursor ?? null,
    entered: (window.hoveredFeatures ?? []).map(feature => feature.id),
  }))

  // Leave the lake for a spot with no lake and no road
  await page.mouse.move(5, 5)
  await page
    .waitForFunction(() => window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }).hover === false, null, { timeout: 30_000 })
    .catch(() => {})
  await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 10_000, polling: 'raf' }).catch(() => {})
  const left = await lakeShare('left')
  const leave = await page.evaluate(() => ({
    state: window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }),
    cursor: window.earth.pointerEventsElement?.style.cursor ?? null,
    entered: (window.hoveredFeatures ?? []).map(feature => feature.id),
  }))
  const screenLakes = await page.evaluate(async () =>
    [...new Set((await window.earth.queryRenderedFeatures(undefined, { layers: ['water'] })).map(feature => feature.id))].sort(),
  )
  const sourceLakes = await page.evaluate(async () =>
    [...new Set((await window.mapStyleSource.querySourceFeatures('fixture', { sourceLayer: 'water' })).map(feature => feature.id))].sort(),
  )
  // Timing of a point query on the CPU rasteriser's machine (worker round trip and hit test), for the record
  const queryMilliseconds = await page.evaluate(async screen => {
    const start = performance.now()

    for (let index = 0; index < 20; index++) await window.earth.queryRenderedFeatures(screen)

    return +((performance.now() - start) / 20).toFixed(2)
  }, lake)

  await page.close()
  results.push({
    check: 'vector map style with fixtures, feature queries and layer events',
    lake: { screen: lake, features: lakeQuery },
    road: { screen: road, features: roadQuery },
    clicked,
    before,
    hovered,
    left,
    hover,
    leave,
    screenLakes,
    sourceLakes,
    queryMilliseconds,
    errors,
  })
}

const PATTERN_COLOURS = `
  // By hue, since the terrain is lit: the sprite's green checks (background), dark and light blue stripes
  // (lakes), red dashes (primary roads), and the runtime image's magenta, then yellow, hatch (Lake Motosu).
  let green = 0, darkBlue = 0, lightBlue = 0, red = 0, magenta = 0, yellow = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (g > r * 1.2 && g > b * 1.3 && g > 40) green++
    else if (b > r * 2.5 && b > g * 1.6 && b > 60) darkBlue++
    else if (b > r * 1.25 && g > r * 1.1 && b >= g && b > 90) lightBlue++
    else if (r > g * 2.5 && r > b * 2.5 && r > 60) red++
    else if (r > g * 1.8 && b > g * 1.8 && r > 50 && b > 50) magenta++
    else if (r > b * 2 && g > b * 2 && r > 70 && g > 70) yellow++
  }
  const n = px.length / 4
  const share = count => +(count / n).toFixed(4)
  return { meadowShare: share(green), darkBlueShare: share(darkBlue), lightBlueShare: share(lightBlue), redShare: share(red), magentaShare: share(magenta), yellowShare: share(yellow) }
`

/**
 * Sprite patterns: `background-pattern`, `fill-pattern` and `line-pattern` from the fixture sprite, then an
 * image the sprite lacks (reported through `onStyleImageMissing`) added with `addImage` and replaced with
 * `updateImage`, each redrawing the lake that uses it.
 */
const vectorPatterns = async (name, query) => {
  // Above Lake Motosu and Lake Kawaguchi, looking down.
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=patterns&camera=138.68,35.47,0,40000,0,-80${query}`)
  const settled = () =>
    page.waitForFunction(
      () => {
        const t = window.earth?.inspect()?.terrain

        return (
          t &&
          t.tilesLoaded > 20 &&
          t.tilesDownloading === 0 &&
          t.tilesParsing === 0 &&
          t.imageryCompositionsPending === 0 &&
          t.imageryRecompositionsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await settled()
  await page.waitForTimeout(4000) // remaining compositions and fades
  const beforePng = await page.screenshot()

  writeFileSync(new URL(`map-vector-patterns-${name}.png`, OUT), beforePng)
  const sprite = await analyse(page, beforePng, PATTERN_COLOURS)
  const missing = await page.evaluate(() => window.styleImagesMissing ?? [])
  const hatch = rgb =>
    `{ width: 8, height: 8, data: new Uint8Array(Array.from({ length: 64 }, (_, i) => ((i % 8) + Math.floor(i / 8)) % 4 < 2 ? [${rgb}, 255] : [20, 20, 20, 255]).flat()) }`

  await page.evaluate(`window.mapStyleSource.addImage('hatch', ${hatch('230, 40, 220')})`)
  await page.waitForTimeout(500)
  await settled()
  await page.waitForTimeout(1500)
  const addedPng = await page.screenshot()

  writeFileSync(new URL(`map-vector-patterns-${name}-added.png`, OUT), addedPng)
  const added = await analyse(page, addedPng, PATTERN_COLOURS)
  const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

  await page.evaluate(`window.mapStyleSource.updateImage('hatch', ${hatch('240, 220, 30')})`)
  await page.waitForTimeout(500)
  await settled()
  await page.waitForTimeout(1500)
  const updatedPng = await page.screenshot()

  writeFileSync(new URL(`map-vector-patterns-${name}-updated.png`, OUT), updatedPng)
  const updated = await analyse(page, updatedPng, PATTERN_COLOURS)
  const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)
  const inspection = await page.evaluate(() => window.earth.inspect())

  await page.close()
  results.push({
    check: `vector map style with fixtures, patterns, ${name}`,
    sprite,
    missing,
    added,
    updated,
    regionsRedrawnByUpdate: composedAfter - composedBefore,
    tilesLoaded: inspection.terrain.tilesLoaded,
    errors,
  })
}

/** earth.camera on fixture terrain: unproject / project / queryTerrainElevation, events, and getView through the morph. */
const cameraAndEvents = async () => {
  // Over the fixture's highest hill (3.9 km), so terrain and ellipsoid differ.
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&camera=-89.6,0.3,3800,40000,-40,-30')

  // The `load` event: the first view is loaded and composed.
  await page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  const globe = await page.evaluate(() => {
    const earth = window.earth
    const camera = earth.camera
    const samples = []

    for (const [xPixels, yPixels] of [
      [400, 300],
      [200, 450],
      [650, 500],
      [400, 150],
    ]) {
      const position = earth.unproject({ xPixels, yPixels })

      if (position === null) {
        samples.push({ xPixels, yPixels, position })
        continue
      }

      const back = earth.project(position)
      const elevation = earth.queryTerrainElevation(position)
      // Reverse trip: a point on the terrain, to the screen and back.
      const onTerrain = [position[0], position[1], elevation]
      const screen = earth.project(onTerrain)
      const again = earth.unproject(screen)
      const distance = again === null ? Infinity : camera.toScenePosition(onTerrain).distanceTo(camera.toScenePosition(again))

      samples.push({
        xPixels,
        yPixels,
        position,
        projectErrorPixels: Math.hypot(back.xPixels - xPixels, back.yPixels - yPixels),
        elevationErrorMeters: elevation === null ? Infinity : Math.abs(elevation - position[2]),
        roundTripMeters: distance,
      })
    }

    return { view: camera.getView(), bounds: camera.getBounds(), samples }
  })

  writeFileSync(new URL('camera-3d.png', OUT), await page.screenshot())
  // Look straight down before the morph: the morph anchors on the ellipsoid, so with relief under a
  // pitched camera the screen centre would move by the relief's parallax.
  // Until the jump's own move has ended: `idle` can still be true from before it, and a move still running when the
  // morph starts would take the morph's `movestart`.
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const ended = () => {
          window.earth.removeEventListener('moveend', ended)
          resolve()
        }

        window.earth.addEventListener('moveend', ended)
        window.earth.camera.jumpTo({ pitchDegrees: -90 })
      }),
  )
  await page.waitForFunction(() => window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  const topDownView = await page.evaluate(() => window.earth.camera.getView())

  await page.evaluate(() => {
    window.cameraEvents = []
    for (const type of ['movestart', 'moveend', 'idle']) window.earth.addEventListener(type, () => window.cameraEvents.push(type))

    window.setView('2d')
  })
  await page.waitForFunction(() => window.earth.inspect().view.morph === 1 && window.cameraEvents.includes('idle'), null, { timeout: 240_000, polling: 500 })
  const flat = await page.evaluate(() => {
    const earth = window.earth
    const samples = []

    for (const [xPixels, yPixels] of [
      [400, 300],
      [100, 500],
      [700, 100],
    ]) {
      const position = earth.unproject({ xPixels, yPixels })
      const back = position === null ? null : earth.project(position)

      samples.push({ position, projectErrorPixels: back === null ? Infinity : Math.hypot(back.xPixels - xPixels, back.yPixels - yPixels) })
    }

    return { view: earth.camera.getView(), events: window.cameraEvents, samples }
  })

  writeFileSync(new URL('camera-2d.png', OUT), await page.screenshot())
  await page.close()
  const worst = (samples, key) => Math.max(...samples.map(sample => sample[key] ?? Infinity))

  results.push({
    check: 'camera and events with fixtures',
    globeView: globe.view,
    topDownView,
    globeBounds: globe.bounds,
    worstProjectErrorPixels: worst(globe.samples, 'projectErrorPixels'),
    worstElevationErrorMeters: worst(globe.samples, 'elevationErrorMeters'),
    worstRoundTripMeters: worst(globe.samples, 'roundTripMeters'),
    flatView: flat.view,
    worstFlatProjectErrorPixels: worst(flat.samples, 'projectErrorPixels'),
    morphEvents: flat.events,
    errors,
  })
}

/** Anchored HTML on the fixture terrain's highest hill: alignment while moving, horizon, terrain, an app popup, drag. */
const anchors = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&anchors&camera=-90,0,3900,40000,-40,-30')

  await page.waitForFunction(() => window.earth?.inspect().loaded === true && window.anchors?.peak?.visibility === 'visible', null, {
    timeout: 240_000,
    polling: 500,
  })
  // Terrain heights are read a few times a second: let the finest tiles' height arrive.
  await page.waitForTimeout(1500)
  const initial = await page.evaluate(() => {
    const { peak, buried } = window.anchors
    const pin = peak.element.querySelector('button')

    return {
      peakHeightMeters: peak.getPosition()[2],
      peakVisibility: peak.visibility,
      buriedVisibility: buried.visibility,
      buriedOpacity: getComputedStyle(buried.element).opacity,
      buriedText: buried.element.textContent,
      peakIsButton: pin !== null,
      peakLabel: pin?.getAttribute('aria-label'),
      peakClassName: peak.element.className,
      stylesheetsInjected: document.head.querySelectorAll('style[data-earthkit-styles]').length,
    }
  })

  writeFileSync(new URL('anchors.png', OUT), await page.screenshot())

  // Turn the camera every frame; at the end of each earth.update (after the anchors place themselves, in the
  // frame that draws), compare the pin's tip with where earth.project puts its position.
  const moving = await page.evaluate(async () => {
    const earth = window.earth
    const peak = window.anchors.peak
    const errorsPixels = []
    const domErrorsPixels = []
    const xs = []
    const ys = []
    const check = () => {
      if (peak.visibility === 'hidden') return

      const projected = earth.project(peak.geographicPosition)
      const [x, y] = peak.element.style.transform.match(/-?[\d.]+/g).map(Number)

      errorsPixels.push(Math.hypot(x - projected.xPixels, y - projected.yPixels))
      xs.push(x)
      ys.push(y)
      const box = peak.element.getBoundingClientRect()
      const canvas = document.querySelector('canvas').getBoundingClientRect()

      domErrorsPixels.push(Math.hypot(box.left + box.width / 2 - canvas.left - projected.xPixels, box.bottom - canvas.top - projected.yPixels))
    }

    earth.addEventListener('update', check)
    const start = earth.camera.getView()

    // Around a point beside the peak, so the pin travels across the screen.
    for (let frame = 0; frame < 40; frame++) {
      earth.camera.jumpTo({ center: [-89.98 + frame * 0.0012, 0.02], headingDegrees: start.headingDegrees + frame * 2, pitchDegrees: -30 - frame * 0.5 })
      await new Promise(resolve => requestAnimationFrame(resolve))
    }

    await new Promise(resolve => requestAnimationFrame(resolve))
    earth.removeEventListener('update', check)

    return {
      frames: errorsPixels.length,
      travelPixels: Math.hypot(xs.at(-1) - xs[0], ys.at(-1) - ys[0]),
      maximumTransformErrorPixels: Math.max(...errorsPixels),
      maximumElementErrorPixels: Math.max(...domErrorsPixels),
    }
  })

  // From the far side of the globe the peak is behind the horizon.
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [90, 0], zoom: 1, pitchDegrees: -90, headingDegrees: 0 }))
  await page.waitForFunction(() => window.anchors.peak.visibility === 'hidden', null, { timeout: 30_000 })
  const behindHorizon = await page.evaluate(() => ({
    visibility: window.anchors.peak.visibility,
    cssVisibility: getComputedStyle(window.anchors.peak.element).visibility,
  }))

  // Back over the hill: click the pin, the app's popup (one more anchor) shows beside it; a second click closes it.
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-90, 0], zoom: 10, pitchDegrees: -60, headingDegrees: -40 }))
  await page.waitForFunction(() => window.anchors.peak.visibility === 'visible', null, { timeout: 30_000 })
  await page.waitForTimeout(500)
  await page.click('button[aria-label="Fixture peak"]')
  await page.waitForFunction(() => window.anchors.popup?.visibility === 'visible', null, { timeout: 10_000 })
  await page.waitForTimeout(300)
  const popup = await page.evaluate(() => {
    const element = document.querySelector('.demo-popup')
    const box = element.getBoundingClientRect()
    const pin = window.anchors.peak.element.getBoundingClientRect()

    return {
      text: element.textContent,
      // Above the pin, centred on it.
      gapAbovePinPixels: pin.top - box.bottom,
      centreOffsetPixels: Math.abs(box.left + box.width / 2 - (pin.left + pin.width / 2)),
    }
  })

  writeFileSync(new URL('anchors-popup.png', OUT), await page.screenshot())

  // Controlled popups, one selected at a time: clicking another pin moves the selection, not clears it.
  const openPopups = () => page.evaluate(() => [...document.querySelectorAll('.demo-popup')].map(element => element.textContent.trim()))

  await page.click('button[aria-label="Place east"]')
  await page.waitForFunction(() => window.selectedPlace === 'east' && document.querySelectorAll('.demo-popup').length === 1, null, { timeout: 10_000 })
  const afterFirst = { selected: await page.evaluate(() => window.selectedPlace), open: await openPopups() }

  await page.click('button[aria-label="Place west"]')
  await page.waitForTimeout(300)
  const afterSecond = { selected: await page.evaluate(() => window.selectedPlace), open: await openPopups() }

  await page.click('button[aria-label="Place west"]')
  await page.waitForTimeout(300)
  const afterThird = { selected: await page.evaluate(() => window.selectedPlace), open: await openPopups() }
  const selection = { afterFirst, afterSecond, afterThird }

  // Drag the orange pin 80 pixels to the right: it moves, the map does not.
  const viewBefore = await page.evaluate(() => window.earth.camera.getView())
  const handle = await page.$('button[aria-label="Draggable pin"]')
  const start = await handle.boundingBox()

  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= 8; step++) await page.mouse.move(start.x + start.width / 2 + step * 10, start.y + start.height / 2)

  await page.mouse.up()
  await page.waitForTimeout(300)
  const drag = await page.evaluate(before => {
    const after = window.earth.camera.getView()
    const dragged = window.anchors.draggable

    return {
      dragEnds: window.dragEnds?.length ?? 0,
      cameraMovedMeters: Math.hypot(after.center[0] - before.center[0], after.center[1] - before.center[1]) * 111_000,
      position: dragged.getPosition(),
      endPosition: window.dragEnds?.at(-1) ?? null,
    }
  }, viewBefore)
  const end = await handle.boundingBox()

  await page.close()

  // Under StrictMode (every effect twice): one root per anchor, content in place, no React errors.
  const strict = await open('/?fixtures&stats=0&atmosphere=0&anchors&strict&camera=-90,0,3900,40000,-40,-30')

  await strict.page.waitForFunction(() => window.earth?.inspect().loaded === true && window.anchors?.peak?.visibility === 'visible', null, {
    timeout: 240_000,
    polling: 500,
  })
  await strict.page.waitForTimeout(500)
  const strictBefore = await strict.page.evaluate(() => ({
    anchorElements: document.querySelectorAll('[data-earthkit-anchor]').length,
    pins: document.querySelectorAll('button.demo-pin').length,
    buriedText: window.anchors.buried.element.textContent,
  }))

  await strict.page.click('button[aria-label="Fixture peak"]')
  await strict.page.waitForFunction(() => window.anchors.popup?.visibility === 'visible', null, { timeout: 10_000 })
  const strictMode = await strict.page.evaluate(() => ({ popupText: document.querySelector('.demo-popup')?.textContent ?? '' }))

  await strict.page.close()
  results.push({
    check: 'anchors with fixtures',
    ...initial,
    ...moving,
    behindHorizon,
    popup,
    drag: { ...drag, movedPixels: end.x - start.x },
    strictMode: { ...strictBefore, ...strictMode, errors: strict.errors },
    selection,
    errors,
  })
}

/**
 * Camera animations and pointer events on fixture terrain: flyTo Tokyo → Paris in 3D and in 2D ends at the
 * requested view, user input stops a flight, fitBounds fits, and a click reports the position under it.
 */
const cameraAnimations = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0')

  await page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  const PARIS = { center: [2.35, 48.86], zoom: 11, headingDegrees: 20 }
  const fly = pitchDegrees =>
    page.evaluate(
      async ({ target }) => {
        const earth = window.earth

        earth.camera.jumpTo({ center: [139.69, 35.69], zoom: 10, headingDegrees: 0, pitchDegrees: -90 })
        const events = []
        const listeners = ['movestart', 'zoomstart', 'zoomend', 'rotatestart', 'rotateend', 'moveend'].map(type => {
          const listener = () => events.push(type)

          earth.addEventListener(type, listener)

          return [type, listener]
        })
        let lowestZoom = Infinity
        const sample = () => (lowestZoom = Math.min(lowestZoom, earth.camera.getView().zoom))

        earth.addEventListener('move', sample)
        const startMilliseconds = performance.now()
        const completed = await earth.camera.flyTo(target, { durationSeconds: 4, essential: true })
        const seconds = (performance.now() - startMilliseconds) / 1000
        const endView = earth.camera.getView()

        // The frame after the last one, so moveend has fired. Frames can be 400 ms apart on SwiftShader: wait for it
        // (up to 3 s) rather than a fixed delay.
        if (!events.includes('moveend')) {
          await new Promise(resolve => {
            const done = () => {
              clearTimeout(timer)
              earth.removeEventListener('moveend', done)
              resolve()
            }
            const timer = setTimeout(done, 3000)

            earth.addEventListener('moveend', done)
          })
        }

        earth.removeEventListener('move', sample)
        for (const [type, listener] of listeners) earth.removeEventListener(type, listener)

        return { completed, seconds, lowestZoom, view: endView, settledView: earth.camera.getView(), events }
      },
      { target: { ...PARIS, pitchDegrees } },
    )
  const globe = await fly(-50)

  writeFileSync(new URL('fly-to-paris-3d.png', OUT), await page.screenshot())

  // User input stops a flight where it is.
  const interrupted = await page.evaluate(() => {
    window.flight = window.earth.camera.flyTo({ center: [-89.6, 0.3], zoom: 9 }, { durationSeconds: 20, essential: true })

    return true
  })

  await page.waitForTimeout(1500)
  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, -200)
  const flightCompleted = await page.evaluate(() => Promise.race([window.flight, new Promise(resolve => setTimeout(() => resolve('still running'), 3000))]))

  // fitBounds: the box's corners land inside the padding.
  const fit = await page.evaluate(async () => {
    const earth = window.earth
    const bounds = { westDegrees: -91, southDegrees: -0.5, eastDegrees: -88.5, northDegrees: 1.2 }
    const completed = await earth.camera.fitBounds(bounds, { paddingPixels: 40, pitchDegrees: -90, durationSeconds: 1, essential: true })
    const corners = [
      [-91, -0.5],
      [-88.5, -0.5],
      [-88.5, 1.2],
      [-91, 1.2],
    ].map(([longitudeDegrees, latitudeDegrees]) => earth.project([longitudeDegrees, latitudeDegrees]))

    return { completed, corners }
  })

  // A click at the centre after jumping over the fixture's hill reports the hill under it.
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-89.6, 0.3], zoom: 12, headingDegrees: 0, pitchDegrees: -60 }))
  const stateLog = []
  const logState = setInterval(async () => {
    stateLog.push(
      await page
        .evaluate(() => {
          const i = window.earth.inspect()

          return JSON.stringify({
            idle: i.idle,
            animating: window.earth.camera.animating,
            terrain: i.terrain,
            zoom: i.camera?.zoom,
            x: window.camera.position.x,
          })
        })
        .catch(e => String(e)),
    )
  }, 15_000)

  try {
    await page.waitForFunction(() => window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  } catch (error) {
    console.error(stateLog.join('\n'))

    throw error
  } finally {
    clearInterval(logState)
  }

  // Again, now that the terrain under the centre is loaded at full detail.
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-89.6, 0.3] }))
  await page.waitForFunction(() => window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  await page.evaluate(() => {
    window.pointerEvents = []
    for (const type of ['click', 'pointermove']) {
      window.earth.addEventListener(type, event => window.pointerEvents.push({ type, screen: event.screen, geographic: event.geographic }))
    }
  })
  await page.mouse.move(400, 300)
  await page.mouse.click(400, 300)
  // A drag is not a click.
  await page.mouse.move(200, 200)
  await page.mouse.down()
  await page.mouse.move(260, 230, { steps: 5 })
  await page.mouse.up()
  const pointer = await page.evaluate(() => ({
    events: window.pointerEvents,
    elevation: window.earth.queryTerrainElevation([-89.6, 0.3]),
  }))

  writeFileSync(new URL('click-on-terrain.png', OUT), await page.screenshot())

  // The same flight on the flat map.
  await page.evaluate(() => window.setView('2d'))
  // Settled, so the flight's first frame is a fresh movestart.
  await page.waitForFunction(() => window.earth.inspect().view.morph === 1 && window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  const flat = await fly(-90)

  writeFileSync(new URL('fly-to-paris-2d.png', OUT), await page.screenshot())
  await page.close()

  const clicks = pointer.events.filter(event => event.type === 'click')

  results.push({
    check: 'camera animations and pointer events with fixtures',
    globe,
    flat,
    target: PARIS,
    interrupted,
    flightCompleted,
    fit,
    clicks,
    pointerMoves: pointer.events.filter(event => event.type === 'pointermove').length,
    elevationAtCenter: pointer.elevation,
    errors,
  })
}

const afterburner = async plume => {
  const { page, errors } = await open(`/?test=afterburner&fixtures&plume=${plume ? 1 : 0}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain

      return t && t.tilesLoaded > 10 && t.tilesDownloading === 0 && t.tilesParsing === 0 && inspection?.atmosphere?.skylightOnCpu === true
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000) // overlays compose, tiles fade in, the burner lights
  const png = await page.screenshot()

  writeFileSync(new URL(`afterburner-${plume ? 'on' : 'off'}.png`, OUT), png)
  const illuminance = await page.evaluate(() => window.afterburnerDemo.compareIlluminance())
  const lighting = await page.evaluate(() => window.afterburnerDemo.lighting)
  const stats = await analyse(
    page,
    png,
    `
    let sky = 0, black = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r + g + b < 15) black++
      if (b > r + 15 && b > g) sky++
    }
    const n = px.length / 4
    return { blueSkyShare: +(sky / n).toFixed(3), blackShare: +(black / n).toFixed(3), png: Array.from(px) }
  `,
  )

  await page.close()
  const relative = illuminance.cpu.map((value, index) => Math.abs(value - illuminance.gpu[index]) / Math.max(Math.abs(illuminance.gpu[index]), 1e-9))

  return {
    stats,
    result: {
      check: `afterburner over terrain, plume ${plume ? 'on' : 'off'}`,
      blueSkyShare: stats.blueSkyShare,
      blackShare: stats.blackShare,
      illuminanceCpuVsGpuMaxRelativeError: +Math.max(...relative).toFixed(4),
      illuminance,
      lighting,
      errors,
    },
  }
}

const afterburnerChecks = async () => {
  const off = await afterburner(false)
  const on = await afterburner(true)
  // Pixels the plume changed, and how much it brightened them
  let brighter = 0,
    changed = 0

  for (let i = 0; i < on.stats.png.length; i += 4) {
    const a = on.stats.png[i] + on.stats.png[i + 1] + on.stats.png[i + 2]
    const b = off.stats.png[i] + off.stats.png[i + 1] + off.stats.png[i + 2]

    if (Math.abs(a - b) > 30) changed++

    if (a - b > 90) brighter++
  }

  const n = on.stats.png.length / 4

  on.result.plumeChangedShare = +(changed / n).toFixed(4)
  on.result.plumeBrightenedShare = +(brighter / n).toFixed(4)
  results.push(off.result, on.result)
}

/** Orange pixels of the `?sdf` shape, and the colour at given screen points. */
const SDF_PIXELS = `
  let orange = 0, below = 0, black = 0
  const { belowY, points } = window.__sdfProbe
  for (let i = 0; i < px.length; i += 4) {
    const y = Math.floor(i / 4 / width)
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 150 && g > 40 && g < 150 && b < 110 && r > g + 60) { orange++; if (y > belowY) below++ }
    if (r + g + b < 15) black++
  }
  const sample = ([x, y]) => { const i = (Math.round(y) * width + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2]] }
  const n = px.length / 4
  return { orangeShare: +(orange / n).toFixed(4), orangeBelowGround: below, blackShare: +(black / n).toFixed(3), samples: points.map(sample) }
`

/**
 * The example plugin (`src/sdf/`, `?sdf`): a raymarched shape on the fixture peak, its lower half buried. Checks
 * it renders, the terrain hides the buried part (depth is written), the atmosphere hazes it with distance, it
 * stays on its spot and is not black on the flat map, and WebGL2 matches.
 */
const sdfShapes = async (name, query, { distanceMeters = 6000, pitchDegrees = -15, view = '3d' } = {}) => {
  const { page, errors } = await open(
    `/?fixtures&stats=0&sdf&atmosphereBudget=Infinity&date=2026-11-22T21:00:00Z&camera=-90,0,3900,${distanceMeters},-40,${pitchDegrees}${query}`,
  )

  await page.waitForFunction(() => window.earth?.inspect().loaded === true && (window.earth.inspect().atmosphere?.ready ?? true), null, {
    timeout: 240_000,
    polling: 500,
  })
  if (view === '2d') {
    await page.evaluate(() => window.setView('2d'))
    await page.waitForFunction(() => window.earth.inspect().view.morph === 1 && window.earth.inspect().idle, null, { timeout: 120_000, polling: 500 })
  }

  await page.waitForTimeout(2500)
  const probe = await page.evaluate(() => {
    const earth = window.earth
    const at = heightMeters => earth.project([-90, 0, heightMeters])
    const centre = at(4050) // on the sphere, above the ground
    const base = at(3000) // the capsule's buried end

    window.__sdfProbe = {
      belowY: (at(3900).yPixels + base.yPixels) / 2 + 3,
      points: [
        [centre.xPixels, centre.yPixels],
        [400, 20],
      ],
    }

    return { centre, base, plugins: earth.inspect().plugins }
  })
  const png = await page.screenshot()

  writeFileSync(new URL(`sdf-shapes-${name}.png`, OUT), png)
  const stats = await analyse(page, png, SDF_PIXELS)

  await page.close()
  results.push({ check: `sdf shapes plugin, ${name}`, ...stats, centreVisible: probe.centre.visible, plugin: probe.plugins['sdf-shapes'], errors })
}

/** Magenta glow pixels, and the two stripe blues of the `?glow` example layers, with samples at given points. */
const STYLE_LAYER_PIXELS = `
  let magenta = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 110 && b > 80 && r > g + 60 && b > g + 40) magenta++
  }
  const sample = ([x, y]) => { const i = (Math.round(y) * width + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2]] }
  // Striped lakes: both stripe blues are present (a plain lake is neither), and they alternate along rows.
  const { points } = window.__styleLayerProbe
  let dark = 0, light = 0, changes = 0
  for (let y = 0; y < height; y += 4) {
    let previous = null
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      // The map is dimmed by its terrain lighting: light stripes about (65, 97, 127), dark ones (0, 40, 98).
      const kind = b > 110 && g > 80 && r > 40 && b > r + 40 ? 'light' : b > 80 && r < 30 && g < 60 ? 'dark' : null
      if (kind === 'light') light++
      if (kind === 'dark') dark++
      if (kind !== null && previous !== null && kind !== previous) changes++
      previous = kind
    }
  }
  const n = px.length / 4
  return { magentaShare: +(magenta / n).toFixed(4), samples: points.map(sample), stripeDarkShare: +((dark * 4) / n).toFixed(4), stripeLightShare: +((light * 4) / n).toFixed(4), stripeChanges: changes }
`

/**
 * The style layer type examples (`src/styleLayers/`, `?glow`): a glow around primary roads only (worker module,
 * offscreen maximum blending) and striped lakes (built-in fill, own shader). `late` installs the plugins after
 * the style loaded, then removes them: the layers appear and disappear without fetching tiles again.
 */
const styleLayerTypes = async (name, query, { late = false } = {}) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&glow${late ? '=late' : ''}&camera=138.75,35.45,0,15000,0,-90${query}`)
  const tileRequests = []

  page.context().on('request', request => {
    if (request.url().includes('/fixtures/vector/')) tileRequests.push(request.url())
  })
  const settle = async () => {
    await page.waitForFunction(() => window.earth?.inspect().loaded === true && window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, {
      timeout: 240_000,
      polling: 500,
    })
    await page.waitForTimeout(2500)
  }
  // After a plugin change: the worker answers, then every region redraws in place.
  const settleRedraw = async () => {
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 60_000, polling: 50 })
    await settle()
  }

  await settle()
  const probe = await page.evaluate(() => {
    const project = (longitudeDegrees, latitudeDegrees) => window.earth.project([longitudeDegrees, latitudeDegrees])
    // North Road 7 (primary) and North Road 8 (minor) at 35.45°: 12 px east of each.
    const primary = project(138.77 - 0.02 * (0.1 / 0.35), 35.45)
    const minor = project(138.82 - 0.02 * (0.1 / 0.35), 35.45)

    window.__styleLayerProbe = {
      points: [
        [primary.xPixels + 12, primary.yPixels],
        [minor.xPixels + 12, minor.yPixels],
      ],
    }

    return { primary, minor }
  })
  const measure = async label => {
    const png = await page.screenshot()

    writeFileSync(new URL(`style-layer-types-${name}${label}.png`, OUT), png)

    return analyse(page, png, STYLE_LAYER_PIXELS)
  }
  const result = { check: `style layer types, ${name}`, probe, errors }

  if (late) {
    result.before = await measure('-before')
    const requestsBefore = tileRequests.length

    await page.evaluate(() => {
      for (const plugin of window.styleLayerTypePlugins) window.earth.addPlugin(plugin)
    })
    await settleRedraw()
    result.added = await measure('-added')
    await page.evaluate(() => {
      for (const plugin of window.styleLayerTypePlugins) window.earth.removePlugin(plugin)
    })
    await settleRedraw()
    result.removed = await measure('-removed')
    result.tileRequestsAfterLoad = tileRequests.length - requestsBefore
  } else {
    Object.assign(result, await measure(''))
    result.layerTypes = await page.evaluate(() => [...window.earth.styleLayerTypes.values()].map(definition => definition.type))
  }

  await page.close()
  results.push(result)
}

/** Brightness of the corners against a point above the centre that the vignette leaves alone, and magenta glow pixels. */
const EFFECT_PIXELS = `
  const brightness = (x0, y0, size) => {
    let sum = 0
    for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) { const i = (y * width + x) * 4; sum += px[i] + px[i + 1] + px[i + 2] }
    return sum / (size * size * 3)
  }
  const corners = (brightness(0, 0, 40) + brightness(width - 40, 0, 40) + brightness(0, height - 80, 40) + brightness(width - 40, height - 80, 40)) / 4
  const reference = brightness(width / 2 + 40, 130, 40)
  let magenta = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 110 && b > 80 && r > g + 60 && b > g + 40) magenta++
  }
  const sample = ([x, y]) => { const i = (Math.round(y) * width + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2]] }
  return { corners: +corners.toFixed(2), reference: +reference.toFixed(2), cornerRatio: +(corners / Math.max(reference, 1)).toFixed(3), magentaShare: +(magenta / (px.length / 4)).toFixed(4), samples: window.__effectProbe.points.map(sample) }
`

/**
 * The render pass and draped layer examples (`src/effects/`, `?effects=late`): a vignette in the display stage
 * and a highlight lift in the radiance stage, and a selection glow draped above the imagery. The plugins are
 * installed at runtime, the selection moves, then they are removed: the output rebuilds and the glow redraws
 * only around the old and new place.
 */
const renderPassesAndDrapedLayers = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&effects=late&atmosphereBudget=Infinity&date=2026-11-22T18:00:00Z&camera=-90,0,0,20000,0,-90${query}`)
  const settle = async () => {
    await page.waitForFunction(
      () =>
        window.earth?.inspect().loaded === true &&
        (window.earth.inspect().atmosphere?.ready ?? true) &&
        window.earth.inspect().terrain.imageryRecompositionsPending === 0 &&
        window.earth.inspect().terrain.imageryCompositionsPending === 0,
      null,
      { timeout: 240_000, polling: 250 },
    )
    await page.waitForTimeout(2500)
  }
  const first = [-90, 0]
  const second = [-89.95, 0.01]
  const measure = async label => {
    await page.evaluate(
      ([first, second]) => {
        const at = position => {
          const projected = window.earth.project([position[0], position[1], window.earth.queryTerrainElevation(position) ?? 0])

          return [projected.xPixels, projected.yPixels]
        }

        window.__effectProbe = { points: [at(first), at(second)] }
      },
      [first, second],
    )
    const png = await page.screenshot()

    writeFileSync(new URL(`effects-${name.replaceAll(' ', '-')}-${label}.png`, OUT), png)
    const stats = await analyse(page, png, EFFECT_PIXELS)
    const inspection = await page.evaluate(() => {
      const i = window.earth.inspect()

      return { renderPasses: i.renderPasses, drapedLayers: i.drapedLayers }
    })

    return { ...stats, ...inspection }
  }

  await settle()
  const result = { check: `render passes and draped layers, ${name}`, errors }

  result.plain = await measure('plain')
  await page.evaluate(() => {
    window.earth.addPlugin(window.effectPlugins.vignette)
    window.earth.addPlugin(window.effectPlugins.selectionGlow)
  })
  await settle()
  result.installed = await measure('installed')
  // Selecting redraws only the regions around the place: count them as they are marked.
  result.pendingAfterSelect = await page.evaluate(first => {
    window.effectPlugins.selectionGlow.select(first)

    return new Promise(resolve => requestAnimationFrame(() => resolve(window.earth.inspect().terrain.imageryRecompositionsPending)))
  }, first)
  await settle()
  result.selected = await measure('selected')
  await page.evaluate(second => window.effectPlugins.selectionGlow.select(second), second)
  await settle()
  result.moved = await measure('moved')
  await page.evaluate(() => {
    window.earth.removePlugin(window.effectPlugins.selectionGlow)
    window.earth.removePlugin(window.effectPlugins.vignette)
  })
  await settle()
  result.removed = await measure('removed')
  await page.close()
  results.push(result)
}

/**
 * Screen-space labels (`?map=labels`: a dense grid of towns): no two placed labels overlap, no text repeats at one
 * place, labels near the centre keep their size whatever the pitch, and the draped mode draws none on the screen.
 * `map` 'vector' is the plain fixture style, where road names show.
 */
const screenSymbols = async (name, query, map = 'labels') => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphereBudget=Infinity&map=${map}${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain
      const atmosphereReady = inspection?.atmosphere === null || inspection?.atmosphere?.ready === true
      const settledView = inspection?.view.morph === (inspection?.view.mode === '2d' ? 1 : 0)

      return t && t.tilesLoaded > 20 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0 && atmosphereReady && settledView
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  // Labels settle: tiles loaded, heights read, no fade running.
  let previous = ''

  for (let attempt = 0; attempt < 40; attempt++) {
    await page.waitForTimeout(1000)
    const state = await page.evaluate(() => {
      const s = window.earth.inspect().terrain.symbols ?? { labelsShown: 0, elevationsPending: 0, tilesRequested: 0, tilesDrawn: 0 }

      return JSON.stringify([
        s.labelsShown,
        s.elevationsPending,
        s.tilesRequested,
        s.tilesDrawn,
        window.earth.terrain.getScreenLabels().filter(l => l.opacity < 1).length,
      ])
    })

    if (state === previous && JSON.parse(state)[1] === 0 && JSON.parse(state)[4] === 0) break

    previous = state
  }

  const png = await page.screenshot()

  writeFileSync(new URL(`map-labels-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), png)
  const result = await page.evaluate(() => {
    const symbols = window.earth.inspect().terrain.symbols
    const labels = window.earth.terrain.getScreenLabels()
    const width = window.innerWidth
    const height = window.innerHeight
    const colliding = labels.filter(l => !l.ignorePlacement && !l.allowOverlap)
    // Road names collide glyph by glyph; a pixel of slack: boxes that touch are not an overlap.
    const meets = (a, b) => a[0] < b[2] - 1 && b[0] < a[2] - 1 && a[1] < b[3] - 1 && b[1] < a[3] - 1
    let overlaps = 0

    for (let i = 0; i < colliding.length; i++) {
      for (let j = i + 1; j < colliding.length; j++) {
        const [a, b] = [colliding[i].collisionBoxes ?? [colliding[i].box], colliding[j].collisionBoxes ?? [colliding[j].box]]

        if (a.some(boxA => b.some(boxB => meets(boxA, boxB)))) overlaps++
      }
    }

    // Road names read left to right: no glyph turned past a quarter turn from the horizontal, beyond the slack
    // that keeps a name on a vertical road from turning back and forth (a tenth of its length, about 6°).
    const roads = labels.filter(l => l.glyphAnglesRadians !== null)
    const upsideDown = roads.filter(l => l.glyphAnglesRadians.some(angle => Math.cos(angle) < -0.2)).length
    let duplicates = 0

    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        if (labels[i].text === labels[j].text && Math.hypot(labels[i].xPixels - labels[j].xPixels, labels[i].yPixels - labels[j].yPixels) < 24) duplicates++
      }
    }

    // Box height (text size plus padding) of the towns nearest the centre of the screen.
    const central = labels
      .filter(l => l.text.startsWith('Town') && Math.hypot(l.xPixels - width / 2, l.yPixels - height / 2) < 150)
      .map(l => l.box[3] - l.box[1])
      .sort((a, b) => a - b)

    return {
      labelsShown: labels.length,
      towns: labels.filter(l => l.text.startsWith('Town')).length,
      // Variable anchors: a town whose box is no longer centred on its point.
      townsBesideTheirPoint: labels.filter(
        l => l.text.startsWith('Town') && Math.abs((l.box[0] + l.box[2]) / 2 - l.xPixels) + Math.abs((l.box[1] + l.box[3]) / 2 - l.yPixels) > 4,
      ).length,
      roadNames: roads.length,
      // Places: an icon's box and its text's (collisionBoxes of 2), the icon at the point.
      iconLabels: labels.filter(l => l.glyphAnglesRadians === null && l.collisionBoxes?.length === 2).length,
      roadNamesUpsideDown: upsideDown,
      overlaps,
      duplicates,
      centralBoxHeightPixels: central.length > 0 ? +central[Math.floor(central.length / 2)].toFixed(1) : null,
      onScreen: labels.every(l => l.box[2] > 0 && l.box[0] < width && l.box[3] > 0 && l.box[1] < height),
      inspection: symbols,
    }
  })

  // A feature query at a label shown on the screen answers its town (labels facing the viewer hit by their box).
  result.queryAtLabel = await page.evaluate(async () => {
    const label = window.earth.terrain.getScreenLabels().find(l => l.text.startsWith('Town'))

    if (label === undefined) return null

    const features = await window.earth.queryRenderedFeatures({ xPixels: label.xPixels, yPixels: label.yPixels }, { layers: ['town-label'] })

    return { text: label.text, names: features.map(feature => feature.properties.name) }
  })
  // Dark text with a white halo: pixels of the text colour (#4a3b22) on the lit ground.
  const stats = await analyse(
    page,
    png,
    `
    let text = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r < 110 && r > g && g > b && r - b > 15 && r - b < 60) text++
    }
    // The pin's red and the summit's blue SDF disc.
    let red = 0, blue = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r > 150 && g < 80 && b < 80) red++
      if (b > 150 && r < 80 && g < 120) blue++
    }
    return { textShare: +(text / (px.length / 4)).toFixed(4), redPixels: red, bluePixels: blue }
  `,
  )

  await page.close()
  results.push({ check: `screen-space labels, ${name}`, ...result, ...stats, errors })
}

/** Neon green text and magenta outline pixels of the symbol effect example, and the standard town text colour. */
const NEON_PIXELS = `
  let green = 0, magenta = 0, standard = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    // Thin strokes blend with the ground: green dominates rather than being pure.
    if (g > 200 && g > r + 50 && g > b + 90) green++
    if (r > 180 && b > 140 && g < 110) magenta++
    if (r < 110 && r > g && g > b && r - b > 15 && r - b < 60) standard++
  }
  const share = count => +(count / (px.length / 4)).toFixed(4)
  return { greenShare: share(green), magentaShare: share(magenta), standardShare: share(standard) }
`

/**
 * The symbol effect example (`src/symbolEffects/`, `?map=labels&neon=late`): the town labels name the `neon` effect in
 * their metadata. Before its plugin is installed they draw the standard look (one warning names the missing effect);
 * installed at runtime, they turn neon with no tile processed again; removed, they are standard again.
 */
const symbolEffects = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=labels&neon=late&camera=138.74,35.36,0,40000,0,-30${query}`)
  const warnings = []

  page.on('console', message => {
    if (message.type() === 'warning' && message.text().includes('symbol effect')) warnings.push(message.text())
  })
  const settle = async () => {
    await page.waitForFunction(
      () => {
        const t = window.earth?.inspect().terrain

        return (
          t &&
          t.tilesLoaded > 20 &&
          t.tilesDownloading === 0 &&
          t.tilesParsing === 0 &&
          t.imageryCompositionsPending === 0 &&
          (t.symbols?.labelsShown ?? 0) > 0 &&
          t.symbols.elevationsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 500 },
    )
    await page.waitForTimeout(1500)
  }
  const measure = async label => {
    const png = await page.screenshot()

    writeFileSync(new URL(`symbol-effects-${name.replaceAll(' ', '-')}-${label}.png`, OUT), png)
    const stats = await analyse(page, png, NEON_PIXELS)
    const labels = await page.evaluate(() => window.earth.terrain.getScreenLabels().filter(l => l.text.startsWith('Town')).length)

    return { ...stats, towns: labels }
  }

  await settle()
  const result = { check: `symbol effects, ${name}`, errors }

  result.before = await measure('before')
  // Tiles processed from here: installing the effect must not process any again.
  await page.evaluate(() => {
    window.__processed = 0
    for (const overlay of window.mapStyleSource.overlays) {
      const backend = overlay.backend // protected, wrapped for the check only
      const processTile = backend.processTile.bind(backend)

      backend.processTile = (...args) => {
        window.__processed++

        return processTile(...args)
      }
    }

    window.earth.addPlugin(window.neonLabelsPlugin)
  })
  await settle()
  result.installed = await measure('installed')
  result.tilesProcessedOnInstall = await page.evaluate(() => window.__processed)
  await page.evaluate(() => window.earth.removePlugin(window.neonLabelsPlugin))
  await settle()
  result.removed = await measure('removed')
  result.warnings = warnings
  await page.close()
  results.push(result)
}

/**
 * Place names in other scripts (`?map=scripts`): every name shows, reported in reading order, with text pixels
 * inside its box. Shaping and order are unit-tested (test/scripts.test.ts); the screenshot shows them drawn.
 */
const scriptLabels = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphereBudget=Infinity&map=scripts${query}`)

  await page.waitForFunction(
    () => {
      const t = window.earth?.inspect()?.terrain

      return t && t.tilesLoaded > 20 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  let previous = ''

  for (let attempt = 0; attempt < 40; attempt++) {
    await page.waitForTimeout(1000)
    const state = await page.evaluate(() => {
      const s = window.earth.inspect().terrain.symbols ?? { labelsShown: 0, elevationsPending: 0 }

      return JSON.stringify([s.labelsShown, s.elevationsPending, window.earth.terrain.getScreenLabels().filter(l => l.opacity < 1).length])
    })

    if (state === previous && JSON.parse(state)[1] === 0 && JSON.parse(state)[2] === 0) break

    previous = state
  }

  const png = await page.screenshot()

  writeFileSync(new URL(`map-scripts-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), png)
  const labels = await page.evaluate(() =>
    window.earth.terrain
      .getScreenLabels()
      // Anything outside ASCII, the control characters included
      // oxlint-disable-next-line no-control-regex
      .filter(l => /[^\x00-\x7F]/.test(l.text))
      .map(l => ({ text: l.text, box: l.box.map(Math.round), heightOverWidth: +((l.box[3] - l.box[1]) / (l.box[2] - l.box[0])).toFixed(2) })),
  )
  // Text-colour pixels inside each label's box.
  const inBoxes = await analyse(
    page,
    png,
    `
    const boxes = ${JSON.stringify(labels.map(l => l.box))}
    return boxes.map(([left, top, right, bottom]) => {
      let count = 0
      for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) {
        for (let x = Math.max(0, left); x < Math.min(width, right); x++) {
          const i = (y * width + x) * 4
          const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
          if (r < 110 && r > g && g > b && r - b > 15 && r - b < 60) count++
        }
      }
      return count
    })
  `,
  )

  await page.close()
  results.push({
    check: `script labels, ${name}`,
    labels: labels.map((l, index) => ({ ...l, textPixels: inBoxes[index] })),
    errors,
  })
}

const BUILDING_PIXELS = `
  // Red buildings (roofs bright, walls darker), the blue glass tower blended over the ground, and the courtyard's
  // middle (the screen centre in the top-down view).
  let red = 0, blue = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 40 && r - g > 40 && r - b > 40) red++
    if (b - r > 20 && b - g > 10) blue++
  }
  const at = (x, y) => { const i = (Math.round(y) * width + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2]] }
  return { redShare: +(red / (px.length / 4)).toFixed(4), blueShare: +(blue / (px.length / 4)).toFixed(4), center: at(width / 2, height / 2) }
`

/**
 * 3D buildings (`?map=buildings`): the fixture block on the 3900 m peak plateau, across the corner of four tiles.
 * Checks that they stand on the terrain (each building's elevation read from it), and counts red and blue pixels.
 */
const buildings = async (name, query, { settle = true } = {}) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphereBudget=Infinity&map=buildings${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain
      const atmosphereReady = inspection?.atmosphere === null || inspection?.atmosphere?.ready === true
      const settledView = inspection?.view.morph === (inspection?.view.mode === '2d' ? 1 : 0)

      return (
        t &&
        t.tilesLoaded > 20 &&
        t.tilesDownloading === 0 &&
        t.tilesParsing === 0 &&
        t.imageryCompositionsPending === 0 &&
        atmosphereReady &&
        settledView &&
        inspection.idle
      )
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  if (settle) await page.waitForTimeout(1500)

  const png = await page.screenshot()

  writeFileSync(new URL(`map-buildings-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), png)
  const result = await page.evaluate(() => {
    const inspection = window.earth.inspect().terrain.extrusions
    // Protected state, read for the check only: the elevation each drawn building stands at.
    const overlay = [...window.mapStyleSource.overlays][0]
    const tiles = overlay.extrusions === null ? [] : [...overlay.extrusions.tiles.values()].filter(tile => tile.drawn && tile.attributes !== null)
    const elevations = tiles.flatMap(tile => {
      const array = tile.attributes.elevation.array

      return Array.from(tile.extrusions.buildingVertexStarts.slice(0, -1), start => array[start])
    })
    const ground = window.earth.terrain.sampleElevation(-Math.PI / 2, 0)

    return {
      inspection,
      tileZooms: [...new Set(tiles.map(tile => tile.request.zoom))].sort(),
      lowestElevation: elevations.length === 0 ? null : Math.min(...elevations),
      highestElevation: elevations.length === 0 ? null : Math.max(...elevations),
      groundAtCenter: ground,
    }
  })
  const stats = await analyse(page, png, BUILDING_PIXELS)

  await page.close()
  results.push({ check: `3d buildings, ${name}`, ...result, ...stats, errors })
}

const GEOJSON_PIXELS = `
  // The ?geojson example, by hue (the terrain is lit dimly): a magenta area, a red-to-cyan route, green clusters.
  let magenta = 0, magentaX = 0, green = 0, red = 0, cyan = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 50 && b > 50 && g < r * 0.45 && g < b * 0.45) { magenta++; magentaX += (i / 4) % width }
    else if (g > 50 && g > r * 2 && g > b * 2) green++
    else if (r > 50 && g < r * 0.3 && b < r * 0.3) red++
    else if (g > 50 && b > 60 && r < g * 0.3) cyan++
  }
  const n = px.length / 4
  return { magentaShare: +(magenta / n).toFixed(4), magentaCentreX: magenta === 0 ? null : +(magentaX / magenta / width).toFixed(3), greenShare: +(green / n).toFixed(4), redShare: +(red / n).toFixed(4), cyanShare: +(cyan / n).toFixed(4) }
`

/** Earth, Terrain, Imagery and a plugin mounted, unmounted and mounted again (under StrictMode with `&strict`): each vanilla instance is disposed once. */
const lifecycle = async (name, query) => {
  const { page, errors } = await open(`/?test=lifecycle${query}`)
  const loaded = () =>
    page.waitForFunction(() => window.earth?.inspect().terrain?.tilesLoaded > 0 && window.lifecycle.imagery() !== null, null, {
      timeout: 240_000,
      polling: 500,
    })
  const mounted = () =>
    page.evaluate(() => ({
      terrain: window.earth.terrain !== null,
      imageryOnTerrain: window.lifecycle.imagery() === null ? 0 : 1,
      plugins: window.earth.plugins.size,
      disposals: window.lifecycle.disposals(),
    }))

  await loaded()
  const first = await mounted()

  await page.evaluate(() => window.lifecycle.setMounted(false))
  await page.waitForFunction(() => window.lifecycle.disposals().some(entry => entry.kind === 'Earth'), null, { timeout: 10_000 }).catch(() => {})
  await page.waitForTimeout(300)
  const unmounted = await page.evaluate(() => ({ disposals: window.lifecycle.disposals(), imagery: window.lifecycle.imagery() }))

  await page.evaluate(() => window.lifecycle.setMounted(true))
  await loaded()
  const second = await mounted()

  await page.close()
  results.push({ check: `lifecycle, ${name}`, first, unmounted, second, errors })
}

/** Two maps side by side, each with a component outside its canvas and one inside it: both read one Earth per map. */
const provider = async () => {
  const { page, errors } = await open('/?test=provider', { width: 1000, height: 500 })

  await page.waitForFunction(() => window.providerTest.earths.every(map => map.outside && map.inside) && window.providerTest.earths.length === 2, null, {
    timeout: 240_000,
    polling: 500,
  })
  await page
    .waitForFunction(() => window.providerTest.earths.every(map => map.inside.inspect().terrain?.tilesLoaded > 0), null, { timeout: 240_000, polling: 500 })
    .catch(() => {})
  const result = await page.evaluate(() => {
    const [first, second] = window.providerTest.earths

    return {
      sameInstanceEachSide: first.outside === first.inside && second.outside === second.inside,
      twoInstances: first.inside !== second.inside,
      scenes: [first, second].map(map => map.inside.parent !== null),
      scenesDiffer: first.inside.parent !== second.inside.parent,
      tilesLoaded: [first, second].map(map => map.inside.inspect().terrain?.tilesLoaded ?? 0),
      missingProviderMessage: window.providerTest.missingProviderMessage,
    }
  })

  await page.close()
  results.push({ check: 'provider', ...result, errors: errors.filter(message => !message.includes('<Earth> must sit inside <EarthProvider>')) })
}

/**
 * GeoJSON sources (`?geojson`): an area, a route with a line gradient and clustered points draw over the fixture
 * style; a new `data` prop moves the area; seen from close to the clusters, moving the area again redraws only the
 * regions near its old and new place; `updateData` moves one station; a cluster query reaches the worker.
 */
const geoJsonSources = async (name, query) => {
  let { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&geojson&camera=138.75,35.4,0,60000,0,-80${query}`)
  // `idle`, not zero download, parse and composition counts: between two refinement steps, tiles still sit in the download
  // queue or wait for their children to be prepared with nothing downloading or parsing, and the slower WebGL2
  // path often stopped there, on coarse tiles and their coarse imagery.
  const settled = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 10 && inspection.idle
      },
      null,
      { timeout: 240_000, polling: 200 },
    )
  const shot = async label => {
    await settled()
    await page.waitForTimeout(2000) // tile fades
    const png = await page.screenshot()

    writeFileSync(new URL(`geojson-${name}-${label}.png`, OUT), png)

    return analyse(page, png, GEOJSON_PIXELS)
  }
  const change = async script => {
    const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

    await page.evaluate(script)
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 30_000, polling: 'raf' }).catch(() => {})
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, { timeout: 120_000, polling: 'raf' })
    const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

    return composedAfter - composedBefore
  }
  const regionsHeld = () => page.evaluate(() => [...window.mapStyleSource.overlays].reduce((sum, overlay) => sum + overlay.regionTextures.regions.size, 0))

  await settled()
  const before = await shot('before')

  await change(() => window.moveGeoJsonArea(0.12))
  const moved = await shot('moved')
  const regionsRedrawnAfterUpdateData = await change(() =>
    window.geoJsonSources.stations.updateData({ update: [{ id: 13, newGeometry: { type: 'Point', coordinates: [138.55, 35.52] } }] }),
  )
  // A cluster id that does not exist: the worker answers with the error that states the fix
  const clusterQuery = await page.evaluate(() =>
    window.geoJsonSources.stations.getClusterChildren(987654).then(
      () => 'resolved',
      error => error.message,
    ),
  )

  await page.close()
  // A fresh page close to the clusters, over 20 km from the area: moving it further west redraws the coarse regions
  // that span both, but not the detailed ones in view
  const closePage = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&geojson&camera=138.93,35.245,0,6000,0,-89${query}`)

  page = closePage.page
  await settled()
  const close = await shot('close')

  // Records the regions redrawn from here (regionTextures.recomposeRegion is protected, wrapped for the check only)
  await page.evaluate(() => {
    window.regionsRedrawn = []
    for (const overlay of window.mapStyleSource.overlays) {
      const recomposeRegion = overlay.regionTextures.recomposeRegion.bind(overlay.regionTextures)

      overlay.regionTextures.recomposeRegion = (key, ...rest) => {
        window.regionsRedrawn.push(key)

        return recomposeRegion(key, ...rest)
      }
    }
  })
  const regionsHeldClose = await regionsHeld()
  const regionsRedrawnFarFromView = await change(() => window.moveGeoJsonArea(-0.1))
  // Region keys end with their level: the deepest level holds the detailed regions in view
  const detail = await page.evaluate(() => {
    const level = key => Number(key.split('_').pop())
    const held = [...window.mapStyleSource.overlays].flatMap(overlay => [...overlay.regionTextures.regions.keys()])
    const deepest = Math.max(...held.map(level))

    return {
      detailedRegionsHeld: held.filter(key => level(key) === deepest).length,
      detailedRegionsRedrawn: window.regionsRedrawn.filter(key => level(key) === deepest).length,
    }
  })

  await page.close()
  results.push({
    check: `geojson sources, ${name}`,
    before,
    moved,
    close,
    regionsHeldClose,
    regionsRedrawnFarFromView,
    ...detail,
    regionsRedrawnAfterUpdateData,
    clusterQuery,
    errors: [...errors, ...closePage.errors],
  })
}

/**
 * The `?heatmap` layers, by colour: MapLibre's default ramp (its red core), the magenta ramp of the second layer.
 * The quake heat straddles a tile edge (`edgeX` on screen). `edgeStep` is the mean colour step across the edge
 * (3 px either side, clear of the terrain's 1 px region line), `nearbyStep` the same step 6 px to the west: a seam
 * (a tile missing its neighbour's points) cuts the heat off at the edge, so its step stands out.
 */
const heatmapPixels = (edgeX, centerY) => `
  const edgeX = ${Math.round(edgeX)}, centerY = ${Math.round(centerY)}
  const at = (x, y) => { const i = (y * width + x) * 4; return [px[i], px[i + 1], px[i + 2]] }
  const step = (a, b) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3
  // By hue, so the dimly lit 3D view counts too.
  const isRed = ([r, g, b]) => r > 80 && r > g * 3 && r > b * 3
  const isHeat = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) > 100 && !(r > 80 && b > 80 && g < Math.min(r, b) * 0.6)
  let red = 0, heat = 0, magenta = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (isRed([r, g, b])) red++
    if (isHeat([r, g, b])) heat++
    if (r > 80 && b > 80 && g < Math.min(r, b) * 0.6 && Math.abs(r - b) < Math.max(r, b) * 0.3) magenta++
  }
  let edgeStep = 0, nearbyStep = 0, rows = 0
  for (let y = Math.max(centerY - 200, 0); y < Math.min(centerY + 200, height - 40); y++) {
    if (!isHeat(at(edgeX - 3, y)) && !isHeat(at(edgeX + 3, y))) continue
    edgeStep += step(at(edgeX - 3, y), at(edgeX + 3, y))
    nearbyStep += step(at(edgeX - 9, y), at(edgeX - 3, y))
    rows++
  }
  const n = px.length / 4
  return { redShare: +(red / n).toFixed(4), heatShare: +(heat / n).toFixed(4), magentaShare: +(magenta / n).toFixed(4), edgeRows: rows, edgeStep: rows === 0 ? null : +(edgeStep / rows).toFixed(1), nearbyStep: rows === 0 ? null : +(nearbyStep / rows).toFixed(1) }
`

/** Heatmap layers (`?heatmap`): two layers over GeoJSON points, one mirrored about a tile edge. */
const heatmaps = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&heatmap${query}`)
  const warnings = []

  page.on('console', m => {
    if (m.type() === 'warning') warnings.push(m.text())
  })
  // `idle`, not zero download, parse and composition counts: those also hold between two refinement steps, and the
  // slower WebGL2 path sometimes stopped there and screenshotted the heat of coarse tiles, with a seam at their edge.
  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()

      return inspection?.terrain?.tilesLoaded > 10 && inspection.idle
    },
    null,
    { timeout: 240_000, polling: 300 },
  )
  await page.waitForTimeout(3000) // tile fades
  // The tile edge the quake heat straddles (z8 column 227) at the cloud's latitude.
  const edge = await page.evaluate(() => window.earth.project([(227 / 256) * 360 - 180, 35.3]))
  const png = await page.screenshot()

  writeFileSync(new URL(`heatmap-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const stats = await analyse(page, png, heatmapPixels(edge.xPixels, edge.yPixels))

  await page.close()
  results.push({
    check: `heatmap layers, ${name}`,
    edge: { x: Math.round(edge.xPixels), y: Math.round(edge.yPixels) },
    ...stats,
    errors,
    warnings: warnings.filter(text => /heatmap|skipp/i.test(text)),
  })
}

/**
 * The gallery examples (`?example=<name>`, src/examples/) on the fixtures: each loads without an error and draws what
 * it is about. `interact` runs in the page once it is idle and returns extra facts.
 */
const galleryExample = async (name, query = '', interact = null) => {
  const { page, errors } = await open(`/?fixtures&atmosphere=0&example=${name}${query}`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  await page.waitForTimeout(2000) // tile and label fades
  const facts = interact === null ? {} : await interact(page, idle)
  const png = await page.screenshot()

  writeFileSync(new URL(`example-${name}.png`, OUT), png)
  const inspection = await page.evaluate(() => {
    const { terrain } = window.earth.inspect()

    return {
      buildings: terrain?.extrusions?.buildings ?? 0,
      labels: window.earth.terrain
        .getScreenLabels()
        .filter(label => label.opacity > 0.5)
        .map(label => label.text),
    }
  })
  // Heat: purple to orange pixels, far from the grey fixture ground (green well under red or blue).
  const colours = await analyse(
    page,
    png,
    `
    let heat = 0
    for (let i = 0; i < px.length; i += 4) if (Math.max(px[i], px[i + 2]) - px[i + 1] > 60) heat++
    return { heatShare: heat / (width * height) }
  `,
  )

  await page.close()
  results.push({ check: `gallery example, ${name}`, ...inspection, ...colours, ...facts, errors })
}

/**
 * Imagery layers added at runtime past what the ground's vertex buffers held one per layer (WebGPU draws with 8): on the
 * overlay example (a basemap and the radar picture), four more raster layers and a red picture, added once the
 * ground is on screen. The ground keeps drawing, the red picture shows, and nothing throws.
 */
const manyImageryLayers = async () => {
  const { page, errors } = await open('/?fixtures&atmosphere=0&details=0&example=overlay')
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  await page.waitForFunction(() => window.earth.terrain.imagery.size === 2 && [...window.earth.terrain.imagery][1].sources.length === 1, null, {
    timeout: 60_000,
  })
  const shares = () =>
    page.screenshot().then(png =>
      analyse(
        page,
        png,
        `
    let ground = 0, red = 0
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] + px[i + 1] + px[i + 2] > 12) ground++
      if (px[i] > 60 && px[i] > px[i + 1] * 3 && px[i] > px[i + 2] * 3) red++
    }
    return { ground: ground / (width * height), red: red / (width * height) }
  `,
      ),
    )

  writeFileSync(new URL('imagery-many-layers-before.png', OUT), await page.screenshot())
  const before = await shares()
  const layerCount = await page.evaluate(() => {
    const [basemap, radar] = [...window.earth.terrain.imagery]
    const Imagery = basemap.constructor
    const RasterTileSource = basemap.sources[0].constructor
    const ImageSource = radar.sources[0].constructor

    for (let index = 0; index < 4; index++) {
      window.earth.addImagery(new Imagery({ sources: [new RasterTileSource({ url: basemap.sources[0].url })], opacity: 0.2 }))
    }

    const canvas = document.createElement('canvas')

    canvas.width = canvas.height = 64
    const context = canvas.getContext('2d')

    context.fillStyle = '#ff0000'
    context.fillRect(0, 0, 64, 64)
    const [longitudeDegrees, latitudeDegrees] = window.earth.camera.getView().center
    const corners = [
      [-0.3, 0.2],
      [0.3, 0.2],
      [0.3, -0.2],
      [-0.3, -0.2],
    ].map(([east, north]) => [longitudeDegrees + east, latitudeDegrees + north])

    window.earth.addImagery(new Imagery({ sources: [new ImageSource({ url: canvas.toDataURL(), coordinates: corners })] }))

    return window.earth.terrain.imagery.size
  })

  await idle()
  await page.waitForTimeout(2000)
  const png = await page.screenshot()

  writeFileSync(new URL('imagery-many-layers.png', OUT), png)
  const after = await shares()

  // Tiles that load once the layers are there (a pan and a zoom in) take the same packed layer UVs.
  await page.evaluate(() => {
    const view = window.earth.camera.getView()

    window.earth.camera.jumpTo({ center: [view.center[0] + 0.15, view.center[1]], zoom: view.zoom + 1.5 })
  })
  await idle()
  await page.waitForTimeout(2000)
  writeFileSync(new URL('imagery-many-layers-moved.png', OUT), await page.screenshot())
  const moved = await shares()

  // Tile meshes with a layer UV in a vertex buffer of its own (each one takes one of WebGPU's 8).
  moved.unpackedMeshes = await page.evaluate(() => {
    let unpacked = 0

    window.earth.terrain.tiles.group.traverse(object => {
      if (
        object.isMesh &&
        Object.entries(object.geometry.attributes).some(([name, attribute]) => name.startsWith('layer_uv_') && !attribute.isInterleavedBufferAttribute)
      ) {
        unpacked++
      }
    })

    return unpacked
  })
  await page.close()
  results.push({ check: 'imagery, many layers added at runtime', layerCount, before, after, moved, errors })
}

/**
 * The fast-loading example (`?example=loading`): the sky loads with the stand-in, its textures export from the panel,
 * and a restart with the exported file loads them from it instead of generating them. Every switch reloads the same
 * atmosphere in place (`atmosphere.reload`, the stand-in a uniform): no remount, so no lit shader compiles again.
 */
const loadingExample = async () => {
  const { page, errors } = await open('/?fixtures&example=loading')
  const status = () => page.locator('.example-status').innerText()
  const waitForStatus = text =>
    page.waitForFunction(text => document.querySelector('.example-status')?.textContent.includes(text), text, { timeout: 300_000, polling: 300 })

  await waitForStatus('Atmosphere: ready')
  const first = await status()
  const original = await page.evaluateHandle(() => window.earth.atmosphere)

  await page.getByRole('button', { name: 'Export textures' }).click()
  // Enabled once the export has finished.
  const bakedFile = page.getByRole('switch', { name: /^Baked file/ })

  for (const deadline = Date.now() + 120_000; !(await bakedFile.isEnabled());) {
    if (Date.now() > deadline) throw new Error('the export did not finish within 2 minutes')

    await page.waitForTimeout(300)
  }

  await bakedFile.click()
  await waitForStatus('from the baked file')
  await waitForStatus('first view loaded')
  const second = await status()
  // The default sky of @earthkit/baked-atmosphere, fetched from the package's file by the same atmosphere.
  const download = page.waitForResponse(
    response => /\/atmosphere\.bin\.gz(\?|$)/.test(new URL(response.url()).pathname + new URL(response.url()).search) && response.ok(),
    { timeout: 120_000 },
  )

  await page.getByRole('switch', { name: /^Default baked file/ }).click()
  // Its bytes as the page received them (Vite's dev server sends the .gz with Content-Encoding: gzip, so decompressed).
  const defaultFileBytes = (await (await download).body()).length

  await page.waitForFunction(() => window.earth.atmosphere.loadedFromPrecomputed && !window.earth.atmosphere.generating, null, {
    timeout: 300_000,
    polling: 300,
  })
  await waitForStatus('from the default baked file')
  const third = await status()

  // The stand-in sky off: a uniform on the same atmosphere, which loads again from the file.
  await page.getByRole('switch', { name: /^Stand-in sky/ }).click()
  await page.waitForFunction(
    () => !window.earth.atmosphere.standInSky && window.earth.atmosphere.loadedFromPrecomputed && !window.earth.atmosphere.generating,
    null,
    { timeout: 300_000, polling: 300 },
  )
  const sameAtmosphere = await page.evaluate(original => window.earth.atmosphere === original, original)
  const png = await page.screenshot()

  writeFileSync(new URL('example-loading.png', OUT), png)
  await page.close()
  results.push({ check: 'gallery example, loading', first, second, third, defaultFileBytes, sameAtmosphere, errors })
}

/**
 * The drawing plugin (`?example=draw`, @earthkit/draw): a polygon, a line and a point drawn by tapping, with a
 * mouse or a finger, on the globe or the flat map. Finished features drape on the terrain (green fill, red line and
 * point); the feature in progress shows in the overlay; one-finger drags between taps still pan.
 */
const drawing = async (name, { touch = false, flat = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=draw&camera=-90,0,0,60000,0,-60`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  if (flat) {
    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await page.waitForTimeout(500)
    await idle()
  }

  // The map before drawing, to compare with: the globe is lit, so the draped colours are measured as changes.
  await analyse(page, await page.screenshot(), 'window.drawingBase = px; return {}')
  // Collapse the card so taps reach the map, then drive the tools through the plugin (the toolbar is the example's).
  const tap = (x, y) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
  const result = { check: `drawing, ${name}`, errors }

  await page.evaluate(() => window.draw.setMode('polygon'))
  for (const [x, y] of [
    [420, 250],
    [620, 260],
    [640, 420],
    [440, 430],
  ]) {
    await tap(x, y)
    await page.waitForTimeout(150)
  }

  result.inProgress = await page.evaluate(() => {
    const { drawing, vertexCount, canFinish } = window.draw.getState()

    return { drawing, vertexCount, canFinish }
  })
  writeFileSync(new URL(`drawing-${name.replaceAll(' ', '-')}-progress.png`, OUT), await page.screenshot())
  await tap(420, 250) // the first vertex closes the polygon
  await page.evaluate(() => window.draw.setMode('linestring'))
  for (const [x, y] of [
    [400, 150],
    [700, 180],
    [750, 300],
  ]) {
    await tap(x, y)
    await page.waitForTimeout(150)
  }

  await tap(750, 300) // the last vertex finishes the line
  await page.evaluate(() => window.draw.setMode('point'))
  await tap(540, 340)
  // A one-finger (or mouse) drag still pans the map in a drawing mode, and places nothing.
  const before = await page.evaluate(() => window.earth.camera.getView())

  if (touch) {
    const client = await page.context().newCDPSession(page)
    const point = (x, y) => ({ x, y, id: 1 })

    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(600, 520)] })
    for (let step = 1; step <= 6; step++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(600 - step * 20, 520)] })

    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await page.mouse.move(600, 520)
    await page.mouse.down()
    await page.mouse.move(480, 520, { steps: 6 })
    await page.mouse.up()
  }

  await page.waitForTimeout(800)
  const after = await page.evaluate(() => window.earth.camera.getView())

  result.panned = Math.abs(after.center[0] - before.center[0]) > 1e-4
  // Back where the features were drawn, to look at them.
  await page.evaluate(view => window.earth.camera.jumpTo(view), before)
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(1000)
  const png = await page.screenshot()

  writeFileSync(new URL(`drawing-${name.replaceAll(' ', '-')}.png`, OUT), png)
  result.features = await page.evaluate(() => window.draw.getFeatures().features.map(feature => feature.geometry.type))
  result.vertices = await page.evaluate(() =>
    window.draw
      .getFeatures()
      .features.map(feature =>
        feature.geometry.type === 'Polygon'
          ? feature.geometry.coordinates[0].length
          : feature.geometry.type === 'LineString'
            ? feature.geometry.coordinates.length
            : 1,
      ),
  )
  result.drapedLayers = await page.evaluate(() => window.earth.inspect().drapedLayers)
  Object.assign(
    result,
    await analyse(
      page,
      png,
      `
    // Right of the card, against the map before drawing: the red line and point, and the green fill over the checker.
    const base = window.drawingBase
    let red = 0, green = 0
    for (let y = 0; y < height; y++) for (let x = 360; x < width; x++) {
      const i = (y * width + x) * 4
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      const [dr, dg, db] = [r - base[i], g - base[i + 1], b - base[i + 2]]
      if (dr > 40 && r > g + 40) red++
      else if (dg > 10 && dr <= 5 && db > 0 && g > r) green++
    }
    return { redPixels: red, greenPixels: green }
  `,
    ),
  )
  await page.close()
  results.push(result)
}

/**
 * Editing (`?example=draw`, the select mode): a tap selects a polygon (with its gizmo), a second tap shows its vertex
 * handles, a drag on a vertex handle moves it, a tap on a
 * midpoint inserts a vertex, a drag inside moves the polygon whole without panning, a drag off it still pans, and a
 * picked vertex can be deleted. A tap on the empty map leaves edit mode, a second clears the selection. Each edit fires one update; undo takes the last back. Mouse or finger, globe or flat map.
 */
const editing = async (name, { touch = false, flat = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=draw&camera=-90,0,0,60000,0,-60`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  if (flat) {
    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await page.waitForTimeout(500)
    await idle()
  }

  const tap = async (x, y) => {
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
    await page.waitForTimeout(200)
  }
  const client = touch ? await page.context().newCDPSession(page) : null
  const drag = async ([x0, y0], [x1, y1]) => {
    const steps = 8

    if (touch) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] })
      for (let step = 1; step <= steps; step++) {
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x0 + ((x1 - x0) * step) / steps, y: y0 + ((y1 - y0) * step) / steps, id: 1 }],
        })
      }

      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await page.mouse.move(x0, y0)
      await page.mouse.down()
      await page.mouse.move(x1, y1, { steps })
      await page.mouse.up()
    }

    await page.waitForTimeout(400)
  }
  const result = { check: `editing, ${name}`, errors }

  // A polygon to edit, drawn with the polygon tool.
  await page.evaluate(() => window.draw.setMode('polygon'))
  for (const [x, y] of [
    [420, 250],
    [620, 260],
    [640, 420],
    [440, 430],
  ]) {
    await tap(x, y)
  }

  await tap(420, 250)
  await page.evaluate(() => {
    window.drawUpdates = 0
    window.draw.addEventListener('update', () => window.drawUpdates++)
    window.draw.setMode('select')
  })
  const ring = () => page.evaluate(() => window.draw.getFeatures().features[0].geometry.coordinates[0])
  const view = () => page.evaluate(() => window.earth.camera.getView())

  await tap(530, 340)
  result.selected = await page.evaluate(() => window.draw.getState().selectedIds.length)
  result.gizmoFirst = await page.evaluate(() => !window.draw.getState().editingVertices)
  await tap(530, 340) // a second tap on the selected polygon: its vertex handles instead of the gizmo
  result.editingVertices = await page.evaluate(() => window.draw.getState().editingVertices)
  const before = await ring()

  await drag([640, 420], [700, 490])
  const afterVertex = await ring()

  result.vertexMoved =
    afterVertex.length === before.length &&
    afterVertex.filter((position, index) => position[0] !== before[index][0] || position[1] !== before[index][1]).length === 1
  await tap(520, 255) // the midpoint of the first edge
  result.verticesAfterInsert = (await ring()).length - 1
  // The inserted vertex is picked, its move gizmo over it: dropped, so the press inside reaches the polygon.
  result.pickedAfterInsert = await page.evaluate(() => window.draw.getState().pickedElementCount)
  await page.evaluate(() => window.draw.clearElementSelection())
  const viewBeforeMove = await view()
  const beforeMove = await ring()

  await drag([520, 340], [470, 300])
  const afterMove = await ring()
  const viewAfterMove = await view()

  result.movedWhole = afterMove.every((position, index) => position[0] !== beforeMove[index][0])
  result.cameraHeldDuringMove = Math.abs(viewAfterMove.center[0] - viewBeforeMove.center[0]) < 1e-9
  result.updates = await page.evaluate(() => window.drawUpdates)
  writeFileSync(new URL(`editing-${name.replaceAll(' ', '-')}.png`, OUT), await page.screenshot())
  // Pick the first vertex (it followed the move) and delete it.
  const first = await page.evaluate(() => {
    const [longitude, latitude] = window.draw.getFeatures().features[0].geometry.coordinates[0][0]

    return window.earth.project([longitude, latitude, window.earth.queryTerrainElevation([longitude, latitude]) ?? 0])
  })

  await tap(first.xPixels, first.yPixels)
  result.deleted = await page.evaluate(() => window.draw.deleteSelected())
  result.verticesAfterDelete = (await ring()).length - 1
  await page.evaluate(() => window.draw.undo())
  result.verticesAfterUndo = (await ring()).length - 1
  // A drag off the selection pans the map: above the time-of-day bar along the bottom, below the polygon.
  const viewBeforePan = await view()

  await drag([760, 490], [680, 490])
  result.pannedOffSelection = Math.abs((await view()).center[0] - viewBeforePan.center[0]) > 1e-4
  await idle() // a tap while the map still glides only stops it
  // Back over the polygon, clear of the sidebar, for the taps and keys below.
  await page.evaluate(view => window.earth.camera.jumpTo(view), viewBeforePan)
  await page.waitForTimeout(300)
  await idle()
  await tap(680, 150) // the empty map leaves edit mode first, keeping the selection
  result.leftEditingOnEmptyTap = await page.evaluate(() => {
    const { editingVertices, selectedIds } = window.draw.getState()

    return !editingVertices && selectedIds.length === 1
  })
  await page.waitForTimeout(400)
  await tap(680, 150) // then clears the selection
  result.selectedAfterEmptyTap = await page.evaluate(() => window.draw.getState().selectedIds.length)
  if (!touch) {
    // The keyboard (opted in by the example): G moves the selection under the pointer, X locks it to east, Enter confirms.
    const middle = await page.evaluate(() => {
      const feature = window.draw.getFeatures().features[0]

      window.draw.select([feature.id])
      const ring = feature.geometry.coordinates[0].slice(0, -1)
      const longitudeDegrees = ring.reduce((sum, position) => sum + position[0], 0) / ring.length
      const latitudeDegrees = ring.reduce((sum, position) => sum + position[1], 0) / ring.length
      const element = window.earth.pointerEventsElement

      if (!element.hasAttribute('tabindex')) element.tabIndex = -1

      element.focus()
      const { xPixels, yPixels } = window.earth.project([
        longitudeDegrees,
        latitudeDegrees,
        window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees]) ?? 0,
      ])

      return { x: xPixels, y: yPixels }
    })

    await page.mouse.move(middle.x - 40, middle.y)
    const beforeKeys = await ring()
    const updatesBeforeKeys = await page.evaluate(() => window.drawUpdates)
    // What the keys reached, for the failure message.
    const keyState = () =>
      page.evaluate(() => {
        const element = window.earth.pointerEventsElement
        const active = document.activeElement

        return {
          focused: active === element || element.contains(active),
          documentFocused: document.hasFocus(),
          transform: window.draw.inspect().modeState.keyboardTransform,
          pointerMoves: window.keyCheckPointerMoves,
          lastPointerMove: window.keyCheckLastPointerMove,
        }
      })

    await page.evaluate(() => {
      window.keyCheckPointerMoves = 0
      window.earth.pointerEventsElement.addEventListener('pointermove', event => {
        window.keyCheckPointerMoves++
        window.keyCheckLastPointerMove = { x: event.clientX, y: event.clientY, buttons: event.buttons, pointerType: event.pointerType }
      })
    })
    const keySteps = { beforeG: await keyState() }

    await page.keyboard.press('g')
    keySteps.afterG = await keyState()
    await page.mouse.move(middle.x + 20, middle.y + 30, { steps: 6 })
    keySteps.afterMove = await keyState()
    await page.keyboard.press('x')
    await page.waitForTimeout(200)
    keySteps.afterX = await keyState()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    keySteps.afterEnter = await keyState()
    keySteps.middle = middle
    const afterKeys = await ring()
    const shift = afterKeys.map((position, index) => [position[0] - beforeKeys[index][0], position[1] - beforeKeys[index][1]])

    result.keyboardMove = {
      updates: (await page.evaluate(() => window.drawUpdates)) - updatesBeforeKeys,
      eastDegrees: Math.min(...shift.map(([east]) => east)),
      northDegrees: Math.max(...shift.map(([, north]) => Math.abs(north))),
      steps: keySteps,
    }
  }

  await page.close()
  results.push(result)
}

/**
 * Shapes and solids (`?example=shapes`): six starting solids (a cylinder, a box, a hexagonal tower, a slab at 2.5 km,
 * a sphere and a wall) stand on the terrain as meshes, on the globe and the flat map; two taps draw a cylinder and two
 * more a box, each a GeoJSON multipolygon of faces 600 m tall (measured from its altitudes). Clearing them leaves the
 * map as it was.
 */
/**
 * A see-through solid standing against the sky (the hexagonal tower, 2.5 km tall, seen level from 1.5 km): the sky goes
 * behind its transparent faces, not over them, so its top above the horizon stays as orange as its foot.
 */
const solidsOverSky = async () => {
  const { page, errors } = await open('/?fixtures&example=shapes&date=2026-11-22T12:00:00Z')

  await page.waitForFunction(() => window.earth?.inspect()?.terrain?.tilesLoaded > 5 && window.earth.inspect().idle, null, { timeout: 240_000, polling: 300 })
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [6.6, 46.414, 1500], distanceMeters: 9000, headingDegrees: 0, pitchDegrees: -4 }))
  // The sky and the ground lookups of the solids.
  await page.waitForFunction(
    () => window.earth.inspect().loaded === true && window.earth.inspect().idle && (window.earth.inspect().atmosphere?.ready ?? true),
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000)
  const png = await page.screenshot()

  writeFileSync(new URL('solids-over-sky.png', OUT), png)
  const orange = (top, bottom) => `
    let count = 0, total = 0
    for (let y = ${top}; y < ${bottom}; y++) for (let x = 370; x < 455; x++) {
      const i = (y * width + x) * 4
      total++
      if (px[i] - px[i + 2] > 40) count++
    }
    return count / total`
  const aboveHorizon = await analyse(page, png, orange(245, 270))
  const belowHorizon = await analyse(page, png, orange(330, 390))

  // From the other side, the tower's shaded face crosses the horizon: hazed at its own distance, it keeps its shade
  // across it (hazed at the ground's distance below and not at all above, it went dark against the sky).
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [6.6, 46.414, 1500], distanceMeters: 9000, headingDegrees: 150, pitchDegrees: -4 }))
  await page.waitForFunction(() => window.earth.inspect().loaded === true && window.earth.inspect().idle, null, { timeout: 240_000, polling: 500 })
  await page.waitForTimeout(3000)
  const shadedPng = await page.screenshot()

  writeFileSync(new URL('solids-over-sky-shaded.png', OUT), shadedPng)
  const mean = (top, bottom) => `
    const sum = [0, 0, 0]
    let count = 0
    for (let y = ${top}; y < ${bottom}; y++) for (let x = 375; x < 430; x++) {
      const i = (y * width + x) * 4
      sum[0] += px[i]; sum[1] += px[i + 1]; sum[2] += px[i + 2]; count++
    }
    return sum.map(value => value / count)`
  const shadedAbove = await analyse(page, shadedPng, mean(250, 262))
  const shadedBelow = await analyse(page, shadedPng, mean(285, 300))
  const shadeStep = Math.max(...shadedAbove.map((value, channel) => Math.abs(value - shadedBelow[channel])))

  results.push({ check: 'solids over the sky', aboveHorizon, belowHorizon, shadedAbove, shadedBelow, shadeStep, errors })
  await page.close()
}

const shapes = async (name, { touch = false, flat = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=shapes`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  if (flat) {
    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await page.waitForTimeout(500)
    await idle()
  }

  await page.waitForTimeout(1500) // terrain heights reach the solids
  const result = { check: `shapes, ${name}`, errors }

  result.startingSolids = await page.evaluate(() => window.draw.inspect().solids)
  const tap = (x, y) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))

  await page.evaluate(() => window.draw.setMode('circle'))
  await tap(560, 470)
  await page.waitForTimeout(150)
  await tap(620, 470)
  await page.waitForTimeout(150)
  await page.evaluate(() => window.draw.setMode('rectangle'))
  await tap(660, 330)
  await page.waitForTimeout(150)
  await tap(760, 400)
  await page.waitForTimeout(800)
  result.drawn = await page.evaluate(() =>
    window.draw
      .getFeatures()
      .features.slice(6)
      .map(feature => {
        // The height of a prism: its level top over its highest base vertex.
        const altitudes = feature.geometry.coordinates.flat(2).map(position => position[2])
        const top = Math.max(...altitudes)
        const base = Math.max(...altitudes.filter(altitude => altitude < top - 1e-6))

        return { type: feature.geometry.type, faces: feature.geometry.coordinates.length, heightMeters: Math.round(top - base) }
      }),
  )
  result.solids = await page.evaluate(() => window.draw.inspect().solids)
  await idle()
  const png = await page.screenshot()

  writeFileSync(new URL(`shapes-${name.replaceAll(' ', '-')}.png`, OUT), png)
  await analyse(page, png, 'window.shapesPixels = px; return {}')
  await page.evaluate(() => window.draw.clear())
  await page.waitForTimeout(500)
  await idle()
  result.solidsAfterClear = await page.evaluate(() => window.draw.inspect().solids)
  result.solidObjectsAfterClear = await page.evaluate(() => window.earth.getObjectByName('DrawSolids')?.children.length ?? -1)
  // Right of the card: the orange solids (shaded by the sun on the globe) and the magenta sphere, against the bare map.
  Object.assign(
    result,
    await analyse(
      page,
      await page.screenshot(),
      `
    const shapes = window.shapesPixels
    let orange = 0, magenta = 0, leftover = 0
    for (let y = 0; y < height; y++) for (let x = 360; x < width; x++) {
      const i = (y * width + x) * 4
      const [r, g, b] = [shapes[i], shapes[i + 1], shapes[i + 2]]
      const changed = Math.abs(r - px[i]) + Math.abs(g - px[i + 1]) + Math.abs(b - px[i + 2]) > 30
      if (changed && r > g + 30 && g > b + 20) orange++
      else if (changed && r > g + 40 && b > g + 40) magenta++
      if (px[i] > px[i + 1] + 30 && px[i + 1] > px[i + 2] + 20) leftover++
    }
    return { orangePixels: orange, magentaPixels: magenta, orangeAfterClear: leftover }
  `,
    ),
  )
  await page.close()
  results.push(result)
}

/**
 * The gizmo (`?example=shapes`, the select mode): a tap on the box mesh where it stands in 3D selects it. Closer, the
 * gizmo sits at its middle: the east arrow moves it east only, the up arrow raises it, the cube on the east axis
 * widens it east-west only, the arc around up turns its heading and (on the globe, seen obliquely so the arc shows)
 * the arc around east tilts it, its top face no longer level. Seen from above on the flat map the up arrow is a knob up
 * the screen. Each drag fires one update; the box is measured from its vertices. The previews go once released.
 */
const transforming = async (name, { touch = false, flat = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=shapes`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  if (flat) {
    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await page.waitForTimeout(500)
    await idle()
  }

  await page.waitForTimeout(1500)
  const client = touch ? await page.context().newCDPSession(page) : null
  const tap = async ({ x, y }) => {
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
    await page.waitForTimeout(300)
  }
  /** A press at `from`, moves through `path` (screen points) and a release at the last. */
  const drag = async (from, path) => {
    if (touch) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] })
      for (const point of path) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y, id: 1 }] })

      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      for (const point of path) await page.mouse.move(point.x, point.y)

      await page.mouse.up()
    }

    await page.waitForTimeout(500)
  }
  /** A straight drag in ten steps. */
  const line = (from, to) =>
    Array.from({ length: 10 }, (_, index) => ({ x: from.x + ((to.x - from.x) * (index + 1)) / 10, y: from.y + ((to.y - from.y) * (index + 1)) / 10 }))
  // The box measured from its vertices (metres east and north of where it started), and where its gizmo's handles are.
  const measure = () =>
    page.evaluate(() => {
      const box = window.draw.getFeature('box')
      const positions = box.geometry.coordinates.flat(2)
      const altitudes = positions.map(position => position[2])
      const start =
        window.boxStart ?? positions.reduce((sum, position) => [sum[0] + position[0] / positions.length, sum[1] + position[1] / positions.length], [0, 0])

      window.boxStart = start
      const radians = Math.PI / 180
      const east = longitude => (longitude - start[0]) * radians * 6_371_008.8 * Math.cos(start[1] * radians)
      const north = latitude => (latitude - start[1]) * radians * 6_371_008.8
      const xs = positions.map(position => east(position[0]))
      const ys = positions.map(position => north(position[1]))
      const top = box.geometry.coordinates[0][0]
      const topAltitudes = top.map(position => position[2])
      const handles = {}

      for (const { handle, x, y } of window.draw.getMode().gizmoHandles()) handles[handle] ??= { x, y }

      return {
        faces: box.geometry.coordinates.length,
        center: { east: xs.reduce((a, b) => a + b) / xs.length, north: ys.reduce((a, b) => a + b) / ys.length },
        extent: { east: Math.max(...xs) - Math.min(...xs), north: Math.max(...ys) - Math.min(...ys) },
        base: Math.min(...altitudes),
        height: Math.max(...altitudes) - Math.min(...altitudes),
        // The heading of the top face's second edge, and how far from level the top face is.
        headingDegrees: (Math.atan2(east(top[2][0]) - east(top[1][0]), north(top[2][1]) - north(top[1][1])) / radians + 360) % 360,
        topTiltMeters: Math.max(...topAltitudes) - Math.min(...topAltitudes),
        handles,
      }
    })
  const result = { check: `transforming, ${name}`, errors }

  await page.evaluate(() => {
    window.drawUpdates = 0
    window.draw.addEventListener('update', () => window.drawUpdates++)
    window.draw.setMode('select')
  })
  // Where the box is drawn: its top, 900 m over its base (on the flat map, seen from above, the same place).
  const top = await page.evaluate(() => {
    const positions = window.draw.getFeature('box').geometry.coordinates.flat(2)
    const longitudeDegrees = positions.reduce((sum, position) => sum + position[0], 0) / positions.length
    const latitudeDegrees = positions.reduce((sum, position) => sum + position[1], 0) / positions.length
    const { xPixels, yPixels } = window.earth.project([longitudeDegrees, latitudeDegrees, Math.max(...positions.map(position => position[2]))])

    return { x: xPixels, y: yPixels, longitudeDegrees, latitudeDegrees }
  })

  await tap(top)
  result.selected = await page.evaluate(() => window.draw.getState().selectedIds.includes('box'))
  result.gizmoShown = await page.evaluate(() => !window.draw.getState().editingVertices && window.draw.getMode().gizmoHandles().length > 0)
  // The panel folded to its title, so the gizmo's handles are never under it.
  await page.evaluate(() => window.setExampleDetailsHidden(true))
  // Closer, seen from the south-west so every arc shows on the globe (the flat map is seen from above).
  await page.evaluate(
    ({ longitudeDegrees, latitudeDegrees }) =>
      window.earth.camera.jumpTo({ center: [longitudeDegrees, latitudeDegrees], distanceMeters: 14_000, headingDegrees: 35, pitchDegrees: -40 }),
    top,
  )
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(1000)
  writeFileSync(new URL(`transforming-${name.replaceAll(' ', '-')}-gizmo.png`, OUT), await page.screenshot())
  let box = await measure()

  result.before = box
  result.handleNames = Object.keys(box.handles)
  const center = () => box.handles['move-free']
  const along = (handle, pixels) => {
    const grab = box.handles[handle]
    const length = Math.hypot(grab.x - center().x, grab.y - center().y)

    return { x: grab.x + ((grab.x - center().x) / length) * pixels, y: grab.y + ((grab.y - center().y) / length) * pixels }
  }
  const step = async (key, from, path) => {
    const updatesBefore = await page.evaluate(() => window.drawUpdates)

    await drag(from, path)
    const previous = box

    box = await measure()
    result[key] = { before: previous, after: box, updates: (await page.evaluate(() => window.drawUpdates)) - updatesBefore }
  }

  // The east arrow, dragged further along itself.
  await step('east', box.handles['move-x'], line(box.handles['move-x'], along('move-x', 60)))
  // The up arrow (a knob up the screen from above), dragged further up.
  await step(
    'up',
    box.handles['move-z'],
    line(box.handles['move-z'], flat ? { x: box.handles['move-z'].x, y: box.handles['move-z'].y - 40 } : along('move-z', 40)),
  )
  // The cube on the east axis, dragged half as far again from the center.
  const cube = box.handles['scale-x']

  await step('scale', cube, line(cube, { x: center().x + (cube.x - center().x) * 1.5, y: center().y + (cube.y - center().y) * 1.5 }))
  // The arc around up, dragged a quarter turn around the center.
  const arc = box.handles['rotate-z']
  const radius = Math.hypot(arc.x - center().x, arc.y - center().y)
  const startAngle = Math.atan2(arc.y - center().y, arc.x - center().x)

  await step(
    'heading',
    arc,
    Array.from({ length: 10 }, (_, index) => ({
      x: center().x + radius * Math.cos(startAngle + (index + 1) * 0.08),
      y: center().y + radius * Math.sin(startAngle + (index + 1) * 0.08),
    })),
  )
  // The arc around east (on the globe), dragged along itself: across the line from the center.
  if (!flat) {
    const tilt = box.handles['rotate-x']
    const length = Math.hypot(tilt.x - center().x, tilt.y - center().y)

    await step('tilt', tilt, line(tilt, { x: tilt.x - ((tilt.y - center().y) / length) * 40, y: tilt.y + ((tilt.x - center().x) / length) * 40 }))
  }

  result.updates = await page.evaluate(() => window.drawUpdates)
  await page.waitForTimeout(500)
  writeFileSync(new URL(`transforming-${name.replaceAll(' ', '-')}.png`, OUT), await page.screenshot())
  result.solids = await page.evaluate(() => ({ stored: window.draw.inspect().solids, inScene: window.earth.getObjectByName('DrawSolids').children.length }))
  await page.close()
  results.push(result)
}

/**
 * Edit mode on a solid (`?example=shapes`, the select mode): a double click (or double tap) on the box's top, where it
 * stands in 3D, selects it and enters edit mode with that face picked. Dragging the face's arrow pulls the top up: the
 * box grows along the top's normal, its footprint and base kept, in one update. Extruding the top adds four walls and a
 * new top above it, in one update. The box is measured from its vertices.
 */
const meshEditing = async (name, { touch = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=shapes`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  await page.waitForTimeout(1500)
  const client = touch ? await page.context().newCDPSession(page) : null
  const drag = async (from, to) => {
    const path = Array.from({ length: 10 }, (_, index) => ({
      x: from.x + ((to.x - from.x) * (index + 1)) / 10,
      y: from.y + ((to.y - from.y) * (index + 1)) / 10,
    }))

    if (touch) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] })
      for (const point of path) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y, id: 1 }] })

      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      for (const point of path) await page.mouse.move(point.x, point.y)

      await page.mouse.up()
    }

    await page.waitForTimeout(500)
  }
  // The box measured from its vertices, in metres from where it started, and the state of edit mode.
  const measure = () =>
    page.evaluate(() => {
      const box = window.draw.getFeature('box')
      const positions = box.geometry.coordinates.flat(2)
      const altitudes = positions.map(position => position[2])
      const start =
        window.boxStart ?? positions.reduce((sum, position) => [sum[0] + position[0] / positions.length, sum[1] + position[1] / positions.length], [0, 0])

      window.boxStart = start
      const radians = Math.PI / 180
      const xs = positions.map(position => (position[0] - start[0]) * radians * 6_371_008.8 * Math.cos(start[1] * radians))
      const ys = positions.map(position => (position[1] - start[1]) * radians * 6_371_008.8)
      const { editingVertices, elementMode, canExtrude } = window.draw.getState()

      return {
        faces: box.geometry.coordinates.length,
        extent: { east: Math.max(...xs) - Math.min(...xs), north: Math.max(...ys) - Math.min(...ys) },
        base: Math.min(...altitudes),
        height: Math.max(...altitudes) - Math.min(...altitudes),
        editing: editingVertices,
        elementMode,
        canExtrude,
        picked: window.draw.inspect().modeState.picked,
        handle: window.draw.getMode().pushPullHandle?.() ?? null,
        updates: window.drawUpdates,
      }
    })
  const result = { check: `mesh editing, ${name}`, errors }

  await page.evaluate(() => {
    window.drawUpdates = 0
    window.draw.addEventListener('update', () => window.drawUpdates++)
    window.draw.setMode('select')
  })
  await page.evaluate(() => window.setExampleDetailsHidden(true))
  // Closer, seen from the south-west, then the middle of the box's top (its first face) where it is drawn.
  await page.evaluate(() => {
    const positions = window.draw.getFeature('box').geometry.coordinates.flat(2)
    const longitudeDegrees = positions.reduce((sum, position) => sum + position[0], 0) / positions.length
    const latitudeDegrees = positions.reduce((sum, position) => sum + position[1], 0) / positions.length

    window.earth.camera.jumpTo({ center: [longitudeDegrees, latitudeDegrees], distanceMeters: 14_000, headingDegrees: 35, pitchDegrees: -40 })
  })
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(1000)
  const top = await page.evaluate(() => {
    const ring = window.draw.getFeature('box').geometry.coordinates[0][0].slice(0, -1)
    const mean = index => ring.reduce((sum, position) => sum + position[index], 0) / ring.length
    const { xPixels, yPixels } = window.earth.project([mean(0), mean(1), mean(2)])

    return { x: xPixels, y: yPixels }
  })

  if (touch) {
    // Two taps 100 ms apart by their timestamps: on SwiftShader each `touchscreen.tap` waits for a slow frame, too long for a double tap.
    const now = Date.now() / 1000

    for (const offset of [0, 0.1]) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: top.x, y: top.y, id: 1 }], timestamp: now + offset })
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: now + offset + 0.03 })
    }
  } else await page.mouse.dblclick(top.x, top.y)

  await page.waitForTimeout(500)
  const before = await measure()

  result.entered = before
  writeFileSync(new URL(`mesh-editing-${name.replaceAll(' ', '-')}-face.png`, OUT), await page.screenshot())
  // The top's arrow, dragged 40 px further up the screen.
  if (before.handle !== null) await drag(before.handle, { x: before.handle.x, y: before.handle.y - 40 })

  const pulled = await measure()

  result.pull = { before, after: pulled, updates: pulled.updates - before.updates }
  if (touch) {
    await page.waitForTimeout(500)
    await page.evaluate(() => window.draw.extrude())
  } else {
    // The toolbar's Extrude button, built on `state.canExtrude` and `draw.extrude()`.
    await page.evaluate(() => window.setExampleDetailsHidden(false))
    await page.getByRole('button', { name: 'Extrude' }).click()
    await page.evaluate(() => window.setExampleDetailsHidden(true))
  }

  await page.waitForTimeout(500)
  const extruded = await measure()

  result.extrude = { before: pulled, after: extruded, updates: extruded.updates - pulled.updates }
  writeFileSync(new URL(`mesh-editing-${name.replaceAll(' ', '-')}.png`, OUT), await page.screenshot())
  result.solids = await page.evaluate(() => ({ stored: window.draw.inspect().solids, inScene: window.earth.getObjectByName('DrawSolids').children.length }))
  await page.close()
  results.push(result)
}

/**
 * Seams: a column (or row) whose step to the next one is larger than its neighbours' steps on over 30 % of the
 * rows. Sensitive enough to find the terrain's faint seam at 90° W (so the views below stay clear of it).
 */
const SEAMS = `
  const lightness = (x, y) => { const i = (y * width + x) * 4; return (px[i] + px[i + 1] + px[i + 2]) / 3 }
  // Leave out the corners' controls and attribution.
  const top = 50, bottom = height - 40
  const step = (ax, ay, bx, by) => Math.abs(lightness(ax, ay) - lightness(bx, by))
  const seams = []
  for (let x = 1; x < width - 2; x++) {
    let jumps = 0
    for (let y = top; y < bottom; y++) if (step(x, y, x + 1, y) - Math.max(step(x - 1, y, x, y), step(x + 1, y, x + 2, y)) > 1.5) jumps++
    if (jumps > (bottom - top) * 0.3) seams.push('x' + x)
  }
  for (let y = top + 1; y < bottom - 2; y++) {
    let jumps = 0
    for (let x = 0; x < width; x++) if (step(x, y, x, y + 1) - Math.max(step(x, y - 1, x, y), step(x, y + 1, x, y + 2)) > 1.5) jumps++
    if (jumps > width * 0.3) seams.push('y' + y)
  }
  // Hillshade only: the grey background, lit slopes and shaded slopes. Against the background's own lightness (the
  // median): the flat map shows the imagery unlit, the globe under the plain lights, whose sun grazes the fixtures at 90° W.
  const histogram = new Uint32Array(256)
  for (let i = 0; i < px.length; i += 4) histogram[Math.round((px[i] + px[i + 1] + px[i + 2]) / 3)]++
  let median = -1
  for (let count = 0; count < px.length / 8;) count += histogram[++median]
  let light = 0, shade = 0
  for (let i = 0; i < px.length; i += 4) {
    const l = (px[i] + px[i + 1] + px[i + 2]) / 3
    if (l > median * 1.33) light++
    else if (l < median * 0.62) shade++
  }
  const n = px.length / 4
  return { seams, litShare: +(light / n).toFixed(3), shadedShare: +(shade / n).toFixed(3) }
`

const RELIEF_PIXELS = `
  // The imagery (desaturated green checker) under the colour relief, white and orange roads on top, hillshade on the hills.
  let green = 0, road = 0, shade = 0, light = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (g > r + 25 && g > b + 25) green++
    if (r > 200 && g > 140 && b < 120 && r > b + 90) road++
    if (r + g + b < 90) shade++
    if (r > 200 && g > 200 && b > 200) light++
  }
  const n = px.length / 4
  return { imageryShare: +(green / n).toFixed(3), primaryRoadShare: +(road / n).toFixed(4), shadedShare: +(shade / n).toFixed(3), lightShare: +(light / n).toFixed(3) }
`

/** A style with raster, colour relief and hillshade layers (fixture imagery and Terrarium DEM) under vector roads. */
const reliefMap = async (name, query, script = RELIEF_PIXELS) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0${query}`)
  const warnings = []

  page.on('console', m => {
    if (m.type() === 'warning') warnings.push(m.text())
  })
  await page.waitForFunction(
    () => {
      const t = window.earth?.inspect()?.terrain

      return t && t.tilesLoaded > 10 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000) // remaining compositions and fades
  const png = await page.screenshot()

  writeFileSync(new URL(`map-relief-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const stats = await analyse(page, png, script)

  await page.close()
  results.push({ check: `relief style with fixtures, ${name}`, ...stats, errors, warnings })
}

/** The fixture terrain's heights (`fixtures/quantizedMesh.ts`), which the `?plain` Terrarium fixture tiles encode. */
const fixtureHeightMeters = (longitudeDegrees, latitudeDegrees) => {
  const lon = (longitudeDegrees * Math.PI) / 180
  const lat = (latitudeDegrees * Math.PI) / 180
  const ridges = Math.sin(lon * 7) * Math.cos(lat * 9) + 0.5 * Math.sin(lon * 31 + lat * 17)

  return Math.max(0, ridges) * 2600
}

/**
 * Terrain from raster-dem (`?terrain=dem`, Terrarium tiles of the quantized-mesh fixture's heights): heights under a
 * grid of points match the fixture function, imagery drapes on it, the north pole is closed and the flat map works.
 */
const rasterDemTerrain = async (name, query, { heights = false } = {}) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0${query.includes('terrain=') ? '' : '&terrain=dem'}${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain
      const settledView = inspection?.view.morph === (inspection?.view.mode === '2d' ? 1 : 0)

      return t && t.tilesLoaded > 10 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0 && settledView
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(2000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL(`dem-terrain-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const stats = await analyse(
    page,
    png,
    `
    let green = 0, black = 0, centreBlack = 0, centre = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      const x = (i / 4) % width, y = Math.floor(i / 4 / width)
      if (g > r + 20 && g > b + 20) green++
      if (r + g + b < 15) black++
      if (Math.abs(x - width / 2) < 30 && Math.abs(y - height / 2) < 30) { centre++; if (r + g + b < 15) centreBlack++ }
    }
    const n = px.length / 4
    return { greenShare: +(green / n).toFixed(3), blackShare: +(black / n).toFixed(3), centreBlackShare: +(centreBlack / centre).toFixed(3) }
  `,
  )
  let heightErrorsMeters = null

  if (heights) {
    const points = []

    for (let i = 0; i < 49; i++) points.push([-91.2 + (i % 7) * 0.4, -1.2 + Math.floor(i / 7) * 0.4])

    const sampled = await page.evaluate(
      points => points.map(([longitudeDegrees, latitudeDegrees]) => window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees])),
      points,
    )

    heightErrorsMeters = sampled.flatMap((height, index) => (height === null ? [] : [Math.abs(height - fixtureHeightMeters(...points[index]))]))
    heightErrorsMeters = {
      count: heightErrorsMeters.length,
      maximum: Number(Math.max(...heightErrorsMeters).toFixed(2)),
      heightRangeMeters: Number((Math.max(...points.map(p => fixtureHeightMeters(...p))) - Math.min(...points.map(p => fixtureHeightMeters(...p)))).toFixed(0)),
    }
  }

  const { inspection, attributions } = await page.evaluate(() => ({ inspection: window.earth.inspect(), attributions: window.earth.getAttributions() }))

  await page.close()
  results.push({
    check: `raster-dem terrain, ${name}`,
    ...stats,
    heightErrorsMeters,
    view: inspection.view,
    tilesLoaded: inspection.terrain.tilesLoaded,
    attributions,
    errors,
  })
}

/** The water fixture's heights (`fixtures/quantizedMesh.ts`): the ridges with the sea left in; below 0 m is water. */
const fixtureWaterHeightMeters = (longitudeDegrees, latitudeDegrees) => {
  const lon = (longitudeDegrees * Math.PI) / 180
  const lat = (latitudeDegrees * Math.PI) / 180

  return (Math.sin(lon * 7) * Math.cos(lat * 9) + 0.5 * Math.sin(lon * 31 + lat * 17)) * 2600
}

/**
 * `terrainWaterMask` (`?test=water`): the terrain is painted blue where the mask says water, red on land. Seen from
 * 3000 km, where tiles span 10° to 20°, so a mask flipped or shifted within its tile would miss most coasts. Each pixel
 * of a grid is compared with the fixture's sea, away from the coast (within 300 m of sea level the mesh's coarse
 * heights decide). On raster-dem, the seafloor is drawn at sea level: heights read there are 0.
 */
const waterMask = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&test=water&camera=-48,0,0,3000000,0,-90${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain

      return t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0 && inspection.view.morph === (inspection.view.mode === '2d' ? 1 : 0)
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(2000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL(`water-mask-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const grid = await page.evaluate(() => {
    const points = []

    for (let y = 20; y < 600; y += 20) {
      for (let x = 20; x < 800; x += 20) {
        const position = window.earth.unproject({ xPixels: x, yPixels: y })

        if (position !== null) points.push({ x, y, longitudeDegrees: position[0], latitudeDegrees: position[1] })
      }
    }

    return points
  })
  const colours = await analyse(
    page,
    png,
    `
    return ${JSON.stringify(grid.map(({ x, y }) => [x, y]))}.map(([x, y]) => {
      const i = (y * width + x) * 4
      return px[i + 2] > px[i] + 100 ? 'water' : px[i] > px[i + 2] + 100 ? 'land' : 'other'
    })
  `,
  )
  let agreeing = 0,
    compared = 0,
    water = 0

  grid.forEach((point, index) => {
    const height = fixtureWaterHeightMeters(point.longitudeDegrees, point.latitudeDegrees)

    if (Math.abs(height) < 300) return

    compared++
    if (height < 0) water++

    if (colours[index] === (height < 0 ? 'water' : 'land')) agreeing++
  })
  let seaHeights = null

  if (query.includes('terrain=dem')) {
    const sea = grid.filter(point => fixtureWaterHeightMeters(point.longitudeDegrees, point.latitudeDegrees) < -1000).slice(0, 40)
    const heights = await page.evaluate(points => points.map(point => window.earth.queryTerrainElevation([point.longitudeDegrees, point.latitudeDegrees])), sea)
    const read = heights.filter(height => height !== null)

    seaHeights = { count: read.length, maximumMeters: read.length === 0 ? null : Number(Math.max(...read.map(Math.abs)).toFixed(2)) }
  }

  const inspection = await page.evaluate(() => window.earth.inspect())

  await page.close()
  results.push({
    check: `water mask, ${name}`,
    compared,
    waterShare: compared === 0 ? 0 : Number((water / compared).toFixed(3)),
    agreement: compared === 0 ? 0 : Number((agreeing / compared).toFixed(3)),
    seaHeights,
    view: inspection.view,
    errors,
  })
}

/**
 * Sky reflection (`?test=water&shade=…`): the atmosphere's light reflects the sky in glossy materials. Over the water
 * fixture's open sea, looking north 1 km up on a June morning, a smooth sea (roughness 0.05) against a matte one: just
 * below the horizon the smooth sea mirrors the bright horizon sky (Fresnel), and below the camera it shows the blue sky
 * overhead where the matte sea shows the haze.
 */
const skyReflection = async (name, query) => {
  const measure = async shade => {
    const { page, errors } = await open(
      `/?fixtures&test=water&shade=${shade}&atmosphereBudget=Infinity&camera=-60,-7.5,0,8000,0,-8&date=2026-06-21T13:00:00Z${query}`,
    )

    await page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const t = inspection?.terrain

        return inspection?.atmosphere?.ready && t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0
      },
      null,
      { timeout: 300_000, polling: 500 },
    )
    await page.waitForTimeout(3000) // tiles fade in
    const png = await page.screenshot()

    writeFileSync(new URL(`sky-reflection-${name.replaceAll(/[^a-z0-9]+/g, '-')}-${shade}.png`, OUT), png)
    const stats = await analyse(
      page,
      png,
      `
      const average = (top, bottom) => {
        const sum = [0, 0, 0]
        let count = 0
        for (let y = top; y < bottom; y += 2) for (let x = 300; x < 500; x += 10) { const i = (y * width + x) * 4; for (let c = 0; c < 3; c++) sum[c] += px[i + c]; count++ }
        return sum.map(value => Math.round(value / count))
      }
      const [r1, g1, b1] = average(250, 270), [r2, g2, b2] = average(560, 595)
      return { horizonLuminance: Math.round(0.2126 * r1 + 0.7152 * g1 + 0.0722 * b1), belowBlueness: b2 - r2 }
    `,
    )
    const sunShadows = await page.evaluate(() => window.earth.inspect().sunShadows)

    await page.close()

    return { ...stats, sunShadows, errors }
  }
  const glossy = await measure('glossy')
  const matte = await measure('matte')
  // From under the ellipsoid (26 m over the fixture's basin floor, which is 692 m below it, looking 5° down), the sky meets
  // the basin along the horizon with no black line: the darkest of the 10-column blocks in the band around the horizon
  // (rows at 25 to 60 % of the height; the horizon is near 43 %).
  const { page, errors: belowErrors } = await open(
    `/?fixtures&test=water&shade=glossy&atmosphereBudget=Infinity&camera=-60,-7.5,-692,300,0,-5&date=2026-06-21T13:00:00Z${query}`,
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain

      return inspection?.atmosphere?.ready && t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  await page.waitForTimeout(3000)
  const belowPng = await page.screenshot()

  writeFileSync(new URL(`sky-reflection-${name.replaceAll(/[^a-z0-9]+/g, '-')}-below-sea-level.png`, OUT), belowPng)
  const belowSeaLevel = await analyse(
    page,
    belowPng,
    `
    let darkest = 255
    const blockWidth = Math.floor(width / 10)
    for (let y = Math.floor(height * 0.25); y < Math.floor(height * 0.6); y++) {
      for (let block = 0; block < 10; block++) {
        let sum = 0, count = 0
        for (let x = block * blockWidth; x < (block + 1) * blockWidth; x += 4) { const i = (y * width + x) * 4; sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; count++ }
        darkest = Math.min(darkest, sum / count)
      }
    }
    return { darkestHorizonLuminance: Math.round(darkest) }
  `,
  )

  await page.close()
  results.push({ check: `sky reflection, ${name}`, glossy, matte, belowSeaLevel, errors: [...glossy.errors, ...matte.errors, ...belowErrors] })
}

/**
 * Interactive waves (`?test=interaction`, @earthkit/water's `WaveInteraction`): the GPU's eWave step, four FFT passes,
 * matches its CPU reference (`stepInteractionGrid`) for a pressure patch running across the square.
 */
const interactionExactness = async () => {
  const { page, errors } = await open('/?test=interaction')

  await page.waitForFunction(() => window.interactionTest !== undefined, null, { timeout: 120_000, polling: 250 })
  const result = await page.evaluate(() => window.interactionTest)

  await page.close()
  results.push({ check: 'water interaction, exactness', ...result, errors })
}

/**
 * A boat's wake on the sea (`?test=water&shade=water`): a `WavePressure` driven east past the camera at 6 m/s on a
 * windless sea wakes the interactive waves, sinks the water under it (a probe there against one far off) and draws its
 * wake on the wave mesh (screenshot).
 */
const wake = async () => {
  // A small viewport and quality low: the software rasteriser draws the mesh at a few frames a second. The fixture's sea
  // lies at -692 m (its water mask over the ridges' basin), where the camera looks.
  const { page, errors } = await open(
    '/?fixtures&test=water&shade=water&preset=breeze&wind=0.5&quality=low&camera=-60,-7.5,-692,160,0,-40&date=2026-06-21T13:00:00Z',
    { width: 320, height: 240 },
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain

      return window.water && inspection?.atmosphere?.ready && t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  const metersPerDegreeLongitude = 111_320 * Math.cos((7.5 * Math.PI) / 180)
  const measured = await page.evaluate(async metersPerDegreeLongitude => {
    const water = window.water
    const pressure = water.createWavePressure({ lengthMeters: 12, widthMeters: 4, pressurePascals: 5000, foamPerSecond: 2 })
    let simulated = 0
    let last = performance.now()
    const at = seconds => -60 + (-20 + 6 * seconds) / metersPerDegreeLongitude

    // Driven in the waves' own time (a slow frame steps at most 50 ms), for 6 s of it.
    while (simulated < 6) {
      const now = performance.now()

      simulated += Math.min((now - last) / 1000, 0.05)
      last = now
      pressure.setPose({ position: [at(simulated), -7.5], headingDegrees: 90 })
      await new Promise(resolve => requestAnimationFrame(resolve))
    }

    const boat = at(simulated)
    const probe = water.createProbe({ capacity: 2 })

    probe.setPoints([
      [boat, -7.5],
      [boat - 0.002, -7.5 + 0.0012],
    ])
    for (let frame = 0; frame < 600 && !probe.samples.every(sample => sample.ready); frame++) await new Promise(resolve => requestAnimationFrame(resolve))

    const [hull, far] = probe.samples.map(sample => ({ waveHeightMeters: sample.waveHeightMeters, ready: sample.ready }))

    return {
      simulatedSeconds: simulated,
      staticDepthMeters: pressure.staticDepthMeters,
      awake: water.waveInteraction.weight.value,
      meshVisible: water.waveMesh.mesh.visible,
      hull,
      far,
    }
  }, metersPerDegreeLongitude)
  const png = await page.screenshot()

  writeFileSync(new URL('water-wake.png', OUT), png)
  await page.close()
  results.push({ check: 'water interaction, wake', ...measured, errors })
}

/**
 * The boats example (`?example=boats`, @earthkit/boats) on the fixture's sea at quality low: both boats float (keels at
 * the sea less their draft), the motorboat moves on its own along its course, its wake runs, and the sea dips under it.
 */
const boatsWake = async () => {
  const { page, errors } = await open('/?fixtures&example=boats&details=0&quality=low&date=2026-06-21T13:00:00Z', { width: 320, height: 240 })

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain
      const boats = window.boats

      return boats?.motorboat?.state.floating && boats.trawler?.state.floating && t && t.tilesLoaded > 4 && t.tilesDownloading === 0 && t.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  const measured = await page.evaluate(async () => {
    const { motorboat, trawler } = window.boats
    const water = window.boatsWater
    const start = { ...motorboat.state }
    const metersPerDegree = 111_132
    const moved = () =>
      Math.hypot(
        (motorboat.state.latitudeDegrees - start.latitudeDegrees) * metersPerDegree,
        (motorboat.state.longitudeDegrees - start.longitudeDegrees) * metersPerDegree * Math.cos((start.latitudeDegrees * Math.PI) / 180),
      )

    // At 9 m/s, 40 m is over 4 s of the boat's own time.
    for (let frame = 0; frame < 3000 && moved() < 40; frame++) await new Promise(resolve => requestAnimationFrame(resolve))

    // Under each boat and 40 m to either side of it, ahead of its wake's arms: the water's level drifts over the fixture
    // (about 1 m per 100 m), so the sides' mean stands for the level the boat would sit in without its own weight.
    const probe = water.createProbe({ capacity: 6 })
    const around = ({ longitudeDegrees, latitudeDegrees, headingDegrees }) => {
      const heading = (headingDegrees * Math.PI) / 180
      const abeam = side => [
        longitudeDegrees + (side * 40 * Math.cos(heading)) / (metersPerDegree * Math.cos((latitudeDegrees * Math.PI) / 180)),
        latitudeDegrees - (side * 40 * Math.sin(heading)) / metersPerDegree,
      ]

      return [[longitudeDegrees, latitudeDegrees], abeam(1), abeam(-1)]
    }

    probe.setPoints([...around(motorboat.state), ...around(trawler.state)])
    for (let frame = 0; frame < 600 && !probe.samples.every(sample => sample.ready); frame++) await new Promise(resolve => requestAnimationFrame(resolve))

    const heights = probe.samples.map(sample => (sample.ready ? sample.heightMeters : null))
    const level = index => ({ under: heights[index], sides: (heights[index + 1] + heights[index + 2]) / 2 })
    const sea = { motorboat: level(0), trawler: level(3) }

    probe.dispose()
    const pick = ({ heightMeters, pitchRadians, rollRadians, headingDegrees, froudeNumber, floating }) => ({
      heightMeters,
      pitchRadians,
      rollRadians,
      headingDegrees,
      froudeNumber,
      floating,
    })
    const spray = boat => ({ clumps: boat.spray?.particles.count ?? 0, drawn: boat.spray?.mesh.count ?? 0, visible: boat.spray?.mesh.visible ?? false })

    return {
      movedMeters: moved(),
      startHeadingDegrees: start.headingDegrees,
      motorboat: pick(motorboat.state),
      trawler: pick(trawler.state),
      awake: water.waveInteraction.weight.value,
      sea,
      spray: { motorboat: spray(motorboat), trawler: spray(trawler) },
    }
  })
  const png = await page.screenshot()

  writeFileSync(new URL('boats-wake.png', OUT), png)
  await page.close()
  results.push({ check: 'boats, wake', ...measured, errors })
}

/**
 * The scatter plugin (`?example=scatter`, @earthkit/scatter) with no input: conifer and broadleaf woods placed in the
 * worker on the fixture hills, drawn on the ground (pixels change where they stand), thinned from farther away, the
 * same objects after a remount (seeded), and hidden on the flat map.
 */
const scatterLayer = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=scatter&date=2026-06-21T10:00:00Z${query}`)
  const settled = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain
        const scatters = Object.values(window.scatters ?? {})
        const ready =
          scatters.length === 3 &&
          (inspection?.atmosphere?.ready ?? true) &&
          terrain?.tilesLoaded > 4 &&
          terrain.tilesDownloading === 0 &&
          terrain.tilesParsing === 0 &&
          scatters.every(scatter => scatter.inspect().tilesPending === 0)
        // Settled for five polls in a row with the same tiles and objects drawn: terrain loads in bursts on a CPU rasteriser.
        const key = ready ? JSON.stringify([terrain.tilesLoaded, ...scatters.map(scatter => scatter.inspect().instancesDrawn)]) : null

        window.scatterSettled = key !== null && key === window.scatterSettled?.key ? { key, polls: window.scatterSettled.polls + 1 } : { key, polls: 0 }

        return window.scatterSettled.polls >= 5
      },
      null,
      { timeout: 480_000, polling: 500 },
    )
  const inspect = () => page.evaluate(() => Object.fromEntries(Object.entries(window.scatters).map(([key, scatter]) => [key, scatter.inspect()])))
  const setInstalled = installed =>
    page.evaluate(
      installed => Object.values(window.scatters).forEach(scatter => (installed ? window.earth.addPlugin(scatter) : window.earth.removePlugin(scatter))),
      installed,
    )
  // The share of ground pixels (the lower half) whose luminance moved over 12 levels from the base screenshot.
  const changedShare = async (label, base = false) => {
    await page.waitForTimeout(1500)
    const png = await page.screenshot()

    writeFileSync(new URL(`scatter-${name}-${label}.png`, OUT), png)

    return analyse(
      page,
      png,
      `
      const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
      if (${base}) { window.scatterBase = px; return 0 }
      let changed = 0, count = 0
      for (let y = Math.floor(height / 2); y < height; y += 2) for (let x = 0; x < width; x += 2) {
        const i = (y * width + x) * 4
        count++
        if (Math.abs(luminance(px, i) - luminance(window.scatterBase, i)) > 12) changed++
      }
      return +(changed / count).toFixed(3)
    `,
    )
  }

  await settled()
  await page.evaluate(() => window.setExampleDetailsHidden(true))
  const near = await inspect()
  const settings = await page.evaluate(() => window.scatters.conifers.settings)

  await setInstalled(false)
  await changedShare('none', true)
  await setInstalled(true)
  // Placed again from scratch: wait for the same objects drawn (or give up after a while and record what was).
  await page
    .waitForFunction(count => window.scatters.conifers.inspect().instancesDrawn === count, near.conifers.instancesDrawn, { timeout: 240_000, polling: 500 })
    .catch(() => {})
  await settled()
  const drawn = await changedShare('near')
  const remounted = await inspect()

  // From 8 km away, looking down at the same point: fewer objects drawn.
  await page.evaluate(() => window.earth.camera.jumpTo({ distanceMeters: 8000, pitchDegrees: -45 }))
  await page
    .waitForFunction(count => window.scatters.conifers.inspect().instancesDrawn !== count, remounted.conifers.instancesDrawn, { timeout: 60_000, polling: 500 })
    .catch(() => {})
  await settled()
  await page.waitForTimeout(500)
  const far = await inspect()

  await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
  // Once on the map and a frame drawn there (a slow CPU frame can take seconds); recorded as it is after a minute.
  await page
    .waitForFunction(() => window.earth.inspect().view?.morph === 1 && window.scatters.conifers.inspect().instancesDrawn === 0, null, {
      timeout: 60_000,
      polling: 500,
    })
    .catch(() => {})
  const flat = await inspect()

  results.push({ check: `scatter, ${name}`, near, settings, drawn, remounted, far, flat, errors })
  await page.close()
}

/**
 * The scatter plugin placing its woods from the app's data (`?example=scatter&density`): a checkerboard forest mask
 * decoded from a PNG in the browser, read per terrain tile. Each conifer placed is located on the mask: they stand on
 * its woods squares, hardly on the others, and none outside it.
 */
const scatterDensity = async () => {
  const { page, errors } = await open('/?fixtures&example=scatter&density&webgl&atmosphere=0&date=2026-06-21T10:00:00Z')

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect().terrain
      const scatters = Object.values(window.scatters ?? {})
      const ready =
        scatters.length === 3 &&
        scatters[0].densityMap !== null &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        scatters.every(scatter => scatter.inspect().tilesPending === 0)
      const key = ready ? JSON.stringify([terrain.tilesLoaded, ...scatters.map(scatter => scatter.inspect().instances)]) : null

      window.scatterSettled = key !== null && key === window.scatterSettled?.key ? { key, polls: window.scatterSettled.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const located = await page.evaluate(() => {
    const { west, south, east, north, squares } = window.scatterMask
    const a = 6_378_137,
      f = 1 / 298.257223563,
      b = a * (1 - f),
      e2 = f * (2 - f),
      ep2 = e2 / (1 - e2)
    const counts = { woods: 0, open: 0, outside: 0 }
    const matrix = new window.earth.matrixWorld.constructor()

    window.earth.updateWorldMatrix(true, false)
    const toEarth = window.earth.matrixWorld.clone().invert()

    // Each tile's conifers as placed (its first mesh, and the matrices it keeps: with GPU culling the mesh's own are
    // packed on the GPU).
    for (const state of window.scatters.conifers.tiles.values()) {
      for (const { levels, matrices } of state.meshes ?? []) {
        const object = levels[0].mesh

        object.updateWorldMatrix(true, false)
        const array = matrices

        for (let index = 0; index < array.length / 16; index++) {
          matrix
            .fromArray(array, index * 16)
            .premultiply(object.matrixWorld)
            .premultiply(toEarth)
          const [x, y, z] = [matrix.elements[12], matrix.elements[13], matrix.elements[14]]
          // ECEF (the earth's frame) to geodetic degrees, by Bowring's formula.
          const p = Math.hypot(x, y),
            theta = Math.atan2(z * a, p * b)
          const longitude = (Math.atan2(y, x) * 180) / Math.PI
          const latitude = (Math.atan2(z + ep2 * b * Math.sin(theta) ** 3, p - e2 * a * Math.cos(theta) ** 3) * 180) / Math.PI

          if (longitude < west || longitude >= east || latitude < south || latitude >= north) {
            counts.outside++
            continue
          }

          const column = Math.floor(((longitude - west) / (east - west)) * squares)
          const row = Math.floor(((latitude - south) / (north - south)) * squares)

          if ((column + row) % 2 === 0) counts.woods++
          else counts.open++
        }
      }
    }

    return counts
  })
  const conifers = await page.evaluate(() => window.scatters.conifers.inspect())

  results.push({ check: 'scatter, density map', located, conifers, errors })
  await page.close()
}

/**
 * The scatter plugin placing its woods inside tagged map features (`?example=scatter&features`): land use polygons of a
 * GeoJSON source of the style, read per terrain tile through the vector tile worker (`querySourceFeatures` with bounds)
 * and picked by a MapLibre filter (`landuse == forest`). Each conifer placed is located against the polygons: inside the
 * forests (a square with a clearing, a MultiPolygon of two strips), hardly in the clearing or on the farmland.
 */
const scatterFeatures = async () => {
  const { page, errors } = await open('/?fixtures&example=scatter&features&webgl&atmosphere=0&date=2026-06-21T10:00:00Z')

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect().terrain
      const scatters = Object.values(window.scatters ?? {})
      const ready =
        scatters.length === 3 &&
        scatters[0].densityMap !== null &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        scatters.every(scatter => scatter.inspect().tilesPending === 0) &&
        scatters[0].inspect().instances > 0
      const key = ready ? JSON.stringify([terrain.tilesLoaded, ...scatters.map(scatter => scatter.inspect().instances)]) : null

      window.scatterSettled = key !== null && key === window.scatterSettled?.key ? { key, polls: window.scatterSettled.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const located = await page.evaluate(() => {
    const a = 6_378_137,
      f = 1 / 298.257223563,
      b = a * (1 - f),
      e2 = f * (2 - f),
      ep2 = e2 / (1 - e2)
    // Even-odd over a polygon's rings.
    const inside = (rings, longitude, latitude) => {
      let odd = false

      for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i],
            [xj, yj] = ring[j]

          if (yi > latitude !== yj > latitude && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi) odd = !odd
        }
      }

      return odd
    }
    const polygons = landuse =>
      window.scatterLanduse.features
        .filter(feature => feature.properties.landuse === landuse)
        .flatMap(feature => (feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates))
    const forests = polygons('forest')
    const farmland = polygons('farmland')
    const clearing = [[forests[0][1]]]
    const counts = { forest: 0, clearing: 0, farmland: 0, elsewhere: 0 }
    const matrix = new window.earth.matrixWorld.constructor()

    window.earth.updateWorldMatrix(true, false)
    const toEarth = window.earth.matrixWorld.clone().invert()

    // Each tile's conifers as placed (its first mesh, and the matrices it keeps: with GPU culling the mesh's own are
    // packed on the GPU).
    for (const state of window.scatters.conifers.tiles.values()) {
      for (const { levels, matrices } of state.meshes ?? []) {
        const object = levels[0].mesh

        object.updateWorldMatrix(true, false)
        const array = matrices

        for (let index = 0; index < array.length / 16; index++) {
          matrix
            .fromArray(array, index * 16)
            .premultiply(object.matrixWorld)
            .premultiply(toEarth)
          const [x, y, z] = [matrix.elements[12], matrix.elements[13], matrix.elements[14]]
          const p = Math.hypot(x, y),
            theta = Math.atan2(z * a, p * b)
          const longitude = (Math.atan2(y, x) * 180) / Math.PI
          const latitude = (Math.atan2(z + ep2 * b * Math.sin(theta) ** 3, p - e2 * a * Math.cos(theta) ** 3) * 180) / Math.PI

          if (forests.some(rings => inside(rings, longitude, latitude))) counts.forest++
          else if (clearing.some(rings => inside(rings, longitude, latitude))) counts.clearing++
          else if (farmland.some(rings => inside(rings, longitude, latitude))) counts.farmland++
          else counts.elsewhere++
        }
      }
    }

    return counts
  })
  const conifers = await page.evaluate(() => window.scatters.conifers.inspect())

  results.push({ check: 'scatter, map features', located, conifers, errors })
  await page.close()
}

/**
 * The scatter plugin on the app's own model instead of the terrain (`?example=scatter&surface`): stepped terraces
 * anchored at the first place. Each conifer placed is located in the model's frame: on a terrace top (30, 60 or 90 m),
 * none on a wall or under a higher terrace.
 */
const scatterSurface = async () => {
  const { page, errors } = await open('/?fixtures&example=scatter&surface&webgl&atmosphere=0&date=2026-06-21T10:00:00Z')

  await page.waitForFunction(
    () => {
      const scatters = Object.values(window.scatters ?? {})
      const ready =
        scatters.length === 3 &&
        window.scatterModel != null &&
        scatters[0].surface === window.scatterModel &&
        scatters.every(scatter => scatter.inspect().tilesPending === 0) &&
        scatters[0].inspect().instances > 0
      const key = ready ? JSON.stringify(scatters.map(scatter => scatter.inspect().instances)) : null

      window.scatterSettled = key !== null && key === window.scatterSettled?.key ? { key, polls: window.scatterSettled.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const located = await page.evaluate(() => {
    const model = window.scatterModel

    model.updateWorldMatrix(true, false)
    const toModel = model.matrixWorld.clone().invert()
    const matrix = model.matrixWorld.clone()
    const tops = { 30: 300, 60: 200, 90: 100 }
    const counts = { onTops: 0, elsewhere: 0, drawn: 0 }

    // Each tile's conifers as placed (its first mesh, and the matrices it keeps: with GPU culling the mesh's own are
    // packed on the GPU).
    for (const state of window.scatters.conifers.tiles.values()) {
      for (const { levels, matrices } of state.meshes ?? []) {
        const object = levels[0].mesh

        object.updateWorldMatrix(true, false)
        counts.drawn += levels.some(({ mesh }) => mesh.visible && !mesh.name.endsWith('contact shadow')) ? object.count : 0
        const array = matrices

        for (let index = 0; index < array.length / 16; index++) {
          matrix
            .fromArray(array, index * 16)
            .premultiply(object.matrixWorld)
            .premultiply(toModel)
          const [x, y, z] = [matrix.elements[12], matrix.elements[13], matrix.elements[14]]
          // On a terrace's top (within 0.5 m), and within its half width: a top at 30 m under the 60 m one is hidden.
          const top = Object.entries(tops).find(([height]) => Math.abs(z - Number(height)) < 0.5)
          const half = top === undefined ? -1 : top[1]
          const higher = Object.entries(tops).find(([height, width]) => Number(height) > z + 0.5 && Math.abs(x) < width && Math.abs(y) < width)

          if (top !== undefined && Math.abs(x) <= half + 0.5 && Math.abs(y) <= half + 0.5 && higher === undefined) counts.onTops++
          else counts.elsewhere++
        }
      }
    }

    return counts
  })
  const conifers = await page.evaluate(() => window.scatters.conifers.inspect())

  results.push({ check: 'scatter, surface', located, conifers, errors })
  await page.close()
}

/**
 * The clouds plugin (`?example=clouds`, @earthkit/clouds) with no input, lit by the atmosphere (WebGPU) or unlit
 * (WebGL2), measured as the pixels they change against the same view without them: from orbit, that share grows with
 * `coverage` (none at 0); under the clouds, their bases change the sky; on the flat map they are gone.
 */
const cloudLayer = async (name, query) => {
  // No wind, so nothing moves between the screenshots that are compared. Not waiting for idle: tiles near the horizon
  // under the clouds can keep streaming for minutes on a CPU rasteriser.
  const ready = page =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        if (window.clouds?.state.windMetersPerSecond) window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0 })

        return (
          window.clouds && (inspection?.atmosphere?.ready ?? true) && terrain?.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
        )
      },
      null,
      { timeout: 480_000, polling: 500 },
    )
  const setCoverage = (page, coverage) =>
    page.evaluate(coverage => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage }), coverage)
  const setInstalled = (page, installed) =>
    page.evaluate(installed => (installed ? window.earth.addPlugin(window.clouds) : window.earth.removePlugin(window.clouds)), installed)
  // The share of pixels in a box whose luminance moved over 20 levels from the base screenshot (`base: true` keeps
  // this one as the base): what the clouds changed, whatever the ground and haze look like.
  const changedShare = async (page, label, { base = false, top = 0, bottom = 600, left = 0, right = 800 } = {}) => {
    // Adding or removing the plugin rebuilds the frame's composite, which compiles in the background (the previous one
    // stays on screen meanwhile): wait until it shows.
    await page.waitForTimeout(100)
    await page.waitForFunction(() => window.earth.inspect().shadersCompiling === 0, null, { timeout: 300_000, polling: 250 })
    await page.waitForTimeout(1500)
    const png = await page.screenshot()

    writeFileSync(new URL(`clouds-${name}-${label}.png`, OUT), png)

    return analyse(
      page,
      png,
      `
      const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
      if (${base}) { window.cloudsBase = px; return 0 }
      let changed = 0, count = 0
      for (let y = ${top}; y < ${bottom}; y += 2) for (let x = ${left}; x < ${right}; x += 2) {
        const i = (y * width + x) * 4
        count++
        if (Math.abs(luminance(px, i) - luminance(window.cloudsBase, i)) > 20) changed++
      }
      return +(changed / count).toFixed(3)
    `,
    )
  }
  const orbit = await open(`/?fixtures&example=clouds&date=2026-06-21T13:00:00Z&cloudQuality=high${query}`)

  await ready(orbit.page)
  await orbit.page.evaluate(() => window.setExampleDetailsHidden(true))
  await setInstalled(orbit.page, false)
  await changedShare(orbit.page, 'orbit-none', { base: true })
  await setInstalled(orbit.page, true)
  const shares = {}

  for (const coverage of [0, 0.25, 0.5, 0.8]) {
    await setCoverage(orbit.page, coverage)
    shares[coverage] = await changedShare(orbit.page, `orbit-${coverage}`)
  }

  // A coverage map overcast west of the view's central meridian (-30°) and clear east of it: clouds on the left half.
  await orbit.page.evaluate(async () => {
    const canvas = document.createElement('canvas')

    canvas.width = 360
    canvas.height = 180
    const context = canvas.getContext('2d')

    context.fillStyle = '#000'
    context.fillRect(0, 0, 360, 180)
    context.fillStyle = '#fff'
    context.fillRect(0, 0, 150, 180)
    window.clouds.setCoverageMap(new window.CloudCoverageMap({ url: canvas.toDataURL() }))
  })
  await orbit.page.waitForFunction(() => window.clouds.inspect().coverageMap === 'loaded', null, { timeout: 60_000 })
  await setCoverage(orbit.page, 0.5)
  const map = {
    west: await changedShare(orbit.page, 'map-west', { left: 240, right: 380, top: 160, bottom: 440 }),
    east: await changedShare(orbit.page, 'map-east', { left: 420, right: 560, top: 160, bottom: 440 }),
  }

  // Overcast north of the view's centre (25° N); south of it white at 8 % opacity, as an overlay's faint haze: clear.
  await orbit.page.evaluate(() => {
    const canvas = document.createElement('canvas')

    canvas.width = 360
    canvas.height = 180
    const context = canvas.getContext('2d')

    context.fillStyle = '#fff'
    context.fillRect(0, 0, 360, 65)
    context.fillStyle = 'rgba(255, 255, 255, 0.08)'
    context.fillRect(0, 65, 360, 115)
    window.clouds.setCoverageMap(new window.CloudCoverageMap({ url: canvas.toDataURL() }))
  })
  await orbit.page.waitForFunction(() => window.clouds.inspect().coverageMap === 'loaded', null, { timeout: 60_000 })
  map.north = await changedShare(orbit.page, 'map-north', { left: 320, right: 480, top: 160, bottom: 280 })
  map.south = await changedShare(orbit.page, 'map-south', { left: 320, right: 480, top: 330, bottom: 450 })
  await orbit.page.evaluate(() => window.clouds.setCoverageMap(null))
  await orbit.page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
  await orbit.page.waitForTimeout(500)
  await ready(orbit.page)
  await setInstalled(orbit.page, false)
  await changedShare(orbit.page, 'flat-none', { base: true })
  await setInstalled(orbit.page, true)
  const flat = await changedShare(orbit.page, 'flat-0.8')
  const flatView = await orbit.page.evaluate(() => window.earth.inspect().view)

  await orbit.page.close()

  // Under the clouds, looking at the horizon: their bases change the sky over a clear one.
  const under = await open(`/?fixtures&example=clouds&date=2026-06-21T13:00:00Z&camera=-75,-3,0,400,250,8&cloudQuality=high${query}`)

  await ready(under.page)
  await under.page.evaluate(() => window.setExampleDetailsHidden(true))
  await setCoverage(under.page, 0)
  await changedShare(under.page, 'under-clear', { base: true })
  await setCoverage(under.page, 0.5)
  const sky = await changedShare(under.page, 'under-cloudy', { top: 0, bottom: 200 })

  await under.page.close()

  // From a plane above the clouds (about 5.6 km up, 40 km from the point looked at), towards the horizon: their thickness stands them up from the layer, hiding the gaps
  // between them that a flat sheet leaves open.
  // Cumulus, so that the clouds rise through the whole thickness (the default 'varied' makes flatter types here).
  const above = await open(`/?fixtures&example=clouds&date=2026-06-21T15:00:00Z&camera=-75,-3,0,40000,250,-8&cloudQuality=high${query}`)

  await ready(above.page)
  await above.page.evaluate(() => window.setExampleDetailsHidden(true))
  const setThickness = thicknessMeters =>
    above.page.evaluate(
      thicknessMeters => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 0.5, cloudType: 'cumulus', thicknessMeters }),
      thicknessMeters,
    )

  await setThickness(0)
  await changedShare(above.page, 'above-sheet', { base: true })
  await setThickness(1500)
  const thick = await changedShare(above.page, 'above-thick', { top: 230, bottom: 340 })

  await above.page.close()

  // Under the clouds looking down at the ground: overcast clouds shade it from the sun, clear ones change nothing. Only
  // with an atmosphere, whose sunlight the shadows dim.
  let shadow = null
  const errors = [...orbit.errors, ...under.errors, ...above.errors]

  if (!query.includes('atmosphere=0')) {
    const ground = await open(`/?fixtures&example=clouds&date=2026-06-21T15:00:00Z&camera=-75,-3,0,1500,0,-60&cloudQuality=high${query}`)

    await ready(ground.page)
    await ground.page.evaluate(() => window.setExampleDetailsHidden(true))
    const setShadows = (shadows, coverage) =>
      ground.page.evaluate(
        ([shadows, coverage]) => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, shadows, coverage }),
        [shadows, coverage],
      )
    const meanLuminance = async label => {
      await ground.page.waitForTimeout(1500)
      const png = await ground.page.screenshot()

      writeFileSync(new URL(`clouds-${name}-${label}.png`, OUT), png)

      return analyse(
        ground.page,
        png,
        `
        let sum = 0, count = 0
        for (let y = 200; y < 600; y += 2) for (let x = 0; x < 800; x += 2) { const i = (y * width + x) * 4; sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; count++ }
        return +(sum / count).toFixed(1)
      `,
      )
    }

    // Each against the same clouds without shadows: the overcast's grey sky (the atmosphere's `sunOcclusion`, which the
    // clouds set from their cover) lights the ground either way.
    await setShadows(false, 1)
    const sunlit = await meanLuminance('ground-sunlit')

    await setShadows(true, 1)
    const overcast = await meanLuminance('ground-overcast')

    await setShadows(false, 0)
    const clearSunlit = await meanLuminance('ground-clear-sunlit')

    await setShadows(true, 0)
    const clear = await meanLuminance('ground-clear')

    shadow = { sunlit, overcast, clearSunlit, clear }
    errors.push(...ground.errors)
    await ground.page.close()
  }

  results.push({ check: `clouds, ${name}`, shares, map, flat, flatView, sky, thick, shadow, errors })
}

/**
 * `@earthkit/weather`'s rain and snow (`?example=weather`, no cloud layer so it settles fast): a dry weather draws no
 * pass (they stand by, registered once); rain draws one fused radiance pass whose streaks change the picture; snow keeps the same pass (uniforms only); a
 * downpour with lightning draws the flashes and the drops on the lens; a dry weather again stops them all. The passes
 * registered never change from the first frame: starting the rain compiles nothing. Shares are of sky pixels whose luminance moved over 2 levels from the dry picture
 * (the sea's waves move between any two pictures), against the noise of a second dry picture.
 */
const precipitation = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=weather&details=0&weather=overcast&cloudLayer=0&date=2026-06-21T13:00:00Z${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return (
        window.setWeatherSettings &&
        (inspection?.atmosphere?.ready ?? true) &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0
      )
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  // The passes that draw: a screen effect standing by stays registered, drawing nothing.
  const passes = () =>
    page.evaluate(() => {
      const { renderPasses, plugins } = window.earth.inspect()

      return renderPasses
        .filter(pass => pass.name !== 'fxaa' && plugins[pass.name]?.details?.drawing !== false)
        .map(pass => `${pass.name}:${pass.stage}:${pass.order}:${pass.timing}`)
    })
  const registered = () =>
    page.evaluate(() =>
      [...window.earth.renderPasses.values()]
        .map(pass => pass.name)
        .sort()
        .join(),
    )
  const changedShare = async (label, { base = false } = {}) => {
    // A new effect rebuilds the frame's composite, which compiles in the background (the previous output stays on
    // screen meanwhile): wait until it shows.
    await page.waitForTimeout(100)
    await page.waitForFunction(() => window.earth.inspect().shadersCompiling === 0, null, { timeout: 300_000, polling: 250 })
    await page.waitForTimeout(2000)
    const png = await page.screenshot()

    writeFileSync(new URL(`precipitation-${name}-${label}.png`, OUT), png)

    return analyse(
      page,
      png,
      `
      const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
      if (${base}) { window.precipitationBase = px; return 0 }
      let changed = 0, count = 0
      // The sky above the horizon only: the sea's waves move between any two pictures.
      for (let y = 0; y < height * 0.3; y++) for (let x = 0; x < width * 0.9; x++) {
        const i = (y * width + x) * 4
        count++
        if (Math.abs(luminance(px, i) - luminance(window.precipitationBase, i)) > 2) changed++
      }
      return +(changed / count).toFixed(4)
    `,
    )
  }
  // The clouds' base (the rain's ceiling) well above the camera, so that it plays no part.
  const setWeather = settings => page.evaluate(settings => window.setWeatherSettings(settings), settings)
  const result = { check: `precipitation, ${name}`, errors }

  await changedShare('dry', { base: true })
  result.dryPasses = await passes()
  result.dryRegistered = await registered()
  result.noise = await changedShare('dry-again')
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000, precipitation: 'rain', precipitationMillimetersPerHour: 10 })
  result.rain = await changedShare('rain')
  result.rainPasses = await passes()
  await page.evaluate(() => {
    window.precipitationPass = window.earth.renderPasses.get('precipitation')
  })
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000, precipitation: 'snow', precipitationMillimetersPerHour: 3 })
  result.snow = await changedShare('snow')
  result.snowKeptPass = await page.evaluate(() => window.earth.renderPasses.get('precipitation') === window.precipitationPass)
  // A downpour with lightning: the lens gets wet, and the flashes come (60 a minute, so several within seconds).
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000, precipitation: 'rain', precipitationMillimetersPerHour: 30, lightningFlashesPerMinute: 60 })
  result.storm = await changedShare('storm')
  await page.waitForTimeout(4000)
  result.stormPasses = await passes()
  result.stormRegistered = await registered()
  result.stormPlugins = await page.evaluate(() => {
    const { lightning, 'lens-droplets': lens } = window.earth.inspect().plugins

    return { flashes: lightning?.details.flashes, wetness: lens?.details.wetness }
  })
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000 })
  result.dryAgain = await changedShare('dry-after')
  result.dryAgainPasses = await passes()
  await page.close()
  results.push(result)
}

/**
 * A new haze, live, on the map's atmosphere: a hazier visibility and kind of aerosol (`Atmosphere.setParameters`, what
 * `<Atmosphere parameters>` and `@earthkit/weather`'s `driveHaze` call) reach the same atmosphere (uniforms, then its lookup
 * textures load aside while the old sky stays on screen, then swap in), never a new one, so no lit shader compiles
 * again; the picture turns paler and greyer.
 * (The weather example itself loses the WebGPU device on SwiftShader, so its wiring is unit-tested.)
 */
const hazeLive = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=1&nocache&atmosphereBudget=Infinity')
  const settled = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        return (
          inspection?.atmosphere?.ready &&
          !window.earth.atmosphere.generating &&
          terrain?.tilesLoaded > 4 &&
          terrain.tilesDownloading === 0 &&
          terrain.tilesParsing === 0
        )
      },
      null,
      { timeout: 480_000, polling: 500 },
    )
  // The picture's mean saturation (0 grey to 1 pure colour) and luminance.
  const picture = async label => {
    await page.waitForTimeout(2000)
    const png = await page.screenshot()

    writeFileSync(new URL(`haze-live-${label}.png`, OUT), png)

    return analyse(
      page,
      png,
      `
      let saturation = 0, luminance = 0, count = 0
      for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
        const i = (y * width + x) * 4
        const high = Math.max(px[i], px[i + 1], px[i + 2]), low = Math.min(px[i], px[i + 1], px[i + 2])
        saturation += high === 0 ? 0 : (high - low) / high
        luminance += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]
        count++
      }
      return { saturation: +(saturation / count).toFixed(3), luminance: +(luminance / count).toFixed(1) }
    `,
    )
  }

  await settled()
  const clear = await picture('clear')
  const original = await page.evaluateHandle(() => window.earth.atmosphere)
  const clearExtinction = await page.evaluate(() => window.earth.atmosphere.context.model.mieExtinctionPerKilometer.value.y)

  await page.evaluate(() => {
    const atmosphere = window.earth.atmosphere

    atmosphere.setParameters(atmosphere.parameters.constructor.fromAerosol('urban', 6000))
  })
  // Loading aside: the sky on screen stays ready (no stand-in, no unhazed frame) with the old haze until the swap.
  const reloading = await page.evaluate(() => window.earth.atmosphere.generating)
  const keptSky = await page.evaluate(
    clearExtinction => window.earth.inspect().atmosphere.ready && window.earth.atmosphere.context.model.mieExtinctionPerKilometer.value.y === clearExtinction,
    clearExtinction,
  )

  await settled()
  const hazy = await picture('hazy')
  const sameAtmosphere = await page.evaluate(original => window.earth.atmosphere === original, original)
  const hazyExtinction = await page.evaluate(() => window.earth.atmosphere.context.model.mieExtinctionPerKilometer.value.y)

  await page.close()
  results.push({ check: 'haze, live', clear, hazy, reloading, keptSky, sameAtmosphere, clearExtinction, hazyExtinction, errors })
}

/**
 * The clouds at the ultra quality (`?cloudQuality=ultra`): volumetric within 50 km of the camera. Inside the layer they
 * surround the camera (the other qualities hide them there); from above, they change the ground below the horizon and
 * nothing in the sky above it (rays going up meet the layer only behind the camera). Each frame takes seconds on a CPU
 * rasteriser.
 */
const cloudVolume = async () => {
  const ready = page =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        if (window.clouds?.state.windMetersPerSecond) window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0 })

        // Not waiting for tiles to finish parsing: at seconds a frame, the tiles in view take many minutes to parse.
        return window.clouds?.inspect().volume === 'on' && inspection?.atmosphere?.ready && terrain?.tilesLoaded > 4 && terrain.tilesDownloading === 0
      },
      null,
      { timeout: 480_000, polling: 500 },
    )
  const setInstalled = (page, installed) =>
    page.evaluate(installed => (installed ? window.earth.addPlugin(window.clouds) : window.earth.removePlugin(window.clouds)), installed)
  const changedShare = async (page, label, { base = false, top = 0, bottom = 600 } = {}) => {
    await page.waitForTimeout(1500)
    const png = await page.screenshot({ timeout: 300_000 })

    writeFileSync(new URL(`clouds-ultra-${label}.png`, OUT), png)

    return analyse(
      page,
      png,
      `
      const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
      if (${base}) { window.cloudsBase = px; return 0 }
      let changed = 0, count = 0
      for (let y = ${top}; y < ${bottom}; y += 2) for (let x = 0; x < 800; x += 2) {
        const i = (y * width + x) * 4
        count++
        // By colour, not luminance alone: white clouds over pale, hazy ground differ mostly in hue.
        const difference = Math.max(Math.abs(px[i] - window.cloudsBase[i]), Math.abs(px[i + 1] - window.cloudsBase[i + 1]), Math.abs(px[i + 2] - window.cloudsBase[i + 2]))
        if (difference > 20) changed++
      }
      return +(changed / count).toFixed(3)
    `,
    )
  }
  const measure = async (camera, label, bands) => {
    const { page, errors } = await open(`/?fixtures&example=clouds&date=2026-06-21T15:00:00Z&camera=${camera}&cloudQuality=ultra`)

    await ready(page)
    await page.evaluate(() => window.setExampleDetailsHidden(true))
    await setInstalled(page, false)
    await changedShare(page, `${label}-none`, { base: true })
    await setInstalled(page, true)
    await ready(page)
    const shares = {}

    for (const [band, box] of Object.entries(bands)) shares[band] = await changedShare(page, `${label}-${band}`, box)

    await page.close()

    return { shares, errors }
  }
  // Inside the layer, 3.7 km up, looking level.
  const inside = await measure('-75,-3,3700,10,250,0', 'inside', { all: {} })
  // From a plane about 5.6 km up, 1 km over the layer's top, towards the horizon (about y = 235).
  const above = await measure('-75,-3,0,40000,250,-8', 'above', { sky: { top: 0, bottom: 200 }, below: { top: 260, bottom: 600 } })

  results.push({
    check: 'clouds, ultra',
    inside: inside.shares.all,
    sky: above.shares.sky,
    below: above.shares.below,
    errors: [...inside.errors, ...above.errors],
  })
}

/**
 * A style's root properties (`?terrain=style`): with an empty `<Terrain>`, the earth builds terrain from the style's
 * `terrain` (DEM fixture, exaggeration 1.5) and the camera starts at its `center`, `zoom`, `bearing` and `pitch`.
 */
const styleRoot = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&terrain=style')

  await page.waitForFunction(
    () => {
      const t = window.earth?.inspect().terrain

      return t && t.tilesLoaded > 10 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(2000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL('style-root.png', OUT), png)
  const stats = await analyse(
    page,
    png,
    `
    let green = 0
    for (let i = 0; i < px.length; i += 4) if (px[i + 1] > px[i] + 20 && px[i + 1] > px[i + 2] + 20) green++
    return { greenShare: +(green / (px.length / 4)).toFixed(3) }
  `,
  )
  const heights = await fixtureHeightErrors(page, 1.5)
  const { inspection, attributions } = await page.evaluate(() => ({ inspection: window.earth.inspect(), attributions: window.earth.getAttributions() }))

  await page.close()
  results.push({ check: 'style root properties', ...stats, heights, fromStyle: inspection.terrain?.fromStyle, camera: inspection.camera, attributions, errors })
}

/** Heights under a 7 × 7 grid over 2.4° around (-90°, 0°), against the fixture function times `exaggeration`. */
const fixtureHeightErrors = async (page, exaggeration = 1) => {
  const points = []

  for (let i = 0; i < 49; i++) points.push([-91.2 + (i % 7) * 0.4, -1.2 + Math.floor(i / 7) * 0.4])

  const sampled = await page.evaluate(
    points => points.map(([longitudeDegrees, latitudeDegrees]) => window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees])),
    points,
  )
  const errors = sampled.flatMap((height, index) => (height === null ? [] : [Math.abs(height - exaggeration * fixtureHeightMeters(...points[index]))]))

  return { count: errors.length, maximum: Number(Math.max(...errors).toFixed(2)) }
}

/**
 * `<Terrain exaggeration>`: heights read under a grid are the fixture's times the exaggeration, a new value applies
 * without reloading the terrain, and the flat map draws it.
 */
const terrainExaggeration = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&camera=-90,0,0,400000,0,-90${query}`)
  const settled = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const t = inspection?.terrain

        return (
          t &&
          t.tilesLoaded > 10 &&
          t.tilesDownloading === 0 &&
          t.tilesParsing === 0 &&
          t.imageryCompositionsPending === 0 &&
          inspection.view.morph === (inspection.view.mode === '2d' ? 1 : 0)
        )
      },
      null,
      { timeout: 240_000, polling: 500 },
    )

  await settled()
  await page.waitForTimeout(1000)
  const exaggerated = await fixtureHeightErrors(page, 2)

  await page.evaluate(() => {
    window.terrainBeforeChange = window.earth.terrain
  })
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-90, 0], distanceMeters: 80000, headingDegrees: 30, pitchDegrees: -25 }))
  await settled()
  await page.waitForTimeout(1500)
  const pngExaggerated = await page.screenshot()

  writeFileSync(new URL(`exaggeration-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), pngExaggerated)
  await page.evaluate(() => window.setExaggeration(1))
  await page.waitForTimeout(1500)
  const pngPlain = await page.screenshot()
  const changedShare = await page.evaluate(
    async ([a, b]) => {
      const load = async data => {
        const image = new Image()

        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = document.createElement('canvas')

        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')

        context.drawImage(image, 0, 0)

        return context.getImageData(0, 0, image.width, image.height).data
      }
      const [pa, pb] = [await load(a), await load(b)]
      let changed = 0

      for (let i = 0; i < pa.length; i += 4) if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 30) changed++

      return Number((changed / (pa.length / 4)).toFixed(3))
    },
    [pngExaggerated.toString('base64'), pngPlain.toString('base64')],
  )

  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-90, 0], distanceMeters: 400000, headingDegrees: 0, pitchDegrees: -90 }))
  await settled()
  await page.waitForTimeout(1000)
  const plain = await fixtureHeightErrors(page, 1)
  const sameTerrain = await page.evaluate(() => window.terrainBeforeChange === window.earth.terrain)

  await page.close()
  results.push({ check: `terrain exaggeration, ${name}`, exaggerated, plain, changedShare, sameTerrain, errors })
}

/**
 * Georeferenced image and video sources (`?georef=image|video`: a four-colour picture over a skewed quad). The image
 * lines up with its corners (colours inside each corner, its white margin just inside every edge); the video changes
 * colour over time. Points are placed with the same projective map the source uses, in Web Mercator.
 */
const georeferenced = async (kind, query, label = kind) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&georef=${kind}&camera=-90,0,0,8000,0,-90${query}`)

  // Tile counts can read settled for a moment between two levels of the terrain: wait for `idle`, which also covers
  // queued tiles and redraws. A playing video redraws without end and never goes idle: it waits for the tiles only.
  await page.waitForFunction(
    kind => {
      const inspection = window.earth?.inspect()
      const t = inspection?.terrain

      if (!t || t.tilesLoaded <= 4) return false

      return kind === 'video'
        ? t.tilesDownloading === 0 &&
            t.tilesParsing === 0 &&
            t.imageryCompositionsPending === 0 &&
            window.earth.terrain.tiles.stats.queued === 0 &&
            !window.earth.terrain.tiles.isLoading
        : inspection.idle
    },
    kind,
    { timeout: 240_000, polling: 500 },
  )
  // `idle` does not cover the picture's own download: give it time to arrive and redraw.
  await page.waitForTimeout(3000)
  // Where picture coordinates (u right, v up) land on the screen.
  const locate = () =>
    page.evaluate(() => {
      const mercator = ([longitude, latitude]) => [(longitude + 180) / 360, 0.5 + Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360)) / (2 * Math.PI)]
      const [tl, tr, br, bl] = window.georefCorners.map(mercator)
      // Heckbert's unit square to quad: bottom-left, bottom-right, top-right, top-left.
      const [p0, p1, p2, p3] = [bl, br, tr, tl]
      const dx1 = p1[0] - p2[0],
        dx2 = p3[0] - p2[0],
        dx3 = p0[0] - p1[0] + p2[0] - p3[0]
      const dy1 = p1[1] - p2[1],
        dy2 = p3[1] - p2[1],
        dy3 = p0[1] - p1[1] + p2[1] - p3[1]
      const den = dx1 * dy2 - dy1 * dx2
      const g = (dx3 * dy2 - dy3 * dx2) / den,
        h = (dx1 * dy3 - dy1 * dx3) / den
      const a = p1[0] - p0[0] + g * p1[0],
        b = p3[0] - p0[0] + h * p3[0],
        d = p1[1] - p0[1] + g * p1[1],
        e = p3[1] - p0[1] + h * p3[1]
      const at = (u, v) => {
        const w = g * u + h * v + 1
        const x = (a * u + b * v + p0[0]) / w,
          y = (d * u + e * v + p0[1]) / w
        const longitude = x * 360 - 180,
          latitude = (Math.atan(Math.sinh((y - 0.5) * 2 * Math.PI)) * 180) / Math.PI
        const position = [longitude, latitude]
        const projected = window.earth.project([position[0], position[1], window.earth.queryTerrainElevation(position) ?? 0])

        return [projected.xPixels, projected.yPixels]
      }

      return {
        at: {
          red: at(0.25, 0.75),
          green: at(0.75, 0.75),
          blue: at(0.75, 0.25),
          yellow: at(0.25, 0.25),
          marginInside: at(0.25, 0.94),
          marginOutside: at(0.25, 0.985),
          centre: at(0.5, 0.5),
          outsideAbove: at(0.25, 1.05),
        },
      }
    })
  const sample = async points => {
    const png = await page.screenshot()

    return analyse(
      page,
      png,
      `
      const points = ${JSON.stringify(points)}
      const out = {}
      for (const [name, [x, y]] of Object.entries(points)) {
        let r = 0, g = 0, b = 0, n = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const i = ((Math.round(y) + dy) * width + Math.round(x) + dx) * 4
          r += px[i]; g += px[i + 1]; b += px[i + 2]; n++
        }
        out[name] = [r / n, g / n, b / n]
      }
      return out
    `,
    )
  }
  const { at } = await locate()
  const result = { check: `georeferenced ${label}`, errors }
  const first = await sample(at)

  result.first = first
  if (kind === 'image') {
    const dominant = ([r, g, b]) =>
      r > 1.7 * Math.max(g, b)
        ? 'red'
        : g > 1.5 * Math.max(r, b)
          ? 'green'
          : b > 1.7 * Math.max(r, g)
            ? 'blue'
            : r > 1.7 * b && g > 1.7 * b
              ? 'yellow'
              : r > 120 && g > 120 && b > 120
                ? 'white'
                : 'other'

    result.colours = Object.fromEntries(Object.entries(first).map(([name, rgb]) => [name, dominant(rgb)]))
    writeFileSync(new URL('georef-image.png', OUT), await page.screenshot())
  } else {
    // Redraws follow the compositor's speed (slow on SwiftShader): sample until the colour has moved.
    const hues = [first.centre]

    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(500)
      hues.push((await sample({ centre: at.centre })).centre)
      if (Math.max(...hues.map(rgb => Math.max(...rgb.map((value, channel) => Math.abs(value - hues[0][channel]))))) > 40) break
    }

    result.hues = hues
    result.maximumHueChange = Math.max(...hues.map(rgb => Math.max(...rgb.map((value, channel) => Math.abs(value - hues[0][channel])))))
    writeFileSync(new URL('georef-video.png', OUT), await page.screenshot())
  }

  await page.close()
  results.push(result)
}

/**
 * Keyboard and accessibility: the map is a labelled region in the tab order, keys move the camera, a double
 * click zooms, `prefers-reduced-motion` switches the view at once, and axe-core finds no violation with the
 * controls, anchored pins and an open popup on the page.
 */
const accessibility = async () => {
  const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
  const runAxe = async page => {
    await page.addScriptTag({ path: axePath })

    return page.evaluate(async () => {
      // WCAG 2.2 A and AA rules. Anchored elements faded behind terrain (`occludedOpacity`) are left out on purpose: the fade
      // shows they are hidden, as MapLibre's `opacityWhenCovered` does, so their text is not meant to be read there.
      const context = { exclude: [['[data-visibility="occluded"]']] }
      const options = { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }
      const { violations } = await window.axe.run(context, options)

      return violations.map(v => ({ id: v.id, impact: v.impact, targets: v.nodes.map(n => n.target.join(' ')).slice(0, 5) }))
    })
  }
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&anchors&camera=-90,0,3900,40000,0,-60', { width: 1000, height: 640 })

  await page.waitForFunction(() => window.earth?.inspect().loaded === true && window.anchors?.peak?.visibility === 'visible', null, {
    timeout: 240_000,
    polling: 500,
  })
  const settle = () => page.waitForFunction(() => !window.earth.camera.animating && !window.earth.view.transitioning, null, { timeout: 60_000 })
  const view = () => page.evaluate(() => window.earth.camera.getView())
  const result = { check: 'keyboard and accessibility' }

  result.region = await page.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Map"]')

    return region === null ? null : { tabIndex: region.tabIndex, holdsCanvas: region.querySelector('canvas') !== null }
  })
  // Tab from the page's start reaches the map (the "Examples" link comes first)
  await page.evaluate(() => document.activeElement?.blur())
  for (let press = 0; press < 3 && !(await page.evaluate(() => document.activeElement?.getAttribute('role') === 'region')); press++) {
    await page.keyboard.press('Tab')
  }

  result.focusedByTab = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'region')
  await page.focus('[role="region"][aria-label="Map"]')

  await settle()
  const start = await view()

  await page.keyboard.press('ArrowRight')
  await settle()
  const panned = await view()

  result.panEastDegrees = panned.center[0] - start.center[0]
  result.panLatitudeChange = panned.center[1] - start.center[1]
  await page.keyboard.press('=')
  await settle()
  result.zoomInDelta = (await view()).zoom - panned.zoom
  const beforeTurn = await view()

  await page.keyboard.press('Shift+ArrowRight')
  await settle()
  const turned = await view()

  result.turnDegrees = turned.headingDegrees - beforeTurn.headingDegrees
  await page.keyboard.press('Shift+ArrowUp')
  await settle()
  result.tiltDegrees = (await view()).pitchDegrees - turned.pitchDegrees
  const beforeZoomOut = await view()

  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await settle()
  result.twoZoomOutsDelta = (await view()).zoom - beforeZoomOut.zoom
  result.pageScrolled = await page.evaluate(() => scrollX !== 0 || scrollY !== 0)

  // Double click zooms in on the point (away from the pins in the middle)
  const beforeDoubleClick = await view()

  await page.mouse.dblclick(250, 480)
  await page.waitForTimeout(800)
  await settle()
  result.doubleClickZoomDelta = (await view()).zoom - beforeDoubleClick.zoom

  // axe with the controls and anchors, then with a popup open (opened from the keyboard)
  result.violations = await runAxe(page)
  await page.focus('button[aria-label="Fixture peak"]')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.anchors.popup?.visibility === 'visible', null, { timeout: 10_000 })
  result.popupViolations = await runAxe(page)
  writeFileSync(new URL('accessibility.png', OUT), await page.screenshot())
  await page.close()

  // Reduced motion: the view button switches at once
  const reduced = await open('/?fixtures&stats=0&atmosphere=0', { width: 1000, height: 640 })

  await reduced.page.emulateMedia({ reducedMotion: 'reduce' })
  await reduced.page.waitForFunction(() => window.earth?.camera.ready === true && document.querySelector('button[aria-label="Switch to the flat map"]'), null, {
    timeout: 120_000,
  })
  await reduced.page.evaluate(() => {
    window.morphFrames = []
    window.earth.addEventListener('update', () => window.morphFrames.push(window.earth.view.morph))
  })
  await reduced.page.click('button[aria-label="Switch to the flat map"]')
  await reduced.page.waitForFunction(() => window.earth.view.mode === '2d' && !window.earth.view.transitioning, null, { timeout: 30_000 })
  result.reducedMotionInBetweenFrames = await reduced.page.evaluate(() => window.morphFrames.filter(morph => morph > 0 && morph < 1).length)
  await reduced.page.close()

  results.push({ ...result, errors: [...errors, ...reduced.errors] })
}

/**
 * Box zoom and cooperative gestures. Shift + drag zooms to the box; with `?cooperative` the wheel zooms only with
 * Ctrl and one finger leaves the map alone (with a hint) while two fingers pinch it. Without it, one finger still
 * pans, as before.
 */
const gestures = async () => {
  const result = { check: 'box zoom and cooperative gestures' }
  const waitLoaded = page => page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  const settle = page => page.waitForFunction(() => !window.earth.camera.animating && !window.earth.view.transitioning, null, { timeout: 60_000 })
  const view = page => page.evaluate(() => window.earth.camera.getView())

  // Box zoom, on a desktop
  const desktop = await open('/?fixtures&stats=0&atmosphere=0&camera=-90,0,0,60000,0,-80', { width: 1000, height: 640 })

  await waitLoaded(desktop.page)
  await settle(desktop.page)
  const before = await view(desktop.page)
  const boxCentre = await desktop.page.evaluate(() => window.earth.camera.unproject({ xPixels: 400, yPixels: 260 }))

  await desktop.page.evaluate(() => {
    window.boxMapClicks = 0
    window.earth.addEventListener('click', () => window.boxMapClicks++)
  })
  await desktop.page.keyboard.down('Shift')
  await desktop.page.mouse.move(300, 200)
  await desktop.page.mouse.down()
  await desktop.page.mouse.move(400, 260, { steps: 4 })
  await desktop.page.mouse.move(500, 320, { steps: 4 })
  result.boxShown = await desktop.page.evaluate(() => document.querySelector('.earthkit-box-zoom') !== null)
  writeFileSync(new URL('box-zoom.png', OUT), await desktop.page.screenshot())
  await desktop.page.mouse.up()
  await desktop.page.keyboard.up('Shift')
  await desktop.page.waitForTimeout(300)
  await settle(desktop.page)
  const after = await view(desktop.page)

  result.boxZoomDelta = after.zoom - before.zoom
  result.boxCentreOffsetDegrees = Math.hypot(after.center[0] - boxCentre[0], after.center[1] - boxCentre[1])
  result.boxHeadingChange = after.headingDegrees - before.headingDegrees
  result.boxRemoved = await desktop.page.evaluate(() => document.querySelector('.earthkit-box-zoom') === null)
  result.boxMapClicks = await desktop.page.evaluate(() => window.boxMapClicks)
  await desktop.page.close()

  // Cooperative gestures, wheel
  const wheel = await open('/?fixtures&stats=0&atmosphere=0&cooperative&camera=-90,0,0,60000,0,-80', { width: 1000, height: 640 })

  await waitLoaded(wheel.page)
  await settle(wheel.page)
  const wheelStart = await view(wheel.page)

  await wheel.page.mouse.move(500, 320)
  await wheel.page.mouse.wheel(0, -400)
  await wheel.page.waitForTimeout(500)
  result.plainWheelZoomDelta = (await view(wheel.page)).zoom - wheelStart.zoom
  result.wheelHint = await wheel.page.evaluate(() => {
    const hint = document.querySelector('.earthkit-cooperative-hint')

    return hint === null ? null : { text: hint.textContent, opacity: hint.style.opacity, role: hint.getAttribute('role') }
  })
  writeFileSync(new URL('cooperative-hint.png', OUT), await wheel.page.screenshot())
  await wheel.page.keyboard.down('Control')
  await wheel.page.mouse.wheel(0, -400)
  await wheel.page.keyboard.up('Control')
  await wheel.page.waitForTimeout(1000)
  result.controlWheelZoomDelta = (await view(wheel.page)).zoom - wheelStart.zoom
  await wheel.page.close()

  // Touch, on a phone: CDP touch events, as a finger would send them
  const touchRun = async query => {
    const context = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    const page = await context.newPage()

    await page.goto(`${BASE}/?fixtures&stats=0&atmosphere=0${query}&camera=-90,0,0,60000,0,-80`)
    await waitLoaded(page)
    await settle(page)
    const cdp = await context.newCDPSession(page)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
    const settleFrames = () => page.waitForTimeout(600)
    const start = await view(page)

    // One finger drags 150 pixels up
    await touch('touchStart', [[195, 450]])
    for (let step = 1; step <= 10; step++) await touch('touchMove', [[195, 450 - step * 15]])

    await touch('touchEnd', [])
    await settleFrames()
    await settle(page)
    const afterOne = await view(page)
    const hint = await page.evaluate(() => document.querySelector('.earthkit-cooperative-hint')?.textContent ?? null)

    // Two fingers spread apart: zoom in
    await touch('touchStart', [
      [165, 350],
      [225, 350],
    ])
    for (let step = 1; step <= 10; step++) {
      await touch('touchMove', [
        [165 - step * 8, 350],
        [225 + step * 8, 350],
      ])
    }

    await touch('touchEnd', [])
    await settleFrames()
    await settle(page)
    const afterTwo = await view(page)

    await context.close()

    return {
      oneFingerMovedDegrees: Math.hypot(afterOne.center[0] - start.center[0], afterOne.center[1] - start.center[1]),
      hint,
      pinchZoomDelta: afterTwo.zoom - afterOne.zoom,
    }
  }

  result.touchCooperative = await touchRun('&cooperative')
  result.touchDefault = await touchRun('')

  results.push({ ...result, errors: [...desktop.errors, ...wheel.errors] })
}

/**
 * `Imagery.screenClip`: every imagery layer is clipped to one side of the middle of the canvas. The kept half must
 * look as before (imagery, labels and buildings), the other half must change (they are gone: bare terrain).
 */
const screenClip = async (name, query, side) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0${query}`)
  const settled = async () => {
    await page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const t = inspection?.terrain

        return t && t.tilesLoaded > 20 && t.tilesDownloading === 0 && t.tilesParsing === 0 && t.imageryCompositionsPending === 0 && inspection.idle
      },
      null,
      { timeout: 240_000, polling: 500 },
    )
    await page.waitForTimeout(2500) // tile and label fades
  }

  await settled()
  const before = await page.screenshot()

  // Protected state, read for the check only: the earth's imagery layers.
  await page.evaluate(side => {
    for (const imagery of window.earth.imagery) imagery.screenClip = { side, positionFraction: 0.5 }

    window.earth.requestFrame()
  }, side)
  await settled()
  const after = await page.screenshot()

  writeFileSync(new URL(`screen-clip-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), after)
  const halves = await page.evaluate(
    async ({ before, after, side }) => {
      const pixels = async data => {
        const image = new Image()

        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = document.createElement('canvas')

        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')

        context.drawImage(image, 0, 0)

        return context.getImageData(0, 0, image.width, image.height)
      }
      const a = await pixels(before)
      const b = await pixels(after)
      const { width, height } = a
      // Share of pixels that changed visibly, in the kept half and in the clipped half, a few pixels away from the line.
      const counts = { kept: [0, 0], clipped: [0, 0] }

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const along = side === 'left' || side === 'right' ? x / width : y / height

          if (Math.abs(along - 0.5) < 0.02) continue

          const firstHalf = along < 0.5
          const kept = (side === 'left' || side === 'top') === firstHalf
          const i = (y * width + x) * 4
          const changed = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 30
          const count = kept ? counts.kept : counts.clipped

          count[0] += changed ? 1 : 0
          count[1]++
        }
      }

      // What is left in the clipped half must be bare terrain: no label or building standing out of its mean colour.
      const mean = [0, 0, 0]
      const clippedPixels = []

      // Below the black space over the horizon, clear of the map controls (top right) and the attribution (bottom right).
      for (let y = 80; y < height - 24; y++) {
        for (let x = 0; x < width - 60; x++) {
          const along = side === 'left' || side === 'right' ? x / width : y / height

          if (Math.abs(along - 0.5) < 0.02 || (side === 'left' || side === 'top') === along < 0.5) continue

          const i = (y * width + x) * 4

          clippedPixels.push(i)
          for (let channel = 0; channel < 3; channel++) mean[channel] += b.data[i + channel]
        }
      }

      for (let channel = 0; channel < 3; channel++) mean[channel] /= clippedPixels.length

      const standingOut = clippedPixels.filter(
        i => Math.abs(b.data[i] - mean[0]) + Math.abs(b.data[i + 1] - mean[1]) + Math.abs(b.data[i + 2] - mean[2]) > 60,
      ).length

      return {
        keptChangedShare: +(counts.kept[0] / counts.kept[1]).toFixed(4),
        clippedChangedShare: +(counts.clipped[0] / counts.clipped[1]).toFixed(4),
        clippedStandingOutShare: +(standingOut / clippedPixels.length).toFixed(4),
      }
    },
    { before: before.toString('base64'), after: after.toString('base64'), side },
  )

  await page.close()
  results.push({ check: `screen clip, ${name}`, ...halves, errors })
}

// Every check, in suite order: `area/variant` (or the area alone), and what it runs. Ids name checks on the command
// line (`run.mjs labels/webgl2`) and in the coverage records; renaming one makes it run once more.
const HEATMAP_2D_VIEW = '&view=2d&camera=139.12,35.37,0,40000,0,-90'
const RELIEF_FUJI = '&camera=138.75,35.42,0,15000,0,-89&view=2d'
// Pitched from the south-west, close: walls, roofs, the courtyard and the glass tower.
const BUILDINGS_PITCHED = '&camera=-90,0,3900,700,20,-25'
/**
 * The measuring plugin (`?example=measure`, @earthkit/measure): a distance and an area drawn by tapping, mouse or
 * finger, globe or flat map. The figure follows the pointer while drawing; finished measurements are geodesic on the
 * WGS84 ellipsoid, labelled on the map with anchored elements, and a line's elevation profile samples the loaded terrain.
 */
const measuring = async (name, { touch = false, flat = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = []

  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=measure&camera=-90,0,0,60000,0,-60`)
  const idle = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
      },
      null,
      { timeout: 240_000, polling: 300 },
    )

  await idle()
  if (flat) {
    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await page.waitForTimeout(500)
    await idle()
  }

  const tap = async (x, y) => {
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
    await page.waitForTimeout(150)
  }
  const result = { check: `measuring, ${name}`, errors }

  await page.evaluate(() => window.measure.setMode('distance'))
  await tap(420, 200)
  await tap(620, 220)
  // The figure follows the mouse (touch screens have no hover: the last tap is the end).
  if (!touch) {
    const before = await page.evaluate(() => window.measure.getState().live.lengthMeters)

    await page.mouse.move(700, 320, { steps: 4 })
    await page.waitForTimeout(150)
    const after = await page.evaluate(() => window.measure.getState().live)

    result.liveFollowsPointer = after.positions.length === 3 && after.lengthMeters > before
  }

  await tap(700, 320)
  await tap(700, 320) // the last vertex finishes the line
  await page.evaluate(() => window.measure.setMode('area'))
  for (const [x, y] of [
    [440, 380],
    [600, 370],
    [620, 500],
    [450, 510],
  ]) {
    await tap(x, y)
  }

  result.liveArea = await page.evaluate(() => window.measure.getState().live?.areaSquareMeters ?? 0)
  await tap(440, 380) // the first vertex closes the ring
  await page.evaluate(() => window.measure.setMode('static'))
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(800)
  Object.assign(
    result,
    await page.evaluate(() => {
      const { measurements, live } = window.measure.getState()
      // A spherical cross-check of the geodesic figures (they differ by well under 1 %).
      const radians = Math.PI / 180
      const sphere = (a, b) => {
        const s =
          Math.sin(((b[1] - a[1]) * radians) / 2) ** 2 + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin(((b[0] - a[0]) * radians) / 2) ** 2

        return 2 * 6_371_008.8 * Math.asin(Math.sqrt(s))
      }
      const distance = measurements.find(each => each.kind === 'distance')
      const area = measurements.find(each => each.kind === 'area')
      const sphericalLength =
        distance === undefined ? 0 : distance.positions.slice(1).reduce((sum, position, index) => sum + sphere(distance.positions[index], position), 0)
      const profile = distance === undefined ? null : window.measure.elevationProfile(distance.id, { sampleCount: 64 })
      const heights = profile?.samples.filter(sample => sample.heightMeters !== null).map(sample => sample.heightMeters) ?? []

      return {
        kinds: measurements.map(each => each.kind),
        vertices: measurements.map(each => each.positions.length),
        liveAfter: live,
        lengthMeters: distance?.lengthMeters ?? 0,
        lengthAgainstSphere: distance === undefined ? 0 : distance.lengthMeters / sphericalLength,
        areaSquareMeters: area?.areaSquareMeters ?? 0,
        perimeterMeters: area?.perimeterMeters ?? 0,
        profile:
          profile === null
            ? null
            : { samples: profile.samples.length, known: heights.length, finite: heights.every(Number.isFinite), lengthMeters: profile.lengthMeters },
        labels: [...document.querySelectorAll('.measure-label')].map(element => element.textContent),
        chart: document.querySelector('[data-testid="measure-profile"] polyline') !== null,
      }
    }),
  )
  const png = await page.screenshot()

  writeFileSync(new URL(`measuring-${name.replaceAll(' ', '-').replace(',', '')}.png`, OUT), png)
  Object.assign(
    result,
    await analyse(
      page,
      png,
      `
    // Right of the card: the yellow lines and fills, dimmed on the lit globe (red at least green, blue far under both;
    // the fixture ground is green or grey).
    let yellow = 0
    for (let y = 0; y < height; y++) for (let x = 360; x < width; x++) {
      const i = (y * width + x) * 4
      if (px[i] > 100 && px[i + 1] > 70 && px[i] >= px[i + 1] && px[i + 2] < px[i + 1] * 0.5) yellow++
    }
    return { yellowPixels: yellow }
  `,
    ),
  )
  await page.close()
  results.push(result)
}

/**
 * The default controllers' pointer input, on the globe or the flat map: a drag keeps the grabbed point under the
 * pointer, the wheel zooms in to the point under it and out keeping heading and pitch, a double click halves the
 * distance, the right button turns (and on the globe tilts) about the point under it, and a drag let go while moving
 * flings on, then stops.
 */
const pointerControls = async ({ flat = false } = {}) => {
  const result = { check: flat ? 'flat map pointer controls' : 'globe pointer controls' }
  const address = flat ? '/?fixtures&stats=0&atmosphere=0&view=2d&camera=-90,0,0,60000,0,-90' : '/?fixtures&stats=0&atmosphere=0&camera=-90,0,0,60000,30,-60'
  const { page, errors } = await open(address, { width: 1000, height: 640 })

  await page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  if (flat) await page.waitForFunction(() => window.earth.view.morph === 1, null, { timeout: 60_000, polling: 200 })

  const view = () => page.evaluate(() => window.earth.camera.getView())
  const under = (x, y) => page.evaluate(([x, y]) => window.earth.camera.unproject({ xPixels: x, yPixels: y }), [x, y])
  const offsetDegrees = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
  const frames = () => page.waitForTimeout(500)

  // A drag: the point grabbed stays under the pointer.
  const grabbed = await under(500, 400)

  await page.mouse.move(500, 400)
  await page.mouse.down()
  await page.mouse.move(620, 300, { steps: 10 })
  await frames()
  result.dragOffsetDegrees = offsetDegrees(await under(620, 300), grabbed)
  await page.mouse.up()
  await frames()

  // The wheel in: closer, the point under the pointer stays.
  const beforeIn = await view()
  const wheelPoint = await under(400, 300)

  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, -400)
  await frames()
  const afterIn = await view()

  result.wheelInZoomDelta = afterIn.zoom - beforeIn.zoom
  result.wheelInOffsetDegrees = offsetDegrees(await under(400, 300), wheelPoint)

  // The wheel out: farther, heading and pitch hold.
  await page.mouse.wheel(0, 800)
  await frames()
  const afterOut = await view()

  result.wheelOutZoomDelta = afterOut.zoom - afterIn.zoom
  result.wheelOutHeadingChange = afterOut.headingDegrees - afterIn.headingDegrees
  result.wheelOutPitchChange = afterOut.pitchDegrees - afterIn.pitchDegrees

  // A double click: half the distance to the point, which stays under the pointer.
  const beforeDouble = await view()
  const doublePoint = await under(500, 320)

  await page.mouse.dblclick(500, 320)
  await page.waitForTimeout(1000)
  result.doubleClickZoomDelta = (await view()).zoom - beforeDouble.zoom
  result.doubleClickOffsetDegrees = offsetDegrees(await under(500, 320), doublePoint)

  // The right button turns about the point under the pointer: across turns the heading, up tilts towards the horizon.
  const beforeTurn = await view()
  const pivot = await under(600, 380)

  await page.mouse.move(600, 380)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(700, 340, { steps: 10 })
  await frames()
  result.pivotMarkerShown = await page.evaluate(() => window.earth.getObjectByName('pivot marker') !== undefined)
  writeFileSync(new URL(`pointer-controls-${flat ? 'flat-map' : 'globe'}-turn.png`, OUT), await page.screenshot())
  await page.mouse.up({ button: 'right' })
  await frames()
  const afterTurn = await view()

  result.pivotMarkerRemoved = await page.evaluate(() => window.earth.getObjectByName('pivot marker') === undefined)
  result.turnHeadingChange = ((afterTurn.headingDegrees - beforeTurn.headingDegrees + 540) % 360) - 180
  result.turnPitchChange = afterTurn.pitchDegrees - beforeTurn.pitchDegrees
  result.turnPivotOffsetDegrees = offsetDegrees(await under(600, 380), pivot)

  // A fling: a drag let go while moving goes on past the pointer, slowing down, then stops. The moves are sent from the
  // page, one a frame, as a hand moves: from here, a slow frame on the software renderer would read as a pause.
  const flung = await under(500, 400)

  await page.mouse.move(500, 400)
  await page.mouse.down()
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientY: 400 }
        let step = 0
        const tick = () => {
          step++
          const clientX = 500 - step * 15

          window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, buttons: 1, clientX }))
          if (step < 8) {
            requestAnimationFrame(tick)

            return
          }

          window.dispatchEvent(new PointerEvent('pointerup', { ...pointer, button: 0, buttons: 0, clientX }))
          resolve()
        }

        requestAnimationFrame(tick)
      }),
  )
  await page.mouse.up()
  await page.waitForTimeout(2000)
  const afterFling = await view()

  result.flingPastPointerDegrees = offsetDegrees(await under(380, 400), flung)
  await page.waitForTimeout(500)
  const settled = await view()

  result.flingStillMovingDegrees = offsetDegrees(settled.center, afterFling.center)

  if (flat) {
    // Out to the map's top height: a wheel step out there leaves the map where it is, not sliding it from the pointer.
    await page.mouse.move(300, 250)
    for (let step = 0; step < 8; step++) {
      await page.mouse.wheel(0, 3000)
      await frames()
    }

    const top = await under(300, 250)

    await page.mouse.wheel(0, 400)
    await frames()
    result.topWheelOutOffsetDegrees = offsetDegrees(await under(300, 250), top)
  }

  writeFileSync(new URL(`pointer-controls-${flat ? 'flat-map' : 'globe'}.png`, OUT), await page.screenshot())
  await page.close()
  results.push({ ...result, errors })
}

const CHECKS = [
  ['precision/on', () => precision(true)],
  ['precision/off', () => precision(false)],
  ['map/atmosphere-off', () => map(false)],
  ['map/atmosphere-on', () => map(true)],
  ['map/height-fog', () => heightFog()],
  ['map/precomputed-atmosphere', () => precomputedAtmosphere()],
  ['map/haze-live', () => hazeLive()],
  ['map/stand-in-sky', () => standInSky()],
  ['map/shading-after-draw', () => shadingAfterDraw()],
  ['2d/atmosphere-off', () => map(false, '2d')],
  ['2d/atmosphere-on', () => map(true, '2d')],
  ['vector/overview', () => vectorMap('overview', '')],
  ['vector/close', () => vectorMap('close', '&camera=,,,9000,,-50')],
  ['vector/webgl2', () => vectorMap('webgl2', '&camera=,,,9000,,-50&webgl')],
  ['patterns/webgpu', () => vectorPatterns('webgpu', '')],
  ['patterns/webgl2', () => vectorPatterns('webgl2', '&webgl')],
  ['attribution', () => attribution()],
  ['controls', () => controls()],
  ['controls/globe-pointer', () => pointerControls()],
  ['controls/flat-map-pointer', () => pointerControls({ flat: true })],
  ['accessibility', () => accessibility()],
  ['gestures', () => gestures()],
  ['invalidate', () => vectorInvalidate()],
  ['style', () => vectorStyleRuntime()],
  ['lifecycle/plain', () => lifecycle('plain', '')],
  ['lifecycle/strict-mode', () => lifecycle('strict mode', '&strict')],
  ['provider', () => provider()],
  ['geojson/webgpu', () => geoJsonSources('webgpu', '')],
  ['geojson/webgl2', () => geoJsonSources('webgl2', '&webgl')],
  ['geojson/strict-mode', () => geoJsonSources('strict mode', '&strict')],
  ['heatmap/2d', () => heatmaps('2d', HEATMAP_2D_VIEW)],
  ['heatmap/2d-webgl2', () => heatmaps('2d webgl2', `${HEATMAP_2D_VIEW}&webgl`)],
  ['heatmap/3d', () => heatmaps('3d', '&camera=139.15,35.3,0,30000,20,-35')],
  ['query', () => featureQueries()],
  ['afterburner', () => afterburnerChecks()],
  ['camera', () => cameraAndEvents()],
  ['anchors', () => anchors()],
  ['animations', () => cameraAnimations()],
  ['sdf/near-atmosphere-off', () => sdfShapes('near, atmosphere off', '&atmosphere=0')],
  ['sdf/near-atmosphere-on', () => sdfShapes('near, atmosphere on', '', { distanceMeters: 3000, pitchDegrees: -10 })],
  ['sdf/far-atmosphere-on', () => sdfShapes('far, atmosphere on', '', { distanceMeters: 40000, pitchDegrees: -10 })],
  ['sdf/2d', () => sdfShapes('2d', '&atmosphere=0', { pitchDegrees: -60, view: '2d' })],
  ['sdf/webgl2', () => sdfShapes('webgl2', '&atmosphere=0&webgl')],
  ['sdf/strict-mode', () => sdfShapes('strict mode', '&atmosphere=0&strict')],
  ['layers/webgpu', () => styleLayerTypes('webgpu', '')],
  ['layers/webgl2', () => styleLayerTypes('webgl2', '&webgl')],
  ['layers/registered-late', () => styleLayerTypes('registered late', '', { late: true })],
  ['relief/2d', () => reliefMap('2d', `&map=relief${RELIEF_FUJI}`)],
  ['relief/2d-webgl2', () => reliefMap('2d webgl2', `&map=relief${RELIEF_FUJI}&webgl`)],
  ['relief/3d', () => reliefMap('3d', '&map=relief&camera=138.75,35.42,0,15000,-20,-60')],
  ['relief/hillshade-seams', () => reliefMap('hillshade seams', '&map=hillshade&view=2d&camera=-89.8,0.03,0,30000,0,-89', SEAMS)],
  ['relief/hillshade-seams-webgl2', () => reliefMap('hillshade seams webgl2', '&map=hillshade&view=2d&camera=-89.8,0.03,0,30000,0,-89&webgl', SEAMS)],
  ['relief/hillshade-globe', () => reliefMap('hillshade globe', '&map=hillshade&camera=-90,0,3000,150000,0,-89', SEAMS)],
  ['georef/image', () => georeferenced('image', '')],
  ['georef/image-webgl2', () => georeferenced('image', '&webgl', 'image webgl2')],
  ['georef/video', () => georeferenced('video', '')],
  ['effects/webgpu', () => renderPassesAndDrapedLayers('webgpu', '&atmosphere=0')],
  ['effects/webgl2', () => renderPassesAndDrapedLayers('webgl2', '&atmosphere=0&webgl')],
  ['effects/atmosphere-on', () => renderPassesAndDrapedLayers('atmosphere on', '')],
  ['labels/top-down', () => screenSymbols('top-down', '&atmosphere=0&camera=138.74,35.36,0,40000,0,-90')],
  ['labels/pitched', () => screenSymbols('pitched', '&atmosphere=0&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/atmosphere-on', () => screenSymbols('atmosphere on', '&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/2d', () => screenSymbols('2d', '&atmosphere=0&view=2d&camera=138.74,35.36,0,40000,0,-90')],
  ['labels/webgl2', () => screenSymbols('webgl2', '&atmosphere=0&webgl&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/strict-mode', () => screenSymbols('strict mode', '&atmosphere=0&strict&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/draped', () => screenSymbols('draped', '&atmosphere=0&symbols=draped&camera=138.74,35.36,0,40000,0,-30')],
  ['symbol-effects/webgpu', () => symbolEffects('webgpu', '')],
  ['symbol-effects/webgl2', () => symbolEffects('webgl2', '&webgl')],
  ['scripts/top-down', () => scriptLabels('top-down', '&atmosphere=0&camera=138.66,35.37,0,40000,0,-90')],
  ['scripts/webgl2', () => scriptLabels('webgl2', '&atmosphere=0&webgl&camera=138.66,35.37,0,40000,0,-90')],
  ['buildings/pitched', () => buildings('pitched', `&atmosphere=0${BUILDINGS_PITCHED}`)],
  ['buildings/top-down', () => buildings('top-down', '&atmosphere=0&camera=-90,0,3900,1200,0,-90')],
  // Midday at -90° (19:00 UTC): lit by the sun, hazed.
  ['buildings/atmosphere-on', () => buildings('atmosphere on', `&date=2026-11-22T19:00:00Z${BUILDINGS_PITCHED}`)],
  ['buildings/2d', () => buildings('2d', '&atmosphere=0&view=2d&camera=-90,0,3900,1200,20,-90')],
  ['buildings/webgl2', () => buildings('webgl2', `&atmosphere=0&webgl${BUILDINGS_PITCHED}`)],
  ['buildings/strict-mode', () => buildings('strict mode', `&atmosphere=0&strict${BUILDINGS_PITCHED}`)],
  ['buildings/draped', () => buildings('draped', `&atmosphere=0&extrusions=draped${BUILDINGS_PITCHED}`)],
  // Without the town grid and from zoom 11 (the road-label minzoom), road names win room: along their roads, glyph by glyph.
  ['roads/pitched', () => screenSymbols('road names, pitched', '&atmosphere=0&camera=138.74,35.36,0,12000,0,-30', 'vector')],
  ['roads/top-down', () => screenSymbols('road names, top-down', '&atmosphere=0&camera=138.74,35.36,0,12000,0,-90', 'vector')],
  ['dem/heights', () => rasterDemTerrain('heights', '&camera=-90,0,0,400000,0,-90', { heights: true })],
  [
    'dem/heights-quantized-mesh',
    () => rasterDemTerrain('heights, quantized-mesh for comparison', '&terrain=quantized-mesh&camera=-90,0,0,400000,0,-90', { heights: true }),
  ],
  ['dem/pitched', () => rasterDemTerrain('pitched', '&camera=-90,0,0,80000,30,-25')],
  ['dem/pitched-webgl2', () => rasterDemTerrain('pitched webgl2', '&camera=-90,0,0,80000,30,-25&webgl')],
  ['dem/north-pole', () => rasterDemTerrain('north pole', '&camera=0,90,0,6000000,0,-90')],
  ['dem/2d', () => rasterDemTerrain('2d', '&camera=-90,0,0,80000,30,-40&view=2d')],
  ['style-root', () => styleRoot()],
  ['water/quantized-mesh', () => waterMask('quantized-mesh', '')],
  ['water/quantized-mesh-webgl2', () => waterMask('quantized-mesh webgl2', '&webgl')],
  ['water/raster-dem', () => waterMask('raster-dem', '&terrain=dem')],
  ['water/2d', () => waterMask('2d', '&view=2d')],
  ['water/sky-reflection', () => skyReflection('webgpu', '')],
  ['water/sky-reflection-webgl2', () => skyReflection('webgl2', '&webgl')],
  ['water/interaction', () => interactionExactness()],
  ['water/wake', () => wake()],
  ['boats/wake', () => boatsWake()],
  ['clouds/webgpu', () => cloudLayer('webgpu', '')],
  // WebGL2 without the atmosphere, whose lookup textures can take over ten minutes on a CPU rasteriser: the unlit path.
  ['clouds/webgl2', () => cloudLayer('webgl2', '&webgl&atmosphere=0')],
  ['weather/precipitation', () => precipitation('webgpu', '')],
  // WebGL2 without the atmosphere: the unlit path, and the drops' integer hash in GLSL.
  ['weather/precipitation-webgl2', () => precipitation('webgl2', '&webgl&atmosphere=0')],
  ['scatter/webgpu', () => scatterLayer('webgpu', '')],
  ['scatter/webgl2', () => scatterLayer('webgl2', '&webgl&atmosphere=0')],
  ['scatter/density', () => scatterDensity()],
  ['scatter/features', () => scatterFeatures()],
  ['scatter/surface', () => scatterSurface()],
  ['clouds/ultra', () => cloudVolume()],
  ['clouds/light-shafts', () => lightShafts()],
  ['exaggeration/raster-dem', () => terrainExaggeration('raster-dem', '&terrain=dem&exaggeration=2')],
  ['exaggeration/quantized-mesh', () => terrainExaggeration('quantized-mesh', '&exaggeration=2')],
  ['exaggeration/2d', () => terrainExaggeration('2d', '&terrain=dem&exaggeration=2&view=2d')],
  ['screen-clip/buildings', () => screenClip('buildings', `&map=buildings${BUILDINGS_PITCHED}`, 'left')],
  ['screen-clip/labels', () => screenClip('labels', '&map=labels&camera=138.74,35.36,0,40000,0,-90', 'right')],
  ['screen-clip/webgl2', () => screenClip('webgl2', `&map=buildings&webgl${BUILDINGS_PITCHED}`, 'top')],
  ['draw/drawing-globe-mouse', () => drawing('globe, mouse')],
  ['draw/drawing-globe-touch', () => drawing('globe, touch', { touch: true })],
  ['draw/drawing-flat-touch', () => drawing('flat map, touch', { touch: true, flat: true })],
  ['draw/editing-globe-mouse', () => editing('globe, mouse')],
  ['draw/editing-globe-touch', () => editing('globe, touch', { touch: true })],
  ['draw/editing-flat-touch', () => editing('flat map, touch', { touch: true, flat: true })],
  ['draw/shapes-globe-mouse', () => shapes('globe, mouse')],
  ['draw/transforming-globe-mouse', () => transforming('globe, mouse')],
  ['draw/transforming-flat-touch', () => transforming('flat map, touch', { touch: true, flat: true })],
  ['draw/shapes-flat-touch', () => shapes('flat map, touch', { touch: true, flat: true })],
  ['draw/solids-over-sky', () => solidsOverSky()],
  ['draw/mesh-editing-globe-mouse', () => meshEditing('globe, mouse')],
  ['draw/mesh-editing-globe-touch', () => meshEditing('globe, touch', { touch: true })],
  ['measure/measuring-globe-mouse', () => measuring('globe, mouse')],
  ['measure/measuring-flat-touch', () => measuring('flat map, touch', { touch: true, flat: true })],
  ['examples/earth', () => galleryExample('earth')],
  [
    'examples/performance',
    () =>
      galleryExample('performance', '', async page => {
        await page.waitForFunction(() => window.performanceSample?.framesPerSecond > 0 && window.performanceSample.drawCalls > 0, null, {
          timeout: 60_000,
          polling: 250,
        })
        const sample = await page.evaluate(() => window.performanceSample)
        const panel = await page.locator('.example-detail').innerText()

        return { sample, panel }
      }),
  ],
  ['examples/city', () => galleryExample('city')],
  [
    'examples/labels',
    () =>
      galleryExample('labels', '', async (page, idle) => {
        await page.getByRole('button', { name: 'Vertical Japanese and Chinese' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(1500)
        // A vertical label is taller than wide.
        const tokyo = await page.evaluate(() => window.earth.terrain.getScreenLabels().find(label => label.text === '東京都庁'))

        return { verticalLabel: tokyo === undefined ? null : { width: tokyo.box[2] - tokyo.box[0], height: tokyo.box[3] - tokyo.box[1] } }
      }),
  ],
  [
    'examples/geojson',
    () =>
      galleryExample('geojson', '&camera=84.5,28.3,0,400000,0,-90', async page => {
        // Manaslu stands alone at this zoom, at the centre, clear of the sidebar: a click on it opens its popup.
        const point = await page.evaluate(() => window.earth.project([84.5597, 28.5494]))

        await page.mouse.click(point.xPixels, point.yPixels)
        await page.waitForTimeout(1000)

        return { popup: await page.evaluate(() => document.querySelector('[role=dialog]')?.textContent ?? null) }
      }),
  ],
  [
    'examples/camera',
    () =>
      galleryExample('camera', '', async (page, idle) => {
        const settled = () => page.waitForFunction(() => !window.earth.camera.animating, null, { timeout: 120_000, polling: 200 })
        const onScreen = positions =>
          page.evaluate(
            list =>
              list.every(position => {
                const { xPixels, yPixels, visible } = window.earth.project(position)

                return visible && xPixels >= 0 && yPixels >= 0 && xPixels <= innerWidth && yPixels <= innerHeight
              }),
            positions,
          )

        await page.getByRole('button', { name: 'Frame the summits' }).click()
        await settled()
        const summits = [
          [6.8652, 45.8326],
          [7.6586, 45.9763],
          [7.2992, 45.9375],
          [7.6122, 46.0342],
          [7.2664, 45.5181],
        ]
        const framed = await onScreen(summits)

        // Followed: after the flight the moving marker stays at the centre of the screen.
        await page.getByRole('button', { name: 'Follow the paraglider' }).click()
        await settled()
        await page.waitForTimeout(1500)
        const follow = await page.evaluate(() => {
          const marker = document.querySelector('[aria-label="Paraglider"]').getBoundingClientRect()

          return {
            mode: window.earth.camera.trackingMode,
            offsetPixels: Math.hypot(marker.x + marker.width / 2 - innerWidth / 2, marker.y + marker.height / 2 - innerHeight / 2),
          }
        })

        // A drag ends it (right of the card).
        await page.mouse.move(560, 420)
        await page.mouse.down()
        await page.mouse.move(620, 440, { steps: 5 })
        await page.mouse.up()
        follow.afterDrag = await page.evaluate(() => window.earth.camera.trackingMode)

        // Orbiting: the heading turns while the centre stays on Mont Blanc.
        await page.getByRole('button', { name: 'Orbit Mont Blanc' }).click()
        await settled()
        const before = await page.evaluate(() => window.earth.camera.getView())

        await page.waitForTimeout(2500)
        const after = await page.evaluate(() => window.earth.camera.getView())
        const orbit = {
          turnedDegrees: ((((after.headingDegrees - before.headingDegrees) % 360) + 540) % 360) - 180,
          centreMovedDegrees: Math.hypot(after.center[0] - 6.8652, after.center[1] - 45.8326),
        }

        await page.evaluate(() => window.earth.camera.stop())

        // Limited: a jump out to the whole globe stops at zoom 7, inside the Alps.
        await page.getByRole('button', { name: 'Keep to the Alps' }).click()
        await page.evaluate(() => window.earth.camera.jumpTo({ center: [20, 50], zoom: 3, pitchDegrees: -90 }))
        await page.waitForTimeout(500)
        const limited = await page.evaluate(() => window.earth.camera.getView())

        await idle()

        return { framed, follow, orbit, limited: { zoom: limited.zoom, longitudeDegrees: limited.center[0], latitudeDegrees: limited.center[1] } }
      }),
  ],
  ['examples/heatmap', () => galleryExample('heatmap')],
  ['examples/loading', () => loadingExample()],
  [
    'examples/terrain',
    () =>
      galleryExample('terrain', '&camera=-77.15,0.02,0,30000,20,-30', async (page, idle) => {
        await page.getByRole('slider', { name: 'Exaggeration' }).fill('3')
        await page.getByRole('button', { name: 'Map and hillshade' }).click()
        await page.waitForTimeout(500)
        await idle()
        const exaggeration = await page.evaluate(() => window.earth.terrain.exaggeration)

        // No layers: the terrain material colours the ground by elevation, slope and aspect.
        await page.getByRole('button', { name: 'Stylised, no layers' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(1500)
        const stylized = await analyse(
          page,
          await page.screenshot(),
          `
      // Low ground between the fixture hills: green below 1200 m, earthy hilltops above.
      let green = 0, earth = 0, ground = 0
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
        if (r + g + b < 60) continue // sky
        ground++
        if (g > r + 8 && g > b + 15) green++
        else if (r > g && g > b && r - b > 30) earth++
      }
      return { green: green / ground, earth: earth / ground }
    `,
        )

        // Another preset is another material factory: the tiles reload with it.
        await page.getByRole('button', { name: 'monochrome' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(1500)
        const card = await page.evaluate(() => document.querySelector('.example-card').getBoundingClientRect().toJSON())
        const monochrome = await analyse(
          page,
          await page.screenshot(),
          `
      let grey = 0, ground = 0
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
        const x = (i / 4) % width, y = Math.floor(i / 4 / width)
        if (r + g + b < 60 || (x < ${card.right} && y < ${card.bottom})) continue // sky, the example's card
        ground++
        if (Math.max(r, g, b) - Math.min(r, g, b) < 12) grey++
      }
      return { grey: grey / ground }
    `,
        )

        return { exaggeration, stylized, monochrome }
      }),
  ],
  ['imagery/many-layers', () => manyImageryLayers()],
  [
    'examples/overlay',
    () =>
      galleryExample('overlay', '', async (page, idle) => {
        const radarShare = async () => {
          await idle()
          await page.waitForTimeout(1000)
          const card = await page.evaluate(() => document.querySelector('.example-card').getBoundingClientRect().toJSON())

          return analyse(
            page,
            await page.screenshot(),
            `
        // Radar colours over the green fixture imagery, below the card: more red or blue than green. The centre
        // of the rain moves between frames.
        let radar = 0, sumX = 0
        for (let y = Math.floor(height / 3); y < height - 40; y++) {
          for (let x = 0; x < width; x++) {
            if (x < ${card.right} && y < ${card.bottom}) continue // the example's card
            const i = (y * width + x) * 4
            if (px[i] > px[i + 1] + 15 || px[i + 2] > px[i + 1] + 15) { radar++; sumX += x }
          }
        }
        return { share: radar / (width * height), centreX: radar === 0 ? null : sumX / radar }
      `,
          )
        }
        const shown = await radarShare()

        await page.getByRole('button', { name: 'Play' }).click()
        await page.waitForTimeout(2000)
        await page.getByRole('button', { name: 'Pause' }).click()
        const played = await radarShare()

        await page.getByRole('slider', { name: 'Opacity' }).fill('0')
        const hidden = await radarShare()

        return { radar: { shown, played, hidden } }
      }),
  ],
  [
    'examples/geocoder',
    () =>
      galleryExample('geocoder', '', async (page, idle) => {
        // Typed letter by letter, faster than the pause: one search as you type, for the whole word.
        await page.evaluate(() => {
          window.geocoderSearches = []
          window.geocoder.addEventListener('results', event => window.geocoderSearches.push(event.query))
        })
        const input = page.getByTestId('geocoder-input')

        await input.click()
        await input.pressSequentially('fixture', { delay: 40 })
        await page.waitForFunction(() => window.geocoder.getState().status === 'success' && window.geocoder.getState().results.length > 0, null, {
          timeout: 30_000,
          polling: 100,
        })
        const options = await page.locator('[role="option"]').allTextContents()
        const expanded = await input.getAttribute('aria-expanded')

        await input.press('ArrowDown')
        const activeDescendant = await input.getAttribute('aria-activedescendant')
        const activeOptionId = await page.locator('[role="option"][aria-selected="true"]').getAttribute('id')

        await input.press('Enter')
        await page.waitForTimeout(300)
        await idle()
        await page.waitForTimeout(1000) // the marker's terrain height and fade
        const view = await page.evaluate(() => window.earth.camera.getView())
        const marker = await page.evaluate(() => {
          const element = document.querySelector('[data-earthkit-anchor] .example-pin')

          return element === null
            ? null
            : { visibility: element.closest('[data-earthkit-anchor]').dataset.visibility, label: element.getAttribute('aria-label') }
        })
        const listHidden = await page.locator('[role="listbox"]').evaluate(element => element.hidden)

        // A click near the peak, off the pin: what is there.
        await page.mouse.click(600, 400)
        await page.waitForFunction(() => window.geocoder.getState().reverse.status === 'success', null, { timeout: 30_000, polling: 100 })
        const reverse = await page.getByTestId('geocoder-reverse').textContent()
        const searches = await page.evaluate(() => window.geocoderSearches)

        return {
          geocoder: { searches, options, expanded, activeDescendant, activeOptionId, query: await input.inputValue(), view, marker, listHidden, reverse },
        }
      }),
  ],
  [
    'examples/compare',
    () =>
      galleryExample('compare', '', async (page, idle) => {
        // The street map (beige) before the line, the fixture imagery (green checker) after it: green per band of the screen.
        const green = async bands => {
          await idle()
          await page.waitForTimeout(1000)

          return analyse(
            page,
            await page.screenshot(),
            `
        const bands = ${JSON.stringify(bands)}
        return bands.map(([axis, from, to]) => {
          let greenPixels = 0, count = 0
          for (let y = 80; y < height; y++) for (let x = 0; x < width; x++) {
            const along = axis === 'x' ? x / width : y / height
            if (along < from || along >= to) continue
            const i = (y * width + x) * 4
            if (px[i + 1] > px[i] + 25 && px[i + 1] > px[i + 2] + 25) greenPixels++
            count++
          }
          return +(greenPixels / count).toFixed(3)
        })
      `,
          )
        }
        const handle = page.getByRole('slider', { name: 'Before and after' })
        const initial = await green([
          ['x', 0.05, 0.45],
          ['x', 0.55, 0.95],
        ])
        // Drag the grip from the middle to three quarters: the band between turns to the street map.
        const box = await handle.boundingBox()

        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 })
        await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2, { steps: 5 })
        await page.mouse.up()
        const dragged = {
          valueNow: Number(await handle.getAttribute('aria-valuenow')),
          camera: await page.evaluate(() => window.earth.camera.getView().center[0]),
          bands: await green([
            ['x', 0.55, 0.7],
            ['x', 0.8, 0.95],
          ]),
        }

        // The keyboard: Home puts the line at the left edge, the imagery everywhere.
        await handle.focus()
        await page.keyboard.press('Home')
        const keyboard = { valueNow: Number(await handle.getAttribute('aria-valuenow')), bands: await green([['x', 0.05, 0.95]]) }

        await page.keyboard.press('End')
        await page.keyboard.press('PageDown')
        await page.keyboard.press('PageDown')
        await page.keyboard.press('PageDown')
        await page.keyboard.press('PageDown')
        await page.keyboard.press('PageDown')
        // Top and bottom: the street map above the line, the imagery below.
        await page.getByRole('button', { name: 'Top and bottom' }).click()
        const horizontal = {
          orientation: await handle.getAttribute('aria-orientation'),
          bands: await green([
            ['y', 0.15, 0.45],
            ['y', 0.55, 0.95],
          ]),
        }

        return { compare: { initial, dragged, keyboard, horizontal } }
      }),
  ],
  [
    'examples/controllers',
    () =>
      galleryExample('controllers', '', async page => {
        // Each controller of @earthkit/controls takes over the camera when its button is pressed.
        const probe = () =>
          page.evaluate(() => ({
            height: window.controllersExample.heightAboveGroundMeters(),
            summit: window.controllersExample.distanceToSummitMeters(),
            position: window.controllersExample.position(),
          }))
        const distance = (from, to) => Math.hypot(...to.position.map((value, index) => value - from.position[index]))
        /** Waits for `condition` in the page; true when it timed out, so a failure says which step it was. */
        const waitFor = (condition, argument) =>
          page.waitForFunction(condition, argument, { timeout: 60_000, polling: 300 }).then(
            () => false,
            () => true,
          )
        const press = name => page.getByRole('button', { name, exact: true }).click()
        const viewport = page.viewportSize()

        // Walk: the eyes come down to 1.7 m above the ground.
        await press('Walk')
        const walkTimedOut = await waitFor(() => Math.abs(window.controllersExample.heightAboveGroundMeters() - 1.7) < 0.3)
        const walk = await probe()

        // Fly: lifted to its 2 m floor, it holds still without keys, then W held flies where the camera looks.
        await press('Fly')
        await page.mouse.click(viewport.width * 0.7, viewport.height / 2)
        const floorTimedOut = await waitFor(() => window.controllersExample.heightAboveGroundMeters() >= 1.99)
        const flyStart = await probe()

        await page.waitForTimeout(1000)
        const stillWithoutKeys = distance(flyStart, await probe())

        await page.keyboard.down('KeyW')
        const flyTimedOut = await waitFor(start => {
          const position = window.controllersExample.position()

          return Math.hypot(position[0] - start[0], position[1] - start[1], position[2] - start[2]) > 5
        }, flyStart.position)

        await page.keyboard.up('KeyW')
        const flyEnd = await probe()

        // Orbit: the camera takes over at 3 km from the fixture's peak.
        await press('Orbit')
        const orbitTimedOut = await waitFor(() => Math.abs(window.controllersExample.distanceToSummitMeters() - 3000) < 150)
        const orbit = await probe()

        // Back to the map's own controls, the keyboard on again: + zooms in.
        await press('Map')
        await page.waitForTimeout(500)
        const zoomBefore = await page.evaluate(() => window.earth.camera.getView().zoom)

        await page.focus('[role="region"][aria-label="Map"]')
        await page.keyboard.press('Equal')
        const zoomTimedOut = await waitFor(before => window.earth.camera.getView().zoom > before + 0.3, zoomBefore)

        return {
          controllers: {
            walkHeight: walk.height,
            stillWithoutKeys,
            flown: distance(flyStart, flyEnd),
            flyHeight: flyEnd.height,
            orbitDistance: orbit.summit,
            mapZoomed: !zoomTimedOut,
          },
          timedOut: { walk: walkTimedOut, floor: floorTimedOut, fly: flyTimedOut, orbit: orbitTimedOut, zoom: zoomTimedOut },
        }
      }),
  ],
  // The plugin examples (src/sdf/, src/effects/, the afterburner) in the gallery's frame, with its sidebar.
  [
    'examples/sdf',
    () =>
      galleryExample('sdf', '', async (page, idle) => {
        const share = async () =>
          analyse(
            page,
            await page.screenshot(),
            `
      let orange = 0, blue = 0
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
        if (r > 120 && r > g * 1.6 && r > b * 2.5) orange++
        if (b > 90 && b > r * 1.8 && b > g * 1.1) blue++
      }
      return { orange: orange / (width * height), blue: blue / (width * height) }
    `,
          )
        const before = await share()

        await page.getByRole('button', { name: 'Blue' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(500)
        const after = await share()

        return { sdf: { before, after, sidebar: await page.getByRole('heading', { name: 'SDF shapes' }).count() } }
      }),
  ],
  [
    'examples/effects',
    () =>
      galleryExample('effects', '', async (page, idle) => {
        // The darkening near a corner against the centre, with the vignette on and off.
        const corners = async () =>
          analyse(
            page,
            await page.screenshot(),
            `
      const luminance = (x, y) => { const i = (y * width + x) * 4; return px[i] + px[i + 1] + px[i + 2] }
      let corner = 0, centre = 0
      for (let dy = 0; dy < 20; dy++) for (let dx = 0; dx < 20; dx++) {
        // Top right, left of the map controls: no DOM over it.
        corner += luminance(width - 120 - dx, dy)
        centre += luminance((width >> 1) + dx, (height >> 1) + dy)
      }
      return { ratio: corner / Math.max(centre, 1) }
    `,
          )
        const on = await corners()

        await page.getByRole('slider', { name: 'Vignette' }).fill('0')
        await page.waitForTimeout(500)
        const off = await corners()
        // A click on the map, right of the sidebar, places the glow there.
        const box = page.viewportSize()
        const [x, y] = [Math.round(box.width * 0.7), Math.round(box.height * 0.5)]
        // The mean brightness (0 to 765) around the click point, before and after: the glow is white over the fixture ground.
        const glow = async () =>
          analyse(
            page,
            await page.screenshot(),
            `
      let sum = 0
      for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++) {
        const i = ((${y} + dy) * width + ${x} + dx) * 4
        sum += px[i] + px[i + 1] + px[i + 2]
      }
      return sum / 441
    `,
          )
        const glowBefore = await glow()

        await page.mouse.click(x, y)
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(500)
        const glowAfter = await glow()
        const status = await page.locator('.example-status').first().textContent()

        return { effects: { on, off, status, glowBefore, glowAfter } }
      }),
  ],
  [
    'examples/afterburner',
    async () => {
      const { page, errors } = await open('/?fixtures&example=afterburner')

      await page.waitForFunction(
        () => {
          const t = window.earth?.inspect()?.terrain

          return t && t.tilesLoaded > 10 && t.tilesDownloading === 0 && t.tilesParsing === 0 && (window.afterburnerDemo?.frames ?? 0) > 30
        },
        null,
        { timeout: 240_000, polling: 500 },
      )
      await page.waitForTimeout(3000)
      writeFileSync(new URL('example-afterburner.png', OUT), await page.screenshot())
      const sidebar = await page.getByRole('heading', { name: 'Afterburner' }).count()
      const listed = await page.getByRole('link', { name: 'SDF shapes' }).count()
      const lighting = await page.evaluate(() => window.afterburnerDemo.lighting)

      await page.close()
      results.push({ check: 'gallery example, afterburner', sidebar, listed, lighting, errors })
    },
  ],
  [
    'examples/embedded',
    () =>
      galleryExample('embedded', '', async page => {
        // A plain wheel over the map scrolls the page and leaves the camera where it was.
        const before = await page.evaluate(() => ({ scroll: scrollY, distance: window.earth.camera.getView().distanceMeters }))
        const box = await page.locator('.example-embedded canvas').boundingBox()

        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.wheel(0, 400)
        await page.waitForTimeout(1500)
        const after = await page.evaluate(() => ({ scroll: scrollY, distance: window.earth.camera.getView().distanceMeters }))

        return { wheel: { before, after } }
      }),
  ],
]

const arguments_ = process.argv.slice(2)
const selected = selectChecks(
  arguments_,
  CHECKS.map(([id]) => id),
)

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
const useGpu = process.env.BROWSER_CHECKS_GPU === '1'
/** Launches the instrumented Chromium; run again after a check crashes the browser, so the next checks still run. */
const launchBrowser = async () =>
  recorder.instrument(
    await chromium.launch({
      headless: false,
      args: useGpu
        ? [
            '--enable-unsafe-webgpu',
            '--force_high_performance_gpu',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
          ]
        : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'],
    }),
  )
let browser = await launchBrowser()

const pending = emptyRecord()
const environment = environmentHashes()

try {
  for (const [id, run] of CHECKS) {
    if (!selected.has(id)) continue

    console.error(`▸ ${id}`)
    await recorder.beginCheck()
    const first = results.length

    try {
      await run()
    } catch (error) {
      // One check that throws must not lose the results of every other: note it, close its pages and go on.
      console.error(`✗ ${id} threw: ${error?.stack ?? error}`)
      crashed[id] = String(error?.message ?? error).split('\n')[0]
      recorder.abandonCheck()
      if (browser.isConnected()) {
        for (const context of browser.contexts()) await context.close().catch(() => {})
      } else {
        console.error('The browser closed: starting a new one for the next checks')
        const lost = browser

        browser = await launchBrowser()
        await lost.close().catch(() => {})
      }

      continue
    }

    pending.checks[id] = checkRecord(
      results.slice(first).map(result => result.check),
      await recorder.endCheck(),
      environment,
      pending.fingerprints,
    )
  }
} finally {
  await browser.close()
  // assert-results.mjs keeps the checks that passed: next time, only a change to a line they ran runs them again.
  writeRecord(PENDING, pending)
}

writeResults(results)
console.log(JSON.stringify(results, null, 2))
