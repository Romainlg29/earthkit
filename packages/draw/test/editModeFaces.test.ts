import type { LineString, MultiPolygon, Polygon, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { indexMesh, meshFromIndexed } from '../src/mesh.js'
import { moveMeshVertices } from '../src/meshEditing.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import type { DrawFeature } from '../src/types.js'
import { altitudes, at, box, createContext, drag, northUp, pointer, road, shift, slanted, square, tapAt } from './helpers/editingHelpers.js'

describe('select mode, edit mode, picking and extruding faces', () => {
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

describe('select mode, edit mode, edges hidden from the camera', () => {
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

describe('select mode, edit mode, edge drags and polygon prisms', () => {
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

describe('select mode, edit mode, extruding a line into a wall', () => {
  it('extrudes a line into a wall with A then E, its top edges picked, and those up again into a taller wall', () => {
    const { context, store, events } = slanted([road()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['road'])
    mode.setEditingVertices(true)
    mode.setElementMode('edge')
    expect(mode.canExtrude).toBe(false) // nothing picked
    expect(mode.keyDown({ key: 'a' } as KeyboardEvent)).toBe(true)
    expect(mode.canExtrude).toBe(true)
    expect(mode.keyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
    expect(events).toEqual(['update road'])
    const wall = store.get('road')!

    expect(wall.geometry.type).toBe('MultiPolygon')
    expect((wall.geometry as MultiPolygon).coordinates).toHaveLength(3)
    const height = Math.max(...altitudes(wall))

    expect(height).toBeGreaterThan(1000) // half the gizmo's arrow
    expect(Math.min(...altitudes(wall))).toBe(0)
    // The top edges stay picked, with the move gizmo over them; E again grows the wall up from them.
    expect(mode.pickedElementCount).toBe(3)
    expect(mode.gizmoHandles().some(handle => handle.handle === 'move-z')).toBe(true)
    expect(mode.extrude(height)).toBe(true)
    const taller = store.get('road')!

    expect((taller.geometry as MultiPolygon).coordinates).toHaveLength(6)
    expect(Math.max(...altitudes(taller))).toBeCloseTo(2 * height, 0)
    expect(mode.extrude(-10)).toBe(true) // a mesh's edges extrude down too
    mode.undo()
    mode.undo()
    expect(store.get('road')).toBe(wall)
    mode.undo()
    expect(store.get('road')).toEqual(road())
  })
})

describe('select mode, edit mode, prisms from picked edges and regions', () => {
  it('pulls a polygon whose every edge is picked into a prism, and extrudes two faces of a box as one region', () => {
    const { context, store } = slanted([
      {
        ...square(),
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [0.2, 0.2],
              [0.8, 0.2],
              [0.8, 0.8],
              [0.2, 0.8],
              [0.2, 0.2],
            ],
          ],
        },
      },
      box(),
    ])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    mode.setElementMode('edge')
    mode.selectAllElements()
    expect(mode.extrude(-5)).toBe(false) // a prism only grows up
    expect(mode.extrude(500)).toBe(true)
    const prism = store.get('square')!

    expect((prism.geometry as MultiPolygon).coordinates).toHaveLength(6)
    expect(Math.max(...altitudes(prism))).toBeCloseTo(500, 6)
    expect(mode.pickedElementCount).toBe(4) // the top's edges
    // A box: every vertex picked is every face, pointing every way: nothing to extrude.
    mode.setSelection(['box'])
    mode.setEditingVertices(true)
    mode.setElementMode('vertex')
    mode.selectAllElements()
    expect(mode.canExtrude).toBe(false)
    // Its top and its south wall, as one region: six walls around their outline.
    mode.setElementMode('face')
    tapAt(mode, at(50 + 15, -50 - 30)) // the top's middle, 30 km up
    tapAt(mode, shift(50 + 7.5, -20 - 15)) // the south wall's middle
    expect(mode.pickedElementCount).toBe(2)
    expect(mode.extrude(1000)).toBe(true)
    expect((store.get('box')!.geometry as MultiPolygon).coordinates).toHaveLength(12)
    expect(mode.pickedElementCount).toBe(2)
  })
})

describe('select mode, edit mode, walls joined at a vertex', () => {
  it('keeps a wall joined where its line comes back to a vertex, and stands vertices without an altitude on the terrain', () => {
    const loop: DrawFeature<LineString> = {
      type: 'Feature',
      id: 'loop',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [0.2, 0.2],
          [0.8, 0.2, 500],
          [0.8, 0.8],
          [0.2, 0.2],
        ],
      },
    }
    const { context, store } = slanted([loop])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['loop'])
    mode.setEditingVertices(true)
    mode.selectAllElements()
    expect(mode.extrude(100)).toBe(true)
    const wall = (store.get('loop')!.geometry as MultiPolygon).coordinates

    expect(wall).toHaveLength(3)
    // Three corners, each once at the bottom and once on top.
    expect(mode.selectAllElements()).toBe(true)
    expect(mode.pickedElementCount).toBe(6)
    expect(
      [
        ...new Set(
          wall
            .flat(2)
            .filter(position => position[0] === 0.8 && position[1] === 0.8)
            .map(position => position[2]),
        ),
      ].sort((left, right) => left! - right!),
    ).toEqual([0, 100])
  })
})
