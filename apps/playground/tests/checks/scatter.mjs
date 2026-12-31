import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

const scattersSettled = page =>
  page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain
      const scatters = Object.values(window.scatters ?? {})
      const isReady = () => {
        const loaded = terrain?.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
        const atmosphereReady = inspection?.atmosphere?.ready ?? true

        return scatters.length === 3 && atmosphereReady && loaded && scatters.every(scatter => scatter.inspect().tilesPending === 0)
      }
      // Settled for five polls in a row with the same tiles and objects drawn: terrain loads in bursts on a CPU rasteriser.
      const key = isReady() ? JSON.stringify([terrain.tilesLoaded, ...scatters.map(scatter => scatter.inspect().instancesDrawn)]) : null
      const previous = window.scatterSettled

      window.scatterSettled = key !== null && key === previous?.key ? { key, polls: previous.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
const inspectScatters = page => page.evaluate(() => Object.fromEntries(Object.entries(window.scatters).map(([key, scatter]) => [key, scatter.inspect()])))
const setScattersInstalled = (page, installed) =>
  page.evaluate(
    installed => Object.values(window.scatters).forEach(scatter => (installed ? window.earth.addPlugin(scatter) : window.earth.removePlugin(scatter))),
    installed,
  )

// The share of ground pixels (the lower half) whose luminance moved over 12 levels from the base screenshot.
const changedScatterShare = async (page, name, label, base = false) => {
  await page.waitForTimeout(1500)
  const png = await page.screenshot()

  writeFileSync(new URL(`scatter-${name}-${label}.png`, OUT), png)

  return analyse(
    page,
    png,
    `
    const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
    if (${base}) { window.scatterBase = px; return 0 }
    let changed = 0, count = 0
    for (let y = Math.floor(height / 2); y < height; y += 2) for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4
      count++
      if (Math.abs(luminance(px, i) - luminance(window.scatterBase, i)) > 12) changed++
    }
    return +(changed / count).toFixed(3)
  `,
  )
}

/**
 * The scatter plugin (`?example=scatter`, @earthkit/scatter) with no input: conifer and broadleaf woods placed in the
 * worker on the fixture hills, drawn on the ground (pixels change where they stand), thinned from farther away, the
 * same objects after a remount (seeded), and hidden on the flat map.
 */
export const scatterLayer = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=scatter&date=2026-06-21T10:00:00Z${query}`)
  const changedShare = (label, base) => changedScatterShare(page, name, label, base)

  await scattersSettled(page)
  await page.evaluate(() => window.setExampleDetailsHidden(true))
  const near = await inspectScatters(page)
  const settings = await page.evaluate(() => window.scatters.conifers.settings)

  await setScattersInstalled(page, false)
  await changedShare('none', true)
  await setScattersInstalled(page, true)
  // Placed again from scratch: wait for the same objects drawn (or give up after a while and record what was).
  await page
    .waitForFunction(count => window.scatters.conifers.inspect().instancesDrawn === count, near.conifers.instancesDrawn, { timeout: 240_000, polling: 500 })
    .catch(() => {})
  await scattersSettled(page)
  const drawn = await changedShare('near')
  const remounted = await inspectScatters(page)

  // From 8 km away, looking down at the same point: fewer objects drawn.
  await page.evaluate(() => window.earth.camera.jumpTo({ distanceMeters: 8000, pitchDegrees: -45 }))
  await page
    .waitForFunction(count => window.scatters.conifers.inspect().instancesDrawn !== count, remounted.conifers.instancesDrawn, { timeout: 60_000, polling: 500 })
    .catch(() => {})
  await scattersSettled(page)
  await page.waitForTimeout(500)
  const far = await inspectScatters(page)

  await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
  // Once on the map and a frame drawn there (a slow CPU frame can take seconds); recorded as it is after a minute.
  await page
    .waitForFunction(() => window.earth.inspect().view?.morph === 1 && window.scatters.conifers.inspect().instancesDrawn === 0, null, {
      timeout: 60_000,
      polling: 500,
    })
    .catch(() => {})
  const flat = await inspectScatters(page)

  results.push({ check: `scatter, ${name}`, near, settings, drawn, remounted, far, flat, errors })
  await page.close()
}

/**
 * Where each conifer placed stands in the frame of the earth or of the app's `scatterModel` (`points`, as `[x, y, z]`),
 * and the number of conifers drawn (`drawn`).
 */
const placeConiferPoints = (page, frame) =>
  page.evaluate(frame => {
    const target = frame === 'model' ? window.scatterModel : window.earth
    const matrix = target.matrixWorld.clone()
    const points = []
    let drawn = 0

    target.updateWorldMatrix(true, false)
    const toTarget = target.matrixWorld.clone().invert()

    // Each tile's conifers as placed: the origins it keeps on the page, in its mesh's frame.
    for (const state of window.scatters.conifers.tiles.values()) {
      for (const { levels, instances } of state.meshes ?? []) {
        const object = levels[0].mesh

        object.updateWorldMatrix(true, false)
        drawn += levels.some(({ mesh }) => mesh.visible && !mesh.name.endsWith('contact shadow')) ? object.count : 0

        for (let index = 0; index < instances.length / 4; index++) {
          matrix
            .makeTranslation(instances[index * 4], instances[index * 4 + 1], instances[index * 4 + 2])
            .premultiply(object.matrixWorld)
            .premultiply(toTarget)
          points.push([matrix.elements[12], matrix.elements[13], matrix.elements[14]])
        }
      }
    }

    return { drawn, points }
  }, frame)

/** Where each conifer placed stands, as geodetic `[longitude, latitude]` in degrees. */
const locateConifers = async page => {
  const { points } = await placeConiferPoints(page, 'earth')

  return page.evaluate(points => {
    const semiMajorAxis = 6_378_137
    const flattening = 1 / 298.257223563
    const semiMinorAxis = semiMajorAxis * (1 - flattening)
    const e2 = flattening * (2 - flattening)
    const ep2 = e2 / (1 - e2)

    // ECEF (the earth's frame) to geodetic degrees, by Bowring's formula.
    return points.map(([x, y, z]) => {
      const equatorialDistance = Math.hypot(x, y)
      const theta = Math.atan2(z * semiMajorAxis, equatorialDistance * semiMinorAxis)
      const longitude = (Math.atan2(y, x) * 180) / Math.PI
      const latitude =
        (Math.atan2(z + ep2 * semiMinorAxis * Math.sin(theta) ** 3, equatorialDistance - e2 * semiMajorAxis * Math.cos(theta) ** 3) * 180) / Math.PI

      return [longitude, latitude]
    })
  }, points)
}

/**
 * The scatter plugin placing its woods from the app's data (`?example=scatter&density`): a checkerboard forest mask
 * decoded from a PNG in the browser, read per terrain tile. Each conifer placed is located on the mask: they stand on
 * its woods squares, hardly on the others, and none outside it.
 */
export const scatterDensity = async () => {
  const { page, errors } = await open('/?fixtures&example=scatter&density&webgl&atmosphere=0&date=2026-06-21T10:00:00Z')

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect().terrain
      const scatters = Object.values(window.scatters ?? {})
      const ready =
        scatters.length === 3 &&
        scatters[0].densityMap !== null &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        scatters.every(scatter => scatter.inspect().tilesPending === 0)
      const key = ready ? JSON.stringify([terrain.tilesLoaded, ...scatters.map(scatter => scatter.inspect().instances)]) : null

      const previous = window.scatterSettled

      window.scatterSettled = key !== null && key === previous?.key ? { key, polls: previous.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const locations = await locateConifers(page)
  const located = await page.evaluate(locations => {
    const { west, south, east, north, squares } = window.scatterMask
    const counts = { woods: 0, open: 0, outside: 0 }

    for (const [longitude, latitude] of locations) {
      if (longitude < west || longitude >= east || latitude < south || latitude >= north) {
        counts.outside++
        continue
      }

      const column = Math.floor(((longitude - west) / (east - west)) * squares)
      const row = Math.floor(((latitude - south) / (north - south)) * squares)

      if ((column + row) % 2 === 0) counts.woods++
      else counts.open++
    }

    return counts
  }, locations)
  const conifers = await page.evaluate(() => window.scatters.conifers.inspect())

  results.push({ check: 'scatter, density map', located, conifers, errors })
  await page.close()
}

/**
 * The scatter plugin placing its woods inside tagged map features (`?example=scatter&features`): land use polygons of a
 * GeoJSON source of the style, read per terrain tile through the vector tile worker (`querySourceFeatures` with bounds)
 * and picked by a MapLibre filter (`landuse == forest`). Each conifer placed is located against the polygons: inside the
 * forests (a square with a clearing, a MultiPolygon of two strips), hardly in the clearing or on the farmland.
 */
export const scatterFeatures = async () => {
  const { page, errors } = await open('/?fixtures&example=scatter&features&webgl&atmosphere=0&date=2026-06-21T10:00:00Z')

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect().terrain
      const scatters = Object.values(window.scatters ?? {})
      const ready =
        scatters.length === 3 &&
        scatters[0].densityMap !== null &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        scatters.every(scatter => scatter.inspect().tilesPending === 0) &&
        scatters[0].inspect().instances > 0
      const key = ready ? JSON.stringify([terrain.tilesLoaded, ...scatters.map(scatter => scatter.inspect().instances)]) : null

      const previous = window.scatterSettled

      window.scatterSettled = key !== null && key === previous?.key ? { key, polls: previous.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const locations = await locateConifers(page)
  const located = await page.evaluate(locations => {
    // Even-odd over a polygon's rings.
    const inside = (rings, longitude, latitude) => {
      let odd = false

      for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i],
            [xj, yj] = ring[j]

          if (yi > latitude !== yj > latitude && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi) odd = !odd
        }
      }

      return odd
    }
    const polygons = landuse =>
      window.scatterLanduse.features
        .filter(feature => feature.properties.landuse === landuse)
        .flatMap(feature => (feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates))
    const forests = polygons('forest')
    const farmland = polygons('farmland')
    const clearing = [[forests[0][1]]]
    const counts = { forest: 0, clearing: 0, farmland: 0, elsewhere: 0 }

    for (const [longitude, latitude] of locations) {
      if (forests.some(rings => inside(rings, longitude, latitude))) counts.forest++
      else if (clearing.some(rings => inside(rings, longitude, latitude))) counts.clearing++
      else if (farmland.some(rings => inside(rings, longitude, latitude))) counts.farmland++
      else counts.elsewhere++
    }

    return counts
  }, locations)
  const conifers = await page.evaluate(() => window.scatters.conifers.inspect())

  results.push({ check: 'scatter, map features', located, conifers, errors })
  await page.close()
}

/**
 * The scatter plugin on the app's own model instead of the terrain (`?example=scatter&surface`): stepped terraces
 * anchored at the first place. Each conifer placed is located in the model's frame: on a terrace top (30, 60 or 90 m),
 * none on a wall or under a higher terrace.
 */
export const scatterSurface = async () => {
  const { page, errors } = await open('/?fixtures&example=scatter&surface&webgl&atmosphere=0&date=2026-06-21T10:00:00Z')

  await page.waitForFunction(
    () => {
      const scatters = Object.values(window.scatters ?? {})
      const ready =
        scatters.length === 3 &&
        window.scatterModel != null &&
        scatters[0].surface === window.scatterModel &&
        scatters.every(scatter => scatter.inspect().tilesPending === 0) &&
        scatters[0].inspect().instances > 0
      const key = ready ? JSON.stringify(scatters.map(scatter => scatter.inspect().instances)) : null

      const previous = window.scatterSettled

      window.scatterSettled = key !== null && key === previous?.key ? { key, polls: previous.polls + 1 } : { key, polls: 0 }

      return window.scatterSettled.polls >= 5
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const { drawn, points } = await placeConiferPoints(page, 'model')
  const located = await page.evaluate(
    ({ drawn, points }) => {
      const tops = { 30: 300, 60: 200, 90: 100 }
      const counts = { onTops: 0, elsewhere: 0, drawn }

      for (const [x, y, z] of points) {
        // On a terrace's top (within 0.5 m), and within its half width: a top at 30 m under the 60 m one is hidden.
        const top = Object.entries(tops).find(([height]) => Math.abs(z - Number(height)) < 0.5)
        const half = top === undefined ? -1 : top[1]
        const higher = Object.entries(tops).find(([height, width]) => Number(height) > z + 0.5 && Math.abs(x) < width && Math.abs(y) < width)

        if (top !== undefined && Math.abs(x) <= half + 0.5 && Math.abs(y) <= half + 0.5 && higher === undefined) counts.onTops++
        else counts.elsewhere++
      }

      return counts
    },
    { drawn, points },
  )
  const conifers = await page.evaluate(() => window.scatters.conifers.inspect())

  results.push({ check: 'scatter, surface', located, conifers, errors })
  await page.close()
}
