export const session = { browser: null }

export const BASE = process.env.PLAYGROUND_URL ?? 'http://localhost:5173'

export const OUT = new URL('../../test-results/', import.meta.url)

/** Checks that threw (a timeout, a closed page): the run goes on without them, and assert-results.mjs fails them. */
export const crashed = {}

export const results = []

const DEFAULT_VIEWPORT = { width: 800, height: 600 }

/** Collects the console errors and uncaught errors of a page. */
export const collectErrors = page => {
  const errors = []

  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', error => errors.push(String(error)))

  return errors
}

/** A function that waits for the globe's tiles to load and the map to stop moving. */
export const idleAfterTiles = page => () =>
  page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()

      return inspection?.terrain?.tilesLoaded > 5 && inspection.idle && !window.earth.camera.animating
    },
    null,
    { timeout: 240_000, polling: 300 },
  )

/** A page on a drawing example (`touch` for a touchscreen, `flat` for the flat map), loaded and idle. */
export const openForDrawing = async (path, { touch, flat }) => {
  const page = await session.browser.newPage({ viewport: { width: 800, height: 600 }, hasTouch: touch })
  const errors = collectErrors(page)

  await page.goto(BASE + path)
  const idle = idleAfterTiles(page)

  await idle()
  if (flat) {
    await page.evaluate(() => window.earth.setView('2d', { durationSeconds: 0 }))
    await page.waitForTimeout(500)
    await idle()
  }

  return { page, errors, idle }
}

/** Waits for the tiles, imagery and atmosphere to settle, and for the view to stop morphing (and the earth to idle when `requireIdle`). */
export const waitForSettledMap = (page, { requireIdle = false } = {}) =>
  page.waitForFunction(
    requireIdle => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      if (!terrain) return false

      const atmosphereReady = inspection.atmosphere === null || inspection.atmosphere?.ready === true
      const settledView = inspection.view.morph === (inspection.view.mode === '2d' ? 1 : 0)
      const loaded = terrain.tilesLoaded > 20 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && terrain.imageryCompositionsPending === 0

      return loaded && atmosphereReady && settledView && (!requireIdle || inspection.idle)
    },
    requireIdle,
    { timeout: 240_000, polling: 500 },
  )

export const open = async (path, viewport = DEFAULT_VIEWPORT, beforeNavigation = null) => {
  const page = await session.browser.newPage({ viewport })
  const errors = collectErrors(page)

  if (beforeNavigation !== null) await beforeNavigation(page)

  await page.goto(BASE + path)

  return { page, errors }
}

const decodeAndRun = (page, pngs, parameterNames, script) =>
  page.evaluate(
    async ({ datas, parameterNames, script }) => {
      const decode = async data => {
        const image = new Image()

        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = document.createElement('canvas')

        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')

        context.drawImage(image, 0, 0)

        return { pixels: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height }
      }
      const images = []

      for (const data of datas) images.push(await decode(data))

      const [first, second] = images
      const values = second === undefined ? [first.pixels, first.width, first.height] : [first.pixels, second.pixels, first.width, first.height]

      // The script comes from this runner's own check files, to run in the page's scope
      // oxlint-disable-next-line typescript/no-implied-eval
      return new Function(...parameterNames, script)(...values)
    },
    { datas: pngs.map(png => png.toString('base64')), parameterNames, script },
  )

/** Pixel statistics of a PNG, computed in the browser with a 2D canvas: the script sees `px`, `width` and `height`. */
export const analyse = (page, png, script) => decodeAndRun(page, [png], ['px', 'width', 'height'], script)

/** Statistics of two PNGs, computed in the browser: the script sees `firstPixels`, `secondPixels`, `width` and `height`. */
export const analysePair = (page, firstPng, secondPng, script) =>
  decodeAndRun(page, [firstPng, secondPng], ['firstPixels', 'secondPixels', 'width', 'height'], script)
