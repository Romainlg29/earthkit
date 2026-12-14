import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'
import { fixtureWaterHeightMeters } from './relief.mjs'

/** The heights read under the first 40 grid points that are deep sea in the fixture (zero where the sea is flat). */
const seaFloorHeights = async (page, grid) => {
  const sea = grid.filter(point => fixtureWaterHeightMeters(point.longitudeDegrees, point.latitudeDegrees) < -1000).slice(0, 40)
  const heights = await page.evaluate(points => points.map(point => window.earth.queryTerrainElevation([point.longitudeDegrees, point.latitudeDegrees])), sea)
  const read = heights.filter(height => height !== null)

  return { count: read.length, maximumMeters: read.length === 0 ? null : Number(Math.max(...read.map(height => Math.abs(height))).toFixed(2)) }
}

const compareWithFixture = (grid, colours) => {
  let agreeing = 0,
    compared = 0,
    water = 0

  grid.forEach((point, index) => {
    const height = fixtureWaterHeightMeters(point.longitudeDegrees, point.latitudeDegrees)

    if (Math.abs(height) < 300) return

    compared++
    if (height < 0) water++

    if (colours[index] === (height < 0 ? 'water' : 'land')) agreeing++
  })

  return { compared, water, agreeing }
}

/**
 * `terrainWaterMask` (`?test=water`): the terrain is painted blue where the mask says water, red on land. Seen from
 * 3000 km, where tiles span 10° to 20°, so a mask flipped or shifted within its tile would miss most coasts. Each pixel
 * of a grid is compared with the fixture's sea, away from the coast (within 300 m of sea level the mesh's coarse
 * heights decide). On raster-dem, the seafloor is drawn at sea level: heights read there are 0.
 */
export const waterMask = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&test=water&camera=-48,0,0,3000000,0,-90${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return (
        terrain &&
        terrain.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0 &&
        inspection.view.morph === (inspection.view.mode === '2d' ? 1 : 0)
      )
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(2000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL(`water-mask-${name.replaceAll(/[^a-z0-9]+/g, '-')}.png`, OUT), png)
  const grid = await page.evaluate(() => {
    const points = []

    for (let y = 20; y < 600; y += 20) {
      for (let x = 20; x < 800; x += 20) {
        const position = window.earth.unproject({ xPixels: x, yPixels: y })

        if (position !== null) points.push({ x, y, longitudeDegrees: position[0], latitudeDegrees: position[1] })
      }
    }

    return points
  })
  const colours = await analyse(
    page,
    png,
    `
    return ${JSON.stringify(grid.map(({ x, y }) => [x, y]))}.map(([x, y]) => {
      const i = (y * width + x) * 4
      return px[i + 2] > px[i] + 100 ? 'water' : px[i] > px[i + 2] + 100 ? 'land' : 'other'
    })
  `,
  )
  const { compared, water, agreeing } = compareWithFixture(grid, colours)
  const seaHeights = query.includes('terrain=dem') ? await seaFloorHeights(page, grid) : null
  const inspection = await page.evaluate(() => window.earth.inspect())

  await page.close()
  results.push({
    check: `water mask, ${name}`,
    compared,
    waterShare: compared === 0 ? 0 : Number((water / compared).toFixed(3)),
    agreement: compared === 0 ? 0 : Number((agreeing / compared).toFixed(3)),
    seaHeights,
    view: inspection.view,
    errors,
  })
}

const measureSkyReflection = (name, query) => async shade => {
  const { page, errors } = await open(
    `/?fixtures&test=water&shade=${shade}&atmosphereBudget=Infinity&camera=-60,-7.5,0,8000,0,-8&date=2026-06-21T13:00:00Z${query}`,
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return inspection?.atmosphere?.ready && terrain && terrain.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  await page.waitForTimeout(3000) // tiles fade in
  const png = await page.screenshot()

  writeFileSync(new URL(`sky-reflection-${name.replaceAll(/[^a-z0-9]+/g, '-')}-${shade}.png`, OUT), png)
  const stats = await analyse(
    page,
    png,
    `
    const average = (top, bottom) => {
      const sum = [0, 0, 0]
      let count = 0
      for (let y = top; y < bottom; y += 2) for (let x = 300; x < 500; x += 10) { const i = (y * width + x) * 4; for (let c = 0; c < 3; c++) sum[c] += px[i + c]; count++ }
      return sum.map(value => Math.round(value / count))
    }
    const [r1, g1, b1] = average(250, 270), [r2, g2, b2] = average(560, 595)
    return { horizonLuminance: Math.round(0.2126 * r1 + 0.7152 * g1 + 0.0722 * b1), belowBlueness: b2 - r2 }
  `,
  )
  const sunShadows = await page.evaluate(() => window.earth.inspect().sunShadows)

  await page.close()

  return { ...stats, sunShadows, errors }
}

/**
 * Sky reflection (`?test=water&shade=…`): the atmosphere's light reflects the sky in glossy materials. Over the water
 * fixture's open sea, looking north 1 km up on a June morning, a smooth sea (roughness 0.05) against a matte one: just
 * below the horizon the smooth sea mirrors the bright horizon sky (Fresnel), and below the camera it shows the blue sky
 * overhead where the matte sea shows the haze.
 */
export const skyReflection = async (name, query) => {
  const measure = measureSkyReflection(name, query)
  const glossy = await measure('glossy')
  const matte = await measure('matte')
  // From under the ellipsoid (26 m over the fixture's basin floor, which is 692 m below it, looking 5° down), the sky meets
  // the basin along the horizon with no black line: the darkest of the 10-column blocks in the band around the horizon
  // (rows at 25 to 60 % of the height; the horizon is near 43 %).
  const { page, errors: belowErrors } = await open(
    `/?fixtures&test=water&shade=glossy&atmosphereBudget=Infinity&camera=-60,-7.5,-692,300,0,-5&date=2026-06-21T13:00:00Z${query}`,
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return inspection?.atmosphere?.ready && terrain && terrain.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  await page.waitForTimeout(3000)
  const belowPng = await page.screenshot()

  writeFileSync(new URL(`sky-reflection-${name.replaceAll(/[^a-z0-9]+/g, '-')}-below-sea-level.png`, OUT), belowPng)
  const belowSeaLevel = await analyse(
    page,
    belowPng,
    `
    let darkest = 255
    const blockWidth = Math.floor(width / 10)
    for (let y = Math.floor(height * 0.25); y < Math.floor(height * 0.6); y++) {
      for (let block = 0; block < 10; block++) {
        let sum = 0, count = 0
        for (let x = block * blockWidth; x < (block + 1) * blockWidth; x += 4) { const i = (y * width + x) * 4; sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; count++ }
        darkest = Math.min(darkest, sum / count)
      }
    }
    return { darkestHorizonLuminance: Math.round(darkest) }
  `,
  )

  await page.close()
  results.push({ check: `sky reflection, ${name}`, glossy, matte, belowSeaLevel, errors: [...glossy.errors, ...matte.errors, ...belowErrors] })
}

/**
 * Interactive waves (`?test=interaction`, @earthkit/water's `WaveInteraction`): the GPU's eWave step, four FFT passes,
 * matches its CPU reference (`stepInteractionGrid`) for a pressure patch running across the square.
 */
export const interactionExactness = async () => {
  const { page, errors } = await open('/?test=interaction')

  await page.waitForFunction(() => window.interactionTest !== undefined, null, { timeout: 120_000, polling: 250 })
  const result = await page.evaluate(() => window.interactionTest)

  await page.close()
  results.push({ check: 'water interaction, exactness', ...result, errors })
}

/**
 * A boat's wake on the sea (`?test=water&shade=water`): a `WavePressure` driven east past the camera at 6 m/s on a
 * windless sea wakes the interactive waves, sinks the water under it (a probe there against one far off) and draws its
 * wake on the wave mesh (screenshot).
 */
export const wake = async () => {
  // A small viewport and quality low: the software rasteriser draws the mesh at a few frames a second. The fixture's sea
  // lies at -692 m (its water mask over the ridges' basin), where the camera looks.
  const { page, errors } = await open(
    '/?fixtures&test=water&shade=water&preset=breeze&wind=0.5&quality=low&camera=-60,-7.5,-692,160,0,-40&date=2026-06-21T13:00:00Z',
    { width: 320, height: 240 },
  )

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return window.water && inspection?.atmosphere?.ready && terrain && terrain.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
  const metersPerDegreeLongitude = 111_320 * Math.cos((7.5 * Math.PI) / 180)
  const measured = await page.evaluate(async metersPerDegreeLongitude => {
    const water = window.water
    const pressure = water.createWavePressure({ lengthMeters: 12, widthMeters: 4, pressurePascals: 5000, foamPerSecond: 2 })
    let simulated = 0
    let last = performance.now()
    const at = seconds => -60 + (-20 + 6 * seconds) / metersPerDegreeLongitude

    // Driven in the waves' own time (a slow frame steps at most 50 ms), for 6 s of it.
    while (simulated < 6) {
      const now = performance.now()

      simulated += Math.min((now - last) / 1000, 0.05)
      last = now
      pressure.setPose({ position: [at(simulated), -7.5], headingDegrees: 90 })
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }

    const boat = at(simulated)
    const probe = water.createProbe({ capacity: 2 })

    probe.setPoints([
      [boat, -7.5],
      [boat - 0.002, -7.5 + 0.0012],
    ])
    for (let frame = 0; frame < 600 && !probe.samples.every(sample => sample.ready); frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }

    const [hull, far] = probe.samples.map(sample => ({ waveHeightMeters: sample.waveHeightMeters, ready: sample.ready }))

    return {
      simulatedSeconds: simulated,
      staticDepthMeters: pressure.staticDepthMeters,
      awake: water.waveInteraction.weight.value,
      meshVisible: water.waveMesh.mesh.visible,
      hull,
      far,
    }
  }, metersPerDegreeLongitude)
  const png = await page.screenshot()

  writeFileSync(new URL('water-wake.png', OUT), png)
  await page.close()
  results.push({ check: 'water interaction, wake', ...measured, errors })
}

const installBoatHelpers = async page => {
  await page.evaluate(() => {
    const metersPerDegree = 111_132
    const around = ({ longitudeDegrees, latitudeDegrees, headingDegrees }) => {
      const heading = (headingDegrees * Math.PI) / 180
      const abeam = side => [
        longitudeDegrees + (side * 40 * Math.cos(heading)) / (metersPerDegree * Math.cos((latitudeDegrees * Math.PI) / 180)),
        latitudeDegrees - (side * 40 * Math.sin(heading)) / metersPerDegree,
      ]

      return [[longitudeDegrees, latitudeDegrees], abeam(1), abeam(-1)]
    }

    const pick = ({ heightMeters, pitchRadians, rollRadians, headingDegrees, froudeNumber, floating }) => ({
      heightMeters,
      pitchRadians,
      rollRadians,
      headingDegrees,
      froudeNumber,
      floating,
    })
    const spray = boat => ({ clumps: boat.spray?.particles.count ?? 0, drawn: boat.spray?.mesh.count ?? 0, visible: boat.spray?.mesh.visible ?? false })

    // Kept on the page: functions cannot pass from Node into a later page.evaluate as an argument.
    window.boatHelpers = { metersPerDegree, around, pick, spray }
  })
}

const waitForFloatingBoats = async page => {
  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain
      const boats = window.boats

      return (
        boats?.motorboat?.state.floating &&
        boats.trawler?.state.floating &&
        terrain &&
        terrain.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0
      )
    },
    null,
    { timeout: 300_000, polling: 500 },
  )
}

/**
 * The boats example (`?example=boats`, @earthkit/boats) on the fixture's sea at quality low: both boats float (keels at
 * the sea less their draft), the motorboat moves on its own along its course, its wake runs, and the sea dips under it.
 */
export const boatsWake = async () => {
  const { page, errors } = await open('/?fixtures&example=boats&details=0&quality=low&date=2026-06-21T13:00:00Z', { width: 320, height: 240 })

  await waitForFloatingBoats(page)
  await installBoatHelpers(page)
  const measured = await page.evaluate(async () => {
    const { motorboat, trawler } = window.boats
    const water = window.boatsWater
    const start = { ...motorboat.state }
    const { metersPerDegree, around, pick, spray } = window.boatHelpers
    const moved = () =>
      Math.hypot(
        (motorboat.state.latitudeDegrees - start.latitudeDegrees) * metersPerDegree,
        (motorboat.state.longitudeDegrees - start.longitudeDegrees) * metersPerDegree * Math.cos((start.latitudeDegrees * Math.PI) / 180),
      )

    // At 9 m/s, 40 m is over 4 s of the boat's own time.
    for (let frame = 0; frame < 3000 && moved() < 40; frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }

    // Under each boat and 40 m to either side of it, ahead of its wake's arms: the water's level drifts over the fixture
    // (about 1 m per 100 m), so the sides' mean stands for the level the boat would sit in without its own weight.
    const probe = water.createProbe({ capacity: 6 })

    probe.setPoints([...around(motorboat.state), ...around(trawler.state)])
    for (let frame = 0; frame < 600 && !probe.samples.every(sample => sample.ready); frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }

    const heights = probe.samples.map(sample => (sample.ready ? sample.heightMeters : null))
    const level = index => ({ under: heights[index], sides: (heights[index + 1] + heights[index + 2]) / 2 })
    const sea = { motorboat: level(0), trawler: level(3) }

    probe.dispose()

    return {
      movedMeters: moved(),
      startHeadingDegrees: start.headingDegrees,
      motorboat: pick(motorboat.state),
      trawler: pick(trawler.state),
      awake: water.waveInteraction.weight.value,
      sea,
      spray: { motorboat: spray(motorboat), trawler: spray(trawler) },
    }
  })
  const png = await page.screenshot()

  writeFileSync(new URL('boats-wake.png', OUT), png)
  await page.close()
  results.push({ check: 'boats, wake', ...measured, errors })
}
