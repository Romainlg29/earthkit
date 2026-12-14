import { writeFileSync } from 'node:fs'

import { BASE, OUT, collectErrors, open, results, session } from './harness.mjs'

const fullscreenButtons = async (page, buttonSelector, result) => {
  await page.click(buttonSelector('Enter fullscreen'))
  await page.waitForFunction(
    () =>
      document.fullscreenElement !== null ||
      (() => {
        const target = document.querySelector('canvas')?.parentElement

        return target?.style.position === 'fixed'
      })(),
    null,
    { timeout: 10_000 },
  )
  result.fullscreen = await page.evaluate(() => ({
    native: document.fullscreenElement !== null,
    pseudo: (() => {
      const target = document.querySelector('canvas')?.parentElement

      return target?.style.position === 'fixed'
    })(),
    pressed: document.querySelector('button[aria-label="Exit fullscreen"]')?.getAttribute('aria-pressed'),
  }))
  await page.click(buttonSelector('Exit fullscreen'))
  await page.waitForFunction(
    () =>
      document.fullscreenElement === null &&
      !(() => {
        const target = document.querySelector('canvas')?.parentElement

        return target?.style.position === 'fixed'
      })(),
    null,
    { timeout: 10_000 },
  )
  result.fullscreenExited = true
}

const viewAndLocationButtons = async ({ page, buttonSelector, settle, result, view }) => {
  await page.click(buttonSelector('Switch to the flat map'))
  await settle(page)
  result.flat = { mode: (await view(page)).mode, text: await page.textContent(buttonSelector('Switch to the globe')) }
  await page.click(buttonSelector('Switch to the globe'))
  await settle(page)
  result.globe = { mode: (await view(page)).mode, text: await page.textContent(buttonSelector('Switch to the flat map')) }

  // A press on a control is not a click on the map
  await page.evaluate(() => {
    window.mapClicks = 0
    window.earth.addEventListener('click', () => window.mapClicks++)
  })
  await page.click(buttonSelector('Zoom out'))
  result.mapClicksFromControls = await page.evaluate(() => window.mapClicks)

  // Geolocate: follows the user, dot on the map, a second press stops
  await page.click(buttonSelector('Show my location'))
  await page.waitForFunction(() => document.querySelector('.map-user-dot') !== null, null, { timeout: 20_000 })
  await settle(page)
  const found = await view(page)

  result.geolocate = {
    longitude: found.center[0],
    latitude: found.center[1],
    pressed: await page.getAttribute('.map-control-button[aria-label="Stop following my location"]', 'aria-pressed'),
    circle: await page.evaluate(() => document.querySelector('.map-accuracy-circle') !== null),
  }
  await page.click(buttonSelector('Stop following my location'))
  result.geolocate.dotAfterStop = await page.evaluate(() => document.querySelector('.map-user-dot') !== null)
  writeFileSync(new URL('controls-desktop.png', OUT), await page.screenshot())
}

const zoomCompassAndScale = async ({ settle, page, view, buttonSelector, result }) => {
  await settle(page)
  const startZoom = (await view(page)).zoom

  await page.click(buttonSelector('Zoom in'))
  await settle(page)
  result.zoomInDelta = (await view(page)).zoom - startZoom
  await page.click(buttonSelector('Zoom out'))
  await page.click(buttonSelector('Zoom out'))
  await settle(page)
  result.zoomOutDelta = (await view(page)).zoom - startZoom

  await page.evaluate(() => window.earth.camera.jumpTo({ headingDegrees: 45, pitchDegrees: -50 }))
  await page.waitForFunction(() => document.querySelector('.map-compass-needle')?.style.transform.includes('rotateZ(-45'), null, { timeout: 10_000 })
  result.compassTurned = await page.evaluate(() => document.querySelector('.map-compass-needle').style.transform)
  await page.click(buttonSelector('Reset bearing to north and look straight down'))
  await settle(page)
  const reset = await view(page)

  result.resetHeading = reset.headingDegrees
  result.resetPitch = reset.pitchDegrees

  result.scaleText = await page.evaluate(() => document.querySelector('.map-scale')?.textContent ?? null)
  result.scaleWidth = await page.evaluate(() => document.querySelector('.map-scale')?.getBoundingClientRect().width ?? 0)
  const scaleBefore = result.scaleText

  await page.click(buttonSelector('Zoom in'))
  await page.click(buttonSelector('Zoom in'))
  await settle(page)
  await page.waitForFunction(before => document.querySelector('.map-scale')?.textContent !== before, scaleBefore, { timeout: 10_000 })
  result.scaleAfterZoom = await page.evaluate(() => document.querySelector('.map-scale').textContent)
}

/** The map controls: zoom, compass, view, scale, geolocate and fullscreen, on a desktop and on a phone-sized touch screen. */
export const controls = async () => {
  const openIn = async (contextOptions, size) => {
    const context = await session.browser.newContext({ viewport: size, ...contextOptions })
    const page = await context.newPage()
    const errors = collectErrors(page)

    await page.goto(`${BASE}/?fixtures&stats=0&atmosphere=0`)
    await page.waitForFunction(() => window.earth?.camera.ready === true && document.querySelector('.map-control-button'), null, { timeout: 120_000 })

    return { page, context, errors }
  }
  const buttonSelector = label => `button[aria-label="${label}"]`
  const view = page => page.evaluate(() => ({ ...window.earth.camera.getView(), mode: window.earth.view.mode }))
  // Idle includes loading: terrain tiles arriving under the centre change the zoom, which is measured from the ground
  const settle = page =>
    page.waitForFunction(() => !window.earth.camera.animating && !window.earth.view.transitioning && window.earth.idle, null, { timeout: 120_000 })

  // Desktop, with a position to find
  const desktop = await openIn({ permissions: ['geolocation'], geolocation: { longitude: -90, latitude: 0.02, accuracy: 60 } }, { width: 1000, height: 640 })
  const { page } = desktop
  const result = {
    labels: await page.evaluate(() => [...document.querySelectorAll('.map-corner button')].map(button => button.getAttribute('aria-label'))),
    corner: await page.evaluate(() => {
      const box = document.querySelector('.map-corner-top-right').getBoundingClientRect()

      return { right: Math.round(innerWidth - box.right), top: Math.round(box.top) }
    }),
  }

  await zoomCompassAndScale({ settle, page, view, buttonSelector, result })

  await viewAndLocationButtons({ page, buttonSelector, settle, result, view })

  // Fullscreen (a user gesture is needed, a click is one)
  await fullscreenButtons(page, buttonSelector, result)
  await desktop.context.close()

  // A phone: touch, 390 × 700. Buttons are 44 pixels and a tap works
  const phone = await openIn({ isMobile: true, hasTouch: true, deviceScaleFactor: 3 }, { width: 390, height: 700 })

  result.phone = await phone.page.evaluate(() => {
    const sizes = [...document.querySelectorAll('.map-corner button')].map(button =>
      Math.round(Math.min(button.getBoundingClientRect().width, button.getBoundingClientRect().height)),
    )
    // Rounded: under a display scale the layout snaps to device pixels, a fraction past the whole `innerWidth`
    const inside = [...document.querySelectorAll('.map-corner')].every(corner => {
      const box = corner.getBoundingClientRect()

      return Math.round(box.left) >= 0 && Math.round(box.right) <= innerWidth && Math.round(box.top) >= 0 && Math.round(box.bottom) <= innerHeight
    })

    return { sizes, inside }
  })
  await settle(phone.page)
  const phoneStart = (await view(phone.page)).zoom

  await phone.page.tap(buttonSelector('Zoom in'))
  await settle(phone.page)
  result.phone.zoomInDelta = (await view(phone.page)).zoom - phoneStart
  writeFileSync(new URL('controls-phone.png', OUT), await phone.page.screenshot())
  await phone.context.close()

  results.push({ check: 'map controls', ...result, errors: [...desktop.errors, ...phone.errors] })
}

const flingTheMap = async ({ under, page, view, result, offsetDegrees }) => {
  const flung = await under(500, 400)

  await page.mouse.move(500, 400)
  await page.mouse.down()
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientY: 400 }
        let step = 0
        const tick = () => {
          step++
          const clientX = 500 - step * 15

          window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, buttons: 1, clientX }))
          if (step < 8) {
            requestAnimationFrame(tick)

            return
          }

          window.dispatchEvent(new PointerEvent('pointerup', { ...pointer, button: 0, buttons: 0, clientX }))
          resolve()
        }

        requestAnimationFrame(tick)
      }),
  )
  await page.mouse.up()
  await page.waitForTimeout(2000)
  const afterFling = await view()

  result.flingPastPointerDegrees = offsetDegrees(await under(380, 400), flung)
  await page.waitForTimeout(500)
  const settled = await view()

  result.flingStillMovingDegrees = offsetDegrees(settled.center, afterFling.center)
}

const doubleClickAndTurn = async ({ view, under, page, result, offsetDegrees, frames, flat }) => {
  const beforeDouble = await view()
  const doublePoint = await under(500, 320)

  await page.mouse.dblclick(500, 320)
  await page.waitForTimeout(1000)
  result.doubleClickZoomDelta = (await view()).zoom - beforeDouble.zoom
  result.doubleClickOffsetDegrees = offsetDegrees(await under(500, 320), doublePoint)

  // The right button turns about the point under the pointer: across turns the heading, up tilts towards the horizon.
  const beforeTurn = await view()
  const pivot = await under(600, 380)

  await page.mouse.move(600, 380)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(700, 340, { steps: 10 })
  await frames()
  result.pivotMarkerShown = await page.evaluate(() => window.earth.getObjectByName('pivot marker') !== undefined)
  writeFileSync(new URL(`pointer-controls-${flat ? 'flat-map' : 'globe'}-turn.png`, OUT), await page.screenshot())
  await page.mouse.up({ button: 'right' })
  await frames()
  const afterTurn = await view()

  result.pivotMarkerRemoved = await page.evaluate(() => window.earth.getObjectByName('pivot marker') === undefined)
  result.turnHeadingChange = ((afterTurn.headingDegrees - beforeTurn.headingDegrees + 540) % 360) - 180
  result.turnPitchChange = afterTurn.pitchDegrees - beforeTurn.pitchDegrees
  result.turnPivotOffsetDegrees = offsetDegrees(await under(600, 380), pivot)
}

const dragAndWheel = async ({ under, page, frames, result, offsetDegrees, view }) => {
  const grabbed = await under(500, 400)

  await page.mouse.move(500, 400)
  await page.mouse.down()
  await page.mouse.move(620, 300, { steps: 10 })
  await frames()
  result.dragOffsetDegrees = offsetDegrees(await under(620, 300), grabbed)
  await page.mouse.up()
  await frames()

  // The wheel in: closer, the point under the pointer stays.
  const beforeIn = await view()
  const wheelPoint = await under(400, 300)

  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, -400)
  await frames()
  const afterIn = await view()

  result.wheelInZoomDelta = afterIn.zoom - beforeIn.zoom
  result.wheelInOffsetDegrees = offsetDegrees(await under(400, 300), wheelPoint)

  // The wheel out: farther, heading and pitch hold.
  await page.mouse.wheel(0, 800)
  await frames()
  const afterOut = await view()

  result.wheelOutZoomDelta = afterOut.zoom - afterIn.zoom
  result.wheelOutHeadingChange = afterOut.headingDegrees - afterIn.headingDegrees
  result.wheelOutPitchChange = afterOut.pitchDegrees - afterIn.pitchDegrees
}

/**
 * The default controllers' pointer input, on the globe or the flat map: a drag keeps the grabbed point under the
 * pointer, the wheel zooms in to the point under it and out keeping heading and pitch, a double click halves the
 * distance, the right button turns (and on the globe tilts) about the point under it, and a drag let go while moving
 * flings on, then stops.
 */
export const pointerControls = async ({ flat = false } = {}) => {
  const result = { check: flat ? 'flat map pointer controls' : 'globe pointer controls' }
  const address = flat ? '/?fixtures&stats=0&atmosphere=0&view=2d&camera=-90,0,0,60000,0,-90' : '/?fixtures&stats=0&atmosphere=0&camera=-90,0,0,60000,30,-60'
  const { page, errors } = await open(address, { width: 1000, height: 640 })

  await page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  if (flat) await page.waitForFunction(() => window.earth.view.morph === 1, null, { timeout: 60_000, polling: 200 })

  const view = () => page.evaluate(() => window.earth.camera.getView())
  const under = (x, y) => page.evaluate(([x, y]) => window.earth.camera.unproject({ xPixels: x, yPixels: y }), [x, y])
  const offsetDegrees = (first, second) => Math.hypot(first[0] - second[0], first[1] - second[1])
  const frames = () => page.waitForTimeout(500)

  // A drag: the point grabbed stays under the pointer.
  await dragAndWheel({ under, page, frames, result, offsetDegrees, view })

  // A double click: half the distance to the point, which stays under the pointer.
  await doubleClickAndTurn({ view, under, page, result, offsetDegrees, frames, flat })

  // A fling: a drag let go while moving goes on past the pointer, slowing down, then stops. The moves are sent from the
  // page, one a frame, as a hand moves: from here, a slow frame on the software renderer would read as a pause.
  await flingTheMap({ under, page, view, result, offsetDegrees })

  if (flat) {
    // Out to the map's top height: a wheel step out there leaves the map where it is, not sliding it from the pointer.
    await page.mouse.move(300, 250)
    for (let step = 0; step < 8; step++) {
      await page.mouse.wheel(0, 3000)
      await frames()
    }

    const top = await under(300, 250)

    await page.mouse.wheel(0, 400)
    await frames()
    result.topWheelOutOffsetDegrees = offsetDegrees(await under(300, 250), top)
  }

  writeFileSync(new URL(`pointer-controls-${flat ? 'flat-map' : 'globe'}.png`, OUT), await page.screenshot())
  await page.close()
  results.push({ ...result, errors })
}
