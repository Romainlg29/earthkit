// The gallery's data examples, driven: moving objects, data layers, terrain analysis, GeoTIFF and map services.
import { galleryExample } from './examples.mjs'
import { analyse, analysePair } from './harness.mjs'

/** The share of pixels that differ between two pictures of the page, `change` having run in between. */
const changedShare = async (page, change) => {
  const before = await page.screenshot()

  await change()
  await page.waitForTimeout(800)

  return analysePair(
    page,
    before,
    await page.screenshot(),
    `
let changed = 0
for (let i = 0; i < firstPixels.length; i += 4) {
  const difference = Math.abs(firstPixels[i] - secondPixels[i]) + Math.abs(firstPixels[i + 1] - secondPixels[i + 1]) + Math.abs(firstPixels[i + 2] - secondPixels[i + 2])
  if (difference > 60) changed++
}
return changed / (width * height)
    `,
  )
}

/** Seen from above an aircraft in the air: what is picked where it is drawn, and how much of the picture is the objects'. */
const inspectTracks = async page => {
  const picked = await page.evaluate(() => {
    const { tracks, earth } = window
    const airborne = [...tracks.ids].filter(id => (tracks.getState(id)?.speedMetersPerSecond ?? 0) > 100)
    const { center } = earth.camera.getView()
    const near = airborne.find(id => {
      const { longitudeDegrees, latitudeDegrees } = tracks.getState(id)

      return Math.hypot(longitudeDegrees - center[0], latitudeDegrees - center[1]) < 25
    })
    const { longitudeDegrees, latitudeDegrees, heightMeters } = tracks.getState(near)
    const screen = earth.camera.project([longitudeDegrees, latitudeDegrees, heightMeters])
    const id = tracks.pick(screen)
    const found = id === null ? null : earth.camera.project([tracks.getState(id).longitudeDegrees, tracks.getState(id).latitudeDegrees, heightMeters])

    return { airborne: airborne.length, distancePixels: found === null ? null : Math.hypot(found.xPixels - screen.xPixels, found.yPixels - screen.yPixels) }
  })
  const share = await changedShare(page, () => page.evaluate(() => window.tracks.clear()))

  return { ...picked, share }
}

/** `examples/tracks`: aircraft move with the clock, are drawn where they are, and are picked there, on the globe and the flat map. */
export const tracksExample = () =>
  galleryExample('tracks', '&details=0', async (page, idle) => {
    const moved = await page.evaluate(() => {
      const { tracks } = window
      const id = [...tracks.ids].find(name => (tracks.getState(name)?.speedMetersPerSecond ?? 0) > 100)
      const before = tracks.getState(id)

      tracks.clock.seek(tracks.clock.timeSeconds + 600)
      const after = tracks.getState(id)

      return Math.hypot(after.longitudeDegrees - before.longitudeDegrees, after.latitudeDegrees - before.latitudeDegrees)
    })
    const count = await page.evaluate(() => window.tracks.size)

    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await idle()
    await page.waitForTimeout(500)

    return { tracks: { count, movedDegrees: moved, flat: await inspectTracks(page) } }
  })

/** `examples/tracks-globe`: the same on the globe, with WebGL2. */
export const tracksGlobeExample = () =>
  galleryExample('tracks', '&details=0&webgl', async page => ({ globe: await inspectTracks(page) }), 'tracks on the globe')

/** `examples/layers-<layer>`: the layer draws, moves if it should, and the grid's numbers stand along the edges. */
export const layerExample = (layer, query = '') =>
  galleryExample(
    'layers',
    `&details=0&layer=${layer}${query}`,
    async page => {
      const moving = await changedShare(page, async () => {})
      const picked = await page.evaluate(name => {
        const plugin = window.earth.plugins.get(name === 'flow' ? 'flow-lines' : name)

        if (plugin?.pick === undefined) return null

        for (let x = 100; x < innerWidth - 100; x += 6) {
          for (let y = 100; y < innerHeight - 100; y += 24) {
            const index = plugin.pick({ xPixels: x, yPixels: y })

            if (index !== null) return index
          }
        }

        return null
      }, layer)

      return { moving, picked, gridLabels: await page.locator('.grid-label').allTextContents() }
    },
    `layers, ${layer}`,
  )

const waitForResult = page => page.waitForFunction(() => window.analysis?.getState().status === 'ready', null, { timeout: 60_000, polling: 200 })

/** `examples/analysis`: the viewshed, the line of sight and the sunshine reach a result, and paint it. */
export const analysisExample = () =>
  galleryExample('analysis', '', async page => {
    await waitForResult(page)
    // The fixture's ground is smooth: from close to it, the Earth's own curve hides what is over a kilometre away.
    // Blue and magenta, which nothing else on the green fixture map is.
    await page.evaluate(() => {
      window.resultBefore = window.analysis.getState().result
      window.analysis.setSettings({ observerHeightMeters: 0.05, visibleColor: '#0000ff', hiddenColor: '#ff00ff', opacity: 1 })
    })
    await page.waitForFunction(() => window.analysis.getState().result !== window.resultBefore, null, { timeout: 60_000, polling: 200 })
    await page.waitForTimeout(3000) // the picture is drawn into the terrain over the next frames
    const viewshed = await page.evaluate(() => {
      const { result, grid } = window.analysis.getState()

      return { visibleShare: result.visibleShare, missingShare: grid.missingShare }
    })
    const paint = await analyse(
      page,
      await page.screenshot(),
      `
let visible = 0, hidden = 0
for (let i = 0; i < px.length; i += 4) {
  if (px[i + 2] < px[i + 1] + 60) continue
  if (px[i] > px[i + 1] + 60) hidden++
  else visible++
}
return { visible: visible / (width * height), hidden: hidden / (width * height) }
      `,
    )

    await page.getByRole('button', { name: 'Line of sight' }).click()
    await page.waitForFunction(() => window.analysis?.getState().results?.[0] != null, null, { timeout: 30_000, polling: 200 })
    const sight = await page.evaluate(() => {
      const { distanceMeters, complete, samples } = window.analysis.getState().results[0]

      return { distanceMeters, complete, samples: samples.length }
    })

    await page.getByRole('button', { name: 'Sunshine' }).click()
    await page.waitForFunction(() => window.analysis?.getState().result?.daylightHours !== undefined, null, { timeout: 60_000, polling: 200 })
    const sun = await page.evaluate(() => {
      const { daylightHours, meanHours } = window.analysis.getState().result

      return { daylightHours, meanHours }
    })

    await page.getByRole('button', { name: 'Cut and fill' }).click()
    const earthworks = await page.getByText('m³ of earth').textContent()

    return { viewshed, paint, sight, sun, earthworks }
  })

/** Hides an imagery layer of the example (0: the basemap, 1: its source): the share of the picture that changes. */
const hideLayer = (page, idle, index) =>
  changedShare(page, async () => {
    await page.evaluate(place => {
      const layer = [...window.earth.terrain.imagery][place]

      layer.opacity = 0
    }, index)
    await idle()
  })

/** `examples/sources`: the GeoTIFF lies in place, its name above it; the overview map draws and moves the map. */
export const sourcesExample = () =>
  galleryExample('sources', '&details=0', async (page, idle) => {
    const readMinimap = () =>
      page.locator('.example-minimap').evaluate(canvas => {
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
        let drawn = 0

        for (let index = 3; index < data.length; index += 4) if (data[index] > 0) drawn++

        return drawn / (data.length / 4)
      })
    const label = await page.evaluate(() => {
      const { center } = window.earth.camera.getView()
      const place = window.earth.camera.project([center[0], center[1], 0])
      const [name] = window.earth.terrain.getScreenLabels()

      return { text: name?.text ?? null, abovePixels: place.yPixels - (name?.yPixels ?? Number.NaN) }
    })
    const minimap = await readMinimap()
    const sceneShare = await hideLayer(page, idle, 1)
    const box = await page.locator('.example-minimap').boundingBox()
    const longitudeBefore = await page.evaluate(() => window.earth.camera.getView().center[0])

    await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2)
    await page.waitForTimeout(2500)
    const longitudeAfter = await page.evaluate(() => window.earth.camera.getView().center[0])

    return { label, minimap, sceneShare, longitudeBefore, longitudeAfter }
  })

/** `examples/sources-<service>`: the fixture service answers with the basemap's own tiles, so it must cover them to the pixel. */
export const serviceExample = service =>
  galleryExample(
    'sources',
    `&details=0&source=${service}`,
    async (page, idle) => ({ withoutBasemap: await hideLayer(page, idle, 0), withoutService: await hideLayer(page, idle, 1) }),
    `sources, ${service}`,
  )
