import { writeFileSync } from 'node:fs'

import { cloudsSettled, ready } from './clouds.mjs'
import { OUT, analyse, analysePair, open, results } from './harness.mjs'

/** The playground's own three, as Vite serves it to a script in the page. */
const PAGE_THREE = '/@id/three/webgpu'
const PAGE_TSL = '/@id/three/tsl'

// A dark cross of thin bars 60 m in front of the camera, square to it: long edges against the clouds.
export const addCross = page =>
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
    window.cross = cross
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

const QUERY = '/?fixtures&example=clouds&details=0&date=2026-06-21T18:00:00Z&cloudType=stratus&cloudQuality=high'
const VIEWPORT = { width: 480, height: 300 }
const setDeck = page =>
  page.evaluate(() => window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 1, altitudeMeters: 700, thicknessMeters: 2500 }))
const meanLuminance = async (page, file) => {
  const png = await page.screenshot()

  writeFileSync(new URL(file, OUT), png)

  return analyse(
    page,
    png,
    `
    let sum = 0
    for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]
    return +(sum / (width * height)).toFixed(1)
  `,
  )
}

// What the clouds let through from each distance, metres, as `createTransmittanceAlongRay` tells a material: read from a
// pane drawn alone into a target of its own.
const transmittances = (page, distances) =>
  page.evaluate(
    async ({ three, tsl, distances }) => {
      const { FloatType, Mesh, MeshBasicNodeMaterial, PlaneGeometry, RenderTarget, Scene, Vector3 } = await import(three)
      const { positionView, vec4 } = await import(tsl)
      const { camera, clouds, earth } = window
      const material = new MeshBasicNodeMaterial()
      const through = clouds.createTransmittanceAlongRay(camera)(positionView.length())

      material.fragmentNode = vec4(through, 0, 0, 1)
      const pane = new Mesh(new PlaneGeometry(1, 1), material)
      const target = new RenderTarget(8, 8, { type: FloatType })
      const alone = new Scene()
      let scene = earth

      while (scene.parent) scene = scene.parent

      // The renderer is only handed to what it draws.
      const renderer = await new Promise(resolve => {
        pane.onBeforeRender = resolve
        pane.position.copy(camera.position).add(new Vector3(0, 0, -2000).applyQuaternion(camera.quaternion))
        scene.add(pane)
        earth.requestFrame()
      })
      const values = []

      alone.add(pane)
      pane.quaternion.copy(camera.quaternion)
      for (const distance of distances) {
        pane.scale.setScalar(distance * 4)
        pane.position.copy(camera.position).add(new Vector3(0, 0, -distance).applyQuaternion(camera.quaternion))
        renderer.setRenderTarget(target)
        renderer.render(alone, camera)
        renderer.setRenderTarget(null)
        const pixels = await renderer.readRenderTargetPixelsAsync(target, 4, 4, 1, 1)

        values.push(+pixels[0].toFixed(4))
      }

      return values
    },
    { three: PAGE_THREE, tsl: PAGE_TSL, distances },
  )

// What `clouds.createProbe` reads at heights above the camera, metres, in the clear, in cloud and under it.
const probed = (page, heights) =>
  page.evaluate(async heights => {
    const { camera, clouds, earth } = window
    const up = camera.position.clone().normalize()
    const readings = []

    for (const height of heights) {
      // One each: a reading of the point before may still be landing.
      const probe = clouds.createProbe()
      const { reading } = probe

      probe.position.copy(camera.position).addScaledVector(up, height)
      for (let attempt = 0; attempt < 600 && !probe.isReady; attempt++) {
        earth.requestFrame()
        await new Promise(resolve => {
          setTimeout(resolve, 100)
        })
      }

      if (!probe.isReady) throw new Error(`the cloud probe read nothing at ${height} m`)

      readings.push({ height, extinction: reading.extinctionPerMeter, sun: reading.sunTransmittance, radiance: reading.radiance.y })
      probe.dispose()
    }

    return readings
  }, heights)

// From inside the deck, then 900 m higher from inside a storm's towering cumulus.
const seenFromInside = async () => {
  const { page, errors } = await open(`${QUERY}&camera=-75,-3,1100,100,20,2`, VIEWPORT)

  await ready(page)
  await setDeck(page)
  await cloudsSettled(page)
  const insideLuminance = await meanLuminance(page, 'clouds-deck-inside.png')
  const through = await transmittances(page, [3, 6, 30])
  // Inside, under the deck and over it.
  const probe = await probed(page, [0, -600, 4000])

  await page.evaluate(() => {
    const { camera, clouds } = window

    camera.position.addScaledVector(camera.position.clone().normalize(), 900)
    camera.updateMatrixWorld()
    clouds.setSettings({ ...clouds.settings, cloudType: 'cumulus', coverage: 0.95, altitudeMeters: 800, thicknessMeters: 6000, densityScale: 1.7 })
  })
  await cloudsSettled(page)
  const insideCumulusLuminance = await meanLuminance(page, 'clouds-cumulus-inside.png')

  await page.close()

  return { insideLuminance, insideCumulusLuminance, through, probe, errors }
}

/**
 * A flat overcast deck (`clouds/deck`): from inside it, and inside cumulus, the picture is lit by the light that diffuses
 * through the cloud, not black; from under it, an object in front of the clouds keeps them up to its silhouette, and a glass pane shows
 * in front of them but not behind.
 */
export const overcastDeck = async () => {
  const { errors, ...inside } = await seenFromInside()
  const under = await open(`${QUERY}&camera=-75,-3,500,100,20,25`, VIEWPORT)

  await ready(under.page)
  await setDeck(under.page)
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
  results.push({
    check: 'clouds, flat deck',
    ...inside,
    ...silhouette,
    glassInFront,
    glassBehind,
    errors: [...errors, ...under.errors],
  })
}
