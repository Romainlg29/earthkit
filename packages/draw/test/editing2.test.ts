import type { LineString, MultiPolygon, Polygon } from 'geojson'
import { describe, expect, it } from 'vitest'

import { featureVertices } from '../src/editing.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import { createCircle, createSphere } from '../src/shapes.js'
import { featureCenter } from '../src/transform.js'
import type { DrawFeature } from '../src/types.js'
import { square, line, createContext, pointer } from './helpers/editingHelpers.js'

describe('select mode (4 of 12)', () => {
  it('tests every feature when a tap in a tilted view found none near the tapped ground', () => {
    // A view squashed 3 times north-south: tilted. A ridge trail 2° north is drawn 6 px from the tap.
    const ridge: DrawFeature<LineString> = {
      ...line(),
      id: 'ridge',
      geometry: {
        type: 'LineString',
        coordinates: [
          [-1, 2],
          [1, 2],
        ],
      },
    }
    const { context } = createContext([ridge])

    context.project = ([longitude, latitude]) => ({ x: longitude * 100, y: latitude * 3 })
    const mode = new SelectMode()

    mode.enter(context)
    // The ray hits the ground far beyond the ridge, as past a crest.
    mode.click({ ...pointer(0, 0, 'mouse'), geographic: [0, -40, 0] })
    expect(mode.selectedFeatureIds()).toEqual(['ridge'])
  })
  it('selects the polygon that contains a tap over a neighbour whose edge is near', () => {
    const left = square()
    const right: DrawFeature<Polygon> = {
      ...square(),
      id: 'right',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [1, 0],
            [2, 0],
            [2, 1],
            [1, 1],
            [1, 0],
          ],
        ],
      },
    }
    const { context } = createContext([right, left])
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(pointer(110, 50)) // 10 px inside the right one, within a finger's reach of the left one's edge
    expect(mode.selectedFeatureIds()).toEqual(['right'])
  })
})

describe('select mode (5 of 12)', () => {
  it('selects a point inside the selected polygon with a tap on it', () => {
    const { context } = createContext([square(), { type: 'Feature', id: 'well', properties: {}, geometry: { type: 'Point', coordinates: [0.5, 0.5] } }])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    expect(mode.pointerDown(pointer(52, 50))).toBe(true) // a press inside the selection may be a drag
    mode.pointerUp(pointer(52, 50))
    expect(mode.selectedFeatureIds()).toEqual(['well'])
  })
  it('forgets the picked vertex and the undo history when the feature changes elsewhere, and drops a drag on it', () => {
    const { context, store } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    mode.pointerDown(pointer(50, 0)) // insert a vertex: one edit to undo
    mode.pointerUp(pointer(50, 0))
    mode.pointerDown(pointer(100, 100))
    mode.pointerUp(pointer(100, 100))
    expect(mode.status().canUndo).toBe(true)
    store.set([square()]) // replaced by the app
    expect(mode.status().canUndo).toBe(false)
    // The pick was on the old version, so it is gone: Delete removes nothing, never another vertex (nor the feature
    // in edit mode).
    expect(mode.inspect()).toMatchObject({ picked: null, pickedElements: [] })
    expect(mode.deleteSelection()).toBe(false)
    expect((store.get('square')!.geometry as Polygon).coordinates[0]).toHaveLength(5)
    mode.pointerDown(pointer(100, 100))
    store.set([{ ...square(), properties: { name: 'renamed' } }])
    mode.pointerMove(pointer(150, 150))
    mode.pointerUp(pointer(150, 150))
    expect((store.get('square')!.geometry as Polygon).coordinates[0]![2]).toEqual([1, 1])
    expect(store.get('square')!.properties).toEqual({ name: 'renamed' })
  })
  it('leaves presses off the selection to the camera, so one finger still pans', () => {
    const { context } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    expect(mode.pointerDown(pointer(50, 50))).toBe(false) // nothing selected yet
    mode.setSelection(['square'])
    expect(mode.pointerDown(pointer(300, 300))).toBe(false)
  })
})

describe('select mode (6 of 12)', () => {
  it('drags a vertex, firing one update on release, and undoes it', () => {
    const { context, store, events } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    expect(mode.pointerDown(pointer(100, 100))).toBe(true)
    mode.pointerMove(pointer(120, 110))
    mode.pointerMove(pointer(150, 150))
    expect(events).toEqual([]) // drawn live meanwhile
    expect(mode.liveFeatureIds()).toEqual(['square'])
    mode.pointerUp(pointer(150, 150))
    expect(events).toEqual(['update square'])
    expect((store.get('square')!.geometry as Polygon).coordinates[0]![2]).toEqual([1.5, 1.5])
    expect(mode.status().canUndo).toBe(true)
    mode.undo()
    expect((store.get('square')!.geometry as Polygon).coordinates[0]![2]).toEqual([1, 1])
  })
  it('inserts a vertex with a tap on a midpoint, and deletes a picked vertex', () => {
    const { context, store } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    mode.pointerDown(pointer(50, 0))
    mode.pointerUp(pointer(50, 0))
    expect(featureVertices(store.get('square')!)).toHaveLength(5)
    // A tap on a vertex picks it; Delete removes it.
    mode.pointerDown(pointer(100, 100))
    mode.pointerUp(pointer(100, 100))
    expect(mode.keyDown({ key: 'Delete' } as KeyboardEvent)).toBe(true)
    expect(featureVertices(store.get('square')!).map(vertex => vertex.position)).toEqual([
      [0, 0],
      [0.5, 0],
      [1, 0],
      [0, 1],
    ])
  })
})

describe('select mode (7 of 12)', () => {
  it('moves a whole feature by dragging inside it, and deletes the selection', () => {
    const { context, store, events } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    expect(mode.pointerDown(pointer(30, 40))).toBe(true) // inside, off the gizmo's knob in the middle
    mode.pointerMove(pointer(230, 40))
    mode.pointerUp(pointer(230, 40))
    const ring = (store.get('square')!.geometry as Polygon).coordinates[0]!

    expect(ring[0]![0]).toBeCloseTo(2, 2)
    expect(mode.deleteSelection()).toBe(true)
    expect(store.has('square')).toBe(false)
    expect(events).toEqual(['update square', 'delete square'])
    mode.undo()
    expect(store.has('square')).toBe(true)
    expect(events.at(-1)).toBe('create square')
  })
  it('moves sphere meshes whole with the gizmo, and a double tap edits their faces', () => {
    const sphere = { ...createSphere([0.5, 0.5], 20_000), id: 'ball' } as DrawFeature
    const { context, store } = createContext([sphere])
    const mode = new SelectMode()

    mode.enter(context)
    // Drawn where it stands: its center 20 km up, 20 px above its foot.
    mode.click(pointer(50, 30))
    expect(mode.selectedFeatureIds()).toEqual(['ball'])
    const content = { features: [], lines: [], handles: [] }

    mode.overlay(content)
    // The gizmo's handles: three scale cubes, the center ring and the outer ring (its arrows and arcs are lines).
    expect(content.handles).toHaveLength(3 + 2)
    // A second tap at once, a double tap: edit mode, picking the face under it.
    mode.click(pointer(50, 30))
    expect(mode.editingVertices).toBe(true)
    expect(mode.elementMode).toBe('face')
    expect(mode.canExtrude).toBe(true)
    mode.setEditingVertices(false)
    expect(mode.pointerDown(pointer(50, 30))).toBe(true)
    mode.pointerMove(pointer(150, 30))
    mode.pointerUp(pointer(150, 30))
    const moved = store.get('ball')!

    expect(featureCenter(moved)[0]).toBeCloseTo(1.5, 2)
    expect((moved.geometry as MultiPolygon).coordinates).toHaveLength((sphere.geometry as MultiPolygon).coordinates.length)
  })
})

describe('select mode (8 of 12)', () => {
  it('cancels a drag with pointerCancel (a second finger) without changing the feature', () => {
    const { context, store, events } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    mode.pointerDown(pointer(100, 100))
    mode.pointerMove(pointer(150, 150))
    mode.pointerCancel()
    mode.pointerUp(pointer(150, 150))
    expect(events).toEqual([])
    expect((store.get('square')!.geometry as Polygon).coordinates[0]![2]).toEqual([1, 1])
  })
})

describe('select mode (9 of 12)', () => {
  it('shows the gizmo first, vertex handles after a second tap, and the gizmo again after a tap on the empty map', () => {
    const { context } = createContext([
      square(),
      {
        ...square(),
        id: 'other',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [2, 0],
              [3, 0],
              [3, 1],
              [2, 1],
              [2, 0],
            ],
          ],
        },
      },
    ])
    const mode = new SelectMode()

    mode.enter(context)
    const handles = () => {
      const content = { features: [], lines: [], handles: [] as unknown[] }

      mode.overlay(content as never)

      return content.handles.length
    }

    mode.click(pointer(30, 70))
    expect(mode.selectedFeatureIds()).toEqual(['square'])
    expect(mode.editingVertices).toBe(false)
    expect(handles()).toBe(3 + 2) // the gizmo's scale cubes, center ring and outer ring
    // A tap (no drag) on the selected feature: vertex handles and midpoints instead.
    expect(mode.pointerDown(pointer(30, 70))).toBe(true)
    mode.pointerUp(pointer(30, 70))
    expect(mode.editingVertices).toBe(true)
    expect(mode.status().editingVertices).toBe(true)
    expect(handles()).toBe(4 + 4)
    // Again: still editing (a tap off its handles picks nothing).
    mode.pointerDown(pointer(30, 70))
    mode.pointerUp(pointer(30, 70))
    expect(mode.editingVertices).toBe(true)
    // Another feature starts with the gizmo again.
    mode.click(pointer(250, 50))
    expect(mode.selectedFeatureIds()).toEqual(['other'])
    expect(mode.editingVertices).toBe(false)
    // The empty map leaves edit mode first, keeping the selection, then clears it.
    mode.setEditingVertices(true)
    mode.click(pointer(500, 500))
    expect(mode.selectedFeatureIds()).toEqual(['other'])
    expect(mode.editingVertices).toBe(false)
    mode.click(pointer(500, 500))
    expect(mode.selectedFeatureIds()).toEqual([])
    // A tap on the gizmo's center ring over a flat shape is a tap on the shape; Escape steps back to the gizmo first.
    mode.setSelection(['square'])
    expect(mode.pointerDown(pointer(50, 50))).toBe(true)
    mode.pointerUp(pointer(50, 50))
    expect(mode.editingVertices).toBe(true)
    expect(mode.keyDown({ key: 'Escape' } as KeyboardEvent)).toBe(true)
    expect(mode.editingVertices).toBe(false)
    expect(mode.selectedFeatureIds()).toEqual(['square'])
  })
})

describe('select mode (10 of 12)', () => {
  it('keeps the gizmo with editVertices: false, and edits the vertices of shapes, which are plain polygons', () => {
    const circle = { ...createCircle([0.5, 0.5], 20_000, { steps: 8 }), id: 'c' } as DrawFeature
    const { context, store } = createContext([circle])
    const locked = new SelectMode({ editVertices: false })

    locked.enter(context)
    locked.setSelection(['c'])
    locked.setEditingVertices(true)
    expect(locked.editingVertices).toBe(false)
    locked.exit()
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['c'])
    mode.setEditingVertices(true)
    const first = (store.get('c')!.geometry as Polygon).coordinates[0]![0]!
    const [x, y] = [first[0]! * 100, first[1]! * 100]

    expect(mode.pointerDown(pointer(x, y))).toBe(true)
    mode.pointerMove(pointer(x + 30, y))
    mode.pointerUp(pointer(x + 30, y))
    expect((store.get('c')!.geometry as Polygon).coordinates[0]![0]![0]).toBeCloseTo(first[0]! + 0.3, 6)
  })
})
