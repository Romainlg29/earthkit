import { writeFileSync } from 'node:fs'

import { OUT, analyse, idleAfterTiles, open, results } from './harness.mjs'

/**
 * The gallery examples (`?example=<name>`, src/examples/) on the fixtures: each loads without an error and draws what
 * it is about. `interact` runs in the page once it is idle and returns extra facts; `label` names a second check of one example.
 */
export const galleryExample = async (name, query = '', interact = null, label = name) => {
  const { page, errors } = await open(`/?fixtures&atmosphere=0&example=${name}${query}`)
  const idle = idleAfterTiles(page)

  await idle()
  await page.waitForTimeout(2000) // tile and label fades
  const facts = interact === null ? {} : await interact(page, idle)
  const png = await page.screenshot()

  writeFileSync(new URL(`example-${label}.png`, OUT), png)
  const inspection = await page.evaluate(() => {
    const { terrain } = window.earth.inspect()

    return {
      buildings: terrain?.extrusions?.buildings ?? 0,
      labels: window.earth.terrain
        .getScreenLabels()
        .filter(label => label.opacity > 0.5)
        .map(label => label.text),
    }
  })
  // Heat: purple to orange pixels, far from the grey fixture ground (green well under red or blue).
  const colours = await analyse(
    page,
    png,
    `
    let heat = 0
    for (let i = 0; i < px.length; i += 4) if (Math.max(px[i], px[i + 2]) - px[i + 1] > 60) heat++
    return { heatShare: heat / (width * height) }
  `,
  )

  await page.close()
  results.push({ check: `gallery example, ${label}`, ...inspection, ...colours, ...facts, errors })
}

const imageryShares = page =>
  page.screenshot().then(png =>
    analyse(
      page,
      png,
      `
  let ground = 0, red = 0
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] + px[i + 1] + px[i + 2] > 12) ground++
    if (px[i] > 60 && px[i] > px[i + 1] * 3 && px[i] > px[i + 2] * 3) red++
  }
  return { ground: ground / (width * height), red: red / (width * height) }
`,
    ),
  )

/**
 * Imagery layers added at runtime past what the ground's vertex buffers held one per layer (WebGPU draws with 8): on the
 * overlay example (a basemap and the radar picture), four more raster layers and a red picture, added once the
 * ground is on screen. The ground keeps drawing, the red picture shows, and nothing throws.
 */
export const manyImageryLayers = async () => {
  const { page, errors } = await open('/?fixtures&atmosphere=0&details=0&example=overlay')
  const idle = idleAfterTiles(page)

  await idle()
  await page.waitForFunction(() => window.earth.terrain.imagery.size === 2 && [...window.earth.terrain.imagery][1].sources.length === 1, null, {
    timeout: 60_000,
  })
  writeFileSync(new URL('imagery-many-layers-before.png', OUT), await page.screenshot())
  const before = await imageryShares(page)
  const layerCount = await page.evaluate(() => {
    const [basemap, radar] = [...window.earth.terrain.imagery]
    const Imagery = basemap.constructor
    const RasterTileSource = basemap.sources[0].constructor
    const ImageSource = radar.sources[0].constructor

    for (let index = 0; index < 4; index++) {
      window.earth.addImagery(new Imagery({ sources: [new RasterTileSource({ url: basemap.sources[0].url })], opacity: 0.2 }))
    }

    const canvas = document.createElement('canvas')

    canvas.width = canvas.height = 64
    const context = canvas.getContext('2d')

    context.fillStyle = '#ff0000'
    context.fillRect(0, 0, 64, 64)
    const [longitudeDegrees, latitudeDegrees] = window.earth.camera.getView().center
    const corners = [
      [-0.3, 0.2],
      [0.3, 0.2],
      [0.3, -0.2],
      [-0.3, -0.2],
    ].map(([east, north]) => [longitudeDegrees + east, latitudeDegrees + north])

    window.earth.addImagery(new Imagery({ sources: [new ImageSource({ url: canvas.toDataURL(), coordinates: corners })] }))

    return window.earth.terrain.imagery.size
  })

  await idle()
  await page.waitForTimeout(2000)
  const png = await page.screenshot()

  writeFileSync(new URL('imagery-many-layers.png', OUT), png)
  const after = await imageryShares(page)

  // Tiles that load once the layers are there (a pan and a zoom in) take the same packed layer UVs.
  await page.evaluate(() => {
    const view = window.earth.camera.getView()

    window.earth.camera.jumpTo({ center: [view.center[0] + 0.15, view.center[1]], zoom: view.zoom + 1.5 })
  })
  await idle()
  await page.waitForTimeout(2000)
  writeFileSync(new URL('imagery-many-layers-moved.png', OUT), await page.screenshot())
  const moved = await imageryShares(page)

  // Tile meshes with a layer UV in a vertex buffer of its own (each one takes one of WebGPU's 8).
  moved.unpackedMeshes = await page.evaluate(() => {
    let unpacked = 0

    window.earth.terrain.tiles.group.traverse(object => {
      if (
        object.isMesh &&
        Object.entries(object.geometry.attributes).some(([name, attribute]) => name.startsWith('layer_uv_') && !attribute.isInterleavedBufferAttribute)
      ) {
        unpacked++
      }
    })

    return unpacked
  })
  await page.close()
  results.push({ check: 'imagery, many layers added at runtime', layerCount, before, after, moved, errors })
}

/**
 * The fast-loading example (`?example=loading`): the sky loads with the stand-in, its textures export from the panel,
 * and a restart with the exported file loads them from it instead of generating them. Every switch reloads the same
 * atmosphere in place (`atmosphere.reload`, the stand-in a uniform): no remount, so no lit shader compiles again.
 */
export const loadingExample = async () => {
  const { page, errors } = await open('/?fixtures&example=loading')
  const status = () => page.locator('.example-status').innerText()
  const waitForStatus = text =>
    page.waitForFunction(text => document.querySelector('.example-status')?.textContent.includes(text), text, { timeout: 300_000, polling: 300 })

  await waitForStatus('Atmosphere: ready')
  const first = await status()
  const original = await page.evaluateHandle(() => window.earth.atmosphere)

  await page.getByRole('button', { name: 'Export textures' }).click()
  // Enabled once the export has finished.
  const bakedFile = page.getByRole('switch', { name: /^Baked file/ })

  for (const deadline = Date.now() + 120_000; !(await bakedFile.isEnabled());) {
    if (Date.now() > deadline) throw new Error('the export did not finish within 2 minutes')

    await page.waitForTimeout(300)
  }

  await bakedFile.click()
  await waitForStatus('from the baked file')
  await waitForStatus('first view loaded')
  const second = await status()
  // The default sky of @earthkit/baked-atmosphere, fetched from the package's file by the same atmosphere.
  const download = page.waitForResponse(
    response => /\/atmosphere\.bin\.gz(\?|$)/.test(new URL(response.url()).pathname + new URL(response.url()).search) && response.ok(),
    { timeout: 120_000 },
  )

  await page.getByRole('switch', { name: /^Default baked file/ }).click()
  // Its bytes as the page received them (Vite's dev server sends the .gz with Content-Encoding: gzip, so decompressed).
  const defaultFileBytes = (await (await download).body()).length

  await page.waitForFunction(() => window.earth.atmosphere.loadedFromPrecomputed && !window.earth.atmosphere.generating, null, {
    timeout: 300_000,
    polling: 300,
  })
  await waitForStatus('from the default baked file')
  const third = await status()

  // The stand-in sky off: a uniform on the same atmosphere, which loads again from the file.
  await page.getByRole('switch', { name: /^Stand-in sky/ }).click()
  await page.waitForFunction(
    () => !window.earth.atmosphere.standInSky && window.earth.atmosphere.loadedFromPrecomputed && !window.earth.atmosphere.generating,
    null,
    { timeout: 300_000, polling: 300 },
  )
  const sameAtmosphere = await page.evaluate(original => window.earth.atmosphere === original, original)
  const png = await page.screenshot()

  writeFileSync(new URL('example-loading.png', OUT), png)
  await page.close()
  results.push({ check: 'gallery example, loading', first, second, third, defaultFileBytes, sameAtmosphere, errors })
}
