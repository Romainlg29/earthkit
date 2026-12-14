import { writeFileSync } from 'node:fs'

import { OUT, analyse, openForDrawing, results } from './harness.mjs'

const readMeasurements = async (result, page) => {
  Object.assign(
    result,
    await page.evaluate(() => {
      const { measurements, live } = window.measure.getState()
      // A spherical cross-check of the geodesic figures (they differ by well under 1 %).
      const radians = Math.PI / 180
      const sphere = (first, second) => {
        const haversine =
          Math.sin(((second[1] - first[1]) * radians) / 2) ** 2 +
          Math.cos(first[1] * radians) * Math.cos(second[1] * radians) * Math.sin(((second[0] - first[0]) * radians) / 2) ** 2

        return 2 * 6_371_008.8 * Math.asin(Math.sqrt(haversine))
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
            : {
                samples: profile.samples.length,
                known: heights.length,
                finite: heights.every(height => Number.isFinite(height)),
                lengthMeters: profile.lengthMeters,
              },
        labels: [...document.querySelectorAll('.measure-label')].map(element => element.textContent),
        chart: document.querySelector('[data-testid="measure-profile"] polyline') !== null,
      }
    }),
  )
}

const drawMeasurements = async ({ page, tap, touch, result, idle }) => {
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
}

/**
 * The measuring plugin (`?example=measure`, @earthkit/measure): a distance and an area drawn by tapping, mouse or
 * finger, globe or flat map. The figure follows the pointer while drawing; finished measurements are geodesic on the
 * WGS84 ellipsoid, labelled on the map with anchored elements, and a line's elevation profile samples the loaded terrain.
 */
export const measuring = async (name, { touch = false, flat = false } = {}) => {
  const { page, errors, idle } = await openForDrawing('/?fixtures&atmosphere=0&example=measure&camera=-90,0,0,60000,0,-60', { touch, flat })

  const tap = async (x, y) => {
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
    await page.waitForTimeout(150)
  }
  const result = { check: `measuring, ${name}`, errors }

  await drawMeasurements({ page, tap, touch, result, idle })
  await readMeasurements(result, page)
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
