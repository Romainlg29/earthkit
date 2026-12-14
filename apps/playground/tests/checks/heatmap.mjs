import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

/**
 * The `?heatmap` layers, by colour: MapLibre's default ramp (its red core), the magenta ramp of the second layer.
 * The quake heat straddles a tile edge (`edgeX` on screen). `edgeStep` is the mean colour step across the edge
 * (3 px either side, clear of the terrain's 1 px region line), `nearbyStep` the same step 6 px to the west: a seam
 * (a tile missing its neighbour's points) cuts the heat off at the edge, so its step stands out.
 */
const heatmapPixels = (edgeX, centerY) => `
  const edgeX = ${Math.round(edgeX)}, centerY = ${Math.round(centerY)}
  const at = (x, y) => { const i = (y * width + x) * 4; return [px[i], px[i + 1], px[i + 2]] }
  const step = (a, b) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3
  // By hue, so the dimly lit 3D view counts too.
  const isRed = ([r, g, b]) => r > 80 && r > g * 3 && r > b * 3
  const isHeat = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) > 100 && !(r > 80 && b > 80 && g < Math.min(r, b) * 0.6)
  let red = 0, heat = 0, magenta = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (isRed([r, g, b])) red++
    if (isHeat([r, g, b])) heat++
    if (r > 80 && b > 80 && g < Math.min(r, b) * 0.6 && Math.abs(r - b) < Math.max(r, b) * 0.3) magenta++
  }
  let edgeStep = 0, nearbyStep = 0, rows = 0
  for (let y = Math.max(centerY - 200, 0); y < Math.min(centerY + 200, height - 40); y++) {
    if (!isHeat(at(edgeX - 3, y)) && !isHeat(at(edgeX + 3, y))) continue
    edgeStep += step(at(edgeX - 3, y), at(edgeX + 3, y))
    nearbyStep += step(at(edgeX - 9, y), at(edgeX - 3, y))
    rows++
  }
  const n = px.length / 4
  return { redShare: +(red / n).toFixed(4), heatShare: +(heat / n).toFixed(4), magentaShare: +(magenta / n).toFixed(4), edgeRows: rows, edgeStep: rows === 0 ? null : +(edgeStep / rows).toFixed(1), nearbyStep: rows === 0 ? null : +(nearbyStep / rows).toFixed(1) }
`

/** Heatmap layers (`?heatmap`): two layers over GeoJSON points, one mirrored about a tile edge. */
export const heatmaps = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&heatmap${query}`)
  const warnings = []

  page.on('console', message => {
    if (message.type() === 'warning') warnings.push(message.text())
  })
  // `idle`, not zero download, parse and composition counts: those also hold between two refinement steps, and the
  // slower WebGL2 path sometimes stopped there and screenshotted the heat of coarse tiles, with a seam at their edge.
  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()

      return inspection?.terrain?.tilesLoaded > 10 && inspection.idle
    },
    null,
    { timeout: 240_000, polling: 300 },
  )
  await page.waitForTimeout(3000) // tile fades
  // The tile edge the quake heat straddles (z8 column 227) at the cloud's latitude.
  const edge = await page.evaluate(() => window.earth.project([(227 / 256) * 360 - 180, 35.3]))
  const png = await page.screenshot()

  writeFileSync(new URL(`heatmap-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const stats = await analyse(page, png, heatmapPixels(edge.xPixels, edge.yPixels))

  await page.close()
  results.push({
    check: `heatmap layers, ${name}`,
    edge: { x: Math.round(edge.xPixels), y: Math.round(edge.yPixels) },
    ...stats,
    errors,
    warnings: warnings.filter(text => /heatmap|skipp/i.test(text)),
  })
}

// Every check, in suite order: `area/variant` (or the area alone), and what it runs. Ids name checks on the command
// line (`run.mjs labels/webgl2`) and in the coverage records; renaming one makes it run once more.
export const HEATMAP_2D_VIEW = '&view=2d&camera=139.12,35.37,0,40000,0,-90'
