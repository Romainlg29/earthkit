import { writeFileSync } from 'node:fs'

import { OUT, openForDrawing, results } from './harness.mjs'

const hideDetailsAndSettle = async (page, top, idle, name) => {
  await page.evaluate(() => window.setExampleDetailsHidden(true))
  // Closer, seen from the south-west so every arc shows on the globe (the flat map is seen from above).
  await page.evaluate(
    ({ longitudeDegrees, latitudeDegrees }) =>
      window.earth.camera.jumpTo({ center: [longitudeDegrees, latitudeDegrees], distanceMeters: 14_000, headingDegrees: 35, pitchDegrees: -40 }),
    top,
  )
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(1000)
  writeFileSync(new URL(`transforming-${name.replaceAll(' ', '-')}-gizmo.png`, OUT), await page.screenshot())
}

const createAndSelectBox = async (page, tap, result) => {
  await page.evaluate(() => {
    window.drawUpdates = 0
    window.draw.addEventListener('update', () => window.drawUpdates++)
    window.draw.setMode('select')
  })
  // Where the box is drawn: its top, 900 m over its base (on the flat map, seen from above, the same place).
  const top = await page.evaluate(() => {
    const positions = window.draw.getFeature('box').geometry.coordinates.flat(2)
    const longitudeDegrees = positions.reduce((sum, position) => sum + position[0], 0) / positions.length
    const latitudeDegrees = positions.reduce((sum, position) => sum + position[1], 0) / positions.length
    const { xPixels, yPixels } = window.earth.project([longitudeDegrees, latitudeDegrees, Math.max(...positions.map(position => position[2]))])

    return { x: xPixels, y: yPixels, longitudeDegrees, latitudeDegrees }
  })

  await tap(top)
  result.selected = await page.evaluate(() => window.draw.getState().selectedIds.includes('box'))
  result.gizmoShown = await page.evaluate(() => !window.draw.getState().editingVertices && window.draw.getMode().gizmoHandles().length > 0)

  return top
}

/** Tap and drag on the page, by touch or by mouse, and the touch CDP session (`client`, null for a mouse). */
const pointerTools = async (page, touch) => {
  const client = touch ? await page.context().newCDPSession(page) : null
  const tap = async ({ x, y }) => {
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
    await page.waitForTimeout(300)
  }
  /** A press at `from`, moves through `path` (screen points) and a release at the last. */
  const drag = async (from, path) => {
    if (touch) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] })
      for (const point of path) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y, id: 1 }] })

      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      for (const point of path) await page.mouse.move(point.x, point.y)

      await page.mouse.up()
    }

    await page.waitForTimeout(500)
  }

  return { client, tap, drag }
}

/** A straight drag in ten steps. */
const lineBetween = (from, to) =>
  Array.from({ length: 10 }, (_unused, index) => ({ x: from.x + ((to.x - from.x) * (index + 1)) / 10, y: from.y + ((to.y - from.y) * (index + 1)) / 10 }))

// The box measured from its vertices (metres east and north of where it started), and where its gizmo's handles are.
const measureBox = page =>
  page.evaluate(() => {
    const box = window.draw.getFeature('box')
    const positions = box.geometry.coordinates.flat(2)
    const altitudes = positions.map(position => position[2])
    const start =
      window.boxStart ?? positions.reduce((sum, position) => [sum[0] + position[0] / positions.length, sum[1] + position[1] / positions.length], [0, 0])

    window.boxStart = start
    const radians = Math.PI / 180
    const east = longitude => (longitude - start[0]) * radians * 6_371_008.8 * Math.cos(start[1] * radians)
    const north = latitude => (latitude - start[1]) * radians * 6_371_008.8
    const xs = positions.map(position => east(position[0]))
    const ys = positions.map(position => north(position[1]))
    const top = box.geometry.coordinates[0][0]
    const topAltitudes = top.map(position => position[2])
    const handles = new Map()

    for (const { handle, x, y } of window.draw.getMode().gizmoHandles()) if (!handles.has(handle)) handles.set(handle, { x, y })

    return {
      faces: box.geometry.coordinates.length,
      center: { east: xs.reduce((left, right) => left + right) / xs.length, north: ys.reduce((left, right) => left + right) / ys.length },
      extent: { east: Math.max(...xs) - Math.min(...xs), north: Math.max(...ys) - Math.min(...ys) },
      base: Math.min(...altitudes),
      height: Math.max(...altitudes) - Math.min(...altitudes),
      // The heading of the top face's second edge, and how far from level the top face is.
      headingDegrees: (Math.atan2(east(top[2][0]) - east(top[1][0]), north(top[2][1]) - north(top[1][1])) / radians + 360) % 360,
      topTiltMeters: Math.max(...topAltitudes) - Math.min(...topAltitudes),
      handles: Object.fromEntries(handles),
    }
  })

/**
 * The gizmo (`?example=shapes`, the select mode): a tap on the box mesh where it stands in 3D selects it. Closer, the
 * gizmo sits at its middle: the east arrow moves it east only, the up arrow raises it, the cube on the east axis
 * widens it east-west only, the arc around up turns its heading and (on the globe, seen obliquely so the arc shows)
 * the arc around east tilts it, its top face no longer level. Seen from above on the flat map the up arrow is a knob up
 * the screen. Each drag fires one update; the box is measured from its vertices. The previews go once released.
 */
export const transforming = async (name, { touch = false, flat = false } = {}) => {
  const { page, errors, idle } = await openForDrawing('/?fixtures&atmosphere=0&example=shapes', { touch, flat })

  await page.waitForTimeout(1500)
  const { tap, drag } = await pointerTools(page, touch)
  const result = { check: `transforming, ${name}`, errors }

  const top = await createAndSelectBox(page, tap, result)

  // The panel folded to its title, so the gizmo's handles are never under it.
  await hideDetailsAndSettle(page, top, idle, name)
  let box = await measureBox(page)

  result.before = box
  result.handleNames = Object.keys(box.handles)
  const center = () => box.handles['move-free']
  const along = (handle, pixels) => {
    const grab = box.handles[handle]
    const length = Math.hypot(grab.x - center().x, grab.y - center().y)

    return { x: grab.x + ((grab.x - center().x) / length) * pixels, y: grab.y + ((grab.y - center().y) / length) * pixels }
  }
  const step = async (key, from, path) => {
    const updatesBefore = await page.evaluate(() => window.drawUpdates)

    await drag(from, path)
    const previous = box

    box = await measureBox(page)
    result[key] = { before: previous, after: box, updates: (await page.evaluate(() => window.drawUpdates)) - updatesBefore }
  }

  // The east arrow, dragged further along itself.
  await step('east', box.handles['move-x'], lineBetween(box.handles['move-x'], along('move-x', 60)))
  // The up arrow (a knob up the screen from above), dragged further up.
  await step(
    'up',
    box.handles['move-z'],
    lineBetween(box.handles['move-z'], flat ? { x: box.handles['move-z'].x, y: box.handles['move-z'].y - 40 } : along('move-z', 40)),
  )
  // The cube on the east axis, dragged half as far again from the center.
  const cube = box.handles['scale-x']

  await step('scale', cube, lineBetween(cube, { x: center().x + (cube.x - center().x) * 1.5, y: center().y + (cube.y - center().y) * 1.5 }))
  // The arc around up, dragged a quarter turn around the center.
  const arc = box.handles['rotate-z']
  const radius = Math.hypot(arc.x - center().x, arc.y - center().y)
  const startAngle = Math.atan2(arc.y - center().y, arc.x - center().x)

  await step(
    'heading',
    arc,
    Array.from({ length: 10 }, (_unused, index) => ({
      x: center().x + radius * Math.cos(startAngle + (index + 1) * 0.08),
      y: center().y + radius * Math.sin(startAngle + (index + 1) * 0.08),
    })),
  )
  // The arc around east (on the globe), dragged along itself: across the line from the center.
  if (!flat) {
    const tilt = box.handles['rotate-x']
    const length = Math.hypot(tilt.x - center().x, tilt.y - center().y)

    await step('tilt', tilt, lineBetween(tilt, { x: tilt.x - ((tilt.y - center().y) / length) * 40, y: tilt.y + ((tilt.x - center().x) / length) * 40 }))
  }

  result.updates = await page.evaluate(() => window.drawUpdates)
  await page.waitForTimeout(500)
  writeFileSync(new URL(`transforming-${name.replaceAll(' ', '-')}.png`, OUT), await page.screenshot())
  result.solids = await page.evaluate(() => ({ stored: window.draw.inspect().solids, inScene: window.earth.getObjectByName('DrawSolids').children.length }))
  await page.close()
  results.push(result)
}

// The box measured from its vertices, in metres from where it started, and the state of edit mode.
const measureMesh = page =>
  page.evaluate(() => {
    const box = window.draw.getFeature('box')
    const positions = box.geometry.coordinates.flat(2)
    const altitudes = positions.map(position => position[2])
    const start =
      window.boxStart ?? positions.reduce((sum, position) => [sum[0] + position[0] / positions.length, sum[1] + position[1] / positions.length], [0, 0])

    window.boxStart = start
    const radians = Math.PI / 180
    const xs = positions.map(position => (position[0] - start[0]) * radians * 6_371_008.8 * Math.cos(start[1] * radians))
    const ys = positions.map(position => (position[1] - start[1]) * radians * 6_371_008.8)
    const { editingVertices, elementMode, canExtrude } = window.draw.getState()

    return {
      faces: box.geometry.coordinates.length,
      extent: { east: Math.max(...xs) - Math.min(...xs), north: Math.max(...ys) - Math.min(...ys) },
      base: Math.min(...altitudes),
      height: Math.max(...altitudes) - Math.min(...altitudes),
      editing: editingVertices,
      elementMode,
      canExtrude,
      picked: window.draw.inspect().modeState.picked,
      handle: window.draw.getMode().pushPullHandle?.() ?? null,
      updates: window.drawUpdates,
    }
  })

/**
 * Edit mode on a solid (`?example=shapes`, the select mode): a double click (or double tap) on the box's top, where it
 * stands in 3D, selects it and enters edit mode with that face picked. Dragging the face's arrow pulls the top up: the
 * box grows along the top's normal, its footprint and base kept, in one update. Extruding the top adds four walls and a
 * new top above it, in one update. The box is measured from its vertices.
 */
export const meshEditing = async (name, { touch = false } = {}) => {
  const { page, errors, idle } = await openForDrawing('/?fixtures&atmosphere=0&example=shapes', { touch, flat: false })

  await page.waitForTimeout(1500)
  const { client, drag: dragAlong } = await pointerTools(page, touch)
  const drag = (from, to) => dragAlong(from, lineBetween(from, to))
  const result = { check: `mesh editing, ${name}`, errors }

  await page.evaluate(() => {
    window.drawUpdates = 0
    window.draw.addEventListener('update', () => window.drawUpdates++)
    window.draw.setMode('select')
  })
  await page.evaluate(() => window.setExampleDetailsHidden(true))
  // Closer, seen from the south-west, then the middle of the box's top (its first face) where it is drawn.
  await page.evaluate(() => {
    const positions = window.draw.getFeature('box').geometry.coordinates.flat(2)
    const longitudeDegrees = positions.reduce((sum, position) => sum + position[0], 0) / positions.length
    const latitudeDegrees = positions.reduce((sum, position) => sum + position[1], 0) / positions.length

    window.earth.camera.jumpTo({ center: [longitudeDegrees, latitudeDegrees], distanceMeters: 14_000, headingDegrees: 35, pitchDegrees: -40 })
  })
  await page.waitForTimeout(500)
  await idle()
  await page.waitForTimeout(1000)
  const top = await page.evaluate(() => {
    const ring = window.draw.getFeature('box').geometry.coordinates[0][0].slice(0, -1)
    const mean = index => ring.reduce((sum, position) => sum + position[index], 0) / ring.length
    const { xPixels, yPixels } = window.earth.project([mean(0), mean(1), mean(2)])

    return { x: xPixels, y: yPixels }
  })

  if (touch) {
    // Two taps 100 ms apart by their timestamps: on SwiftShader each `touchscreen.tap` waits for a slow frame, too long for a double tap.
    const now = Date.now() / 1000

    for (const offset of [0, 0.1]) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: top.x, y: top.y, id: 1 }], timestamp: now + offset })
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: now + offset + 0.03 })
    }
  } else await page.mouse.dblclick(top.x, top.y)

  await page.waitForTimeout(500)
  const before = await measureMesh(page)

  result.entered = before
  writeFileSync(new URL(`mesh-editing-${name.replaceAll(' ', '-')}-face.png`, OUT), await page.screenshot())
  // The top's arrow, dragged 40 px further up the screen.
  if (before.handle !== null) await drag(before.handle, { x: before.handle.x, y: before.handle.y - 40 })

  const pulled = await measureMesh(page)

  result.pull = { before, after: pulled, updates: pulled.updates - before.updates }
  if (touch) {
    await page.waitForTimeout(500)
    await page.evaluate(() => window.draw.extrude())
  } else {
    // The toolbar's Extrude button, built on `state.canExtrude` and `draw.extrude()`.
    await page.evaluate(() => window.setExampleDetailsHidden(false))
    await page.getByRole('button', { name: 'Extrude' }).click()
    await page.evaluate(() => window.setExampleDetailsHidden(true))
  }

  await page.waitForTimeout(500)
  const extruded = await measureMesh(page)

  result.extrude = { before: pulled, after: extruded, updates: extruded.updates - pulled.updates }
  writeFileSync(new URL(`mesh-editing-${name.replaceAll(' ', '-')}.png`, OUT), await page.screenshot())
  result.solids = await page.evaluate(() => ({ stored: window.draw.inspect().solids, inScene: window.earth.getObjectByName('DrawSolids').children.length }))
  await page.close()
  results.push(result)
}
