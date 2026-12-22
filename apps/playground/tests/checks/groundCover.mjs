import { writeFileSync } from 'node:fs'

import { analysePair, open, OUT, results, waitForSettledMap } from './harness.mjs'

/** These scenes draw every frame, which takes a CPU rasteriser seconds at the full size, and tiles load a few a frame. */
const SMALL_VIEWPORT = { width: 600, height: 400 }

/** The share of the pixels of the picture's lower half whose luminance differs by over 12 levels between two screenshots. */
const changedShare = (page, first, second) =>
  analysePair(
    page,
    first,
    second,
    `
    const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
    let changed = 0, count = 0
    for (let y = Math.floor(height / 2); y < height; y += 2) for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4
      count++
      if (Math.abs(luminance(firstPixels, i) - luminance(secondPixels, i)) > 12) changed++
    }
    return +(changed / count).toFixed(3)
  `,
  )

const capture = async (page, label) => {
  // A frame after the last change: a CPU rasteriser takes seconds for one.
  await page.evaluate(() => window.earth.requestFrame())
  await page.waitForTimeout(4000)
  await page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }
  })
  const png = await page.screenshot()

  writeFileSync(new URL(`${label}.png`, OUT), png)

  return png
}

const removePlugin = (page, name) => page.evaluate(name => window.earth.removePlugin(window[name]), name)

/**
 * Waits for the fine tiles under a camera close to the ground: coarse ones cut far below it, and between two levels
 * nothing is loading for a moment, which `waitForSettledMap` takes for the end.
 */
const waitForGroundAt = (page, longitude, latitude, lowestMeters) =>
  page.waitForFunction(
    ([longitude, latitude, lowestMeters]) => {
      const height = window.earth.terrain.sampleElevation((longitude * Math.PI) / 180, (latitude * Math.PI) / 180)

      return height !== null && height > lowestMeters
    },
    [longitude, latitude, lowestMeters],
    { timeout: 240_000, polling: 500 },
  )

/** How far the blades and the meadow reach, metres. `setSettings` replaces them all, and wind would move what is compared. */
const setGrassReach = (page, distanceMeters, meadowDistanceMeters) =>
  page.evaluate(
    ([distanceMeters, meadowDistanceMeters]) => window.grass.setSettings({ distanceMeters, meadowDistanceMeters, windSpeedMetersPerSecond: 0 }),
    [distanceMeters, meadowDistanceMeters],
  )

/**
 * The grass (`?example=grass`, @earthkit/scatter/grass) with no data: blades stand around the camera in two draw
 * calls, a density map mows them, the ground past them is shaded as a meadow, and none stands on the flat map.
 */
export const grassLayer = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=grass&details=0&map&date=2026-06-21T10:00:00Z${query}`, SMALL_VIEWPORT)

  // `&map`: the walking camera would drop to the coarse tiles that come first, under the ground that follows.
  // A CPU rasteriser takes seconds a frame for the whole meadow, and tiles load a few a frame.
  await page.waitForFunction(() => window.grass, null, { timeout: 120_000 })
  await setGrassReach(page, 5, 0)
  await waitForSettledMap(page)
  await waitForGroundAt(page, 20, 5, 800)
  await waitForSettledMap(page)
  // No meadow, or mowing would show with no blade drawn.
  await setGrassReach(page, 140, 0)
  await page.waitForFunction(() => window.grass.inspect().drawn, null, { timeout: 240_000, polling: 500 })
  const near = await page.evaluate(() => window.grass.inspect())
  const shown = await capture(page, `grass-${name}`)

  await page.evaluate(() => window.grass.setDensityMap({ sample: (_region, size) => Promise.resolve(new Float32Array(size * size)) }))
  await page.waitForFunction(() => !window.grass.inspect().drawn, null, { timeout: 120_000, polling: 250 })
  const changed = await changedShare(page, shown, await capture(page, `grass-${name}-mown`))

  await page.evaluate(() => window.grass.setDensityMap(null))
  await page.waitForFunction(() => window.grass.inspect().drawn, null, { timeout: 120_000, polling: 250 })
  // Within 5 m no blade is in view: the ground alone, then with the meadow.
  await setGrassReach(page, 5, 0)
  const ground = await capture(page, `grass-${name}-ground`)

  await setGrassReach(page, 5, 4000)
  const meadow = await changedShare(page, ground, await capture(page, `grass-${name}-meadow`))

  // Blades again, for the flat map to hide.
  await setGrassReach(page, 140, 0)
  await page.waitForFunction(() => window.grass.inspect().drawn, null, { timeout: 120_000, polling: 250 })
  await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
  await page.waitForFunction(() => window.grass.inspect().drawn === false, null, { timeout: 60_000, polling: 500 }).catch(() => {})
  const flat = await page.evaluate(() => window.grass.inspect())

  results.push({ check: `grass, ${name}`, near, changed, meadow, flat, errors })
  await page.close()
}

/**
 * Rivers and lakes (`?example=rivers`, InlandWater of @earthkit/water): a river winding into a lake, from GeoJSON. It is
 * drawn over the ground, runs along its line, and keeps moving with no wind.
 */
export const inlandWater = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=rivers&details=0&date=2026-06-21T14:00:00Z&camera=20,5.0003,845,90,30,-16${query}`, SMALL_VIEWPORT)

  await waitForSettledMap(page)
  await page.waitForFunction(() => window.inlandWater?.loading === false && window.inlandWater.flowAt(20, 5.0003) !== null, null, {
    timeout: 240_000,
    polling: 500,
  })
  const read = await page.evaluate(() => ({
    river: window.inlandWater.flowAt(20, 5.0003),
    bank: window.inlandWater.flowAt(20, 5.0009),
    lake: window.inlandWater.flowAt(20.0045, 5.0052),
  }))

  await page.evaluate(() => window.inlandWater.setSettings({ windSpeedMetersPerSecond: 0, flowSpeedFactor: 3 }))
  const first = await capture(page, `rivers-${name}`)
  const later = await capture(page, `rivers-${name}-later`)

  await removePlugin(page, 'inlandWater')
  const dry = await capture(page, `rivers-${name}-dry`)

  results.push({ check: `rivers, ${name}`, ...read, moved: await changedShare(page, first, later), changed: await changedShare(page, first, dry), errors })
  await page.close()
}

const setWindowLights = (page, lit) =>
  page.evaluate(lit => {
    for (const imagery of window.earth.imagery) {
      for (const source of imagery.sources) source.setWindowLights?.(lit)
    }
  }, lit)

/**
 * A city at night (`?example=night`): the windows of the 3D buildings light up after dark and not by day, and an
 * `<Imagery nightLights>` of streets glows.
 */
export const cityAtNight = async () => {
  const { page, errors } = await open('/?fixtures&example=night&details=0&date=2026-06-21T04:30:00Z&camera=-90,0,3950,700,30,-30', SMALL_VIEWPORT)

  await waitForSettledMap(page)
  await page.waitForFunction(() => window.earth.inspect().terrain.extrusions?.buildings >= 20, null, { timeout: 240_000, polling: 500 })
  const lit = await capture(page, 'night-windows')

  await setWindowLights(page, false)
  const dark = await capture(page, 'night-dark')

  await page.evaluate(() => (window.earth.date = new Date('2026-06-21T18:00:00Z')))
  const dayDark = await capture(page, 'night-day')

  await setWindowLights(page, true)
  const dayLit = await capture(page, 'night-day-windows')

  results.push({ check: 'night, windows', atNight: await changedShare(page, lit, dark), byDay: await changedShare(page, dayDark, dayLit), errors })
  await page.close()
}

/** The fixture's road grid as street lights: a layer that draws at night alone. */
export const streetLights = async () => {
  const { page, errors } = await open('/?fixtures&example=night&details=0&date=2026-06-21T15:00:00Z&camera=138.55,35.35,0,14000,20,-60', SMALL_VIEWPORT)
  const setNightLights = value =>
    page.evaluate(value => {
      for (const imagery of window.earth.imagery) if (imagery.nightLights !== null) imagery.nightLights = value
    }, value)

  await waitForSettledMap(page)
  await setNightLights(2)
  const lit = await capture(page, 'night-streets')

  await setNightLights(0)
  const dark = await capture(page, 'night-streets-off')

  await page.evaluate(() => (window.earth.date = new Date('2026-06-21T03:00:00Z')))
  const dayDark = await capture(page, 'night-streets-day-off')

  await setNightLights(2)
  const dayLit = await capture(page, 'night-streets-day')

  results.push({ check: 'night, streets', atNight: await changedShare(page, lit, dark), byDay: await changedShare(page, dayDark, dayLit), errors })
  await page.close()
}
