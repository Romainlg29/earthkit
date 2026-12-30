import { writeFileSync } from 'node:fs'

import { OUT, analyse, analysePair, open, results } from './harness.mjs'

const GEOJSON_PIXELS = `
  // The ?geojson example, by hue (the terrain is lit dimly): a magenta area, a red-to-cyan route, green clusters.
  let magenta = 0, magentaX = 0, green = 0, red = 0, cyan = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 50 && b > 50 && g < r * 0.45 && g < b * 0.45) { magenta++; magentaX += (i / 4) % width }
    else if (g > 50 && g > r * 2 && g > b * 2) green++
    else if (r > 50 && g < r * 0.3 && b < r * 0.3) red++
    else if (g > 50 && b > 60 && r < g * 0.3) cyan++
  }
  const n = px.length / 4
  return { magentaShare: +(magenta / n).toFixed(4), magentaCentreX: magenta === 0 ? null : +(magentaX / magenta / width).toFixed(3), greenShare: +(green / n).toFixed(4), redShare: +(red / n).toFixed(4), cyanShare: +(cyan / n).toFixed(4) }
`

/** Earth, Terrain, Imagery and a plugin mounted, unmounted and mounted again (under StrictMode with `&strict`): each vanilla instance is disposed once. */
export const lifecycle = async (name, query) => {
  const { page, errors } = await open(`/?test=lifecycle${query}`)
  const loaded = () =>
    page.waitForFunction(() => window.earth?.inspect().terrain?.tilesLoaded > 0 && window.lifecycle.imagery() !== null, null, {
      timeout: 240_000,
      polling: 500,
    })
  const mounted = () =>
    page.evaluate(() => ({
      terrain: window.earth.terrain !== null,
      imageryOnTerrain: window.lifecycle.imagery() === null ? 0 : 1,
      plugins: window.earth.plugins.size,
      disposals: window.lifecycle.disposals(),
    }))

  await loaded()
  const first = await mounted()

  await page.evaluate(() => window.lifecycle.setMounted(false))
  await page.waitForFunction(() => window.lifecycle.disposals().some(entry => entry.kind === 'Earth'), null, { timeout: 10_000 }).catch(() => {})
  await page.waitForTimeout(300)
  const unmounted = await page.evaluate(() => ({ disposals: window.lifecycle.disposals(), imagery: window.lifecycle.imagery() }))

  await page.evaluate(() => window.lifecycle.setMounted(true))
  await loaded()
  const second = await mounted()

  await page.close()
  results.push({ check: `lifecycle, ${name}`, first, unmounted, second, errors })
}

/** Two maps side by side, each with a component outside its canvas and one inside it: both read one Earth per map. */
export const provider = async () => {
  const { page, errors } = await open('/?test=provider', { width: 1000, height: 500 })

  await page.waitForFunction(() => window.providerTest.earths.every(map => map.outside && map.inside) && window.providerTest.earths.length === 2, null, {
    timeout: 240_000,
    polling: 500,
  })
  await page
    .waitForFunction(() => window.providerTest.earths.every(map => map.inside.inspect().terrain?.tilesLoaded > 0), null, { timeout: 240_000, polling: 500 })
    .catch(() => {})
  const result = await page.evaluate(() => {
    const [first, second] = window.providerTest.earths

    return {
      sameInstanceEachSide: first.outside === first.inside && second.outside === second.inside,
      twoInstances: first.inside !== second.inside,
      scenes: [first, second].map(map => map.inside.parent !== null),
      scenesDiffer: first.inside.parent !== second.inside.parent,
      tilesLoaded: [first, second].map(map => map.inside.inspect().terrain?.tilesLoaded ?? 0),
      missingProviderMessage: window.providerTest.missingProviderMessage,
    }
  })

  await page.close()
  results.push({ check: 'provider', ...result, errors: errors.filter(message => !message.includes('<Earth> must sit inside <EarthProvider>')) })
}

/** The waits and measurements of one page of the GeoJSON check. */
const geoJsonProbe = (page, name) => {
  // `idle`, not zero download, parse and composition counts: between two refinement steps, tiles still sit in the download
  // queue or wait for their children to be prepared with nothing downloading or parsing, and the slower WebGL2
  // path often stopped there, on coarse tiles and their coarse imagery.
  const settled = () =>
    page.waitForFunction(
      () => {
        const inspection = window.earth?.inspect()

        return inspection?.terrain?.tilesLoaded > 10 && inspection.idle
      },
      null,
      { timeout: 240_000, polling: 200 },
    )
  const shot = async label => {
    await settled()
    await page.waitForTimeout(2000) // tile fades
    const png = await page.screenshot()

    writeFileSync(new URL(`geojson-${name}-${label}.png`, OUT), png)

    return analyse(page, png, GEOJSON_PIXELS)
  }
  const change = async script => {
    const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

    await page.evaluate(script)
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending > 0, null, { timeout: 30_000, polling: 'raf' }).catch(() => {})
    await page.waitForFunction(() => window.earth.inspect().terrain.imageryRecompositionsPending === 0, null, { timeout: 120_000, polling: 'raf' })
    const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

    return composedAfter - composedBefore
  }
  const regionsHeld = () => page.evaluate(() => [...window.mapStyleSource.overlays].reduce((sum, overlay) => sum + overlay.regionTextures.regions.size, 0))

  return { settled, shot, change, regionsHeld }
}

const overviewShots = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&geojson&camera=138.75,35.4,0,60000,0,-80${query}`)
  const { settled, shot, change } = geoJsonProbe(page, name)

  await settled()
  const before = await shot('before')

  await change(() => window.moveGeoJsonArea(0.12))
  const moved = await shot('moved')
  const regionsRedrawnAfterUpdateData = await change(() =>
    window.geoJsonSources.stations.updateData({ update: [{ id: 13, newGeometry: { type: 'Point', coordinates: [138.55, 35.52] } }] }),
  )
  // A cluster id that does not exist: the worker answers with the error that states the fix
  const clusterQuery = await page.evaluate(() =>
    window.geoJsonSources.stations.getClusterChildren(987654).then(
      () => 'resolved',
      error => error.message,
    ),
  )

  await page.close()

  return { errors, before, moved, regionsRedrawnAfterUpdateData, clusterQuery }
}

const closeShots = async (name, query) => {
  // A fresh page close to the clusters, over 20 km from the area: moving it further west redraws the coarse regions
  // that span both, but not the detailed ones in view
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&geojson&camera=138.93,35.245,0,6000,0,-89${query}`)

  const { settled, shot, change, regionsHeld } = geoJsonProbe(page, name)

  await settled()
  const close = await shot('close')

  // Records the regions redrawn from here (regionTextures.recomposeRegion is protected, wrapped for the check only)
  await page.evaluate(() => {
    window.regionsRedrawn = []
    for (const overlay of window.mapStyleSource.overlays) {
      const recomposeRegion = overlay.regionTextures.recomposeRegion.bind(overlay.regionTextures)

      overlay.regionTextures.recomposeRegion = (key, ...rest) => {
        window.regionsRedrawn.push(key)

        return recomposeRegion(key, ...rest)
      }
    }
  })
  const regionsHeldClose = await regionsHeld()
  const regionsRedrawnFarFromView = await change(() => window.moveGeoJsonArea(-0.1))
  // Region keys end with their level: the deepest level holds the detailed regions in view
  const detail = await page.evaluate(() => {
    const level = key => Number(key.split('_').pop())
    const held = [...window.mapStyleSource.overlays].flatMap(overlay => [...overlay.regionTextures.regions.keys()])
    const deepest = Math.max(...held.map(key => level(key)))

    return {
      detailedRegionsHeld: held.filter(key => level(key) === deepest).length,
      detailedRegionsRedrawn: window.regionsRedrawn.filter(key => level(key) === deepest).length,
    }
  })

  await page.close()

  return { errors, close, regionsHeldClose, regionsRedrawnFarFromView, detail }
}

/**
 * GeoJSON sources (`?geojson`): an area, a route with a line gradient and clustered points draw over the fixture
 * style; a new `data` prop moves the area; seen from close to the clusters, moving the area again redraws only the
 * regions near its old and new place; `updateData` moves one station; a cluster query reaches the worker.
 */
export const geoJsonSources = async (name, query) => {
  const { errors, before, moved, regionsRedrawnAfterUpdateData, clusterQuery } = await overviewShots(name, query)
  const near = await closeShots(name, query)

  results.push({
    check: `geojson sources, ${name}`,
    before,
    moved,
    close: near.close,
    regionsHeldClose: near.regionsHeldClose,
    regionsRedrawnFarFromView: near.regionsRedrawnFarFromView,
    ...near.detail,
    regionsRedrawnAfterUpdateData,
    clusterQuery,
    errors: [...errors, ...near.errors],
  })
}

const SHAPE_PIXELS = `
  // By hue: the magenta area, the red outline of the 2 m strip, the cyan lines, the green points, and pure yellow for
  // the shape the source filter leaves out (the roads are orange); blue clusters, and a route from black to blue
  let magenta = 0, red = 0, cyan = 0, green = 0, yellow = 0, blue = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 50 && b > 50 && g < r * 0.45 && g < b * 0.45) magenta++
    else if (r > 50 && g < r * 0.3 && b < r * 0.3) red++
    else if (g > 50 && b > 60 && r < g * 0.3) cyan++
    else if (g > 50 && g > r * 2 && g > b * 2) green++
    else if (r > 50 && g > r * 0.85 && g < r * 1.15 && b < r * 0.3) yellow++
    else if (b > 80 && r < b * 0.25 && g < b * 0.25) blue++
  }
  const n = px.length / 4
  return { magentaShare: +(magenta / n).toFixed(4), redShare: +(red / n).toFixed(4), cyanShare: +(cyan / n).toFixed(4), greenShare: +(green / n).toFixed(5), yellowShare: +(yellow / n).toFixed(5), blueShare: +(blue / n).toFixed(5) }
`

const DIFFERENT_PIXELS = `
  let different = 0
  for (let i = 0; i < firstPixels.length; i += 4) {
    let sum = 0
    for (let channel = 0; channel < 3; channel++) sum += Math.abs(firstPixels[i + channel] - secondPixels[i + channel])
    if (sum > 48) different++
  }
  return +(different / (firstPixels.length / 4)).toFixed(5)
`

const SHAPE_VIEWS = [
  ['overview', '138.75,35.36,0,60000,0,-89'],
  ['close', '138.93,35.245,0,6000,0,-89'],
]

/** A picture of the shapes drawn from `from` (`geojson`, `table` or `url`) at a camera, then one after an edit (`updateData`). */
const shapeShots = async (from, label, camera) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector&shapes=${from}&camera=${camera}`)
  const shot = async name => {
    await geoJsonProbe(page, from).settled()
    // Labels placed on coarse terrain read their height again after 3 s, in an idle pass at most 1 s later
    await page.waitForTimeout(4500)
    const png = await page.screenshot()

    writeFileSync(new URL(`shapes-${from}-${name}.png`, OUT), png)

    return png
  }
  // A table is built in its worker first

  await page.waitForFunction(() => window.editShapes !== undefined, null, { timeout: 60_000 })
  const png = await shot(label)
  const builtInWorker = await page.evaluate(() => window.shapeTablesBuiltInWorker ?? 0)

  // A URL's data takes no edit: only the worker holds it
  if (from === 'url') return { page, png, errors }

  await geoJsonProbe(page, from).change(() => window.editShapes())

  return { page, png, edited: await shot(`${label}-edited`), builtInWorker, errors }
}

/** The same shapes from GeoJSON, a `ShapeTable` and a URL (`?shapes=`) give the same picture, far and close. */
export const shapeTables = async () => {
  const result = { check: 'shape tables', errors: [] }

  for (const [label, camera] of SHAPE_VIEWS) {
    const objects = await shapeShots('geojson', label, camera)
    const table = await shapeShots('table', label, camera)
    const compare = (first, second) => analysePair(table.page, first, second, DIFFERENT_PIXELS)

    // A third map beside two others loads too slowly on the software renderer
    await objects.page.close()
    const url = await shapeShots('url', label, camera)

    result[label] = {
      ...(await analyse(table.page, table.png, SHAPE_PIXELS)),
      builtInWorker: table.builtInWorker,
      differentShare: await compare(objects.png, table.png),
      urlDifferentShare: await compare(objects.png, url.png),
      editedShare: await compare(table.png, table.edited),
      editedDifferentShare: await compare(objects.edited, table.edited),
    }
    result.errors.push(...objects.errors, ...table.errors, ...url.errors)
    await url.page.close()
    await table.page.close()
  }

  results.push(result)
}
