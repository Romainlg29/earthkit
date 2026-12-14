import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, openForDrawing, results } from './harness.mjs'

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
export const solidsOverSky = async () => {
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

export const shapes = async (name, { touch = false, flat = false } = {}) => {
  const { page, errors, idle } = await openForDrawing('/?fixtures&atmosphere=0&example=shapes', { touch, flat })

  await page.waitForTimeout(1500) // terrain heights reach the solids
  const result = { check: `shapes, ${name}`, errors, startingSolids: await page.evaluate(() => window.draw.inspect().solids) }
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
