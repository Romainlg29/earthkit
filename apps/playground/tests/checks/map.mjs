import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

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

export const precision = async highPrecision => {
  const { page, errors } = await open(`/?test=precision&highPrecision=${highPrecision ? 1 : 0}`)

  await page.waitForFunction(() => (window.precision?.frames ?? 0) > 5, null, { timeout: 60_000 })
  const errorsPx = []
  const steps = []

  for (let step = 0; step < 6; step++) {
    if (step > 0) {
      await page.evaluate(() => window.precision.nudge(0.0005)) // 0.5 mm per step
      const target = await page.evaluate(() => window.precision.frames + 3)

      await page.waitForFunction(targetFrames => window.precision.frames >= targetFrames, target)
    }

    const png = await page.screenshot()

    if (step === 0) writeFileSync(new URL(`precision-${highPrecision ? 'on' : 'off'}.png`, OUT), png)

    const seen = await analyse(page, png, CENTROIDS)
    const expected = await page.evaluate(() => window.precision.expected())
    const error = colour => (seen[colour] === null ? Infinity : Math.hypot(seen[colour][0] - expected[colour][0], seen[colour][1] - expected[colour][1]))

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

export const map = async (atmosphere, view = '3d') => {
  // SwiftShader rasterises on the CPU, so paced generation would take minutes: generate in one go.
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=${atmosphere ? 1 : 0}&atmosphereBudget=Infinity&view=${view}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain
      const atmosphereReady = inspection?.atmosphere === null || inspection?.atmosphere?.ready === true
      const settledView = inspection?.view.morph === (inspection?.view.mode === '2d' ? 1 : 0)

      return terrain && terrain.tilesLoaded > 20 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && atmosphereReady && settledView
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
