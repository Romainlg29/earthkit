import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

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
export const styleLayerTypes = async (name, query, { late = false } = {}) => {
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
    // A type with reach also reads neighbour tiles, so only a URL asked for before counts
    result.tilesFetchedAgain = tileRequests.filter((url, index) => index >= requestsBefore && tileRequests.indexOf(url) < index).length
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

// `loaded` stays true once the first view loaded; `idle` is false while the rebuilt output's composite compiles in the
// background, which takes longer than the fixed wait on some GPU drivers. A frame first, so `idle` has seen the change.
const settleEffects = async page => {
  await page.evaluate(
    () =>
      new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      }),
  )
  await page.waitForFunction(
    () =>
      window.earth?.idle === true &&
      (window.earth.inspect().atmosphere?.ready ?? true) &&
      window.earth.inspect().terrain.imageryRecompositionsPending === 0 &&
      window.earth.inspect().terrain.imageryCompositionsPending === 0,
    null,
    { timeout: 240_000, polling: 250 },
  )
  await page.waitForTimeout(2500)
}

const EFFECT_FIRST_POINT = [-90, 0]
const EFFECT_SECOND_POINT = [-89.95, 0.01]

const measureEffects = async (page, name, label) => {
  await page.evaluate(
    ([first, second]) => {
      const at = position => {
        const projected = window.earth.project([position[0], position[1], window.earth.queryTerrainElevation(position) ?? 0])

        return [projected.xPixels, projected.yPixels]
      }

      window.__effectProbe = { points: [at(first), at(second)] }
    },
    [EFFECT_FIRST_POINT, EFFECT_SECOND_POINT],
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

/**
 * The render pass and draped layer examples (`src/effects/`, `?effects=late`): a vignette in the display stage
 * and a highlight lift in the radiance stage, and a selection glow draped above the imagery. The plugins are
 * installed at runtime, the selection moves, then they are removed: the output rebuilds and the glow redraws
 * only around the old and new place.
 */
export const renderPassesAndDrapedLayers = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&effects=late&atmosphereBudget=Infinity&date=2026-11-22T18:00:00Z&camera=-90,0,0,20000,0,-90${query}`)

  await settleEffects(page)
  const result = { check: `render passes and draped layers, ${name}`, errors, plain: await measureEffects(page, name, 'plain') }

  await page.evaluate(() => {
    window.earth.addPlugin(window.effectPlugins.vignette)
    window.earth.addPlugin(window.effectPlugins.selectionGlow)
  })
  await settleEffects(page)
  result.installed = await measureEffects(page, name, 'installed')
  // Selecting redraws only the regions around the place: count them as they are marked.
  result.pendingAfterSelect = await page.evaluate(first => {
    window.effectPlugins.selectionGlow.select(first)

    return new Promise(resolve => {
      requestAnimationFrame(() => resolve(window.earth.inspect().terrain.imageryRecompositionsPending))
    })
  }, EFFECT_FIRST_POINT)
  await settleEffects(page)
  result.selected = await measureEffects(page, name, 'selected')
  await page.evaluate(second => window.effectPlugins.selectionGlow.select(second), EFFECT_SECOND_POINT)
  await settleEffects(page)
  result.moved = await measureEffects(page, name, 'moved')
  await page.evaluate(() => {
    window.earth.removePlugin(window.effectPlugins.selectionGlow)
    window.earth.removePlugin(window.effectPlugins.vignette)
  })
  await settleEffects(page)
  result.removed = await measureEffects(page, name, 'removed')
  await page.close()
  results.push(result)
}
