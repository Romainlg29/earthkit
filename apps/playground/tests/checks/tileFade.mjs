// The first swap of level of detail, on the terrain and on a 3D Tiles tileset: the fading shader is compiled before it.
import { open, results } from './harness.mjs'

/** Records the render pipelines the page creates, and how: a synchronous one blocks its frame. */
const recordPipelines = page =>
  page.addInitScript(() => {
    window.__pipelines = []
    const prototype = globalThis.GPUDevice?.prototype

    if (prototype === undefined) return

    for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) {
      const create = prototype[name]

      prototype[name] = function (descriptor) {
        window.__pipelines.push({ synchronous: name === 'createRenderPipeline', label: descriptor.label ?? '' })

        return create.call(this, descriptor)
      }
    }
  })

/** Draws frames for this long, for tiles to swap and fade in. */
const drawFrames = (page, milliseconds) =>
  page.evaluate(
    duration =>
      new Promise(resolve => {
        const start = performance.now()
        const draw = () => {
          if (performance.now() - start > duration) return resolve()

          window.earth.requestFrame()
          requestAnimationFrame(draw)
        }

        draw()
      }),
    milliseconds,
  )

/** Longer than a frame of the software renderer, which would otherwise end every fade before it is drawn. */
const FADE_MILLISECONDS = 2500

/** Lengthens the tiles' fade, and watches how many tiles fade at once and the longest frame from now on. */
const watchFades = (page, tilesOf) =>
  page.evaluate(
    `window.__fades = { fadingTiles: 0, longestFrameMilliseconds: 0 }
    {
      const fade = ${tilesOf}.getPluginByName('FADE_TILES_PLUGIN')
      let last = performance.now()
      const watch = () => {
        const now = performance.now()

        window.__fades.longestFrameMilliseconds = Math.max(window.__fades.longestFrameMilliseconds, now - last)
        window.__fades.fadingTiles = Math.max(window.__fades.fadingTiles, fade.fadingTiles)
        last = now
        requestAnimationFrame(watch)
      }

      fade.fadeDuration = ${FADE_MILLISECONDS}
      requestAnimationFrame(watch)
    }`,
  )

/** The fades seen since `watchFades`, and the tile pipelines created since the `first`th, by how they were created. */
const readFades = (page, first) =>
  page.evaluate(first => {
    // The tiles' materials are the only standard and point ones here; the other pipelines are the map's passes.
    const tiles = window.__pipelines.slice(first).filter(({ label }) => /Mesh(Standard|Physical)NodeMaterial|PointsNodeMaterial/.test(label))
    const labels = synchronous => tiles.filter(pipeline => pipeline.synchronous === synchronous).map(({ label }) => label)

    return { ...window.__fades, synchronousPipelines: labels(true), backgroundPipelines: labels(false) }
  }, first)

const settle = async page => {
  // Not `idleAfterTiles`: the coarse terrain is only a few tiles.
  await page.waitForFunction(() => window.earth?.inspect().terrain?.tilesLoaded > 0 && window.earth.inspect().idle, null, { timeout: 120_000, polling: 200 })
  await drawFrames(page, FADE_MILLISECONDS * 2)
}

/** The terrain from its first tile on: its first fades come as the coarse tiles refine, early in the load. */
export const terrainFirstSwap = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0', undefined, recordPipelines)
  const refineTo = errorTarget =>
    page.evaluate(errorTarget => {
      window.earth.terrain.tiles.errorTarget = errorTarget
    }, errorTarget)

  await page.waitForFunction(() => window.earth?.terrain, null, { timeout: 120_000, polling: 20 })
  await watchFades(page, 'window.earth.terrain.tiles')
  // The coarsest tiles first, so that some are drawn before any fades: their own shader compiles in the background.
  await refineTo(100_000)
  await settle(page)
  await refineTo(8)
  await settle(page)
  const terrain = await readFades(page, 0)

  await page.close()
  results.push({ check: 'first tile swap, terrain', ...terrain, errors })
}

/** A loaded tileset whose finer tiles, on screen until now, go and come back: the first fade of its shaders. */
export const tilesetFirstSwap = async () => {
  const { page, errors } = await open('/?fixtures&example=tileset&details=0&atmosphere=0', undefined, recordPipelines)

  await page.waitForFunction(() => window.tileset?.ready, null, { timeout: 240_000, polling: 100 })
  await settle(page)
  await watchFades(page, 'window.tileset.tiles')
  const first = await page.evaluate(() => {
    window.tileset.errorTargetPixels = 100_000

    return window.__pipelines.length
  })

  await drawFrames(page, FADE_MILLISECONDS * 2)
  const tileset = await readFades(page, first)
  // Only the tileset draws points: their own shader, then the fading one.
  const pointPipelinesBefore = await page.evaluate(
    first => window.__pipelines.slice(0, first).filter(({ synchronous, label }) => !synchronous && label.includes('PointsNodeMaterial')).length,
    first,
  )

  await page.close()
  results.push({ check: 'first tile swap, tileset', ...tileset, pointPipelinesBefore, errors })
}
