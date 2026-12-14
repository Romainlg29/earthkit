import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results } from './harness.mjs'

const strictModePopup = async () => {
  const strict = await open('/?fixtures&stats=0&atmosphere=0&anchors&strict&camera=-90,0,3900,40000,-40,-30')

  await strict.page.waitForFunction(() => window.earth?.inspect().loaded === true && window.anchors?.peak?.visibility === 'visible', null, {
    timeout: 240_000,
    polling: 500,
  })
  await strict.page.waitForTimeout(500)
  const strictBefore = await strict.page.evaluate(() => ({
    anchorElements: document.querySelectorAll('[data-earthkit-anchor]').length,
    pins: document.querySelectorAll('button.demo-pin').length,
    buriedText: window.anchors.buried.element.textContent,
  }))

  await strict.page.click('button[aria-label="Fixture peak"]')
  await strict.page.waitForFunction(() => window.anchors.popup?.visibility === 'visible', null, { timeout: 10_000 })
  const strictMode = await strict.page.evaluate(() => ({ popupText: document.querySelector('.demo-popup')?.textContent ?? '' }))

  await strict.page.close()

  return { strictBefore, strictMode, strict }
}

const dragPin = async page => {
  const viewBefore = await page.evaluate(() => window.earth.camera.getView())
  const handle = await page.$('button[aria-label="Draggable pin"]')
  const start = await handle.boundingBox()

  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= 8; step++) await page.mouse.move(start.x + start.width / 2 + step * 10, start.y + start.height / 2)

  await page.mouse.up()
  await page.waitForTimeout(300)
  const drag = await page.evaluate(before => {
    const after = window.earth.camera.getView()
    const dragged = window.anchors.draggable

    return {
      dragEnds: window.dragEnds?.length ?? 0,
      cameraMovedMeters: Math.hypot(after.center[0] - before.center[0], after.center[1] - before.center[1]) * 111_000,
      position: dragged.getPosition(),
      endPosition: window.dragEnds?.at(-1) ?? null,
    }
  }, viewBefore)
  const end = await handle.boundingBox()

  return { drag, end, start }
}

const clickPlaces = async page => {
  const openPopups = () => page.evaluate(() => [...document.querySelectorAll('.demo-popup')].map(element => element.textContent.trim()))

  await page.click('button[aria-label="Place east"]')
  await page.waitForFunction(() => window.selectedPlace === 'east' && document.querySelectorAll('.demo-popup').length === 1, null, { timeout: 10_000 })
  const afterFirst = { selected: await page.evaluate(() => window.selectedPlace), open: await openPopups() }

  await page.click('button[aria-label="Place west"]')
  await page.waitForTimeout(300)
  const afterSecond = { selected: await page.evaluate(() => window.selectedPlace), open: await openPopups() }

  await page.click('button[aria-label="Place west"]')
  await page.waitForTimeout(300)
  const afterThird = { selected: await page.evaluate(() => window.selectedPlace), open: await openPopups() }
  const selection = { afterFirst, afterSecond, afterThird }

  return selection
}

const popupBehindHorizon = async page => {
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [90, 0], zoom: 1, pitchDegrees: -90, headingDegrees: 0 }))
  await page.waitForFunction(() => window.anchors.peak.visibility === 'hidden', null, { timeout: 30_000 })
  const behindHorizon = await page.evaluate(() => ({
    visibility: window.anchors.peak.visibility,
    cssVisibility: getComputedStyle(window.anchors.peak.element).visibility,
  }))

  // Back over the hill: click the pin, the app's popup (one more anchor) shows beside it; a second click closes it.
  await page.evaluate(() => window.earth.camera.jumpTo({ center: [-90, 0], zoom: 10, pitchDegrees: -60, headingDegrees: -40 }))
  await page.waitForFunction(() => window.anchors.peak.visibility === 'visible', null, { timeout: 30_000 })
  await page.waitForTimeout(500)
  await page.click('button[aria-label="Fixture peak"]')
  await page.waitForFunction(() => window.anchors.popup?.visibility === 'visible', null, { timeout: 10_000 })
  await page.waitForTimeout(300)

  return behindHorizon
}

const behindHorizonAndPopup = async page => {
  const behindHorizon = await popupBehindHorizon(page)
  const popup = await page.evaluate(() => {
    const element = document.querySelector('.demo-popup')
    const box = element.getBoundingClientRect()
    const pin = window.anchors.peak.element.getBoundingClientRect()

    return {
      text: element.textContent,
      // Above the pin, centred on it.
      gapAbovePinPixels: pin.top - box.bottom,
      centreOffsetPixels: Math.abs(box.left + box.width / 2 - (pin.left + pin.width / 2)),
    }
  })

  writeFileSync(new URL('anchors-popup.png', OUT), await page.screenshot())

  return { behindHorizon, popup }
}

const initialAnchors = async page => {
  await page.waitForFunction(() => window.earth?.inspect().loaded === true && window.anchors?.peak?.visibility === 'visible', null, {
    timeout: 240_000,
    polling: 500,
  })
  // Terrain heights are read a few times a second: let the finest tiles' height arrive.
  await page.waitForTimeout(1500)
  const initial = await page.evaluate(() => {
    const { peak, buried } = window.anchors
    const pin = peak.element.querySelector('button')

    return {
      peakHeightMeters: peak.getPosition()[2],
      peakVisibility: peak.visibility,
      buriedVisibility: buried.visibility,
      buriedOpacity: getComputedStyle(buried.element).opacity,
      buriedText: buried.element.textContent,
      peakIsButton: pin !== null,
      peakLabel: pin?.getAttribute('aria-label'),
      peakClassName: peak.element.className,
      stylesheetsInjected: document.head.querySelectorAll('style[data-earthkit-styles]').length,
    }
  })

  writeFileSync(new URL('anchors.png', OUT), await page.screenshot())

  return initial
}

/** Anchored HTML on the fixture terrain's highest hill: alignment while moving, horizon, terrain, an app popup, drag. */
export const anchors = async () => {
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&anchors&camera=-90,0,3900,40000,-40,-30')

  const initial = await initialAnchors(page)

  // Turn the camera every frame; at the end of each earth.update (after the anchors place themselves, in the
  // frame that draws), compare the pin's tip with where earth.project puts its position.
  const moving = await page.evaluate(async () => {
    const earth = window.earth
    const peak = window.anchors.peak
    const errorsPixels = []
    const domErrorsPixels = []
    const xs = []
    const ys = []
    const check = () => {
      if (peak.visibility === 'hidden') return

      const projected = earth.project(peak.geographicPosition)
      const [x, y] = peak.element.style.transform.match(/-?[\d.]+/g).map(Number)

      errorsPixels.push(Math.hypot(x - projected.xPixels, y - projected.yPixels))
      xs.push(x)
      ys.push(y)
      const box = peak.element.getBoundingClientRect()
      const canvas = document.querySelector('canvas').getBoundingClientRect()

      domErrorsPixels.push(Math.hypot(box.left + box.width / 2 - canvas.left - projected.xPixels, box.bottom - canvas.top - projected.yPixels))
    }

    earth.addEventListener('update', check)
    const start = earth.camera.getView()

    // Around a point beside the peak, so the pin travels across the screen.
    for (let frame = 0; frame < 40; frame++) {
      earth.camera.jumpTo({ center: [-89.98 + frame * 0.0012, 0.02], headingDegrees: start.headingDegrees + frame * 2, pitchDegrees: -30 - frame * 0.5 })
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }

    await new Promise(resolve => {
      requestAnimationFrame(resolve)
    })
    earth.removeEventListener('update', check)

    return {
      frames: errorsPixels.length,
      travelPixels: Math.hypot(xs.at(-1) - xs[0], ys.at(-1) - ys[0]),
      maximumTransformErrorPixels: Math.max(...errorsPixels),
      maximumElementErrorPixels: Math.max(...domErrorsPixels),
    }
  })

  // From the far side of the globe the peak is behind the horizon.
  const { behindHorizon, popup } = await behindHorizonAndPopup(page)

  // Controlled popups, one selected at a time: clicking another pin moves the selection, not clears it.
  const selection = await clickPlaces(page)

  // Drag the orange pin 80 pixels to the right: it moves, the map does not.
  const { drag, end, start } = await dragPin(page)

  await page.close()

  // Under StrictMode (every effect twice): one root per anchor, content in place, no React errors.
  const { strictBefore, strictMode, strict } = await strictModePopup()

  results.push({
    check: 'anchors with fixtures',
    ...initial,
    ...moving,
    behindHorizon,
    popup,
    drag: { ...drag, movedPixels: end.x - start.x },
    strictMode: { ...strictBefore, ...strictMode, errors: strict.errors },
    selection,
    errors,
  })
}

const afterburner = async plume => {
  const { page, errors } = await open(`/?test=afterburner&fixtures&plume=${plume ? 1 : 0}`)

  await page.waitForFunction(
    () => {
      const inspection = window.earth?.inspect()
      const terrain = inspection?.terrain

      return (
        terrain && terrain.tilesLoaded > 10 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && inspection?.atmosphere?.skylightOnCpu === true
      )
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000) // overlays compose, tiles fade in, the burner lights
  const png = await page.screenshot()

  writeFileSync(new URL(`afterburner-${plume ? 'on' : 'off'}.png`, OUT), png)
  const illuminance = await page.evaluate(() => window.afterburnerDemo.compareIlluminance())
  const lighting = await page.evaluate(() => window.afterburnerDemo.lighting)
  const stats = await analyse(
    page,
    png,
    `
    let sky = 0, black = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r + g + b < 15) black++
      if (b > r + 15 && b > g) sky++
    }
    const n = px.length / 4
    return { blueSkyShare: +(sky / n).toFixed(3), blackShare: +(black / n).toFixed(3), png: Array.from(px) }
  `,
  )

  await page.close()
  const relative = illuminance.cpu.map((value, index) => Math.abs(value - illuminance.gpu[index]) / Math.max(Math.abs(illuminance.gpu[index]), 1e-9))

  return {
    stats,
    result: {
      check: `afterburner over terrain, plume ${plume ? 'on' : 'off'}`,
      blueSkyShare: stats.blueSkyShare,
      blackShare: stats.blackShare,
      illuminanceCpuVsGpuMaxRelativeError: +Math.max(...relative).toFixed(4),
      illuminance,
      lighting,
      errors,
    },
  }
}

export const afterburnerChecks = async () => {
  const off = await afterburner(false)
  const on = await afterburner(true)
  // Pixels the plume changed, and how much it brightened them
  let brighter = 0,
    changed = 0

  for (let i = 0; i < on.stats.png.length; i += 4) {
    const onSum = on.stats.png[i] + on.stats.png[i + 1] + on.stats.png[i + 2]
    const offSum = off.stats.png[i] + off.stats.png[i + 1] + off.stats.png[i + 2]

    if (Math.abs(onSum - offSum) > 30) changed++

    if (onSum - offSum > 90) brighter++
  }

  const pixelCount = on.stats.png.length / 4

  on.result.plumeChangedShare = +(changed / pixelCount).toFixed(4)
  on.result.plumeBrightenedShare = +(brighter / pixelCount).toFixed(4)
  results.push(off.result, on.result)
}
