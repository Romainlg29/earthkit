import { writeFileSync } from 'node:fs'

import { cloudsSettled } from './clouds.mjs'
import { OUT, analyse, open, results } from './harness.mjs'

// From 2,300 m, inside an unbroken storm without wind, how far the picture above the horizon is from the one below it: all
// that shows is the cloud around the camera, the same either way.
const stepInsideStorm = async page => {
  await page.evaluate(() => {
    const { camera } = window

    window.setWeatherSettings({ preset: 'storm', windSpeedMetersPerSecond: 0, cloudCover: 1, lightningFlashesPerMinute: 0 })
    camera.position.addScaledVector(camera.position.clone().normalize(), 1500)
    camera.updateMatrixWorld()
  })
  await cloudsSettled(page, 24)
  const png = await page.screenshot()

  writeFileSync(new URL('clouds-storm-inside.png', OUT), png)

  return analyse(
    page,
    png,
    `
    // Between the map's controls, which cover the corners.
    const mean = (from, to) => {
      let sum = 0
      for (let y = from; y < to; y++) for (let x = 110; x < 330; x++) sum += px[(y * width + x) * 4 + 1] + px[(y * width + x) * 4]
      return sum / (2 * (to - from) * 220)
    }
    const quarter = (height / 4) | 0
    return +Math.abs(mean(0, quarter) - mean(height - quarter, height)).toFixed(1)
  `,
  )
}

// Still inside the storm, by day, how much brighter the picture gets with a flash of lightning in the cloud a kilometre ahead.
const flashInsideStorm = async page => {
  const mean = async name => {
    const png = await page.screenshot()

    writeFileSync(new URL(name, OUT), png)

    return analyse(
      page,
      png,
      `
      let sum = 0
      for (let y = 0; y < height; y++) for (let x = 110; x < 330; x++) sum += px[(y * width + x) * 4 + 1]
      return sum / (height * 220)
    `,
    )
  }
  const before = await mean('clouds-flash-off.png')

  await page.evaluate(() => {
    const { camera, earth } = window
    const flash = [...earth.plugins].find(plugin => plugin.name === 'clouds').createFlash()

    flash.position.copy(camera.position).addScaledVector(camera.getWorldDirection(camera.position.clone()), 1000)
    flash.illuminance.setScalar(15)
    window.cloudFlash = flash
    earth.requestFrame()
  })
  await cloudsSettled(page, 8)
  const lit = await mean('clouds-flash-on.png')

  await page.evaluate(() => {
    window.cloudFlash.dispose()
    window.earth.requestFrame()
  })
  await cloudsSettled(page, 24)

  return { lit: +(lit - before).toFixed(1), after: +(await mean('clouds-flash-after.png').then(after => after - before)).toFixed(1) }
}

// From 640 m in the rain, with the ground hidden as before it has loaded, how much warmer (red over blue) the foot of the
// picture is: the rain in front of it, if it carries on underground, is as blue-grey there as at the horizon.
const warmthUnderRain = async page => {
  await page.evaluate(() => {
    const { camera, earth } = window

    earth.terrain.object.visible = false
    window.setWeatherSettings({ preset: 'rain', windSpeedMetersPerSecond: 0 })
    camera.position.addScaledVector(camera.position.clone().normalize(), -1660)
    camera.updateMatrixWorld()
  })
  // The rain preset draws a second layer, whose shaders are asked for a few frames later, and loads its own haze.
  await cloudsSettled(page, 4)
  await page.waitForFunction(() => window.earth.inspect().shadersCompiling === 0 && window.earth.atmosphere?.generating === false, null, {
    timeout: 240_000,
    polling: 500,
  })
  await cloudsSettled(page, 24)
  const png = await page.screenshot()

  writeFileSync(new URL('clouds-rain-no-ground.png', OUT), png)

  return analyse(
    page,
    png,
    `
    const warmth = (from, to) => {
      let sum = 0
      for (let y = from; y < to; y++) for (let x = 110; x < 330; x++) sum += px[(y * width + x) * 4] - px[(y * width + x) * 4 + 2]
      return sum / ((to - from) * 220)
    }
    return +(warmth(height - 30, height) - warmth((height * 0.52) | 0, (height * 0.6) | 0)).toFixed(1)
  `,
  )
}

/**
 * The horizon under a storm (`clouds/horizon`), from 800 m, level: the strip of sky between the ground and the farthest clouds
 * is hazed by the deck's light as they are, not a pale line lit by the sun. From inside it, the horizon does not show.
 * And rain where no ground has loaded yet.
 */
export const stormHorizon = async () => {
  const { page, errors } = await open('/?fixtures&example=weather&weather=storm&details=0&date=2026-06-21T18:00:00Z&camera=-75,-3,800,100,100,0', {
    width: 384,
    height: 240,
  })

  // At once: a slow load otherwise lets the wind drift a gap between the clouds over the camera.
  await page.waitForFunction(() => window.setWeatherSettings !== undefined, null, { timeout: 60_000 })
  await page.evaluate(() => window.setWeatherSettings({ preset: 'storm', windSpeedMetersPerSecond: 0 }))
  await page.waitForFunction(
    () => {
      const { atmosphere, shadersCompiling, terrain } = window.earth?.inspect() ?? {}

      return (
        atmosphere?.ready &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        shadersCompiling === 0 &&
        window.earth.atmosphere?.drawnCloudShare > 0.9
      )
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  await cloudsSettled(page)
  const png = await page.screenshot()

  writeFileSync(new URL('clouds-storm-horizon.png', OUT), png)
  // The most a row of pixels is brighter, and darker, than both the rows 6 above and 6 below it, over the middle of the picture.
  const lines = await analyse(
    page,
    png,
    `
    const rows = []
    for (let y = 0; y < height; y++) {
      let sum = 0
      for (let x = 0; x < width; x++) sum += px[(y * width + x) * 4 + 1]
      rows.push(sum / width)
    }
    let pale = 0, dark = 0
    for (let y = (height * 0.3) | 0; y < height * 0.55; y++) {
      pale = Math.max(pale, rows[y] - Math.max(rows[y - 6], rows[y + 6]))
      dark = Math.max(dark, Math.min(rows[y - 6], rows[y + 6]) - rows[y])
    }
    return { pale: +pale.toFixed(1), dark: +dark.toFixed(1) }
  `,
  )

  const insideStep = await stepInsideStorm(page)
  const flash = await flashInsideStorm(page)
  const rainWarmth = await warmthUnderRain(page)

  await page.close()
  results.push({ check: 'clouds, storm horizon', ...lines, insideStep, flash, rainWarmth, errors })
}
