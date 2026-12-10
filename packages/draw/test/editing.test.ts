import type { LineString, MultiPolygon, Polygon, Position } from 'geojson'
import { describe, expect, it, vi } from 'vitest'

import {
  featureMidpoints,
  featureVertices,
  groundBox,
  groundBoxWithinReach,
  hitFeature,
  insertVertex,
  moveVertex,
  offsetVertices,
  removeVertex,
  translateFeature,
} from '../src/editing.js'
import { LocalFrame } from '../src/localFrame.js'
import { prismMesh } from '../src/mesh.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import { createCircle, createRectangle, createSphere } from '../src/shapes.js'
import { featureCenter } from '../src/transform.js'
import type { DrawFeature, DrawPointerEvent } from '../src/types.js'
import { distanceMeters, square, line, createContext, pointer } from './helpers/editingHelpers.js'

describe('editing helpers (1 of 5)', () => {
  it('lists vertices without the closing position, and the midpoints of every edge', () => {
    expect(featureVertices(square()).map(vertex => vertex.position)).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ])
    expect(featureMidpoints(square()).map(midpoint => midpoint.position)).toEqual([
      [0.5, 0],
      [1, 0.5],
      [0.5, 1],
      [0, 0.5],
    ])
    expect(featureMidpoints(line())).toEqual([{ path: { ring: 0, index: 1 }, position: [0.5, 0], heightMeters: 200 }])
  })
  it('moves the first vertex of a ring together with its closing position, keeping altitudes', () => {
    const moved = moveVertex(square(), { ring: 0, index: 0 }, [-0.5, -0.5])
    const ring = (moved.geometry as Polygon).coordinates[0]!

    expect(ring[0]).toEqual([-0.5, -0.5])
    expect(ring.at(-1)).toEqual([-0.5, -0.5])
    expect(moved.properties).toEqual({ name: 'field' })
    expect((moveVertex(line(), { ring: 0, index: 1 }, [2, 0]).geometry as LineString).coordinates[1]).toEqual([2, 0, 300])
  })
  it('inserts vertices (altitude between its neighbours) and removes them down to the minimum', () => {
    const inserted = insertVertex(line(), { ring: 0, index: 1 }, [0.5, 0.1])

    expect((inserted.geometry as LineString).coordinates).toEqual([
      [0, 0, 100],
      [0.5, 0.1, 200],
      [1, 0, 300],
    ])
    expect(removeVertex(line(), { ring: 0, index: 0 })).toBeNull()
    const triangle = removeVertex(square(), { ring: 0, index: 2 })!

    expect((triangle.geometry as Polygon).coordinates[0]).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [0, 0],
    ])
    expect(removeVertex(triangle, { ring: 0, index: 0 })).toBeNull()
  })
})

describe('editing helpers (2 of 5)', () => {
  it('moves a feature whole keeping its size in metres, and a mesh keeping its altitudes and faces', () => {
    const circle = { ...createCircle([6.6, 46.45], 1000, { steps: 16 }), id: 'c' } as DrawFeature
    const moved = translateFeature(circle, [6.6, 46.45], [8, 60])
    const center = featureCenter(moved)

    // The average of its vertices: within centimetres of where its center went.
    expect(center[0]).toBeCloseTo(8, 5)
    expect(center[1]).toBeCloseTo(60, 5)
    // Still 1 km round, though longitude degrees are much shorter at 60° N.
    for (const position of (moved.geometry as Polygon).coordinates[0]!) expect(distanceMeters(center, position)).toBeCloseTo(1000, 0)

    const box = { ...createRectangle([6.6, 46.45], 100, 200, { baseHeightMeters: 400, heightMeters: 30 }), id: 'b' } as DrawFeature<MultiPolygon>
    const carried = translateFeature(box, [6.6, 46.45], [7, 46]) as DrawFeature<MultiPolygon>

    expect(carried.geometry.coordinates).toHaveLength(6)
    expect(carried.geometry.coordinates.flat(2).map(position => position[2])).toEqual(box.geometry.coordinates.flat(2).map(position => position[2]))
    // Its vertices are shared by its faces, so they are not edited one by one here.
    expect(featureVertices(box)).toEqual([])
    expect(moveVertex(box, { ring: 0, index: 0 }, [7, 46])).toBe(box)
    expect(removeVertex(box, { ring: 0, index: 0 })).toBeNull()
  })
})

describe('editing helpers (3 of 5)', () => {
  it('hits solids where they are drawn: a slab at an altitude, and the walls of a box', () => {
    const project = (position: number[], above = 0) => ({ x: position[0]! * 100, y: position[1]! * 100 - ((position[2] ?? 0) + above) / 1000 })
    const at = (x: number, y: number) => ({ ground: [x / 100, y / 100] as [number, number], screen: { x, y }, tolerancePixels: 10, project })
    // A slab 50 km up (drawn 50 px higher than its footprint).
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

    expect(hitFeature(slab, at(50, 0))).toBe(0)
    expect(hitFeature(slab, at(50, 90))).toBeNull() // its footprint on the ground is not where it is drawn
    // A position without an altitude stands at the lowest given, where it is drawn, not on the ground.
    const partial: DrawFeature = {
      ...square(),
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0, 50_000],
            [1, 0, 50_000],
            [1, 1],
            [0, 1, 50_000],
            [0, 0, 50_000],
          ],
        ],
      },
    }

    expect(hitFeature(partial, at(95, 45))).toBe(0)
    expect(hitFeature(partial, at(95, 95))).toBeNull()
    // A box mesh 30 km tall: its front wall spans y 100 down to 70.
    const box: DrawFeature = { ...square(), geometry: prismMesh(square().geometry.coordinates as Position[][], 0, 30_000) }

    expect(hitFeature(box, at(50, 105 - 30))).toBe(0)
    expect(hitFeature(box, at(50, -25))).toBe(0) // the top, 30 px above the far edge
    expect(hitFeature(box, at(50, 50))).toBe(0)
    expect(hitFeature(box, at(105, 50))).toBeCloseTo(5) // near its right edges
    expect(hitFeature(box, at(150, 50))).toBeNull()
    expect(hitFeature(box, at(50, 120))).toBeNull() // below its foot
  })
})

describe('editing helpers (4 of 5)', () => {
  it('offsets picked vertices in a frame: across the terrain, or up giving every position an altitude', () => {
    const frame = new LocalFrame(0.5, 0.5, 0)
    const ground = (longitude: number) => longitude * 1000
    // East 1 km across the terrain: still draped, the others untouched.
    const east = offsetVertices(square(), [{ ring: 0, index: 1 }], [1000, 0, 0], frame, ground)
    const ring = (east.geometry as Polygon).coordinates[0]!

    expect(ring[1]).toHaveLength(2)
    expect(distanceMeters([1, 0], ring[1] as [number, number])).toBeCloseTo(1000, -1)
    expect(ring[0]).toEqual([0, 0])
    // Up 50 m: the picked corner stands 50 m over the terrain, the others on it, the ring still closed.
    const raised = (offsetVertices(square(), [{ ring: 0, index: 2 }], [0, 0, 50], frame, ground).geometry as Polygon).coordinates[0]!

    expect(raised.map(position => position[2])).toEqual([0, 1000, expect.closeTo(1050, 1), 0, 0])
    expect(raised[2]![0]).toBeCloseTo(1, 5) // straight up in the frame, 78 km away: within half a metre
    // A vertex at an altitude moves exactly; no offset changes nothing.
    const lifted = (offsetVertices(line(), [{ ring: 0, index: 0 }], [0, 0, -40], frame).geometry as LineString).coordinates

    expect(lifted[0]![2]).toBeCloseTo(60, 1)
    expect(lifted[1]).toEqual([1, 0, 300])
    expect(offsetVertices(square(), [{ ring: 0, index: 0 }], [0, 0, 0], frame)).toEqual(square())
  })
  it('moves vertices over the antimeridian without wrapping them to the other side', () => {
    const crossing: DrawFeature = {
      type: 'Feature',
      id: 'x',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [179, 0],
          [181, 0],
        ],
      },
    }

    expect((moveVertex(crossing, { ring: 0, index: 1 }, [-178.5, 0.5]).geometry as LineString).coordinates[1]).toEqual([181.5, 0.5])
    expect((insertVertex(crossing, { ring: 0, index: 1 }, [-179.9, 0]).geometry as LineString).coordinates[1]).toEqual([180.1, 0])
  })
})

describe('editing helpers (5 of 5)', () => {
  it('hits points and lines within the tolerance, polygons inside, sphere meshes inside their faces', () => {
    // Heights rise up the screen, 1 px per kilometre; positions without an altitude stand on terrain at 0 m.
    const project = (position: number[], above = 0) => ({ x: position[0]! * 100, y: position[1]! * 100 - ((position[2] ?? 0) + above) / 1000 })
    const at = (x: number, y: number) => ({ ground: [x / 100, y / 100] as [number, number], screen: { x, y }, tolerancePixels: 10, project })

    expect(hitFeature(square(), at(50, 50))).toBe(0)
    expect(hitFeature(square(), at(105, 50))).toBeCloseTo(5)
    expect(hitFeature(square(), at(150, 50))).toBeNull()
    expect(hitFeature(line(), at(50, 8))).toBeCloseTo(8, 0) // the line is 100 to 300 m up: a fraction of a pixel
    // A 20 km ball resting on the ground: its center is drawn 20 px up, its outline about 18 px around it.
    const sphere = { ...createSphere([0, 0], 20_000), id: 's' } as DrawFeature

    expect(hitFeature(sphere, at(0, -20))).toBe(0)
    expect(hitFeature(sphere, at(15, -20))).toBe(0)
    expect(hitFeature(sphere, at(0, 60))).toBeNull()
    expect(hitFeature({ type: 'Feature', id: 'p', properties: {}, geometry: { type: 'Point', coordinates: [1, 1] } }, at(103, 104))).toBeCloseTo(5)
  })
})

describe('select mode double-click zoom hold', () => {
  it('holds the double-click zoom while something is selected and releases it when the selection is deleted', () => {
    const { context } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    expect(context.holdDoubleClickZoom).toHaveBeenCalledTimes(1)
    expect(context.releaseDoubleClickZoom).not.toHaveBeenCalled()
    expect(mode.deleteSelection()).toBe(true)
    expect(context.releaseDoubleClickZoom).toHaveBeenCalledTimes(1)
  })
  it('releases it when the selected features are removed elsewhere', () => {
    const { context, store } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    store.remove(['square'])
    expect(mode.selectedFeatureIds()).toEqual([])
    expect(context.releaseDoubleClickZoom).toHaveBeenCalledTimes(1)
  })
})

describe('select mode (1 of 12)', () => {
  it('tests one hover against one hit input per event and view, and keeps vertex handles per feature version', () => {
    const { context, store } = createContext([square()])
    let view = 0

    context.viewVersion = () => view
    const mode = new SelectMode()

    mode.enter(context)
    const internals = mode as unknown as { hitInput(event: DrawPointerEvent): unknown; vertexHandlesOf(feature: DrawFeature): unknown }
    const event = pointer(50, 50)
    const input = internals.hitInput(event)

    expect(internals.hitInput(event)).toBe(input)
    // Another event, or the camera moved: made anew.
    expect(internals.hitInput(pointer(50, 50))).not.toBe(input)
    const again = internals.hitInput(event)

    expect(again).not.toBe(input)
    view++
    expect(internals.hitInput(event)).not.toBe(again)
    mode.exit()
    mode.enter(context)
    const afterExit = internals.hitInput(event)

    expect(afterExit).toBe(internals.hitInput(event))
    // Without a view version, nothing kept.
    context.viewVersion = undefined
    expect(internals.hitInput(event)).not.toBe(internals.hitInput(event))
    const feature = store.get('square')!
    const handles = internals.vertexHandlesOf(feature)

    expect(internals.vertexHandlesOf(feature)).toBe(handles)
    expect(handles).toEqual({ vertices: featureVertices(feature), midpoints: featureMidpoints(feature) })
    expect(internals.vertexHandlesOf({ ...feature })).not.toBe(handles)
  })
})

describe('select mode (2 of 12)', () => {
  it('selects with a tap, prefers a line over the polygon under it, and clears on the empty map', () => {
    const { context } = createContext([
      square(),
      {
        ...line(),
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.2, 0.5],
            [0.8, 0.5],
          ],
        },
      },
    ])
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(pointer(50, 52))
    expect(mode.selectedFeatureIds()).toEqual(['road'])
    mode.click(pointer(50, 80))
    expect(mode.selectedFeatureIds()).toEqual(['square'])
    const selection = mode.selectedFeatureIds()

    expect(mode.selectedFeatureIds()).toBe(selection) // the same array until it changes
    mode.click(pointer(300, 300))
    expect(mode.selectedFeatureIds()).toEqual([])
  })
})

describe('select mode (3 of 12)', () => {
  it('projects only the draped features near a tap, so a tap on a large data set stays cheap', () => {
    const far = Array.from({ length: 500 }, (_value, index): DrawFeature<Polygon> => ({
      ...square(),
      id: `far-${index}`,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [20, 20],
            [21, 20],
            [21, 21],
            [20, 21],
            [20, 20],
          ],
        ],
      },
    }))
    const across: DrawFeature<LineString> = {
      ...line(),
      id: 'across',
      geometry: {
        type: 'LineString',
        coordinates: [
          [179.9, 0],
          [180.1, 0],
        ],
      },
    }
    const { context } = createContext([...far, square()])
    const project = vi.spyOn(context, 'project')
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(pointer(50, 50))
    expect(mode.selectedFeatureIds()).toEqual(['square'])
    expect(project.mock.calls.length).toBeLessThan(50)
    // A box past 180° is within reach of a tap at -179.95°; features with altitudes are always tested
    expect(groundBoxWithinReach(groundBox(across)!, [-179.95, 0], 0.01, 0.01)).toBe(true)
    expect(groundBoxWithinReach(groundBox(across)!, [-179.5, 0], 0.01, 0.01)).toBe(false)
    expect(groundBox(line())).toBeNull()
  })
})
