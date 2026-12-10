import type { LineString, MultiPolygon } from 'geojson'
import { describe, expect, it } from 'vitest'

import { SelectMode } from '../src/modes/SelectMode.js'
import { altitudes, at, box, drag, northUp, road, shift, slanted, tapAt } from './helpers/editingHelpers.js'

describe('select mode, edit mode, dragging mesh vertices level', () => {
  it('drags a mesh vertex level, moving it in every face that shares it', () => {
    const { context, store, events } = northUp([box()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['box'])
    mode.setEditingVertices(true)
    expect(mode.keyDown({ key: '1' } as KeyboardEvent)).toBe(true)
    // The top's south-west corner, 30 km up.
    const content = { features: [], lines: [], handles: [] as Array<{ position: number[] }> }

    mode.overlay(content as never)
    expect(content.handles.length).toBeGreaterThan(0)
    drag(mode, { x: 20, y: -50 }, { x: 30, y: -50 })
    expect(events).toEqual(['update box'])
    const positions = (store.get('box')!.geometry as MultiPolygon).coordinates.flat(2)

    expect(positions.some(position => position[0] === 0.2 && position[1] === 0.2 && position[2] === 30_000)).toBe(false)
    const moved = positions.filter(position => Math.abs(position[0]! - 0.3) < 1e-6 && Math.abs(position[1]! - 0.2) < 1e-6)

    expect(moved.length).toBeGreaterThanOrEqual(3)
    expect(moved.every(position => Math.abs(position[2]! - 30_000) < 1e-3)).toBe(true)
  })
  it('survives undo after hovering an element the restored version lacks, and an app replacing the mesh', () => {
    const { context, store } = northUp([box()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(at(50, -80))
    mode.click(at(50, -80))
    expect(mode.extrude(35_000)).toBe(true)
    mode.setElementMode('edge')
    // An edge of the new top (65 km up), whose vertices the box before the extrusion does not have.
    mode.hover(at(50, -85))
    const overlay = () => mode.overlay({ features: [], lines: [], handles: [], polygons: [] })

    expect(overlay).not.toThrow()
    mode.undo()
    expect((store.get('box')!.geometry as MultiPolygon).coordinates).toHaveLength(6)
    expect(overlay).not.toThrow()
    // Again, the smaller mesh coming from the app.
    expect(mode.extrude(35_000)).toBe(false) // nothing picked after undo
    mode.setElementMode('face')
    mode.pointerDown(at(50, -80))
    mode.pointerUp(at(50, -80))
    mode.extrude(35_000)
    mode.setElementMode('vertex')
    mode.hover(at(20, -85))
    store.set([box()])
    expect(overlay).not.toThrow()
  })
})

describe('select mode, edit mode, picking several vertices', () => {
  it('picks several vertices with Shift, all with A, none with Alt+A, and deletes the picked ones', () => {
    const { context, store, events } = slanted([road()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['road'])
    mode.setEditingVertices(true)
    tapAt(mode, at(20, -20))
    tapAt(mode, shift(50, -20))
    expect(mode.status().pickedElementCount).toBe(2)
    tapAt(mode, shift(20, -20)) // again: taken away
    expect(mode.inspect()).toMatchObject({ pickedElements: [{ kind: 'vertex', index: 1 }] })
    tapAt(mode, at(80, -20)) // without Shift: that one alone
    expect(mode.inspect()).toMatchObject({ pickedElements: [{ kind: 'vertex', index: 2 }] })
    expect(mode.keyDown({ key: 'a' } as KeyboardEvent)).toBe(true)
    expect(mode.pickedElementCount).toBe(4)
    expect(mode.keyDown({ key: 'å', code: 'KeyA', altKey: true } as KeyboardEvent)).toBe(true)
    expect(mode.pickedElementCount).toBe(0)
    tapAt(mode, at(20, -20))
    tapAt(mode, shift(80, -50))
    expect(mode.deleteSelection()).toBe(true)
    expect((store.get('road')!.geometry as LineString).coordinates).toEqual([
      [0.5, 0.2],
      [0.8, 0.2],
    ])
    expect(events).toEqual(['update road'])
    mode.undo()
    expect(store.get('road')).toEqual(road())
  })
})

describe('select mode, edit mode, moving a picked vertex of a line', () => {
  it('moves one picked vertex of a draped line straight up with the gizmo, the line getting altitudes', () => {
    const { context, store, events } = slanted([road()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['road'])
    mode.setEditingVertices(true)
    expect(mode.gizmoHandles()).toEqual([]) // nothing picked: no gizmo in edit mode
    tapAt(mode, at(50, -20))
    const handles = mode.gizmoHandles()

    // Move handles only, over the picked vertex.
    expect(handles.every(handle => handle.handle.startsWith('move-'))).toBe(true)
    const up = handles.find(handle => handle.handle === 'move-z')!
    const free = handles.find(handle => handle.handle === 'move-free')!

    expect(free.x).toBeCloseTo(50, 3)
    expect(free.y).toBeCloseTo(-20, 3)
    // 20 px further along the up arrow (as drawn: up and right) is about 20 km up.
    const along = { x: up.x - free.x, y: up.y - free.y }
    const length = Math.hypot(along.x, along.y)

    drag(mode, up, { x: up.x + (along.x / length) * 20, y: up.y + (along.y / length) * 20 })
    expect(events).toEqual(['update road'])
    const coordinates = (store.get('road')!.geometry as LineString).coordinates

    expect(coordinates[1]![0]).toBeCloseTo(0.5, 6)
    expect(coordinates[1]![1]).toBeCloseTo(0.2, 6)
    expect(coordinates[1]![2]).toBeGreaterThan(15_000)
    expect(coordinates.filter((_coordinate, index) => index !== 1).map(position => position[2])).toEqual([0, 0, 0])
    // Still picked, its gizmo up there with it.
    expect(mode.inspect()).toMatchObject({ pickedElements: [{ kind: 'vertex', index: 1 }] })
    expect(mode.gizmoHandles().find(handle => handle.handle === 'move-free')!.y).toBeLessThan(-30)
    // G moves it from the keyboard; turning and scaling picked elements does not start.
    expect(mode.startTransform('rotate')).toBe(false)
    expect(mode.startTransform('move')).toBe(true)
  })
})

describe('select mode, edit mode, moving picked mesh vertices together', () => {
  it('moves every picked vertex of a mesh together: A, then the gizmo east, or a drag on one of them', () => {
    const { context, store, events } = slanted([box()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['box'])
    mode.setEditingVertices(true)
    expect(mode.selectAllElements()).toBe(true)
    expect(mode.pickedElementCount).toBe(8)
    const handles = mode.gizmoHandles()
    const east = handles.find(handle => handle.handle === 'move-x')!
    const free = handles.find(handle => handle.handle === 'move-free')!

    // 10 px east is 0.1°.
    drag(mode, east, { x: east.x + 10, y: east.y })
    expect(events).toEqual(['update box'])
    const longitudes = (store.get('box')!.geometry as MultiPolygon).coordinates.flat(2).map(position => position[0]!)

    expect(Math.min(...longitudes)).toBeCloseTo(0.3, 2)
    expect(Math.max(...longitudes)).toBeCloseTo(0.9, 2)
    // Moved in the gizmo's frame: a box 60 km wide keeps its altitudes within the Earth's curvature over 10 km.
    expect(Math.abs(Math.max(...altitudes(store.get('box')!)) - 30_000)).toBeLessThan(100)
    expect(free.x).toBeGreaterThan(0)
    // A drag on a picked vertex takes the others along.
    expect(mode.pickedElementCount).toBe(8)
    drag(mode, { x: 30 + 7.5, y: -20 - 15 }, { x: 30 + 7.5, y: -20 - 25 }) // the top's south-west corner, 30 km up
    expect(events).toEqual(['update box', 'update box'])
    const latitudes = (store.get('box')!.geometry as MultiPolygon).coordinates.flat(2).map(position => position[1]!)

    expect(Math.min(...latitudes)).toBeCloseTo(0.3, 2)
    expect((store.get('box')!.geometry as MultiPolygon).coordinates).toHaveLength(6)
  })
})

describe('select mode, edit mode, handles under a picked vertex', () => {
  it("leaves the vertices and midpoints under a picked vertex's gizmo to their own presses, and keeps the pick on a tap on it", () => {
    const { context, store } = slanted([road()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['road'])
    mode.setEditingVertices(true)
    tapAt(mode, at(50, -20))
    // The east arrow runs over the next vertex (80 px) and the midpoint before it (65 px).
    expect(mode.gizmoHandles().find(handle => handle.handle === 'move-x')!.x).toBeGreaterThan(80)
    const up = mode.gizmoHandles().find(handle => handle.handle === 'move-z')!

    tapAt(mode, at(up.x, up.y)) // a tap on the gizmo, no drag: still picked
    expect(mode.inspect()).toMatchObject({ pickedElements: [{ kind: 'vertex', index: 1 }] })
    tapAt(mode, at(80, -20)) // the next vertex: picked, nothing moved
    expect(mode.inspect()).toMatchObject({ pickedElements: [{ kind: 'vertex', index: 2 }] })
    expect(store.get('road')).toEqual(road())
    tapAt(mode, at(50, -20))
    tapAt(mode, at(65, -20)) // the midpoint: a vertex inserted there
    expect((store.get('road')!.geometry as LineString).coordinates).toHaveLength(5)
    // Alt+Q on an AZERTY keyboard (the key Alt+A is on QWERTY) is not Alt+A.
    expect(mode.keyDown({ key: 'q', code: 'KeyA', altKey: true } as KeyboardEvent)).toBe(false)
    expect(mode.pickedElementCount).toBe(1)
  })
})
