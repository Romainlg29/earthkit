// 3D Tiles (`?example=tileset`) on the fixture tileset: buildings with properties, an unlit slab, points and splats.
import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

/** Places on the tileset (longitude, latitude, height): its frame is east, north and up of 90°W on the equator, 3900 m. */
const place = (east, north, up) => [-90 + east / 111_320, north / 110_574, 3900 + up]
const PLACES = { tower: place(0, 0, 80), slab: place(-120, 0, 30), points: place(110, 0, 30), splats: place(200, 0, 25), ground: place(60, -120, 0) }
const VIEW = { center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -30 }

const tilesetSettled = page =>
  page.waitForFunction(() => window.tileset?.ready && window.earth.inspect().idle && !window.earth.camera.animating, null, {
    timeout: 240_000,
    polling: 300,
  })

/** Waits for two frames of the map after a change, then for it to settle: until then, `idle` is still that of the view before. */
const frameSettled = async (page, change, argument) => {
  await page.evaluate(() => {
    window.framesAfter = apply => {
      let left = 2

      return new Promise((resolve, reject) => {
        setTimeout(reject, 60_000, new Error('No frame of the map within 60 s of a change.'))
        const count = () => {
          if (--left > 0) return

          window.earth.removeEventListener('update', count)
          resolve()
        }

        apply()
        // After the change, in the same task: a frame before it must not count.
        window.earth.addEventListener('update', count)
      })
    }
  })
  await page.evaluate(`window.framesAfter(() => (${change})(${JSON.stringify(argument)}))`)
  await tilesetSettled(page)
}

/** The colour of the pixels at each place, `[red, green, blue]`: the middle of five by five of them. */
const coloursAt = async (page, name, label) => {
  const screens = await page.evaluate(
    places => Object.fromEntries(Object.entries(places).map(([key, position]) => [key, window.earth.project(position)])),
    PLACES,
  )
  const png = await page.screenshot()

  writeFileSync(new URL(`tilesets-${name}-${label}.png`, OUT), png)

  return analyse(
    page,
    png,
    `
    const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
    return Object.fromEntries(Object.entries(${JSON.stringify(screens)}).map(([key, screen]) => {
      const channels = [[], [], []]
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const i = ((Math.round(screen.yPixels) + dy) * width + Math.round(screen.xPixels) + dx) * 4
        channels.forEach((channel, index) => channel.push(px[i + index]))
      }
      return [key, channels.map(median)]
    }))
  `,
  )
}

const readTileset = page =>
  page.evaluate(places => {
    const { earth } = window
    const pick = position => {
      const hit = earth.pickTileset(earth.project(position))

      return hit === null ? null : { featureId: hit.featureId, properties: hit.properties, heightMeters: hit.position[2] }
    }

    return {
      inspection: earth.inspect().tilesets[0],
      attributions: earth.getAttributions(),
      picks: Object.fromEntries(Object.entries(places).map(([key, position]) => [key, pick(position)])),
      unprojected: earth.unproject(earth.project(places.tower)),
      elevation: earth.queryTerrainElevation([-90, 0]),
    }
  }, PLACES)

/** Zooms in on the tower's roof from above with the wheel, as far as it goes: the camera's height over the ellipsoid. */
const zoomOntoRoof = async page => {
  await frameSettled(page, view => window.earth.camera.jumpTo(view), { ...VIEW, distanceMeters: 300, headingDegrees: 0, pitchDegrees: -90 })
  const { xPixels, yPixels } = await page.evaluate(position => window.earth.project(position), PLACES.tower)

  await page.mouse.move(xPixels, yPixels)
  for (let step = 0; step < 25; step++) {
    await page.mouse.wheel(0, -600)
    await page.waitForTimeout(60)
  }

  await page.waitForTimeout(1000)
  await tilesetSettled(page)

  return page.evaluate(() => {
    const { x, y, z } = window.earth.camera.camera.position

    return Math.hypot(x, y, z) - 6_378_137
  })
}

/** The fixture tileset: its colours and picks on the globe and the flat map, and the camera kept above its roofs. */
export const tilesetLayer = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=tileset&details=0&date=2026-06-21T17:00:00Z${query}`)
  const show = async mode => {
    // The change of view places the camera itself, in the next frame.
    await frameSettled(page, mode => window.earth.setView(mode, { durationSeconds: 0 }), mode)
    await frameSettled(page, view => window.earth.camera.jumpTo(view), VIEW)
  }

  await tilesetSettled(page)
  const globe = { ...(await readTileset(page)), colours: await coloursAt(page, name, 'globe') }

  await show('2d')
  const flat = { ...(await readTileset(page)), colours: await coloursAt(page, name, 'flat') }

  await show('3d')
  const setVisible = visible =>
    frameSettled(
      page,
      visible => {
        window.tileset.visible = visible
      },
      visible,
    )

  await setVisible(false)
  const hidden = { elevation: await page.evaluate(() => window.earth.queryTerrainElevation([-90, 0])), colours: await coloursAt(page, name, 'hidden') }

  await setVisible(true)
  const cameraHeightMeters = await zoomOntoRoof(page)

  results.push({ check: `tilesets, ${name}`, globe, flat, hidden, cameraHeightMeters, errors })
  await page.close()
}
