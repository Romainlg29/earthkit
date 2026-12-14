import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

/**
 * Seams: a column (or row) whose step to the next one is larger than its neighbours' steps on over 30 % of the
 * rows. Sensitive enough to find the terrain's faint seam at 90° W (so the views below stay clear of it).
 */
export const SEAMS = `
  const lightness = (x, y) => { const i = (y * width + x) * 4; return (px[i] + px[i + 1] + px[i + 2]) / 3 }
  // Leave out the corners' controls and attribution.
  const top = 50, bottom = height - 40
  const step = (ax, ay, bx, by) => Math.abs(lightness(ax, ay) - lightness(bx, by))
  const seams = []
  for (let x = 1; x < width - 2; x++) {
    let jumps = 0
    for (let y = top; y < bottom; y++) if (step(x, y, x + 1, y) - Math.max(step(x - 1, y, x, y), step(x + 1, y, x + 2, y)) > 1.5) jumps++
    if (jumps > (bottom - top) * 0.3) seams.push('x' + x)
  }
  for (let y = top + 1; y < bottom - 2; y++) {
    let jumps = 0
    for (let x = 0; x < width; x++) if (step(x, y, x, y + 1) - Math.max(step(x, y - 1, x, y), step(x, y + 1, x, y + 2)) > 1.5) jumps++
    if (jumps > width * 0.3) seams.push('y' + y)
  }
  // Hillshade only: the grey background, lit slopes and shaded slopes. Against the background's own lightness (the
  // median): the flat map shows the imagery unlit, the globe under the plain lights, whose sun grazes the fixtures at 90° W.
  const histogram = new Uint32Array(256)
  for (let i = 0; i < px.length; i += 4) histogram[Math.round((px[i] + px[i + 1] + px[i + 2]) / 3)]++
  let median = -1
  for (let count = 0; count < px.length / 8;) count += histogram[++median]
  let light = 0, shade = 0
  for (let i = 0; i < px.length; i += 4) {
    const l = (px[i] + px[i + 1] + px[i + 2]) / 3
    if (l > median * 1.33) light++
    else if (l < median * 0.62) shade++
  }
  const n = px.length / 4
  return { seams, litShare: +(light / n).toFixed(3), shadedShare: +(shade / n).toFixed(3) }
`

const RELIEF_PIXELS = `
  // The imagery (desaturated green checker) under the colour relief, white and orange roads on top, hillshade on the hills.
  let green = 0, road = 0, shade = 0, light = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (g > r + 25 && g > b + 25) green++
    if (r > 200 && g > 140 && b < 120 && r > b + 90) road++
    if (r + g + b < 90) shade++
    if (r > 200 && g > 200 && b > 200) light++
  }
  const n = px.length / 4
  return { imageryShare: +(green / n).toFixed(3), primaryRoadShare: +(road / n).toFixed(4), shadedShare: +(shade / n).toFixed(3), lightShare: +(light / n).toFixed(3) }
`

/** A style with raster, colour relief and hillshade layers (fixture imagery and Terrarium DEM) under vector roads. */
export const reliefMap = async (name, query, script = RELIEF_PIXELS) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0${query}`)
  const warnings = []

  page.on('console', message => {
    if (message.type() === 'warning') warnings.push(message.text())
  })
  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect()?.terrain

      return terrain && terrain.tilesLoaded > 10 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && terrain.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000) // remaining compositions and fades
  const png = await page.screenshot()

  writeFileSync(new URL(`map-relief-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const stats = await analyse(page, png, script)

  await page.close()
  results.push({ check: `relief style with fixtures, ${name}`, ...stats, errors, warnings })
}

/** The fixture terrain's heights (`fixtures/quantizedMesh.ts`), which the `?plain` Terrarium fixture tiles encode. */
const fixtureHeightMeters = (longitudeDegrees, latitudeDegrees) => {
  const longitudeRadians = (longitudeDegrees * Math.PI) / 180
  const latitudeRadians = (latitudeDegrees * Math.PI) / 180
  const ridges = Math.sin(longitudeRadians * 7) * Math.cos(latitudeRadians * 9) + 0.5 * Math.sin(longitudeRadians * 31 + latitudeRadians * 17)

  return Math.max(0, ridges) * 2600
}

/** The height differences, against the fixture function, under a 7 by 7 grid of points (raster-dem terrain). */
const gridHeightErrors = async page => {
  const points = []

  for (let i = 0; i < 49; i++) points.push([-91.2 + (i % 7) * 0.4, -1.2 + Math.floor(i / 7) * 0.4])

  const sampled = await page.evaluate(
    points => points.map(([longitudeDegrees, latitudeDegrees]) => window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees])),
    points,
  )
  const errorsMeters = sampled.flatMap((height, index) => (height === null ? [] : [Math.abs(height - fixtureHeightMeters(...points[index]))]))

  return {
    count: errorsMeters.length,
    maximum: Number(Math.max(...errorsMeters).toFixed(2)),
    heightRangeMeters: Number(
      (Math.max(...points.map(point => fixtureHeightMeters(...point))) - Math.min(...points.map(point => fixtureHeightMeters(...point)))).toFixed(0),
    ),
  }
}

/**
 * Terrain from raster-dem (`?terrain=dem`, Terrarium tiles of the quantized-mesh fixture's heights): heights under a
 * grid of points match the fixture function, imagery drapes on it, the north pole is closed and the flat map works.
 */
export const rasterDemTerrain = async (name, query, { heights = false } = {}) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0${query.includes('terrain=') ? '' : '&terrain=dem'}${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain
      const settledView = inspection?.view.morph === (inspection?.view.mode === '2d' ? 1 : 0)

      return (
        terrain &&
        terrain.tilesLoaded > 10 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        terrain.imageryCompositionsPending === 0 &&
        settledView
      )
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(2000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL(`dem-terrain-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const stats = await analyse(
    page,
    png,
    `
    let green = 0, black = 0, centreBlack = 0, centre = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      const x = (i / 4) % width, y = Math.floor(i / 4 / width)
      if (g > r + 20 && g > b + 20) green++
      if (r + g + b < 15) black++
      if (Math.abs(x - width / 2) < 30 && Math.abs(y - height / 2) < 30) { centre++; if (r + g + b < 15) centreBlack++ }
    }
    const n = px.length / 4
    return { greenShare: +(green / n).toFixed(3), blackShare: +(black / n).toFixed(3), centreBlackShare: +(centreBlack / centre).toFixed(3) }
  `,
  )
  const heightErrorsMeters = heights ? await gridHeightErrors(page) : null

  const { inspection, attributions } = await page.evaluate(() => ({ inspection: window.earth.inspect(), attributions: window.earth.getAttributions() }))

  await page.close()
  results.push({
    check: `raster-dem terrain, ${name}`,
    ...stats,
    heightErrorsMeters,
    view: inspection.view,
    tilesLoaded: inspection.terrain.tilesLoaded,
    attributions,
    errors,
  })
}

/** The water fixture's heights (`fixtures/quantizedMesh.ts`): the ridges with the sea left in; below 0 m is water. */
export const fixtureWaterHeightMeters = (longitudeDegrees, latitudeDegrees) => {
  const longitudeRadians = (longitudeDegrees * Math.PI) / 180
  const latitudeRadians = (latitudeDegrees * Math.PI) / 180

  return (Math.sin(longitudeRadians * 7) * Math.cos(latitudeRadians * 9) + 0.5 * Math.sin(longitudeRadians * 31 + latitudeRadians * 17)) * 2600
}

/**
 * A style's root properties (`?terrain=style`): with an empty `<Terrain>`, the earth builds terrain from the style's
 * `terrain` (DEM fixture, exaggeration 1.5) and the camera starts at its `center`, `zoom`, `bearing` and `pitch`.
 */
export const styleRoot = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&terrain=style')

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect().terrain

      return terrain && terrain.tilesLoaded > 10 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && terrain.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(2000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL('style-root.png', OUT), png)
  const stats = await analyse(
    page,
    png,
    `
    let green = 0
    for (let i = 0; i < px.length; i += 4) if (px[i + 1] > px[i] + 20 && px[i + 1] > px[i + 2] + 20) green++
    return { greenShare: +(green / (px.length / 4)).toFixed(3) }
  `,
  )
  const heights = await fixtureHeightErrors(page, 1.5)
  const { inspection, attributions } = await page.evaluate(() => ({ inspection: window.earth.inspect(), attributions: window.earth.getAttributions() }))

  await page.close()
  results.push({ check: 'style root properties', ...stats, heights, fromStyle: inspection.terrain?.fromStyle, camera: inspection.camera, attributions, errors })
}

/** Heights under a 7 × 7 grid over 2.4° around (-90°, 0°), against the fixture function times `exaggeration`. */
const fixtureHeightErrors = async (page, exaggeration = 1) => {
  const points = []

  for (let i = 0; i < 49; i++) points.push([-91.2 + (i % 7) * 0.4, -1.2 + Math.floor(i / 7) * 0.4])

  const sampled = await page.evaluate(
    points => points.map(([longitudeDegrees, latitudeDegrees]) => window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees])),
    points,
  )
  const errors = sampled.flatMap((height, index) => (height === null ? [] : [Math.abs(height - exaggeration * fixtureHeightMeters(...points[index]))]))

  return { count: errors.length, maximum: Number(Math.max(...errors).toFixed(2)) }
}

const settledTerrain = page =>
  page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return (
        terrain &&
        terrain.tilesLoaded > 10 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        terrain.imageryCompositionsPending === 0 &&
        inspection.view.morph === (inspection.view.mode === '2d' ? 1 : 0)
      )
    },
    null,
    { timeout: 240_000, polling: 500 },
  )

/**
 * `<Terrain exaggeration>`: heights read under a grid are the fixture's times the exaggeration, a new value applies
 * without reloading the terrain, and the flat map draws it.
 */
export const terrainExaggeration = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&camera=-90,0,0,400000,0,-90${query}`)

  await settledTerrain(page)
  await page.waitForTimeout(1000)
  const exaggerated = await fixtureHeightErrors(page, 2)

  await page.evaluate(() => {
    window.terrainBeforeChange = window.earth.terrain
  })
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-90, 0], distanceMeters: 80000, headingDegrees: 30, pitchDegrees: -25 }))
  await settledTerrain(page)
  await page.waitForTimeout(1500)
  const pngExaggerated = await page.screenshot()

  writeFileSync(new URL(`exaggeration-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), pngExaggerated)
  await page.evaluate(() => window.setExaggeration(1))
  await page.waitForTimeout(1500)
  const pngPlain = await page.screenshot()
  const changedShare = await page.evaluate(
    async ([exaggeratedData, plainData]) => {
      const load = async data => {
        const image = new Image()

        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = document.createElement('canvas')

        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')

        context.drawImage(image, 0, 0)

        return context.getImageData(0, 0, image.width, image.height).data
      }
      const [pa, pb] = [await load(exaggeratedData), await load(plainData)]
      let changed = 0

      for (let i = 0; i < pa.length; i += 4) if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 30) changed++

      return Number((changed / (pa.length / 4)).toFixed(3))
    },
    [pngExaggerated.toString('base64'), pngPlain.toString('base64')],
  )

  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-90, 0], distanceMeters: 400000, headingDegrees: 0, pitchDegrees: -90 }))
  await settledTerrain(page)
  await page.waitForTimeout(1000)
  const plain = await fixtureHeightErrors(page, 1)
  const sameTerrain = await page.evaluate(() => window.terrainBeforeChange === window.earth.terrain)

  await page.close()
  results.push({ check: `terrain exaggeration, ${name}`, exaggerated, plain, changedShare, sameTerrain, errors })
}

// Where picture coordinates (u right, v up) land on the screen.
const locateGeoreferenced = page =>
  page.evaluate(() => {
    const mercator = ([longitude, latitude]) => [(longitude + 180) / 360, 0.5 + Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360)) / (2 * Math.PI)]
    const [tl, tr, br, bl] = window.georefCorners.map(mercator)
    // Heckbert's unit square to quad: bottom-left, bottom-right, top-right, top-left.
    const [p0, p1, p2, p3] = [bl, br, tr, tl]
    const dx1 = p1[0] - p2[0],
      dx2 = p3[0] - p2[0],
      dx3 = p0[0] - p1[0] + p2[0] - p3[0]
    const dy1 = p1[1] - p2[1],
      dy2 = p3[1] - p2[1],
      dy3 = p0[1] - p1[1] + p2[1] - p3[1]
    const den = dx1 * dy2 - dy1 * dx2
    const perspectiveU = (dx3 * dy2 - dy3 * dx2) / den,
      perspectiveV = (dx1 * dy3 - dy1 * dx3) / den
    const affineXu = p1[0] - p0[0] + perspectiveU * p1[0],
      affineXv = p3[0] - p0[0] + perspectiveV * p3[0],
      affineYu = p1[1] - p0[1] + perspectiveU * p1[1],
      affineYv = p3[1] - p0[1] + perspectiveV * p3[1]
    const at = (uCoordinate, vCoordinate) => {
      const divisor = perspectiveU * uCoordinate + perspectiveV * vCoordinate + 1
      const x = (affineXu * uCoordinate + affineXv * vCoordinate + p0[0]) / divisor,
        y = (affineYu * uCoordinate + affineYv * vCoordinate + p0[1]) / divisor
      const longitude = x * 360 - 180
      const latitude = (Math.atan(Math.sinh((y - 0.5) * 2 * Math.PI)) * 180) / Math.PI
      const position = [longitude, latitude]
      const projected = window.earth.project([position[0], position[1], window.earth.queryTerrainElevation(position) ?? 0])

      return [projected.xPixels, projected.yPixels]
    }

    return {
      at: {
        red: at(0.25, 0.75),
        green: at(0.75, 0.75),
        blue: at(0.75, 0.25),
        yellow: at(0.25, 0.25),
        marginInside: at(0.25, 0.94),
        marginOutside: at(0.25, 0.985),
        centre: at(0.5, 0.5),
        outsideAbove: at(0.25, 1.05),
      },
    }
  })

const sampleColours = async (page, points) => {
  const png = await page.screenshot()

  return analyse(
    page,
    png,
    `
    const points = ${JSON.stringify(points)}
    const out = {}
    for (const [name, [x, y]] of Object.entries(points)) {
      let r = 0, g = 0, b = 0, n = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const i = ((Math.round(y) + dy) * width + Math.round(x) + dx) * 4
        r += px[i]; g += px[i + 1]; b += px[i + 2]; n++
      }
      out[name] = [r / n, g / n, b / n]
    }
    return out
  `,
  )
}

/** The colour name an averaged pixel is closest to. */
const dominantColour = ([red, green, blue]) => {
  if (red > 1.7 * Math.max(green, blue)) return 'red'

  if (green > 1.5 * Math.max(red, blue)) return 'green'

  if (blue > 1.7 * Math.max(red, green)) return 'blue'

  if (red > 1.7 * blue && green > 1.7 * blue) return 'yellow'

  return red > 120 && green > 120 && blue > 120 ? 'white' : 'other'
}

/**
 * Georeferenced image and video sources (`?georef=image|video`: a four-colour picture over a skewed quad). The image
 * lines up with its corners (colours inside each corner, its white margin just inside every edge); the video changes
 * colour over time. Points are placed with the same projective map the source uses, in Web Mercator.
 */
export const georeferenced = async (kind, query, label = kind) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&georef=${kind}&camera=-90,0,0,8000,0,-90${query}`)

  // Tile counts can read settled for a moment between two levels of the terrain: wait for `idle`, which also covers
  // queued tiles and redraws. A playing video redraws without end and never goes idle: it waits for the tiles only.
  await page.waitForFunction(
    kind => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      if (!terrain || terrain.tilesLoaded <= 4) return false

      return kind === 'video'
        ? terrain.tilesDownloading === 0 &&
            terrain.tilesParsing === 0 &&
            terrain.imageryCompositionsPending === 0 &&
            window.earth.terrain.tiles.stats.queued === 0 &&
            !window.earth.terrain.tiles.isLoading
        : inspection.idle
    },
    kind,
    { timeout: 240_000, polling: 500 },
  )
  // `idle` does not cover the picture's own download: give it time to arrive and redraw.
  await page.waitForTimeout(3000)
  const { at } = await locateGeoreferenced(page)
  const result = { check: `georeferenced ${label}`, errors }
  const first = await sampleColours(page, at)

  result.first = first
  if (kind === 'image') {
    result.colours = Object.fromEntries(Object.entries(first).map(([name, rgb]) => [name, dominantColour(rgb)]))
    writeFileSync(new URL('georef-image.png', OUT), await page.screenshot())
  } else {
    // Redraws follow the compositor's speed (slow on SwiftShader): sample until the colour has moved.
    const hues = [first.centre]

    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(500)
      hues.push((await sampleColours(page, { centre: at.centre })).centre)
      if (Math.max(...hues.map(rgb => Math.max(...rgb.map((value, channel) => Math.abs(value - hues[0][channel]))))) > 40) break
    }

    result.hues = hues
    result.maximumHueChange = Math.max(...hues.map(rgb => Math.max(...rgb.map((value, channel) => Math.abs(value - hues[0][channel])))))
    writeFileSync(new URL('georef-video.png', OUT), await page.screenshot())
  }

  await page.close()
  results.push(result)
}

export const RELIEF_FUJI = '&camera=138.75,35.42,0,15000,0,-89&view=2d'
