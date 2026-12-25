import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

/**
 * Light shafts (`?shafts`): under the clouds at sunset, looking towards the sun, the clouds shade the haze and the sky's
 * sunlit air. From 300 m up under an overcast (shaded wherever the clouds' pattern puts them), the same view without and with them, each built so from the start, in a small viewport
 * (twelve shadow reads per pixel are slow on the CPU rasteriser): with them, the haze over the ground comes out darker.
 */
export const lightShafts = async () => {
  const shot = async (name, query) => {
    const { page, errors } = await open(
      `/?fixtures&example=clouds&atmosphereBudget=Infinity&date=2026-06-21T22:20:00Z&camera=-75,-3,300,100,293,2&cloudQuality=high&details=0${query}`,
      { width: 480, height: 300 },
    )

    await page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        // A closed deck of stratus, still: the haze is shaded wherever the camera looks (heaped clouds leave gaps at any cover). The clouds leave the
        // atmosphere's overcast alone (`overcast: false`), which would grey the haze already and leave the shafts nothing.
        if (
          window.clouds &&
          (window.clouds.state.windMetersPerSecond ||
            window.clouds.state.coverage < 1 ||
            window.clouds.state.overcast ||
            window.clouds.state.cloudType !== 'stratus')
        ) {
          window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 1, cloudType: 'stratus', overcast: false })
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

/**
 * Thick haze (`?test=atmosphere&visibility=4000`): the shaders' transmittance over 20 and 200 m, along rays within about 3° of
 * level, against its integral on the CPU. The lookups underflow there, which once drew black and coloured patches up close.
 */
export const thickHaze = async () => {
  const { page, errors } = await open('/?test=atmosphere&visibility=4000')

  await page.waitForFunction(() => window.atmosphereTest !== undefined, null, { timeout: 300_000, polling: 250 })
  const { shortPathError, error } = await page.evaluate(() => window.atmosphereTest)

  await page.close()
  results.push({ check: 'thick haze over short paths', shortPathError, errors: error === undefined ? errors : [...errors, error] })
}
