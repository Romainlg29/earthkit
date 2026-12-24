import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

/**
 * A new haze, live, on the map's atmosphere: a hazier visibility and kind of aerosol (`Atmosphere.setParameters`, what
 * `<Atmosphere parameters>` and `@earthkit/weather`'s `driveHaze` call) reach the same atmosphere (uniforms, then its lookup
 * textures load aside while the old sky stays on screen, then swap in), never a new one, so no lit shader compiles
 * again; the picture turns paler and greyer.
 * (The weather example itself loses the WebGPU device on SwiftShader, so its wiring is unit-tested.)
 */
export const hazeLive = async () => {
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

/** Waits until the volumetric clouds draw, with the wind stopped. */
const cloudVolumeReady = page =>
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

/**
 * The clouds at the ultra quality (`?cloudQuality=ultra`): volumetric within 50 km of the camera. Inside the layer they
 * surround the camera (the other qualities hide them there); from above, they change the ground below the horizon and
 * nothing in the sky above it (rays going up meet the layer only behind the camera). Each frame takes seconds on a CPU
 * rasteriser.
 */
export const cloudVolume = async () => {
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
      // Black dots (pixels that are not a number), left of the map's controls and over its attribution.
      window.cloudsBlack = 0
      for (let y = 0; y < 560; y++) for (let x = 0; x < 700; x++) if (luminance(px, (y * width + x) * 4) < 25) window.cloudsBlack++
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

    await cloudVolumeReady(page)
    await page.evaluate(() => window.setExampleDetailsHidden(true))
    await setInstalled(page, false)
    await changedShare(page, `${label}-none`, { base: true })
    await setInstalled(page, true)
    await cloudVolumeReady(page)
    const shares = new Map()

    for (const [band, box] of Object.entries(bands)) shares.set(band, await changedShare(page, `${label}-${band}`, box))

    const black = await page.evaluate(() => window.cloudsBlack)

    await page.close()

    return { shares: Object.fromEntries(shares), black, errors }
  }
  // Inside the layer, 3.7 km up, looking level.
  const inside = await measure('-75,-3,3700,10,250,0', 'inside', { all: {} })
  // From a plane about 5.6 km up, 1 km over the layer's top, towards the horizon (about y = 235).
  const above = await measure('-75,-3,0,40000,250,-8', 'above', { sky: { top: 0, bottom: 200 }, below: { top: 260, bottom: 600 } })

  results.push({
    check: 'clouds, ultra',
    inside: inside.shares.all,
    black: inside.black,
    sky: above.shares.sky,
    below: above.shares.below,
    errors: [...inside.errors, ...above.errors],
  })
}
