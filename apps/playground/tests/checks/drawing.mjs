import { writeFileSync } from 'node:fs'

import { OUT, analyse, openForDrawing, results } from './harness.mjs'

const drawThreeShapes = async (page, tap, result, name) => {
  await page.evaluate(() => window.draw.setMode('polygon'))
  for (const [x, y] of [
    [420, 250],
    [620, 260],
    [640, 420],
    [440, 430],
  ]) {
    await tap(x, y)
    await page.waitForTimeout(150)
  }

  result.inProgress = await page.evaluate(() => {
    const { drawing, vertexCount, canFinish } = window.draw.getState()

    return { drawing, vertexCount, canFinish }
  })
  writeFileSync(new URL(`drawing-${name.replaceAll(' ', '-')}-progress.png`, OUT), await page.screenshot())
  await tap(420, 250) // the first vertex closes the polygon
  await page.evaluate(() => window.draw.setMode('linestring'))
  for (const [x, y] of [
    [400, 150],
    [700, 180],
    [750, 300],
  ]) {
    await tap(x, y)
    await page.waitForTimeout(150)
  }

  await tap(750, 300) // the last vertex finishes the line
  await page.evaluate(() => window.draw.setMode('point'))
  await tap(540, 340)
}

const panAcrossShapes = async (page, touch, result, idle) => {
  const before = await page.evaluate(() => window.earth.camera.getView())

  if (touch) {
    const client = await page.context().newCDPSession(page)
    const point = (x, y) => ({ x, y, id: 1 })

    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(600, 520)] })
    for (let step = 1; step <= 6; step++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(600 - step * 20, 520)] })

    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await page.mouse.move(600, 520)
    await page.mouse.down()
    await page.mouse.move(480, 520, { steps: 6 })
    await page.mouse.up()
  }

  await page.waitForTimeout(800)
  const after = await page.evaluate(() => window.earth.camera.getView())

  result.panned = Math.abs(after.center[0] - before.center[0]) > 1e-4
  // Back where the features were drawn, to look at them.
  await page.evaluate(view => window.earth.camera.jumpTo(view), before)
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(1000)
}

/**
 * The drawing plugin (`?example=draw`, @earthkit/draw): a polygon, a line and a point drawn by tapping, with a
 * mouse or a finger, on the globe or the flat map. Finished features drape on the terrain (green fill, red line and
 * point); the feature in progress shows in the overlay; one-finger drags between taps still pan.
 */
export const drawing = async (name, { touch = false, flat = false } = {}) => {
  const { page, errors, idle } = await openForDrawing('/?fixtures&atmosphere=0&example=draw&camera=-90,0,0,60000,0,-60', { touch, flat })

  // The map before drawing, to compare with: the globe is lit, so the draped colours are measured as changes.
  await analyse(page, await page.screenshot(), 'window.drawingBase = px; return {}')
  // Collapse the card so taps reach the map, then drive the tools through the plugin (the toolbar is the example's).
  const tap = (x, y) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
  const result = { check: `drawing, ${name}`, errors }

  await drawThreeShapes(page, tap, result, name)
  // A one-finger (or mouse) drag still pans the map in a drawing mode, and places nothing.
  await panAcrossShapes(page, touch, result, idle)
  const png = await page.screenshot()

  writeFileSync(new URL(`drawing-${name.replaceAll(' ', '-')}.png`, OUT), png)
  result.features = await page.evaluate(() => window.draw.getFeatures().features.map(feature => feature.geometry.type))
  result.vertices = await page.evaluate(() =>
    window.draw
      .getFeatures()
      .features.map(feature =>
        feature.geometry.type === 'Polygon'
          ? feature.geometry.coordinates[0].length
          : feature.geometry.type === 'LineString'
            ? feature.geometry.coordinates.length
            : 1,
      ),
  )
  result.drapedLayers = await page.evaluate(() => window.earth.inspect().drapedLayers)
  Object.assign(
    result,
    await analyse(
      page,
      png,
      `
    // Right of the card, against the map before drawing: the red line and point, and the green fill over the checker.
    const base = window.drawingBase
    let red = 0, green = 0
    for (let y = 0; y < height; y++) for (let x = 360; x < width; x++) {
      const i = (y * width + x) * 4
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      const [dr, dg, db] = [r - base[i], g - base[i + 1], b - base[i + 2]]
      if (dr > 40 && r > g + 40) red++
      else if (dg > 10 && dr <= 5 && db > 0 && g > r) green++
    }
    return { redPixels: red, greenPixels: green }
  `,
    ),
  )
  await page.close()
  results.push(result)
}

const middleOfFirstFeature = async page => {
  const middle = await page.evaluate(() => {
    const feature = window.draw.getFeatures().features[0]

    window.draw.select([feature.id])
    const ring = feature.geometry.coordinates[0].slice(0, -1)
    const longitudeDegrees = ring.reduce((sum, position) => sum + position[0], 0) / ring.length
    const latitudeDegrees = ring.reduce((sum, position) => sum + position[1], 0) / ring.length
    const element = window.earth.pointerEventsElement

    if (!element.hasAttribute('tabindex')) element.tabIndex = -1

    element.focus()
    const { xPixels, yPixels } = window.earth.project([
      longitudeDegrees,
      latitudeDegrees,
      window.earth.queryTerrainElevation([longitudeDegrees, latitudeDegrees]) ?? 0,
    ])

    return { x: xPixels, y: yPixels }
  })

  await page.mouse.move(middle.x - 40, middle.y)

  return middle
}

const mouseOnlyEditing = async (page, ring, result) => {
  // The keyboard (opted in by the example): G moves the selection under the pointer, X locks it to east, Enter confirms.
  const middle = await middleOfFirstFeature(page)
  const beforeKeys = await ring()
  const updatesBeforeKeys = await page.evaluate(() => window.drawUpdates)
  // What the keys reached, for the failure message.
  const keyState = () =>
    page.evaluate(() => {
      const element = window.earth.pointerEventsElement
      const active = document.activeElement

      return {
        focused: active === element || element.contains(active),
        documentFocused: document.hasFocus(),
        transform: window.draw.inspect().modeState.keyboardTransform,
        pointerMoves: window.keyCheckPointerMoves,
        lastPointerMove: window.keyCheckLastPointerMove,
      }
    })

  await page.evaluate(() => {
    window.keyCheckPointerMoves = 0
    window.earth.pointerEventsElement.addEventListener('pointermove', event => {
      window.keyCheckPointerMoves++
      window.keyCheckLastPointerMove = { x: event.clientX, y: event.clientY, buttons: event.buttons, pointerType: event.pointerType }
    })
  })
  const keySteps = { beforeG: await keyState() }

  await page.keyboard.press('g')
  keySteps.afterG = await keyState()
  await page.mouse.move(middle.x + 20, middle.y + 30, { steps: 6 })
  keySteps.afterMove = await keyState()
  await page.keyboard.press('x')
  await page.waitForTimeout(200)
  keySteps.afterX = await keyState()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  keySteps.afterEnter = await keyState()
  keySteps.middle = middle
  const afterKeys = await ring()
  const shift = afterKeys.map((position, index) => [position[0] - beforeKeys[index][0], position[1] - beforeKeys[index][1]])

  result.keyboardMove = {
    updates: (await page.evaluate(() => window.drawUpdates)) - updatesBeforeKeys,
    eastDegrees: Math.min(...shift.map(([east]) => east)),
    northDegrees: Math.max(...shift.map(([, north]) => Math.abs(north))),
    steps: keySteps,
  }
}

const panAndTapAway = async ({ view, drag, result, idle, page, tap }) => {
  const viewBeforePan = await view()

  await drag([760, 490], [680, 490])
  result.pannedOffSelection = Math.abs((await view()).center[0] - viewBeforePan.center[0]) > 1e-4
  await idle() // a tap while the map still glides only stops it
  // Back over the polygon, clear of the sidebar, for the taps and keys below.
  await page.evaluate(view => window.earth.camera.jumpTo(view), viewBeforePan)
  await page.waitForTimeout(300)
  await idle()
  await tap(680, 150) // the empty map leaves edit mode first, keeping the selection
  result.leftEditingOnEmptyTap = await page.evaluate(() => {
    const { editingVertices, selectedIds } = window.draw.getState()

    return !editingVertices && selectedIds.length === 1
  })
  await page.waitForTimeout(400)
  await tap(680, 150) // then clears the selection
  result.selectedAfterEmptyTap = await page.evaluate(() => window.draw.getState().selectedIds.length)
}

const deleteAndUndo = async (page, tap, result, ring) => {
  const first = await page.evaluate(() => {
    const [longitude, latitude] = window.draw.getFeatures().features[0].geometry.coordinates[0][0]

    return window.earth.project([longitude, latitude, window.earth.queryTerrainElevation([longitude, latitude]) ?? 0])
  })

  await tap(first.xPixels, first.yPixels)
  result.deleted = await page.evaluate(() => window.draw.deleteSelected())
  result.verticesAfterDelete = (await ring()).length - 1
  await page.evaluate(() => window.draw.undo())
  result.verticesAfterUndo = (await ring()).length - 1
}

const moveVertexAndPolygon = async ({ tap, result, page, ring, drag, view, name }) => {
  await tap(530, 340)
  result.selected = await page.evaluate(() => window.draw.getState().selectedIds.length)
  result.gizmoFirst = await page.evaluate(() => !window.draw.getState().editingVertices)
  await tap(530, 340) // a second tap on the selected polygon: its vertex handles instead of the gizmo
  result.editingVertices = await page.evaluate(() => window.draw.getState().editingVertices)
  const before = await ring()

  await drag([640, 420], [700, 490])
  const afterVertex = await ring()

  result.vertexMoved =
    afterVertex.length === before.length &&
    afterVertex.filter((position, index) => position[0] !== before[index][0] || position[1] !== before[index][1]).length === 1
  await tap(520, 255) // the midpoint of the first edge
  result.verticesAfterInsert = (await ring()).length - 1
  // The inserted vertex is picked, its move gizmo over it: dropped, so the press inside reaches the polygon.
  result.pickedAfterInsert = await page.evaluate(() => window.draw.getState().pickedElementCount)
  await page.evaluate(() => window.draw.clearElementSelection())
  const viewBeforeMove = await view()
  const beforeMove = await ring()

  await drag([520, 340], [470, 300])
  const afterMove = await ring()
  const viewAfterMove = await view()

  result.movedWhole = afterMove.every((position, index) => position[0] !== beforeMove[index][0])
  result.cameraHeldDuringMove = Math.abs(viewAfterMove.center[0] - viewBeforeMove.center[0]) < 1e-9
  result.updates = await page.evaluate(() => window.drawUpdates)
  writeFileSync(new URL(`editing-${name.replaceAll(' ', '-')}.png`, OUT), await page.screenshot())
}

const drawPolygonToEdit = async (page, tap) => {
  await page.evaluate(() => window.draw.setMode('polygon'))
  for (const [x, y] of [
    [420, 250],
    [620, 260],
    [640, 420],
    [440, 430],
  ]) {
    await tap(x, y)
  }

  await tap(420, 250)
  await page.evaluate(() => {
    window.drawUpdates = 0
    window.draw.addEventListener('update', () => window.drawUpdates++)
    window.draw.setMode('select')
  })
}

/**
 * Editing (`?example=draw`, the select mode): a tap selects a polygon (with its gizmo), a second tap shows its vertex
 * handles, a drag on a vertex handle moves it, a tap on a
 * midpoint inserts a vertex, a drag inside moves the polygon whole without panning, a drag off it still pans, and a
 * picked vertex can be deleted. A tap on the empty map leaves edit mode, a second clears the selection. Each edit fires one update; undo takes the last back. Mouse or finger, globe or flat map.
 */
export const editing = async (name, { touch = false, flat = false } = {}) => {
  const { page, errors, idle } = await openForDrawing('/?fixtures&atmosphere=0&example=draw&camera=-90,0,0,60000,0,-60', { touch, flat })

  const tap = async (x, y) => {
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
    await page.waitForTimeout(200)
  }
  const client = touch ? await page.context().newCDPSession(page) : null
  const drag = async ([x0, y0], [x1, y1]) => {
    const steps = 8

    if (touch) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] })
      for (let step = 1; step <= steps; step++) {
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x0 + ((x1 - x0) * step) / steps, y: y0 + ((y1 - y0) * step) / steps, id: 1 }],
        })
      }

      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await page.mouse.move(x0, y0)
      await page.mouse.down()
      await page.mouse.move(x1, y1, { steps })
      await page.mouse.up()
    }

    await page.waitForTimeout(400)
  }
  const result = { check: `editing, ${name}`, errors }

  // A polygon to edit, drawn with the polygon tool.
  await drawPolygonToEdit(page, tap)
  const ring = () => page.evaluate(() => window.draw.getFeatures().features[0].geometry.coordinates[0])
  const view = () => page.evaluate(() => window.earth.camera.getView())

  await moveVertexAndPolygon({ tap, result, page, ring, drag, view, name })
  // Pick the first vertex (it followed the move) and delete it.
  await deleteAndUndo(page, tap, result, ring)
  // A drag off the selection pans the map: above the time-of-day bar along the bottom, below the polygon.
  await panAndTapAway({ view, drag, result, idle, page, tap })
  if (!touch) await mouseOnlyEditing(page, ring, result)

  await page.close()
  results.push(result)
}
