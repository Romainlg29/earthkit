import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'
import { LAKE_COLOURS } from './vector.mjs'

/** Waits for the vector tiles to load and compose, polling every `pollingMilliseconds`. */
const waitForVectorTiles = (page, pollingMilliseconds) =>
  page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect()?.terrain

      return (
        terrain &&
        terrain.tilesLoaded > 20 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        terrain.imageryCompositionsPending === 0 &&
        terrain.imageryRecompositionsPending === 0
      )
    },
    null,
    { timeout: 240_000, polling: pollingMilliseconds },
  )

const hoverOverLake = async (page, change, shot) => {
  await page.evaluate(() => {
    window.tilesProcessed = 0
    for (const overlay of window.mapStyleSource.overlays) {
      const backend = overlay.backend
      const processTile = backend.processTile.bind(backend)

      backend.processTile = (...args) => {
        window.tilesProcessed++

        return processTile(...args)
      }
    }
  })
  const hover = await change(() => {
    window.mapStyleSource.setFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }, { hover: true })

    return performance.now()
  })
  const hovered = await shot('hover')
  const featureState = await page.evaluate(() => window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }))
  const tilesProcessedDuringHover = await page.evaluate(() => window.tilesProcessed)

  return { hovered, hover, featureState, tilesProcessedDuringHover }
}

const changeStyleLayers = async (change, shot) => {
  const recolour = await change(() => {
    window.mapStyleSource.setPaintProperty('water', 'fill-color', '#e0457b')

    return performance.now()
  })
  const recoloured = await shot('recoloured')

  await change(() => {
    window.mapStyleSource.setLayerVisibility('water', false)

    return performance.now()
  })
  const hidden = await shot('hidden')

  await change(() => {
    const source = window.mapStyleSource

    source.setLayerVisibility('water', true)
    source.setPaintProperty('water', 'fill-color', '#5fa8e8')
    source.addLayer(
      {
        id: 'water-hover',
        type: 'fill',
        source: 'fixture',
        'source-layer': 'water',
        paint: { 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#e0457b', 'rgba(0, 0, 0, 0)'] },
      },
      'road-casing',
    )

    return performance.now()
  })
  const restored = await shot('restored')

  return { recoloured, hidden, restored, recolour }
}

/**
 * The runtime style API on fixture tiles: a paint change recolours the lakes, hiding the layer removes them, and
 * feature-state highlights one lake through an added layer, by redrawing regions without processing tiles again.
 */
export const vectorStyleRuntime = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&map=vector')
  const settled = () => waitForVectorTiles(page, 100)
  const shot = async name => {
    await settled()
    await page.waitForTimeout(1500) // tile fades
    const png = await page.screenshot()

    writeFileSync(new URL(`map-vector-style-${name}.png`, OUT), png)

    return analyse(page, png, LAKE_COLOURS)
  }
  // Waits for the change to reach the regions: pending recompositions appear, then settle
  const change = async script => {
    const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)
    const startMilliseconds = await page.evaluate(script)

    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 30_000, polling: 'raf' }).catch(() => {})
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, { timeout: 120_000, polling: 'raf' })
    const settledMilliseconds = await page.evaluate(start => performance.now() - start, startMilliseconds)
    const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

    return { settledMilliseconds, regionsRedrawn: composedAfter - composedBefore }
  }

  await settled()
  const before = await shot('before')
  const { recoloured, hidden, restored, recolour } = await changeStyleLayers(change, shot)

  // Hover: Lake Kawaguchi (id 1) only
  // Counts tiles sent for processing from here (the backend is protected, wrapped for the check only)
  const { hovered, hover, featureState, tilesProcessedDuringHover } = await hoverOverLake(page, change, shot)

  await page.close()
  results.push({
    check: 'vector map style with fixtures, runtime style',
    before,
    recoloured,
    hidden,
    restored,
    hovered,
    recolour,
    hover,
    featureState,
    tilesProcessedDuringHover,
    errors,
  })
}

const clickHoverAndLeave = async (page, lake, lakeShare) => {
  await page.mouse.click(lake.xPixels, lake.yPixels)
  await page.waitForFunction(() => (window.layerClicks?.length ?? 0) > 0, null, { timeout: 30_000 }).catch(() => {})
  const clicked = await page.evaluate(() =>
    (window.layerClicks ?? []).map(features => features.map(feature => ({ layer: feature.layer.id, id: feature.id ?? null }))),
  )

  // The click left the pointer on the lake: it is hovered
  await page
    .waitForFunction(() => window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }).hover === true, null, { timeout: 30_000 })
    .catch(() => {})
  await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 10_000, polling: 'raf' }).catch(() => {})
  const hovered = await lakeShare('hover')
  const hover = await page.evaluate(() => ({
    state: window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }),
    cursor: window.earth.pointerEventsElement?.style.cursor ?? null,
    entered: (window.hoveredFeatures ?? []).map(feature => feature.id),
  }))

  // Leave the lake for a spot with no lake and no road
  await page.mouse.move(5, 5)
  await page
    .waitForFunction(() => window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }).hover === false, null, { timeout: 30_000 })
    .catch(() => {})
  await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 10_000, polling: 'raf' }).catch(() => {})
  const left = await lakeShare('left')
  const leave = await page.evaluate(() => ({
    state: window.mapStyleSource.getFeatureState({ source: 'fixture', sourceLayer: 'water', id: 1 }),
    cursor: window.earth.pointerEventsElement?.style.cursor ?? null,
    entered: (window.hoveredFeatures ?? []).map(feature => feature.id),
  }))

  return { clicked, hovered, left, hover, leave }
}

const queryFeaturesAtScreenPoints = async (page, lake, road) => {
  const lakeQuery = await page.evaluate(
    async screen =>
      (await window.earth.queryRenderedFeatures(screen)).map(feature => ({
        layer: feature.layer.id,
        id: feature.id ?? null,
        name: feature.properties.name ?? null,
        geometry: feature.geometry.type,
      })),
    lake,
  )
  const roadQuery = await page.evaluate(
    async screen =>
      (await window.earth.queryRenderedFeatures(screen, { tolerancePixels: 3 })).map(feature => ({
        layer: feature.layer.id,
        name: feature.properties.name ?? null,
      })),
    road,
  )

  return { lakeQuery, roadQuery }
}

/**
 * Feature querying and layer events on fixture tiles (`?hover`): `queryRenderedFeatures` at the screen position of
 * a lake and of a road returns them, a real mouse click reaches a layer `click` listener with the lake, hovering
 * the lake sets its feature-state (it turns pink) and the pointer cursor, leaving clears both, and a whole-screen
 * query and `querySourceFeatures` list the lakes.
 */
export const featureQueries = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&map=vector&hover')
  const settled = () => waitForVectorTiles(page, 200)

  await settled()
  await page.waitForTimeout(3000) // tile fades
  const lakeShare = async name => {
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, { timeout: 120_000, polling: 'raf' })
    await page.waitForTimeout(500)
    const png = await page.screenshot()

    writeFileSync(new URL(`map-vector-query-${name}.png`, OUT), png)

    return analyse(page, png, LAKE_COLOURS)
  }
  const before = await lakeShare('before')
  // Screen positions of a point of Lake Kawaguchi (id 1) and of East Road 6, on the terrain
  const screenOf = (longitudeDegrees, latitudeDegrees) =>
    page.evaluate(
      ([longitudeDegrees, latitudeDegrees]) => {
        const heightMeters = window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees]) ?? 0

        return window.earth.project([longitudeDegrees, latitudeDegrees, heightMeters])
      },
      [longitudeDegrees, latitudeDegrees],
    )
  const lake = await screenOf(138.76, 35.515)
  const road = await screenOf(138.6, 35.3575)
  const { lakeQuery, roadQuery } = await queryFeaturesAtScreenPoints(page, lake, road)

  const { clicked, hovered, left, hover, leave } = await clickHoverAndLeave(page, lake, lakeShare)
  const screenLakes = await page.evaluate(async () =>
    [...new Set((await window.earth.queryRenderedFeatures(undefined, { layers: ['water'] })).map(feature => feature.id))].sort(),
  )
  const sourceLakes = await page.evaluate(async () =>
    [...new Set((await window.mapStyleSource.querySourceFeatures('fixture', { sourceLayer: 'water' })).map(feature => feature.id))].sort(),
  )
  // Timing of a point query on the CPU rasteriser's machine (worker round trip and hit test), for the record
  const queryMilliseconds = await page.evaluate(async screen => {
    const start = performance.now()

    for (let index = 0; index < 20; index++) await window.earth.queryRenderedFeatures(screen)

    return +((performance.now() - start) / 20).toFixed(2)
  }, lake)

  await page.close()
  results.push({
    check: 'vector map style with fixtures, feature queries and layer events',
    lake: { screen: lake, features: lakeQuery },
    road: { screen: road, features: roadQuery },
    clicked,
    before,
    hovered,
    left,
    hover,
    leave,
    screenLakes,
    sourceLakes,
    queryMilliseconds,
    errors,
  })
}
