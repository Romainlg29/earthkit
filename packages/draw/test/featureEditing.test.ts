import type { LineString, MultiPolygon, Polygon, Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { featureMidpoints, featureVertices, hitFeature, insertVertex, moveVertex, offsetVertices, removeVertex, translateFeature } from '../src/editing.js'
import { LocalFrame } from '../src/localFrame.js'
import { prismMesh } from '../src/mesh.js'
import { createCircle, createRectangle, createSphere } from '../src/shapes.js'
import { featureCenter } from '../src/transform.js'
import type { DrawFeature } from '../src/types.js'
import { line, square } from './helpers/editFixtures.js'
import { distanceMeters } from './helpers/positionFixtures.js'

describe('editing helpers, vertices and midpoints', () => {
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

describe('editing helpers, moving whole features', () => {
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

describe('editing helpers, hit tests on solids', () => {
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

describe('editing helpers, offsetting vertices', () => {
  it('offsets picked vertices in a frame: across the terrain, or up giving every position an altitude', () => {
    const frame = new LocalFrame(0.5, 0.5, 0)
    const ground = (longitude: number) => longitude * 1000
    // East 1 km across the terrain: still draped, the others untouched.
    const east = offsetVertices(square(), [{ ring: 0, index: 1 }], [1000, 0, 0], { frame, groundHeightMeters: ground })
    const ring = (east.geometry as Polygon).coordinates[0]!

    expect(ring[1]).toHaveLength(2)
    expect(distanceMeters([1, 0], ring[1] as [number, number])).toBeCloseTo(1000, -1)
    expect(ring[0]).toEqual([0, 0])
    // Up 50 m: the picked corner stands 50 m over the terrain, the others on it, the ring still closed.
    const raised = (offsetVertices(square(), [{ ring: 0, index: 2 }], [0, 0, 50], { frame, groundHeightMeters: ground }).geometry as Polygon).coordinates[0]!

    expect(raised.map(position => position[2])).toEqual([0, 1000, expect.closeTo(1050, 1), 0, 0])
    expect(raised[2]![0]).toBeCloseTo(1, 5) // straight up in the frame, 78 km away: within half a metre
    // A vertex at an altitude moves exactly; no offset changes nothing.
    const lifted = (offsetVertices(line(), [{ ring: 0, index: 0 }], [0, 0, -40], { frame }).geometry as LineString).coordinates

    expect(lifted[0]![2]).toBeCloseTo(60, 1)
    expect(lifted[1]).toEqual([1, 0, 300])
    expect(offsetVertices(square(), [{ ring: 0, index: 0 }], [0, 0, 0], { frame })).toEqual(square())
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

describe('editing helpers, hit tests on points, lines and polygons', () => {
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
