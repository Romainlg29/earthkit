import { writeFileSync } from 'node:fs'

import { cloudsSettled } from './clouds.mjs'
import { OUT, analyse, open, results } from './harness.mjs'

/**
 * The horizon under a storm (`clouds/horizon`), from 800 m, level: the strip of sky between the ground and the farthest clouds
 * is hazed by the deck's light as they are, not a pale line lit by the sun.
 */
export const stormHorizon = async () => {
  const { page, errors } = await open('/?fixtures&example=weather&weather=storm&details=0&date=2026-06-21T18:00:00Z&camera=-75,-3,800,100,100,0', {
    width: 384,
    height: 240,
  })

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

  await page.close()
  results.push({ check: 'clouds, storm horizon', ...lines, errors })
}
