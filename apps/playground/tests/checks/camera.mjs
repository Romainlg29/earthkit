import { writeFileSync } from 'node:fs'

import { OUT, open, results } from './harness.mjs'

const lookStraightDown = async page => {
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const ended = () => {
          window.earth.removeEventListener('moveend', ended)
          resolve()
        }

        window.earth.addEventListener('moveend', ended)
        window.earth.camera.jumpTo({ pitchDegrees: -90 })
      }),
  )
  await page.waitForFunction(() => window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  const topDownView = await page.evaluate(() => window.earth.camera.getView())

  return topDownView
}

const morphToFlatMap = async page => {
  await page.evaluate(() => {
    window.cameraEvents = []
    for (const type of ['movestart', 'moveend', 'idle']) window.earth.addEventListener(type, () => window.cameraEvents.push(type))

    window.setView('2d')
  })
  await page.waitForFunction(() => window.earth.inspect().view.morph === 1 && window.cameraEvents.includes('idle'), null, { timeout: 240_000, polling: 500 })
  const flat = await page.evaluate(() => {
    const earth = window.earth
    const samples = []

    for (const [xPixels, yPixels] of [
      [400, 300],
      [100, 500],
      [700, 100],
    ]) {
      const position = earth.unproject({ xPixels, yPixels })
      const back = position === null ? null : earth.project(position)

      samples.push({ position, projectErrorPixels: back === null ? Infinity : Math.hypot(back.xPixels - xPixels, back.yPixels - yPixels) })
    }

    return { view: earth.camera.getView(), events: window.cameraEvents, samples }
  })

  writeFileSync(new URL('camera-2d.png', OUT), await page.screenshot())

  return flat
}

/** earth.camera on fixture terrain: unproject / project / queryTerrainElevation, events, and getView through the morph. */
export const cameraAndEvents = async () => {
  // Over the fixture's highest hill (3.9 km), so terrain and ellipsoid differ.
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&camera=-89.6,0.3,3800,40000,-40,-30')

  // The `load` event: the first view is loaded and composed.
  await page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  const globe = await page.evaluate(() => {
    const earth = window.earth
    const camera = earth.camera
    const samples = []

    for (const [xPixels, yPixels] of [
      [400, 300],
      [200, 450],
      [650, 500],
      [400, 150],
    ]) {
      const position = earth.unproject({ xPixels, yPixels })

      if (position === null) {
        samples.push({ xPixels, yPixels, position })
        continue
      }

      const back = earth.project(position)
      const elevation = earth.queryTerrainElevation(position)
      // Reverse trip: a point on the terrain, to the screen and back.
      const onTerrain = [position[0], position[1], elevation]
      const screen = earth.project(onTerrain)
      const again = earth.unproject(screen)
      const distance = again === null ? Infinity : camera.toScenePosition(onTerrain).distanceTo(camera.toScenePosition(again))

      samples.push({
        xPixels,
        yPixels,
        position,
        projectErrorPixels: Math.hypot(back.xPixels - xPixels, back.yPixels - yPixels),
        elevationErrorMeters: elevation === null ? Infinity : Math.abs(elevation - position[2]),
        roundTripMeters: distance,
      })
    }

    return { view: camera.getView(), bounds: camera.getBounds(), samples }
  })

  writeFileSync(new URL('camera-3d.png', OUT), await page.screenshot())
  // Look straight down before the morph: it anchors on the ellipsoid, so a pitched camera over relief would shift by parallax.
  // Wait for the jump's own move to end: `idle` can still be true from before it, and a move running at the morph's start would take its `movestart`.
  const topDownView = await lookStraightDown(page)

  const flat = await morphToFlatMap(page)

  await page.close()
  const worst = (samples, key) => Math.max(...samples.map(sample => sample[key] ?? Infinity))

  results.push({
    check: 'camera and events with fixtures',
    globeView: globe.view,
    topDownView,
    globeBounds: globe.bounds,
    worstProjectErrorPixels: worst(globe.samples, 'projectErrorPixels'),
    worstElevationErrorMeters: worst(globe.samples, 'elevationErrorMeters'),
    worstRoundTripMeters: worst(globe.samples, 'roundTripMeters'),
    flatView: flat.view,
    worstFlatProjectErrorPixels: worst(flat.samples, 'projectErrorPixels'),
    morphEvents: flat.events,
    errors,
  })
}

const waitIdleLoggingState = async page => {
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-89.6, 0.3], zoom: 12, headingDegrees: 0, pitchDegrees: -60 }))
  const stateLog = []
  const logState = setInterval(async () => {
    stateLog.push(
      await page
        .evaluate(() => {
          const i = window.earth.inspect()

          return JSON.stringify({
            idle: i.idle,
            animating: window.earth.camera.animating,
            terrain: i.terrain,
            zoom: i.camera?.zoom,
            x: window.camera.position.x,
          })
        })
        .catch(String),
    )
  }, 15_000)

  try {
    await page.waitForFunction(() => window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  } catch (error) {
    console.error(stateLog.join('\n'))

    throw error
  } finally {
    clearInterval(logState)
  }
}

const pointerEventsAtCentre = async page => {
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-89.6, 0.3] }))
  await page.waitForFunction(() => window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  await page.evaluate(() => {
    window.pointerEvents = []
    for (const type of ['click', 'pointermove']) {
      window.earth.addEventListener(type, event => window.pointerEvents.push({ type, screen: event.screen, geographic: event.geographic }))
    }
  })
  await page.mouse.move(400, 300)
  await page.mouse.click(400, 300)
  // A drag is not a click.
  await page.mouse.move(200, 200)
  await page.mouse.down()
  await page.mouse.move(260, 230, { steps: 5 })
  await page.mouse.up()
  const pointer = await page.evaluate(() => ({
    events: window.pointerEvents,
    elevation: window.earth.queryTerrainElevation([-89.6, 0.3]),
  }))

  return pointer
}

const interruptedFlight = async page => {
  const interrupted = await page.evaluate(() => {
    window.flight = window.earth.camera.flyTo({ center: [-89.6, 0.3], zoom: 9 }, { durationSeconds: 20, essential: true })

    return true
  })

  await page.waitForTimeout(1500)
  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, -200)
  const flightCompleted = await page.evaluate(() =>
    Promise.race([
      window.flight,
      new Promise(resolve => {
        setTimeout(() => resolve('still running'), 3000)
      }),
    ]),
  )

  // fitBounds: the box's corners land inside the padding.
  const fit = await page.evaluate(async () => {
    const earth = window.earth
    const bounds = { westDegrees: -91, southDegrees: -0.5, eastDegrees: -88.5, northDegrees: 1.2 }
    const completed = await earth.camera.fitBounds(bounds, { paddingPixels: 40, pitchDegrees: -90, durationSeconds: 1, essential: true })
    const corners = [
      [-91, -0.5],
      [-88.5, -0.5],
      [-88.5, 1.2],
      [-91, 1.2],
    ].map(([longitudeDegrees, latitudeDegrees]) => earth.project([longitudeDegrees, latitudeDegrees]))

    return { completed, corners }
  })

  return { interrupted, flightCompleted, fit }
}

const PARIS = { center: [2.35, 48.86], zoom: 11, headingDegrees: 20 }

/** Flies to Paris with the given pitch and reports how the flight went. */
const flyToParis = (page, pitchDegrees) =>
  page.evaluate(
    async ({ target }) => {
      const earth = window.earth

      earth.camera.jumpTo({ center: [139.69, 35.69], zoom: 10, headingDegrees: 0, pitchDegrees: -90 })
      const events = []
      const listeners = ['movestart', 'zoomstart', 'zoomend', 'rotatestart', 'rotateend', 'moveend'].map(type => {
        const listener = () => events.push(type)

        earth.addEventListener(type, listener)

        return [type, listener]
      })
      let lowestZoom = Infinity
      const sample = () => (lowestZoom = Math.min(lowestZoom, earth.camera.getView().zoom))

      earth.addEventListener('move', sample)
      const startMilliseconds = performance.now()
      const completed = await earth.camera.flyTo(target, { durationSeconds: 4, essential: true })
      const seconds = (performance.now() - startMilliseconds) / 1000
      const endView = earth.camera.getView()

      // The frame after the last one, so moveend has fired. Frames can be 400 ms apart on SwiftShader: wait for it
      // (up to 3 s) rather than a fixed delay.
      if (!events.includes('moveend')) {
        await new Promise(resolve => {
          const done = () => {
            clearTimeout(timer)
            earth.removeEventListener('moveend', done)
            resolve()
          }
          const timer = setTimeout(done, 3000)

          earth.addEventListener('moveend', done)
        })
      }

      earth.removeEventListener('move', sample)
      for (const [type, listener] of listeners) earth.removeEventListener(type, listener)

      return { completed, seconds, lowestZoom, view: endView, settledView: earth.camera.getView(), events }
    },
    { target: { ...PARIS, pitchDegrees } },
  )

/**
 * Camera animations and pointer events on fixture terrain: flyTo Tokyo → Paris in 3D and in 2D ends at the
 * requested view, user input stops a flight, fitBounds fits, and a click reports the position under it.
 */
export const cameraAnimations = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0')

  await page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  const globe = await flyToParis(page, -50)

  writeFileSync(new URL('fly-to-paris-3d.png', OUT), await page.screenshot())

  // User input stops a flight where it is.
  const { interrupted, flightCompleted, fit } = await interruptedFlight(page)

  // A click at the centre after jumping over the fixture's hill reports the hill under it.
  await waitIdleLoggingState(page)

  // Again, now that the terrain under the centre is loaded at full detail.
  const pointer = await pointerEventsAtCentre(page)

  writeFileSync(new URL('click-on-terrain.png', OUT), await page.screenshot())

  // The same flight on the flat map.
  await page.evaluate(() => window.setView('2d'))
  // Settled, so the flight's first frame is a fresh movestart.
  await page.waitForFunction(() => window.earth.inspect().view.morph === 1 && window.earth.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
  const flat = await flyToParis(page, -90)

  writeFileSync(new URL('fly-to-paris-2d.png', OUT), await page.screenshot())
  await page.close()

  const clicks = pointer.events.filter(event => event.type === 'click')

  results.push({
    check: 'camera animations and pointer events with fixtures',
    globe,
    flat,
    target: PARIS,
    interrupted,
    flightCompleted,
    fit,
    clicks,
    pointerMoves: pointer.events.filter(event => event.type === 'pointermove').length,
    elevationAtCenter: pointer.elevation,
    errors,
  })
}
