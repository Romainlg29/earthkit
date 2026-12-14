import { writeFileSync } from 'node:fs'

import { OUT, analyse, analysePair, open, results, waitForSettledMap } from './harness.mjs'

const BUILDING_PIXELS = `
  // Red buildings (roofs bright, walls darker), the blue glass tower blended over the ground, and the courtyard's
  // middle (the screen centre in the top-down view).
  let red = 0, blue = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 40 && r - g > 40 && r - b > 40) red++
    if (b - r > 20 && b - g > 10) blue++
  }
  const at = (x, y) => { const i = (Math.round(y) * width + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2]] }
  return { redShare: +(red / (px.length / 4)).toFixed(4), blueShare: +(blue / (px.length / 4)).toFixed(4), center: at(width / 2, height / 2) }
`

/**
 * 3D buildings (`?map=buildings`): the fixture block on the 3900 m peak plateau, across the corner of four tiles.
 * Checks that they stand on the terrain (each building's elevation read from it), and counts red and blue pixels.
 */
export const buildings = async (name, query, { settle = true } = {}) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphereBudget=Infinity&map=buildings${query}`)

  await waitForSettledMap(page, { requireIdle: true })
  if (settle) await page.waitForTimeout(1500)

  const png = await page.screenshot()

  writeFileSync(new URL(`map-buildings-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), png)
  const result = await page.evaluate(() => {
    const inspection = window.earth.inspect().terrain.extrusions
    // Protected state, read for the check only: the elevation each drawn building stands at.
    const overlay = [...window.mapStyleSource.overlays][0]
    const tiles = overlay.extrusions === null ? [] : [...overlay.extrusions.tiles.values()].filter(tile => tile.drawn && tile.attributes !== null)
    const elevations = tiles.flatMap(tile => {
      const array = tile.attributes.elevation.array

      return Array.from(tile.extrusions.buildingVertexStarts.slice(0, -1), start => array[start])
    })
    const ground = window.earth.terrain.sampleElevation(-Math.PI / 2, 0)

    return {
      inspection,
      tileZooms: [...new Set(tiles.map(tile => tile.request.zoom))].sort(),
      lowestElevation: elevations.length === 0 ? null : Math.min(...elevations),
      highestElevation: elevations.length === 0 ? null : Math.max(...elevations),
      groundAtCenter: ground,
    }
  })
  const stats = await analyse(page, png, BUILDING_PIXELS)

  await page.close()
  results.push({ check: `3d buildings, ${name}`, ...result, ...stats, errors })
}

/** The script of `screenClip`: how much changed on each side of the clip line, and what stands out in the clipped half. */
const clipHalves = side => `
  const side = ${JSON.stringify(side)}
  // Share of pixels that changed visibly, in the kept half and in the clipped half, a few pixels away from the line.
  const counts = { kept: [0, 0], clipped: [0, 0] }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const along = side === 'left' || side === 'right' ? x / width : y / height

      if (Math.abs(along - 0.5) < 0.02) continue

      const firstHalf = along < 0.5
      const kept = (side === 'left' || side === 'top') === firstHalf
      const i = (y * width + x) * 4
      const changed =
        Math.abs(firstPixels[i] - secondPixels[i]) +
          Math.abs(firstPixels[i + 1] - secondPixels[i + 1]) +
          Math.abs(firstPixels[i + 2] - secondPixels[i + 2]) >
        30
      const count = kept ? counts.kept : counts.clipped

      count[0] += changed ? 1 : 0
      count[1]++
    }
  }

  // What is left in the clipped half must be bare terrain: no label or building standing out of its mean colour.
  const mean = [0, 0, 0]
  const clippedPixels = []

  // Below the black space over the horizon, clear of the map controls (top right) and the attribution (bottom right).
  for (let y = 80; y < height - 24; y++) {
    for (let x = 0; x < width - 60; x++) {
      const along = side === 'left' || side === 'right' ? x / width : y / height

      if (Math.abs(along - 0.5) < 0.02 || (side === 'left' || side === 'top') === along < 0.5) continue

      const i = (y * width + x) * 4

      clippedPixels.push(i)
      for (let channel = 0; channel < 3; channel++) mean[channel] += secondPixels[i + channel]
    }
  }

  for (let channel = 0; channel < 3; channel++) mean[channel] /= clippedPixels.length

  const standingOut = clippedPixels.filter(
    i => Math.abs(secondPixels[i] - mean[0]) + Math.abs(secondPixels[i + 1] - mean[1]) + Math.abs(secondPixels[i + 2] - mean[2]) > 60,
  ).length

  return {
    keptChangedShare: +(counts.kept[0] / counts.kept[1]).toFixed(4),
    clippedChangedShare: +(counts.clipped[0] / counts.clipped[1]).toFixed(4),
    clippedStandingOutShare: +(standingOut / clippedPixels.length).toFixed(4),
  }
`

/**
 * `Imagery.screenClip`: every imagery layer is clipped to one side of the middle of the canvas. The kept half must
 * look as before (imagery, labels and buildings), the other half must change (they are gone: bare terrain).
 */
export const screenClip = async (name, query, side) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0${query}`)
  const settled = async () => {
    await page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()
        const terrain = inspection?.terrain

        return (
          terrain &&
          terrain.tilesLoaded > 20 &&
          terrain.tilesDownloading === 0 &&
          terrain.tilesParsing === 0 &&
          terrain.imageryCompositionsPending === 0 &&
          inspection.idle
        )
      },
      null,
      { timeout: 240_000, polling: 500 },
    )
    await page.waitForTimeout(2500) // tile and label fades
  }

  await settled()
  const before = await page.screenshot()

  // Protected state, read for the check only: the earth's imagery layers.
  await page.evaluate(side => {
    for (const imagery of window.earth.imagery) imagery.screenClip = { side, positionFraction: 0.5 }

    window.earth.requestFrame()
  }, side)
  await settled()
  const after = await page.screenshot()

  writeFileSync(new URL(`screen-clip-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), after)
  const halves = await analysePair(page, before, after, clipHalves(side))

  await page.close()
  results.push({ check: `screen clip, ${name}`, ...halves, errors })
}

// Pitched from the south-west, close: walls, roofs, the courtyard and the glass tower.
export const BUILDINGS_PITCHED = '&camera=-90,0,3900,700,20,-25'
