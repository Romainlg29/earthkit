import { writeFileSync } from 'node:fs'

import { OUT, analyse, analysePair, open, results } from './harness.mjs'

// No wind, so nothing moves between the screenshots that are compared. Not waiting for idle: tiles near the horizon
// under the clouds can keep streaming for minutes on a CPU rasteriser.
const ready = page =>
  page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      if (window.clouds?.state.windMetersPerSecond) window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0 })

      return (
        window.clouds && (inspection?.atmosphere?.ready ?? true) && terrain?.tilesLoaded > 4 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0
      )
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
const setCoverage = (page, coverage) =>
  page.evaluate(coverage => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage }), coverage)
const setInstalled = (page, installed) =>
  page.evaluate(installed => (installed ? window.earth.addPlugin(window.clouds) : window.earth.removePlugin(window.clouds)), installed)
// The clouds are rebuilt over about 32 frames after a change, which can take longer than a fixed wait on WebGL 2.
const cloudsSettled = (page, frames = 40) =>
  page.evaluate(
    frames =>
      new Promise(resolve => {
        const next = () => (frames-- > 0 ? requestAnimationFrame(next) : resolve())

        next()
      }),
    frames,
  )
// The share of pixels in a box whose luminance moved over 20 levels from the base screenshot (`base: true` keeps
// this one as the base): what the clouds changed, whatever the ground and haze look like. With `brighterThan`, the share
// over that luminance instead, for white clouds over pale ground.
const changedShareIn =
  name =>
  async (page, label, { base = false, top = 0, bottom = 600, left = 0, right = 800, brighterThan = null } = {}) => {
    // Adding or removing the plugin rebuilds the frame's composite, which compiles in the background (the previous one
    // stays on screen meanwhile): wait until it shows.
    await page.waitForTimeout(100)
    await page.waitForFunction(() => window.earth.inspect().shadersCompiling === 0, null, { timeout: 300_000, polling: 250 })
    await page.waitForTimeout(1500)
    await cloudsSettled(page)
    const png = await page.screenshot()

    writeFileSync(new URL(`clouds-${name}-${label}.png`, OUT), png)

    return analyse(
      page,
      png,
      `
    const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
    if (${base}) { window.cloudsBase = px; return 0 }
    let changed = 0, count = 0
    for (let y = ${top}; y < ${bottom}; y += 2) for (let x = ${left}; x < ${right}; x += 2) {
      const i = (y * width + x) * 4
      count++
      if (${brighterThan} !== null ? luminance(px, i) > ${brighterThan} : Math.abs(luminance(px, i) - luminance(window.cloudsBase, i)) > 20) changed++
    }
    return +(changed / count).toFixed(3)
  `,
    )
  }

const cloudsAbove = async (query, changedShare) => {
  const above = await open(`/?fixtures&example=clouds&date=2026-06-21T15:00:00Z&camera=-75,-3,0,40000,250,-8&cloudQuality=high${query}`)

  await ready(above.page)
  await above.page.evaluate(() => window.setExampleDetailsHidden(true))
  const setThickness = thicknessMeters =>
    above.page.evaluate(
      thicknessMeters => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 0.5, cloudType: 'cumulus', thicknessMeters }),
      thicknessMeters,
    )

  await setThickness(0)
  await changedShare(above.page, 'above-sheet', { base: true })
  await setThickness(1500)
  const thick = await changedShare(above.page, 'above-thick', { top: 230, bottom: 340 })

  await above.page.close()

  return { above, thick }
}

const cloudsUnder = async (query, changedShare) => {
  const under = await open(`/?fixtures&example=clouds&date=2026-06-21T13:00:00Z&camera=-75,-3,0,400,250,8&cloudQuality=high${query}`)

  await ready(under.page)
  await under.page.evaluate(() => window.setExampleDetailsHidden(true))
  await setCoverage(under.page, 0)
  await changedShare(under.page, 'under-clear', { base: true })
  await setCoverage(under.page, 0.5)
  const sky = await changedShare(under.page, 'under-cloudy', { top: 0, bottom: 200 })

  await under.page.close()

  return { under, sky }
}

// From orbit, what the ground's depth cut out of the clouds: holes that moved from frame to frame, and holes that stayed.
const holesFromOrbit = async (page, changedShare) => {
  // Drawn again one frame further round the eight ray offsets each time: the clouds stay the same.
  const settled = []

  for (let frame = 0; frame < 4; frame++) {
    await page.evaluate(() => window.earth.requestFrame())
    settled.push(await changedShare(page, `orbit-settled-${frame}`))
  }

  // Overcast, towards the limb, where the ground is seen at a slant and once cut the clouds away in blocks.
  await setCoverage(page, 1)
  const overcast = {
    north: await changedShare(page, 'orbit-overcast', { left: 330, right: 470, top: 125, bottom: 165, brighterThan: 200 }),
    south: await changedShare(page, 'orbit-overcast', { left: 330, right: 470, top: 435, bottom: 475, brighterThan: 200 }),
  }

  return { settled, overcast }
}

const cloudsInOrbit = async (query, changedShare) => {
  const orbit = await open(`/?fixtures&example=clouds&date=2026-06-21T13:00:00Z&cloudQuality=high${query}`)

  await ready(orbit.page)
  await orbit.page.evaluate(() => window.setExampleDetailsHidden(true))
  await setInstalled(orbit.page, false)
  await changedShare(orbit.page, 'orbit-none', { base: true })
  await setInstalled(orbit.page, true)
  const shares = new Map()

  for (const coverage of [0, 0.25, 0.5, 0.8]) {
    await setCoverage(orbit.page, coverage)
    shares.set(coverage, await changedShare(orbit.page, `orbit-${coverage}`))
  }

  const { settled, overcast } = await holesFromOrbit(orbit.page, changedShare)

  // A coverage map overcast west of the view's central meridian (-30°) and clear east of it: clouds on the left half.
  await orbit.page.evaluate(() => {
    const canvas = document.createElement('canvas')

    canvas.width = 360
    canvas.height = 180
    const context = canvas.getContext('2d')

    context.fillStyle = '#000'
    context.fillRect(0, 0, 360, 180)
    context.fillStyle = '#fff'
    context.fillRect(0, 0, 150, 180)
    window.clouds.setCoverageMap(new window.CloudCoverageMap({ url: canvas.toDataURL() }))
  })
  await orbit.page.waitForFunction(() => window.clouds.inspect().coverageMap === 'loaded', null, { timeout: 60_000 })
  await setCoverage(orbit.page, 0.5)
  const map = {
    west: await changedShare(orbit.page, 'map-west', { left: 240, right: 380, top: 160, bottom: 440 }),
    east: await changedShare(orbit.page, 'map-east', { left: 420, right: 560, top: 160, bottom: 440 }),
  }

  // Overcast north of the view's centre (25° N); south of it white at 8 % opacity, as an overlay's faint haze: clear.
  await orbit.page.evaluate(() => {
    const canvas = document.createElement('canvas')

    canvas.width = 360
    canvas.height = 180
    const context = canvas.getContext('2d')

    context.fillStyle = '#fff'
    context.fillRect(0, 0, 360, 65)
    context.fillStyle = 'rgba(255, 255, 255, 0.08)'
    context.fillRect(0, 65, 360, 115)
    window.clouds.setCoverageMap(new window.CloudCoverageMap({ url: canvas.toDataURL() }))
  })
  await orbit.page.waitForFunction(() => window.clouds.inspect().coverageMap === 'loaded', null, { timeout: 60_000 })
  map.north = await changedShare(orbit.page, 'map-north', { left: 320, right: 480, top: 160, bottom: 280 })
  map.south = await changedShare(orbit.page, 'map-south', { left: 320, right: 480, top: 330, bottom: 450 })
  await orbit.page.evaluate(() => window.clouds.setCoverageMap(null))
  await orbit.page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
  await orbit.page.waitForTimeout(500)
  // The flat map is all ground: a tile sharpening between the two pictures would count as cloud. The terrain only knows
  // it has tiles to load once a frame has drawn the new view.
  await cloudsSettled(orbit.page, 3)
  await orbit.page.waitForFunction(() => !window.earth.terrain.loading, null, { timeout: 480_000, polling: 500 })
  await setInstalled(orbit.page, false)
  await changedShare(orbit.page, 'flat-none', { base: true })
  await setInstalled(orbit.page, true)
  const flat = await changedShare(orbit.page, 'flat-0.8')
  const flatView = await orbit.page.evaluate(() => window.earth.inspect().view)

  await orbit.page.close()

  return { orbit, shares, settled, overcast, map, flat, flatView }
}

/**
 * The clouds plugin (`?example=clouds`, @earthkit/clouds) with no input, lit by the atmosphere (WebGPU) or unlit
 * (WebGL2), measured as the pixels they change against the same view without them: from orbit, that share grows with
 * `coverage` (none at 0); under the clouds, their bases change the sky; on the flat map they are gone.
 */
export const cloudLayer = async (name, query) => {
  const changedShare = changedShareIn(name)
  const { orbit, shares, settled, overcast, map, flat, flatView } = await cloudsInOrbit(query, changedShare)

  // Under the clouds, looking at the horizon: their bases change the sky over a clear one.
  const { under, sky } = await cloudsUnder(query, changedShare)

  // From a plane above the clouds (about 5.6 km up, 40 km from the point looked at), towards the horizon: their thickness stands them up from the layer, hiding the gaps
  // between them that a flat sheet leaves open.
  // Cumulus, so that the clouds rise through the whole thickness wherever the camera is.
  const { above, thick } = await cloudsAbove(query, changedShare)

  // Under the clouds looking down at the ground: overcast clouds shade it from the sun, clear ones change nothing. Only
  // with an atmosphere, whose sunlight the shadows dim.
  let shadow = null
  const errors = [...orbit.errors, ...under.errors, ...above.errors]

  if (!query.includes('atmosphere=0')) {
    const ground = await open(`/?fixtures&example=clouds&date=2026-06-21T15:00:00Z&camera=-75,-3,0,1500,0,-60&cloudQuality=high${query}`)

    await ready(ground.page)
    await ground.page.evaluate(() => window.setExampleDetailsHidden(true))
    const setShadows = (shadows, coverage) =>
      ground.page.evaluate(
        ([shadows, coverage]) => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, shadows, coverage }),
        [shadows, coverage],
      )
    const meanLuminance = async label => {
      await ground.page.waitForTimeout(1500)
      const png = await ground.page.screenshot()

      writeFileSync(new URL(`clouds-${name}-${label}.png`, OUT), png)

      return analyse(
        ground.page,
        png,
        `
        let sum = 0, count = 0
        for (let y = 200; y < 600; y += 2) for (let x = 0; x < 800; x += 2) { const i = (y * width + x) * 4; sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; count++ }
        return +(sum / count).toFixed(1)
      `,
      )
    }

    // Each against the same clouds without shadows: the overcast's grey sky (the atmosphere's `sunOcclusion`, which the
    // clouds set from their cover) lights the ground either way.
    await setShadows(false, 1)
    const sunlit = await meanLuminance('ground-sunlit')

    await setShadows(true, 1)
    const overcast = await meanLuminance('ground-overcast')

    await setShadows(false, 0)
    const clearSunlit = await meanLuminance('ground-clear-sunlit')

    await setShadows(true, 0)
    const clear = await meanLuminance('ground-clear')

    shadow = { sunlit, overcast, clearSunlit, clear }
    errors.push(...ground.errors)
    await ground.page.close()
  }

  results.push({ check: `clouds, ${name}`, shares: Object.fromEntries(shares), settled, overcast, map, flat, flatView, sky, thick, shadow, errors })
}

// The passes that draw: a screen effect standing by stays registered, drawing nothing.
const passes = page =>
  page.evaluate(() => {
    const { renderPasses, plugins } = window.earth.inspect()

    return renderPasses
      .filter(pass => pass.name !== 'fxaa' && plugins[pass.name]?.details?.drawing !== false)
      .map(pass => `${pass.name}:${pass.stage}:${pass.order}:${pass.timing}`)
  })
const registered = page =>
  page.evaluate(() =>
    [...window.earth.renderPasses.values()]
      .map(pass => pass.name)
      .sort()
      .join(),
  )
const changedPrecipitationShare = async (page, name, label, { base = false } = {}) => {
  // A new effect rebuilds the frame's composite, which compiles in the background (the previous output stays on
  // screen meanwhile): wait until it shows.
  await page.waitForTimeout(100)
  await page.waitForFunction(() => window.earth.inspect().shadersCompiling === 0, null, { timeout: 300_000, polling: 250 })
  await page.waitForTimeout(2000)
  const png = await page.screenshot()

  writeFileSync(new URL(`precipitation-${name}-${label}.png`, OUT), png)

  return analyse(
    page,
    png,
    `
    const luminance = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
    if (${base}) { window.precipitationBase = px; return 0 }
    let changed = 0, count = 0
    // The sky above the horizon only: the sea's waves move between any two pictures.
    for (let y = 0; y < height * 0.3; y++) for (let x = 0; x < width * 0.9; x++) {
      const i = (y * width + x) * 4
      count++
      if (Math.abs(luminance(px, i) - luminance(window.precipitationBase, i)) > 0.5) changed++
    }
    return +(changed / count).toFixed(4)
  `,
  )
}

/**
 * `@earthkit/weather`'s rain and snow (`?example=weather`, no cloud layer so it settles fast): a dry weather draws no
 * pass (they stand by, registered once); rain draws one fused radiance pass whose streaks change the picture; snow keeps the same pass (uniforms only); a
 * downpour with lightning draws the flashes and the drops on the lens; a dry weather again stops them all. The passes
 * registered never change from the first frame: starting the rain compiles nothing. Shares are of sky pixels whose luminance moved over half a level from the dry picture
 * (snow barely stands out from an overcast sky; the sea's waves move between any two pictures), against the noise of a second dry picture.
 */
export const precipitation = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&example=weather&details=0&weather=overcast&cloudLayer=0&date=2026-06-21T13:00:00Z${query}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return (
        window.setWeatherSettings &&
        (inspection?.atmosphere?.ready ?? true) &&
        terrain?.tilesLoaded > 4 &&
        terrain.tilesDownloading === 0 &&
        terrain.tilesParsing === 0
      )
    },
    null,
    { timeout: 480_000, polling: 500 },
  )
  const changedShare = (label, options) => changedPrecipitationShare(page, name, label, options)
  // The clouds' base (the rain's ceiling) well above the camera, so that it plays no part.
  const setWeather = settings => page.evaluate(settings => window.setWeatherSettings(settings), settings)
  const result = { check: `precipitation, ${name}`, errors }

  await changedShare('dry', { base: true })
  result.dryPasses = await passes(page)
  result.dryRegistered = await registered(page)
  result.noise = await changedShare('dry-again')
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000, precipitation: 'rain', precipitationMillimetersPerHour: 10 })
  result.rain = await changedShare('rain')
  result.rainPasses = await passes(page)
  await page.evaluate(() => {
    window.precipitationPass = window.earth.renderPasses.get('precipitation')
  })
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000, precipitation: 'snow', precipitationMillimetersPerHour: 3 })
  result.snow = await changedShare('snow')
  result.snowKeptPass = await page.evaluate(() => window.earth.renderPasses.get('precipitation') === window.precipitationPass)
  // A downpour with lightning: the lens gets wet, and the flashes come (60 a minute, so several within seconds), each a bolt.
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000, precipitation: 'rain', precipitationMillimetersPerHour: 30, lightningFlashesPerMinute: 60 })
  result.storm = await changedShare('storm')
  // Once the weather has set the lightning (which resets what it does not follow), so the share holds.
  await page.evaluate(() => [...window.earth.plugins].find(plugin => 'bolt' in plugin)?.setSettings({ boltShare: 1 }))
  result.stormFlashesBefore = await page.evaluate(() => {
    const { flashes, bolts } = window.earth.inspect().plugins.lightning?.details ?? {}

    return { flashes, bolts }
  })
  // Two more flashes, however slowly the page draws (two seconds at 60 a minute, on average).
  await page.waitForFunction(before => window.earth.inspect().plugins.lightning?.details.flashes >= before + 2, result.stormFlashesBefore.flashes ?? 0, {
    timeout: 120_000,
    polling: 250,
  })
  result.stormPasses = await passes(page)
  result.stormRegistered = await registered(page)
  result.stormPlugins = await page.evaluate(() => {
    const { lightning, 'lens-droplets': lens } = window.earth.inspect().plugins

    const boltShare = [...window.earth.plugins].find(plugin => 'bolt' in plugin)?.settings.boltShare

    return { flashes: lightning?.details.flashes, bolts: lightning?.details.bolts, boltShare, wetness: lens?.details.wetness }
  })
  await setWeather({ preset: 'overcast', cloudAltitudeMeters: 3000 })
  result.dryAgain = await changedShare('dry-after')
  result.dryAgainPasses = await passes(page)
  await page.close()
  results.push(result)
}

/** The playground's own three, as Vite serves it to a script in the page. */
const PAGE_THREE = '/@id/three/webgpu'

// A dark cross of thin bars 60 m in front of the camera, square to it: long edges against the clouds.
const addCross = page =>
  page.evaluate(async three => {
    const { BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } = await import(three)
    const cross = new Group()
    const material = new MeshBasicMaterial({ color: 0x000000 })
    let scene = window.earth

    while (scene.parent) scene = scene.parent

    for (const angle of [0.2, 0.2 + Math.PI / 2]) {
      const bar = new Mesh(new BoxGeometry(30, 2, 0.1), material)

      bar.rotation.z = angle
      cross.add(bar)
    }

    cross.quaternion.copy(window.camera.quaternion)
    cross.position.copy(window.camera.position).add(new Vector3(0, 0, -60).applyQuaternion(window.camera.quaternion))
    scene.add(cross)
    window.earth.requestFrame()
  }, PAGE_THREE)

// An orange glass pane on the translucent layer, square to the camera at `distanceMeters`, as large on the screen at any.
const addGlass = (page, distanceMeters) =>
  page.evaluate(
    async ({ three, distanceMeters }) => {
      const { Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } = await import(three)
      let scene = window.earth

      while (scene.parent) scene = scene.parent

      window.glass?.removeFromParent()
      const size = distanceMeters * 0.3
      const glass = new Mesh(new PlaneGeometry(size, size), new MeshBasicMaterial({ color: 0xff6000, transparent: true, opacity: 0.86, depthWrite: false }))

      window.glass = glass
      glass.layers.set(30)
      glass.quaternion.copy(window.camera.quaternion)
      glass.position.copy(window.camera.position).add(new Vector3(0, 0, -distanceMeters).applyQuaternion(window.camera.quaternion))
      window.releaseGlass ??= window.earth.renderPasses.retainTranslucentPass()
      scene.add(glass)
      window.earth.requestFrame()
    },
    { three: PAGE_THREE, distanceMeters },
  )
const glassPixels = async (page, label) => {
  await page.waitForFunction(() => window.earth.renderPasses.isBuilt('translucent') && window.earth.inspect().shadersCompiling === 0, null, {
    timeout: 300_000,
    polling: 250,
  })
  await cloudsSettled(page)
  const png = await page.screenshot()

  writeFileSync(new URL(`clouds-deck-glass-${label}.png`, OUT), png)

  return analyse(page, png, 'let orange = 0; for (let i = 0; i < px.length; i += 4) if (px[i] - px[i + 2] > 60) orange++; return orange')
}

/**
 * A flat overcast deck (`clouds/deck`): from inside it the picture is lit by the light that diffuses down through the
 * cloud, not black; from under it, an object in front of the clouds keeps them up to its silhouette, and a glass pane shows
 * in front of them but not behind.
 */
export const overcastDeck = async () => {
  const query = '/?fixtures&example=clouds&details=0&date=2026-06-21T18:00:00Z&cloudType=stratus&cloudQuality=high'
  const viewport = { width: 480, height: 300 }
  const deck = page =>
    page.evaluate(() =>
      window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 1, altitudeMeters: 700, thicknessMeters: 2500 }),
    )
  const inside = await open(`${query}&camera=-75,-3,1100,100,20,2`, viewport)

  await ready(inside.page)
  await deck(inside.page)
  await cloudsSettled(inside.page)
  const insidePng = await inside.page.screenshot()

  writeFileSync(new URL('clouds-deck-inside.png', OUT), insidePng)
  const insideLuminance = await analyse(
    inside.page,
    insidePng,
    `
    let sum = 0
    for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]
    return +(sum / (width * height)).toFixed(1)
  `,
  )

  await inside.page.close()
  const under = await open(`${query}&camera=-75,-3,500,100,20,25`, viewport)

  await ready(under.page)
  await deck(under.page)
  await cloudsSettled(under.page)
  const without = await under.page.screenshot()

  await addCross(under.page)
  await cloudsSettled(under.page)
  const withCross = await under.page.screenshot()

  writeFileSync(new URL('clouds-deck-silhouette.png', OUT), withCross)
  // The pixels the cross made lighter than the clouds behind it were: it is black, so only a fringe is.
  const silhouette = await analysePair(
    under.page,
    without,
    withCross,
    `
    let darker = 0, lighter = 0
    for (let i = 0; i < firstPixels.length; i += 4) {
      const change = secondPixels[i + 1] - firstPixels[i + 1]
      if (change < -40) darker++
      if (change > 8) lighter++
    }
    return { darker, lighter }
  `,
  )

  await addGlass(under.page, 60)
  const glassInFront = await glassPixels(under.page, 'front')

  await addGlass(under.page, 12_000)
  const glassBehind = await glassPixels(under.page, 'behind')

  await under.page.close()
  results.push({ check: 'clouds, flat deck', insideLuminance, ...silhouette, glassInFront, glassBehind, errors: [...inside.errors, ...under.errors] })
}
