import { describe, expect, it } from 'vitest'
import {
  closeRing,
  distanceMeters,
  fromMercator,
  geometryBounds,
  pointInPolygon,
  toMercator,
  triangulatePolygon,
  unwrapPositions,
  wrapLongitude,
} from '../src/geometry/positions.js'

describe('geometry, projection, distances and polygons', () => {
  it('converts to Web Mercator and back', () => {
    const { x, y } = toMercator([2.35, 48.85])
    const [longitude, latitude] = fromMercator({ x, y })

    expect(longitude).toBeCloseTo(2.35, 9)
    expect(latitude).toBeCloseTo(48.85, 9)
    expect(toMercator([-180, 0])).toEqual({ x: 0, y: 0.5 })
  })
  it('keeps lines over the antimeridian continuous', () => {
    expect(
      unwrapPositions([
        [179, 0],
        [-179, 1],
        [-178, 2],
      ]),
    ).toEqual([
      [179, 0],
      [181, 1],
      [182, 2],
    ])
    expect(wrapLongitude(181)).toBe(-179)
    expect(wrapLongitude(180)).toBe(180)
  })
  it('measures great-circle distances', () => {
    // One degree of longitude on the equator.
    expect(distanceMeters([0, 0], [1, 0])).toBeCloseTo(111_195, -1)
  })
  it('triangulates polygons with holes, and tests points inside them', () => {
    const outer = closeRing([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])
    const hole = closeRing([
      [4, 4],
      [6, 4],
      [6, 6],
      [4, 6],
    ])
    const { vertices, indices } = triangulatePolygon([outer, hole])

    expect(vertices.length).toBe(16) // 8 positions, the closing ones dropped
    expect(indices.length).toBe(8 * 3) // 8 triangles around the hole
    expect(pointInPolygon([2, 2], [outer, hole])).toBe(true)
    expect(pointInPolygon([5, 5], [outer, hole])).toBe(false)
    expect(pointInPolygon([12, 5], [outer, hole])).toBe(false)
  })
  it('bounds geometries', () => {
    expect(
      geometryBounds({
        type: 'LineString',
        coordinates: [
          [1, 2],
          [3, -4],
        ],
      }),
    ).toEqual({ westDegrees: 1, southDegrees: -4, eastDegrees: 3, northDegrees: 2 })
  })
})
