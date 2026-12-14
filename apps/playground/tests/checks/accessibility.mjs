import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { BASE, OUT, open, results, session } from './harness.mjs'

const driveWithKeyboard = async ({ page, result, settle, view, runAxe }) => {
  await page.evaluate(() => document.activeElement?.blur())
  for (let press = 0; press < 3 && !(await page.evaluate(() => document.activeElement?.getAttribute('role') === 'region')); press++) {
    await page.keyboard.press('Tab')
  }

  result.focusedByTab = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'region')
  await page.focus('[role="region"][aria-label="Map"]')

  await settle()
  const start = await view()

  await page.keyboard.press('ArrowRight')
  await settle()
  const panned = await view()

  result.panEastDegrees = panned.center[0] - start.center[0]
  result.panLatitudeChange = panned.center[1] - start.center[1]
  await page.keyboard.press('=')
  await settle()
  result.zoomInDelta = (await view()).zoom - panned.zoom
  const beforeTurn = await view()

  await page.keyboard.press('Shift+ArrowRight')
  await settle()
  const turned = await view()

  result.turnDegrees = turned.headingDegrees - beforeTurn.headingDegrees
  await page.keyboard.press('Shift+ArrowUp')
  await settle()
  result.tiltDegrees = (await view()).pitchDegrees - turned.pitchDegrees
  const beforeZoomOut = await view()

  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await settle()
  result.twoZoomOutsDelta = (await view()).zoom - beforeZoomOut.zoom
  result.pageScrolled = await page.evaluate(() => scrollX !== 0 || scrollY !== 0)

  // Double click zooms in on the point (away from the pins in the middle)
  const beforeDoubleClick = await view()

  await page.mouse.dblclick(250, 480)
  await page.waitForTimeout(800)
  await settle()
  result.doubleClickZoomDelta = (await view()).zoom - beforeDoubleClick.zoom

  // axe with the controls and anchors, then with a popup open (opened from the keyboard)
  result.violations = await runAxe(page)
  await page.focus('button[aria-label="Fixture peak"]')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.anchors.popup?.visibility === 'visible', null, { timeout: 10_000 })
  result.popupViolations = await runAxe(page)
  writeFileSync(new URL('accessibility.png', OUT), await page.screenshot())
  await page.close()
}

/**
 * Keyboard and accessibility: the map is a labelled region in the tab order, keys move the camera, a double
 * click zooms, `prefers-reduced-motion` switches the view at once, and axe-core finds no violation with the
 * controls, anchored pins and an open popup on the page.
 */
export const accessibility = async () => {
  const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
  const runAxe = async page => {
    await page.addScriptTag({ path: axePath })

    return page.evaluate(async () => {
      // WCAG 2.2 A and AA rules. Anchored elements faded behind terrain (`occludedOpacity`) are left out on purpose: the fade
      // shows they are hidden, as MapLibre's `opacityWhenCovered` does, so their text is not meant to be read there.
      const context = { exclude: [['[data-visibility="occluded"]']] }
      const options = { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }
      const { violations } = await window.axe.run(context, options)

      return violations.map(violation => ({
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.map(node => node.target.join(' ')).slice(0, 5),
      }))
    })
  }
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&anchors&camera=-90,0,3900,40000,0,-60', { width: 1000, height: 640 })

  await page.waitForFunction(() => window.earth?.inspect().loaded === true && window.anchors?.peak?.visibility === 'visible', null, {
    timeout: 240_000,
    polling: 500,
  })
  const settle = () => page.waitForFunction(() => !window.earth.camera.animating && !window.earth.view.transitioning, null, { timeout: 60_000 })
  const view = () => page.evaluate(() => window.earth.camera.getView())
  const result = {
    check: 'keyboard and accessibility',
    region: await page.evaluate(() => {
      const region = document.querySelector('[role="region"][aria-label="Map"]')

      return region === null ? null : { tabIndex: region.tabIndex, holdsCanvas: region.querySelector('canvas') !== null }
    }),
  }

  // Tab from the page's start reaches the map (the "Examples" link comes first)
  await driveWithKeyboard({ page, result, settle, view, runAxe })

  // Reduced motion: the view button switches at once
  const reduced = await open('/?fixtures&stats=0&atmosphere=0', { width: 1000, height: 640 })

  await reduced.page.emulateMedia({ reducedMotion: 'reduce' })
  await reduced.page.waitForFunction(() => window.earth?.camera.ready === true && document.querySelector('button[aria-label="Switch to the flat map"]'), null, {
    timeout: 120_000,
  })
  await reduced.page.evaluate(() => {
    window.morphFrames = []
    window.earth.addEventListener('update', () => window.morphFrames.push(window.earth.view.morph))
  })
  await reduced.page.click('button[aria-label="Switch to the flat map"]')
  await reduced.page.waitForFunction(() => window.earth.view.mode === '2d' && !window.earth.view.transitioning, null, { timeout: 30_000 })
  result.reducedMotionInBetweenFrames = await reduced.page.evaluate(() => window.morphFrames.filter(morph => morph > 0 && morph < 1).length)
  await reduced.page.close()

  results.push({ ...result, errors: [...errors, ...reduced.errors] })
}

const boxZoom = async (waitLoaded, settle, view, result) => {
  const desktop = await open('/?fixtures&stats=0&atmosphere=0&camera=-90,0,0,60000,0,-80', { width: 1000, height: 640 })

  await waitLoaded(desktop.page)
  await settle(desktop.page)
  const before = await view(desktop.page)
  const boxCentre = await desktop.page.evaluate(() => window.earth.camera.unproject({ xPixels: 400, yPixels: 260 }))

  await desktop.page.evaluate(() => {
    window.boxMapClicks = 0
    window.earth.addEventListener('click', () => window.boxMapClicks++)
  })
  await desktop.page.keyboard.down('Shift')
  await desktop.page.mouse.move(300, 200)
  await desktop.page.mouse.down()
  await desktop.page.mouse.move(400, 260, { steps: 4 })
  await desktop.page.mouse.move(500, 320, { steps: 4 })
  result.boxShown = await desktop.page.evaluate(() => document.querySelector('.earthkit-box-zoom') !== null)
  writeFileSync(new URL('box-zoom.png', OUT), await desktop.page.screenshot())
  await desktop.page.mouse.up()
  await desktop.page.keyboard.up('Shift')
  await desktop.page.waitForTimeout(300)
  await settle(desktop.page)
  const after = await view(desktop.page)

  result.boxZoomDelta = after.zoom - before.zoom
  result.boxCentreOffsetDegrees = Math.hypot(after.center[0] - boxCentre[0], after.center[1] - boxCentre[1])
  result.boxHeadingChange = after.headingDegrees - before.headingDegrees
  result.boxRemoved = await desktop.page.evaluate(() => document.querySelector('.earthkit-box-zoom') === null)
  result.boxMapClicks = await desktop.page.evaluate(() => window.boxMapClicks)
  await desktop.page.close()

  return desktop
}

const cooperativeWheel = async (waitLoaded, settle, view, result) => {
  const wheel = await open('/?fixtures&stats=0&atmosphere=0&cooperative&camera=-90,0,0,60000,0,-80', { width: 1000, height: 640 })

  await waitLoaded(wheel.page)
  await settle(wheel.page)
  const wheelStart = await view(wheel.page)

  await wheel.page.mouse.move(500, 320)
  await wheel.page.mouse.wheel(0, -400)
  await wheel.page.waitForTimeout(500)
  result.plainWheelZoomDelta = (await view(wheel.page)).zoom - wheelStart.zoom
  result.wheelHint = await wheel.page.evaluate(() => {
    const hint = document.querySelector('.earthkit-cooperative-hint')

    return hint === null ? null : { text: hint.textContent, opacity: hint.style.opacity, role: hint.getAttribute('role') }
  })
  writeFileSync(new URL('cooperative-hint.png', OUT), await wheel.page.screenshot())
  await wheel.page.keyboard.down('Control')
  await wheel.page.mouse.wheel(0, -400)
  await wheel.page.keyboard.up('Control')
  await wheel.page.waitForTimeout(1000)
  result.controlWheelZoomDelta = (await view(wheel.page)).zoom - wheelStart.zoom
  await wheel.page.close()

  return wheel
}

/**
 * Box zoom and cooperative gestures. Shift + drag zooms to the box; with `?cooperative` the wheel zooms only with
 * Ctrl and one finger leaves the map alone (with a hint) while two fingers pinch it. Without it, one finger still
 * pans, as before.
 */
export const gestures = async () => {
  const result = { check: 'box zoom and cooperative gestures' }
  const waitLoaded = page => page.waitForFunction(() => window.earth?.inspect().loaded === true, null, { timeout: 240_000, polling: 500 })
  const settle = page => page.waitForFunction(() => !window.earth.camera.animating && !window.earth.view.transitioning, null, { timeout: 60_000 })
  const view = page => page.evaluate(() => window.earth.camera.getView())

  // Box zoom, on a desktop
  const desktop = await boxZoom(waitLoaded, settle, view, result)

  // Cooperative gestures, wheel
  const wheel = await cooperativeWheel(waitLoaded, settle, view, result)

  // Touch, on a phone: CDP touch events, as a finger would send them
  const touchRun = async query => {
    const context = await session.browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    const page = await context.newPage()

    await page.goto(`${BASE}/?fixtures&stats=0&atmosphere=0${query}&camera=-90,0,0,60000,0,-80`)
    await waitLoaded(page)
    await settle(page)
    const cdp = await context.newCDPSession(page)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
    const settleFrames = () => page.waitForTimeout(600)
    const start = await view(page)

    // One finger drags 150 pixels up
    await touch('touchStart', [[195, 450]])
    for (let step = 1; step <= 10; step++) await touch('touchMove', [[195, 450 - step * 15]])

    await touch('touchEnd', [])
    await settleFrames()
    await settle(page)
    const afterOne = await view(page)
    const hint = await page.evaluate(() => document.querySelector('.earthkit-cooperative-hint')?.textContent ?? null)

    // Two fingers spread apart: zoom in
    await touch('touchStart', [
      [165, 350],
      [225, 350],
    ])
    for (let step = 1; step <= 10; step++) {
      await touch('touchMove', [
        [165 - step * 8, 350],
        [225 + step * 8, 350],
      ])
    }

    await touch('touchEnd', [])
    await settleFrames()
    await settle(page)
    const afterTwo = await view(page)

    await context.close()

    return {
      oneFingerMovedDegrees: Math.hypot(afterOne.center[0] - start.center[0], afterOne.center[1] - start.center[1]),
      hint,
      pinchZoomDelta: afterTwo.zoom - afterOne.zoom,
    }
  }

  result.touchCooperative = await touchRun('&cooperative')
  result.touchDefault = await touchRun('')

  results.push({ ...result, errors: [...desktop.errors, ...wheel.errors] })
}
