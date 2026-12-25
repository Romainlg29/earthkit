import { writeFileSync } from 'node:fs'

import { cloudsSettled } from './clouds.mjs'
import { OUT, analyse, open, results } from './harness.mjs'

/** The share of a box's pixels (shares of the picture's width and height) that changed by over 12 levels since `base`. */
const changedShare = async (page, base, png, box) => {
  const read = (picture, script) => analyse(page, picture, script)
  const greens = `
    const [left, top, right, bottom] = ${JSON.stringify(box)}
    const out = []
    for (let y = (top * height) | 0; y < bottom * height; y++) for (let x = (left * width) | 0; x < right * width; x++) out.push(px[(y * width + x) * 4])
    return out
  `
  const [before, after] = [await read(base, greens), await read(png, greens)]

  return +(before.filter((value, index) => Math.abs(value - after[index]) > 12).length / before.length).toFixed(3)
}

const placeStorm = page =>
  page.evaluate(() => {
    const longitude = (-75 * Math.PI) / 180
    const latitude = (-3 * Math.PI) / 180
    const storm = window.stormClouds.createStorm()

    storm.position.set(Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)).multiplyScalar(6_378_137)
    Object.assign(storm, {
      radiusMeters: 4500,
      topMeters: 12_000,
      anvilRadiusMeters: 22_000,
      anvilTopMeters: 11_000,
      anvilDriftMeters: 8000,
      rain: 1,
      rainDriftMeters: 4000,
    })
    window.placedStorm = storm
    window.earth.requestFrame()
  })

/**
 * A storm placed 38 km ahead of a camera 6 km up (`clouds/storms`): its tower, its anvil drifted east over clear air, its
 * shadow, and nothing left once disposed.
 */
export const placedStorm = async () => {
  const { page, errors } = await open('/?fixtures&example=clouds&details=0&cloudQuality=high&date=2026-06-21T20:30:00Z&camera=-75,-3,5500,38000,0,-1', {
    width: 480,
    height: 300,
  })
  const shot = async name => {
    const png = await page.screenshot()

    writeFileSync(new URL(name, OUT), png)

    return png
  }

  await page.waitForFunction(() => window.clouds?.isInstalled, null, { timeout: 60_000 })
  await page.evaluate(() => {
    const { StormClouds, earth } = window

    for (const plugin of [...earth.plugins]) if ('createFlash' in plugin) earth.removePlugin(plugin)

    window.stormClouds = new StormClouds({ quality: 'high' })
    earth.addPlugin(window.stormClouds)
  })
  await page.waitForFunction(
    () => {
      const { atmosphere, shadersCompiling, terrain } = window.earth.inspect()

      return (
        atmosphere?.ready &&
        shadersCompiling === 0 &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        window.stormClouds.inspect().volume === 'on'
      )
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await cloudsSettled(page, 4)
  const clear = await shot('clouds-storm-none.png')

  await placeStorm(page)
  // Its first frames compile nothing: an empty layer has its shaders already.
  await cloudsSettled(page, 16)
  const placed = await shot('clouds-storm-placed.png')

  await page.evaluate(() => {
    window.placedStorm.dispose()
    window.earth.requestFrame()
  })
  await cloudsSettled(page, 8)
  const gone = await shot('clouds-storm-gone.png')
  const share = (png, box) => changedShare(page, clear, png, box)

  results.push({
    check: 'clouds, placed storm',
    tower: await share(placed, [0.47, 0.47, 0.53, 0.58]),
    anvil: await share(placed, [0.4, 0.31, 0.8, 0.36]),
    underRim: await share(placed, [0.72, 0.45, 0.85, 0.52]),
    shadow: await share(placed, [0.6, 0.65, 0.9, 0.8]),
    after: await share(gone, [0, 0, 0.9, 0.9]),
    errors,
  })
  await page.close()
}
