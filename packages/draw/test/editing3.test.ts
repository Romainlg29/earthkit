import type { LineString, MultiPolygon, Polygon, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { indexMesh, meshFromIndexed } from '../src/mesh.js'
import { moveMeshVertices } from '../src/meshEditing.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import type { DrawFeature } from '../src/types.js'
import { square, createContext, pointer, box, northUp, at, drag, altitudes, slanted, shift, tapAt, road } from './helpers/editingHelpers.js'

describe('select mode (11 of 12)', () => {
  it('draws, hits and drags the vertices of a feature in the air at their altitude, keeping it', () => {
    // A slab 50 km up: drawn 50 px above its footprint.
    const slab: DrawFeature = {
      ...square(),
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0, 50_000],
            [1, 0, 50_000],
            [1, 1, 50_000],
            [0, 1, 50_000],
            [0, 0, 50_000],
          ],
        ],
      },
    }
    const { context, store } = createContext([slab])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    const content = { features: [], lines: [], handles: [] as Array<{ heightMeters?: number }> }

    mode.overlay(content as never)
    expect(content.handles.every(handle => handle.heightMeters === 50_000)).toBe(true)
    expect(mode.pointerDown(pointer(100, 100))).toBe(false) // its footprint's corner, where nothing is drawn
    expect(mode.pointerDown(pointer(100, 50))).toBe(true)
    // The pointer over the ground at (150, 80): the vertex goes where it is under it 50 km up.
    mode.pointerMove(pointer(130, 60))
    mode.pointerMove(pointer(150, 80))
    mode.pointerUp(pointer(150, 80))
    const moved = (store.get('square')!.geometry as Polygon).coordinates[0]![2]!

    expect(moved[0]).toBeCloseTo(1.5, 6)
    expect(moved[1]).toBeCloseTo(1.3, 6)
    expect(moved[2]).toBe(50_000)
    // A midpoint inserts a vertex at its altitude, under the pointer.
    expect(mode.pointerDown(pointer(50, -50))).toBe(true)
    mode.pointerMove(pointer(50, -80))
    mode.pointerUp(pointer(50, -80))
    const inserted = (store.get('square')!.geometry as Polygon).coordinates[0]![1]!

    expect(inserted[1]).toBeCloseTo(-0.3, 6)
    expect(inserted[2]).toBe(50_000)
  })
})

describe('select mode (12 of 12)', () => {
  it('ends the vertex editing when the selection empties, by deletion or elsewhere', () => {
    const { context, store } = createContext([square(), { ...square(), id: 'other' }])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    // Edit mode never deletes the whole feature: out of it, Delete does.
    expect(mode.deleteSelection()).toBe(false)
    mode.setEditingVertices(false)
    expect(mode.deleteSelection()).toBe(true)
    expect(mode.editingVertices).toBe(false)
    mode.setSelection(['other'])
    mode.setEditingVertices(true)
    store.remove(['other'])
    expect(mode.status().editingVertices).toBe(false)
    expect(mode.editingVertices).toBe(false)
  })
})

describe('select mode, edit mode (1 of 11)', () => {
  it('double tap on a face picks it; its arrow pulls the box taller in one update, and undo takes it back', () => {
    const { context, store, events } = northUp([box()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(at(50, -80)) // the top, 30 px above its footprint
    mode.click(at(50, -80))
    expect(mode.editingVertices).toBe(true)
    expect(mode.elementMode).toBe('face')
    expect(mode.inspect()).toMatchObject({ picked: { featureId: 'box', kind: 'face', index: 0 } })
    const handle = mode.pushPullHandle()!

    expect(handle.x).toBeCloseTo(50, 0)
    expect(handle.y).toBeLessThan(-80) // up the screen from the top's middle
    // The top's arrow is about 69 km long (80 px): 20 px further up is about 17 km taller.
    drag(mode, handle, { x: handle.x, y: handle.y - 20 })
    expect(events).toEqual(['update box'])
    const pulled = store.get('box')!

    expect(Math.max(...altitudes(pulled))).toBeGreaterThan(45_000)
    expect(Math.min(...altitudes(pulled))).toBeCloseTo(0, 6)
    expect((pulled.geometry as MultiPolygon).coordinates).toHaveLength(6)
    expect(mode.inspect()).toMatchObject({ picked: { featureId: 'box', kind: 'face', index: 0 } })
    mode.undo()
    expect(Math.max(...altitudes(store.get('box')!))).toBeCloseTo(30_000, 6)
  })
  it('extrudes the picked face with E (one update, the new face picked) and from code', () => {
    const { context, store, events } = northUp([box()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['box'])
    mode.setElementMode('face')
    expect(mode.extrude()).toBe(false) // nothing picked
    expect(mode.keyDown({ key: 'Tab' } as KeyboardEvent)).toBe(true)
    expect(mode.editingVertices).toBe(true)
    expect(mode.pointerDown(at(50, -80))).toBe(true)
    mode.pointerUp(at(50, -80))
    expect(mode.status().canExtrude).toBe(true)
    expect(mode.keyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
    expect(events).toEqual(['update box'])
    const extruded = store.get('box')!

    expect((extruded.geometry as MultiPolygon).coordinates).toHaveLength(10)
    // Half the arrow's length, about 35 km.
    expect(Math.max(...altitudes(extruded))).toBeGreaterThan(55_000)
    expect(mode.extrude(1000)).toBe(true)
    expect((store.get('box')!.geometry as MultiPolygon).coordinates).toHaveLength(14)
    expect(() => mode.extrude(0)).toThrow(/other than 0/)
    // A picked face is never deleted, nor its feature.
    expect(mode.deleteSelection()).toBe(false)
    expect(store.has('box')).toBe(true)
    expect(mode.keyDown({ key: 'Tab' } as KeyboardEvent)).toBe(true)
    expect(mode.editingVertices).toBe(false)
  })
})

describe('select mode, edit mode (2 of 11)', () => {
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

describe('select mode, edit mode (3 of 11)', () => {
  it('never shows nor picks an edge that only faces turned away from the camera hold', () => {
    class Probe extends SelectMode {
      visibleEdges(feature: DrawFeature) {
        const elements = this.elementsOf(feature)!
        const screens = this.screensOf(feature, elements)

        return elements.edges
          .filter((_edge, index) => screens.visibleEdges[index] === 1)
          .map(([from, to]) => [elements.positions[from]!, elements.positions[to]!])
      }
    }

    // A box with its north-east bottom corner raised 5 km: its bottom splits into two triangles along a diagonal.
    const mesh = indexMesh(box().geometry)
    const corner = mesh.vertices.findIndex(position => position[0] === 0.8 && position[1] === 0.8 && position[2] === 0)
    const bent: DrawFeature = { ...box(), geometry: meshFromIndexed(moveMeshVertices(mesh, [corner], [0, 0, 5000])) }
    // Seen from the south-west and above: the south and west walls face the camera, so both ends of the diagonal show.
    const { context } = northUp([bent])

    context.projectAtHeight = ([longitude, latitude], heightMeters) => ({ x: longitude * 100 - latitude * 40, y: -latitude * 100 - heightMeters / 1000 })
    const mode = new Probe()

    mode.enter(context)
    mode.setSelection(['box'])
    mode.setEditingVertices(true)
    mode.setElementMode('edge')
    const isDiagonal = ([first, second]: Position[]) => Math.abs(first![0]! - second![0]!) > 0.5 && Math.abs(first![1]! - second![1]!) > 0.5

    expect(mode.visibleEdges(bent).some(edge => isDiagonal(edge))).toBe(false)
    expect(mode.visibleEdges(bent).length).toBeGreaterThan(0)
    // A tap on it, a quarter along from the south-east corner, on the south wall away from its edges, picks nothing.
    mode.pointerDown(at(51, -35))
    mode.pointerUp(at(51, -35))
    expect(mode.inspect()).toMatchObject({ picked: null })
    const content = { features: [], lines: [] as Array<{ positions: number[][] }>, handles: [], polygons: [] }

    mode.overlay(content as never)
    expect(
      content.lines.some(
        line =>
          line.positions.length === 2 &&
          Math.abs(line.positions[0]![0]! - line.positions[1]![0]!) > 0.5 &&
          Math.abs(line.positions[0]![1]! - line.positions[1]![1]!) > 0.5,
      ),
    ).toBe(false)
  })
})

describe('select mode, edit mode (4 of 11)', () => {
  it('drops a drag when the element mode changes during it, so its release picks nothing', () => {
    const { context, store, events } = northUp([box()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['box'])
    mode.setEditingVertices(true)
    // A press on the top's south-west corner, moved, then the mode switched to faces before the release.
    expect(mode.pointerDown(at(20, -50))).toBe(true)
    mode.pointerMove(at(25, -50))
    mode.setElementMode('face')
    mode.pointerMove(at(30, -50))
    mode.pointerUp(at(30, -50))
    expect(events).toEqual([])
    expect(mode.inspect()).toMatchObject({ picked: null, drag: null, elementMode: 'face' })
    expect(Math.max(...altitudes(store.get('box')!))).toBe(30_000)
  })
  it('drags an edge of a polygon, moving both its ends, and pulls a picked polygon face up into a prism', () => {
    const { context, store, events } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    mode.setElementMode('edge')
    // The east edge, from (1, 0) to (1, 1).
    expect(mode.pointerDown(pointer(100, 50))).toBe(true)
    mode.pointerMove(pointer(115, 50))
    mode.pointerMove(pointer(130, 50))
    mode.pointerUp(pointer(130, 50))
    const ring = (store.get('square')!.geometry as Polygon).coordinates[0]!

    expect(ring[1]![0]).toBeCloseTo(1.3, 3)
    expect(ring[2]![0]).toBeCloseTo(1.3, 3)
    expect(ring[0]).toEqual([0, 0])
    expect(events).toEqual(['update square'])
    mode.setElementMode('face')
    mode.pointerDown(pointer(50, 50))
    mode.pointerUp(pointer(50, 50))
    expect(mode.canExtrude).toBe(true)
    expect(mode.extrude(500)).toBe(true)
    const prism = store.get('square')!

    expect(prism.geometry.type).toBe('MultiPolygon')
    expect((prism.geometry as MultiPolygon).coordinates).toHaveLength(6)
    expect(Math.max(...altitudes(prism))).toBeCloseTo(500, 6)
    expect(mode.inspect()).toMatchObject({ picked: { kind: 'face', index: 0 }, elementMode: 'face' })
  })
})

describe('select mode, edit mode (5 of 11)', () => {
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
