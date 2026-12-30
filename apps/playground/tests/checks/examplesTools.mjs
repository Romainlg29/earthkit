// The gallery's tool examples, driven: geocoder, compare, controllers, SDF shapes, effects, afterburner, embedded map.
import { writeFileSync } from 'node:fs'

import { galleryExample } from './examples.mjs'
import { BASE, OUT, analyse, collectErrors, open, results, session } from './harness.mjs'

// The street map (beige) before the line, the fixture imagery (green checker) after it: green per band of the screen.
const greenShares = async (page, idle, bands) => {
  await idle()
  await page.waitForTimeout(1000)

  return analyse(
    page,
    await page.screenshot(),
    `
const bands = ${JSON.stringify(bands)}
return bands.map(([axis, from, to]) => {
  let greenPixels = 0, count = 0
  for (let y = 80; y < height; y++) for (let x = 0; x < width; x++) {
    const along = axis === 'x' ? x / width : y / height
    if (along < from || along >= to) continue
    const i = (y * width + x) * 4
    if (px[i + 1] > px[i] + 25 && px[i + 1] > px[i + 2] + 25) greenPixels++
    count++
  }
  return +(greenPixels / count).toFixed(3)
})
      `,
  )
}

/** `examples/geocoder`: typing searches once after the pause, the results are a combobox, Enter flies to the place. */
export const geocoderExample = () =>
  galleryExample('geocoder', '', async (page, idle) => {
    // Typed letter by letter, faster than the pause: one search as you type, for the whole word.
    await page.evaluate(() => {
      window.geocoderSearches = []
      window.geocoder.addEventListener('results', event => window.geocoderSearches.push(event.query))
    })
    const input = page.getByTestId('geocoder-input')

    await input.click()
    await input.pressSequentially('fixture', { delay: 40 })
    await page.waitForFunction(() => window.geocoder.getState().status === 'success' && window.geocoder.getState().results.length > 0, null, {
      timeout: 30_000,
      polling: 100,
    })
    const options = await page.locator('[role="option"]').allTextContents()
    const expanded = await input.getAttribute('aria-expanded')

    await input.press('ArrowDown')
    const activeDescendant = await input.getAttribute('aria-activedescendant')
    const activeOptionId = await page.locator('[role="option"][aria-selected="true"]').getAttribute('id')

    await input.press('Enter')
    await page.waitForTimeout(300)
    await idle()
    await page.waitForTimeout(1000) // the marker's terrain height and fade
    const view = await page.evaluate(() => window.earth.camera.getView())
    const marker = await page.evaluate(() => {
      const element = document.querySelector('[data-earthkit-anchor] .example-pin')

      return element === null ? null : { visibility: element.closest('[data-earthkit-anchor]').dataset.visibility, label: element.getAttribute('aria-label') }
    })
    const listHidden = await page.locator('[role="listbox"]').evaluate(element => element.hidden)

    // A click near the peak, off the pin: what is there.
    await page.mouse.click(600, 400)
    await page.waitForFunction(() => window.geocoder.getState().reverse.status === 'success', null, { timeout: 30_000, polling: 100 })
    const reverse = await page.getByTestId('geocoder-reverse').textContent()
    const searches = await page.evaluate(() => window.geocoderSearches)

    return {
      geocoder: { searches, options, expanded, activeDescendant, activeOptionId, query: await input.inputValue(), view, marker, listHidden, reverse },
    }
  })

/** `examples/compare`: the street map before the line and the imagery after it, as the handle moves. */
export const compareExample = () =>
  galleryExample('compare', '', async (page, idle) => {
    const handle = page.getByRole('slider', { name: 'Before and after' })
    const initial = await greenShares(page, idle, [
      ['x', 0.05, 0.45],
      ['x', 0.55, 0.95],
    ])
    // Drag the grip from the middle to three quarters: the band between turns to the street map.
    const box = await handle.boundingBox()

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 })
    await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    const dragged = {
      valueNow: Number(await handle.getAttribute('aria-valuenow')),
      camera: await page.evaluate(() => window.earth.camera.getView().center[0]),
      bands: await greenShares(page, idle, [
        ['x', 0.55, 0.7],
        ['x', 0.8, 0.95],
      ]),
    }

    // The keyboard: Home puts the line at the left edge, the imagery everywhere.
    await handle.focus()
    await page.keyboard.press('Home')
    const keyboard = { valueNow: Number(await handle.getAttribute('aria-valuenow')), bands: await greenShares(page, idle, [['x', 0.05, 0.95]]) }

    await page.keyboard.press('End')
    await page.keyboard.press('PageDown')
    await page.keyboard.press('PageDown')
    await page.keyboard.press('PageDown')
    await page.keyboard.press('PageDown')
    await page.keyboard.press('PageDown')
    // Top and bottom: the street map above the line, the imagery below.
    await page.getByRole('button', { name: 'Top and bottom' }).click()
    const horizontal = {
      orientation: await handle.getAttribute('aria-orientation'),
      bands: await greenShares(page, idle, [
        ['y', 0.15, 0.45],
        ['y', 0.55, 0.95],
      ]),
    }

    return { compare: { initial, dragged, keyboard, horizontal } }
  })

/** `examples/controllers`: walking, flying and orbiting the summit with the example's controllers. */
export const controllersExample = () =>
  galleryExample('controllers', '', async page => {
    // Each controller of @earthkit/controls takes over the camera when its button is pressed.
    const probe = () =>
      page.evaluate(() => ({
        height: window.controllersExample.heightAboveGroundMeters(),
        summit: window.controllersExample.distanceToSummitMeters(),
        position: window.controllersExample.position(),
      }))
    const distance = (from, to) => Math.hypot(...to.position.map((value, index) => value - from.position[index]))
    /** Waits for `condition` in the page; true when it timed out, so a failure says which step it was. */
    const waitFor = (condition, argument) =>
      page.waitForFunction(condition, argument, { timeout: 60_000, polling: 300 }).then(
        () => false,
        () => true,
      )
    const press = name => page.getByRole('button', { name, exact: true }).click()
    const viewport = page.viewportSize()

    // Walk: the eyes come down to 1.7 m above the ground.
    await press('Walk')
    const walkTimedOut = await waitFor(() => Math.abs(window.controllersExample.heightAboveGroundMeters() - 1.7) < 0.3)
    const walk = await probe()

    // Fly: lifted to its 2 m floor, it holds still without keys, then W held flies where the camera looks.
    await press('Fly')
    await page.mouse.click(viewport.width * 0.7, viewport.height / 2)
    const floorTimedOut = await waitFor(() => window.controllersExample.heightAboveGroundMeters() >= 1.99)
    const flyStart = await probe()

    await page.waitForTimeout(1000)
    const stillWithoutKeys = distance(flyStart, await probe())

    await page.keyboard.down('KeyW')
    const flyTimedOut = await waitFor(start => {
      const position = window.controllersExample.position()

      return Math.hypot(position[0] - start[0], position[1] - start[1], position[2] - start[2]) > 5
    }, flyStart.position)

    await page.keyboard.up('KeyW')
    const flyEnd = await probe()

    // Orbit: the camera takes over at 3 km from the fixture's peak.
    await press('Orbit')
    const orbitTimedOut = await waitFor(() => Math.abs(window.controllersExample.distanceToSummitMeters() - 3000) < 150)
    const orbit = await probe()

    // Back to the map's own controls, the keyboard on again: + zooms in.
    await press('Map')
    await page.waitForTimeout(500)
    const zoomBefore = await page.evaluate(() => window.earth.camera.getView().zoom)

    await page.focus('[role="region"][aria-label="Map"]')
    await page.keyboard.press('Equal')
    const zoomTimedOut = await waitFor(before => window.earth.camera.getView().zoom > before + 0.3, zoomBefore)

    return {
      controllers: {
        walkHeight: walk.height,
        stillWithoutKeys,
        flown: distance(flyStart, flyEnd),
        flyHeight: flyEnd.height,
        orbitDistance: orbit.summit,
        mapZoomed: !zoomTimedOut,
      },
      timedOut: { walk: walkTimedOut, floor: floorTimedOut, fly: flyTimedOut, orbit: orbitTimedOut, zoom: zoomTimedOut },
    }
  })

// The plugin examples (src/sdf/, src/effects/, the afterburner) in the gallery's frame, with its sidebar.
export const sdfExample = () =>
  galleryExample('sdf', '', async (page, idle) => {
    const share = async () =>
      analyse(
        page,
        await page.screenshot(),
        `
  let orange = 0, blue = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (r > 120 && r > g * 1.6 && r > b * 2.5) orange++
    if (b > 90 && b > r * 1.8 && b > g * 1.1) blue++
  }
  return { orange: orange / (width * height), blue: blue / (width * height) }
`,
      )
    const before = await share()

    await page.getByRole('button', { name: 'Blue' }).click()
    await page.waitForTimeout(500)
    await idle()
    await page.waitForTimeout(500)
    const after = await share()

    return { sdf: { before, after, sidebar: await page.getByRole('heading', { name: 'SDF shapes' }).count() } }
  })

/** `examples/effects`: the vignette darkens the corners and the glow follows the selection. */
export const effectsExample = () =>
  galleryExample('effects', '', async (page, idle) => {
    // The darkening near a corner against the centre, with the vignette on and off.
    const corners = async () =>
      analyse(
        page,
        await page.screenshot(),
        `
  const luminance = (x, y) => { const i = (y * width + x) * 4; return px[i] + px[i + 1] + px[i + 2] }
  let corner = 0, centre = 0
  for (let dy = 0; dy < 20; dy++) for (let dx = 0; dx < 20; dx++) {
    // Top right, left of the map controls: no DOM over it.
    corner += luminance(width - 120 - dx, dy)
    centre += luminance((width >> 1) + dx, (height >> 1) + dy)
  }
  return { ratio: corner / Math.max(centre, 1) }
`,
      )
    const on = await corners()

    await page.getByRole('slider', { name: 'Vignette' }).fill('0')
    await page.waitForTimeout(500)
    const off = await corners()
    // A click on the map, right of the sidebar, places the glow there.
    const box = page.viewportSize()
    const [x, y] = [Math.round(box.width * 0.7), Math.round(box.height * 0.5)]
    // The mean brightness (0 to 765) around the click point, before and after: the glow is white over the fixture ground.
    const glow = async () =>
      analyse(
        page,
        await page.screenshot(),
        `
  let sum = 0
  for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++) {
    const i = ((${y} + dy) * width + ${x} + dx) * 4
    sum += px[i] + px[i + 1] + px[i + 2]
  }
  return sum / 441
`,
      )
    const glowBefore = await glow()

    await page.mouse.click(x, y)
    await page.waitForTimeout(500)
    await idle()
    await page.waitForTimeout(500)
    const glowAfter = await glow()
    const status = await page.locator('.example-status').first().textContent()

    return { effects: { on, off, status, glowBefore, glowAfter } }
  })

/** `examples/afterburner`: the afterburner plume, lit by the atmosphere, over the terrain. */
export const afterburnerExample = async () => {
  const { page, errors } = await open('/?fixtures&example=afterburner')

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect()?.terrain

      return terrain && terrain.tilesLoaded > 10 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && (window.afterburnerDemo?.frames ?? 0) > 30
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(3000)
  writeFileSync(new URL('example-afterburner.png', OUT), await page.screenshot())
  const sidebar = await page.getByRole('heading', { name: 'Afterburner' }).count()
  const listed = await page.getByRole('link', { name: 'SDF shapes' }).count()
  const lighting = await page.evaluate(() => window.afterburnerDemo.lighting)

  await page.close()
  results.push({ check: 'gallery example, afterburner', sidebar, listed, lighting, errors })
}

/** `examples/embedded`: a plain wheel over the embedded map scrolls the page, not the map. */
export const embeddedExample = () =>
  galleryExample('embedded', '', async page => {
    // A plain wheel over the map scrolls the page and leaves the camera where it was.
    const before = await page.evaluate(() => ({ scroll: scrollY, distance: window.earth.camera.getView().distanceMeters }))
    const box = await page.locator('.example-embedded canvas').boundingBox()

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, 400)
    await page.waitForTimeout(1500)
    const after = await page.evaluate(() => ({ scroll: scrollY, distance: window.earth.camera.getView().distanceMeters }))

    return { wheel: { before, after } }
  })

/** The phone's bottom sheet, dragged with one finger by its header and by its list, which scrolls first and then hands over. */
export const bottomSheetExample = async () => {
  const context = await session.browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const errors = collectErrors(page)

  // The map draws nothing: on a software GPU its frames take seconds, and the sheet needs none of them
  await page.addInitScript(() => {
    window.nextFrame = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = () => 0
  })
  await page.goto(`${BASE}/?fixtures&atmosphere=0&example=earth`)
  await page.waitForSelector('.example-card')
  const cdp = await context.newCDPSession(page)
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
  const read = () =>
    page.evaluate(async () => {
      // A slow frame would show the scroll as it was: read after two new ones
      for (let frame = 0; frame < 2; frame++) {
        await new Promise(resolve => {
          window.nextFrame(resolve)
        })
      }

      return {
        cardTop: Math.round(document.querySelector('.example-card').getBoundingClientRect().top),
        listTop: Math.round(document.querySelector('.example-card nav').scrollTop),
      }
    })
  /** Where the sheet and the list rest: the same over five reads, once the snap to a stop ends. */
  const settle = async () => {
    let last = await read()

    for (let same = 0; same < 5;) {
      await page.waitForTimeout(150)
      const next = await read()

      same = next.cardTop === last.cardTop && next.listTop === last.listTop ? same + 1 : 0
      last = next
    }

    return last
  }
  const drag = async (fromCardTop, distance) => {
    const y = (await read()).cardTop + fromCardTop

    await touch('touchStart', [{ x: 150, y }])
    for (let step = 1; step <= 8; step++) {
      await touch('touchMove', [{ x: 150, y: y + (distance * step) / 8 }])
      await page.waitForTimeout(30)
    }

    // Held still before the release: a fling could skip a stop
    await page.waitForTimeout(200)
    await touch('touchEnd', [])

    return settle()
  }
  const opened = await settle()
  const headerUp = await drag(20, -250)
  const headerDown = await drag(20, 500)
  const half = await drag(20, -220)

  // A swipe at the list's top moves the sheet; the one before it only scrolls the list back there
  await page.evaluate(() => (document.querySelector('.example-card nav').scrollTop = 100))
  const listScrolled = await drag(120, 180)
  const listDown = await drag(120, 180)

  await context.close()
  results.push({ check: 'gallery example, bottom sheet', opened, headerUp, headerDown, half, listScrolled, listDown, errors })
}

/** Rounded screen positions of catalogue stars (by HR number) as `<Stars>` places them, null for one behind the camera. */
const starPixels = (page, numbers) =>
  page.evaluate(numbers => {
    const earth = window.earth
    const stars = [...earth.plugins].find(plugin => plugin.name === '@earthkit/stars')
    const camera = earth.lastCamera

    if (stars === undefined || camera === null) return null

    return numbers.map(number => {
      const direction = stars.getApparentDirection(stars.catalogue.findNumber(number), camera.position.clone())
      const point = camera.position.clone().addScaledVector(direction, 1e6).project(camera)

      return point.z > 1 ? null : [Math.round((point.x * 0.5 + 0.5) * innerWidth), Math.round((-point.y * 0.5 + 0.5) * innerHeight)]
    })
  }, numbers)

/**
 * The real stars (`?example=stars`): Orion overhead the fixture hills on a December night. Each catalogue star the plugin
 * places on screen (Sirius, Betelgeuse, Rigel, Bellatrix) must be a bright spot there, against the dark sky around it; on
 * WebGL2 too, whose shader reads the same textures.
 */
export const starsExample = async (query = '', label = 'webgpu') => {
  const { page, errors } = await open(`/?fixtures&example=stars&details=0&date=2026-12-29T05:00:00Z${query}`)

  await page.waitForFunction(
    () => window.earth?.atmosphere?.store.getState().ready === true && window.earth.atmosphere.context.nightSky.starField !== null,
    null,
    {
      timeout: 120_000,
    },
  )
  // The sky's shader builds again with the stars in it, in the background.
  await page.waitForTimeout(8000)
  const pixels = await starPixels(page, [2491, 2061, 1713, 1790])
  const png = await page.screenshot()

  writeFileSync(new URL(`example-stars-${label}.png`, OUT), png)
  const brightness = await analyse(
    page,
    png,
    `
const pixels = ${JSON.stringify(pixels)}
const luminance = (x, y) => { const i = (y * width + x) * 4; return px[i] + px[i + 1] + px[i + 2] }
return {
  spots: pixels.map(pixel => {
    if (pixel === null) return null
    const [x, y] = pixel
    let peak = 0, around = 0
    // The brightest pixel within 2 of the star's place, against the ring 12 to 14 pixels out.
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) peak = Math.max(peak, luminance(x + dx, y + dy))
    for (let angle = 0; angle < 16; angle++) around += luminance(Math.round(x + 13 * Math.cos(angle * Math.PI / 8)), Math.round(y + 13 * Math.sin(angle * Math.PI / 8))) / 16
    return { peak, around }
  }),
}
`,
  )
  const inspection = await page.evaluate(() => window.earth.inspect().plugins['@earthkit/stars']?.details ?? null)

  await page.close()
  results.push({ check: `stars example, ${label}`, pixels, ...brightness, inspection, errors })
}

/**
 * The real Moon (`?example=moon&telescope`): a full Moon high over the fixture hills on Christmas 2026, through a 1.5°
 * field of view. The disk must be bright where the plugin places it and the sky dark a disk's width away; on WebGL2 too.
 */
export const moonExample = async (query = '', label = 'webgpu') => {
  const { page, errors } = await open(`/?fixtures&example=moon&details=0&telescope&date=2026-12-25T07:00:00Z${query}`)

  await page.waitForFunction(
    () => window.earth?.atmosphere?.store.getState().ready === true && window.earth.atmosphere.context.nightSky.moonSurface !== null,
    null,
    { timeout: 120_000 },
  )
  // The sky's shader builds again with the Moon's surface in it, in the background.
  await page.waitForTimeout(10_000)
  const placed = await page.evaluate(() => {
    const earth = window.earth
    const moon = [...earth.plugins].find(plugin => plugin.name === '@earthkit/moon')
    const camera = earth.lastCamera
    const point = moon.position.clone().multiplyScalar(1000).project(camera)
    const radians = Math.asin(1737.4 / moon.position.length())
    const pixels = (Math.tan(radians) / Math.tan((camera.fov * Math.PI) / 360)) * (innerHeight / 2)

    return point.z > 1 ? null : { x: Math.round((point.x * 0.5 + 0.5) * innerWidth), y: Math.round((-point.y * 0.5 + 0.5) * innerHeight), radius: pixels }
  })
  const png = await page.screenshot()

  writeFileSync(new URL(`example-moon-${label}.png`, OUT), png)
  const brightness = await analyse(
    page,
    png,
    `
const placed = ${JSON.stringify(placed)}
if (placed === null) return { centre: null, outside: null }
const luminance = (x, y) => { const i = (y * width + x) * 4; return px[i] + px[i + 1] + px[i + 2] }
let centre = 0, outside = 0
// The mean over the inner half of the disk, against a ring at twice its radius.
for (let angle = 0; angle < 32; angle++) {
  const c = Math.cos(angle * Math.PI / 16), s = Math.sin(angle * Math.PI / 16)
  centre += luminance(Math.round(placed.x + 0.4 * placed.radius * c), Math.round(placed.y + 0.4 * placed.radius * s)) / 32
  outside += luminance(Math.round(placed.x + 2 * placed.radius * c), Math.round(placed.y + 2 * placed.radius * s)) / 32
}
return { centre, outside }
`,
  )
  const inspection = await page.evaluate(() => window.earth.inspect().plugins['@earthkit/moon']?.details ?? null)

  await page.close()
  results.push({ check: `moon example, ${label}`, placed, ...brightness, inspection, errors })
}
