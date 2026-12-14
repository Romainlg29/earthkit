import type { Polygon } from 'geojson'
import { describe, expect, it } from 'vitest'

import { createCircle, createRectangle, createSphere } from '../src/shapes.js'
import {
  baseAltitudeOf,
  featureAxes,
  featureCenter,
  offsetFeature,
  rotateFeature,
  rotateFeatureAroundAxis,
  scaleFeature,
  scaleFeatureAlongAxis,
} from '../src/transform.js'
import type { DrawFeature } from '../src/types.js'
import { altitudes, dot, expectBox, measure, rectangle, rotateVector, topFace, vertexDistances } from './helpers/transformFixtures.js'
import { CENTER, distanceMeters } from './helpers/positionFixtures.js'

describe('3D transforms, tilting, scaling and offsetting', () => {
  it('tilts a box around an axis through its middle, keeping every distance and its faces', () => {
    const box = rectangle()
    const tilted = rotateFeatureAroundAxis(box, { center: [...CENTER, 150], axis: [1, 0, 0], angleDegrees: 30 })

    expectBox(tilted)
    const before = vertexDistances(box)

    vertexDistances(tilted).forEach((distance, index) => expect(distance).toBeCloseTo(before[index]!, 3))
    // Its top face is no longer level: the north edge rose.
    const top = topFace(tilted)

    expect(Math.max(...top) - Math.min(...top)).toBeGreaterThan(900)
    // Around up it is `rotateFeature`, counter-clockwise from above.
    expect(rotateFeatureAroundAxis(box, { center: [...CENTER, 0], axis: [0, 0, 1], angleDegrees: 30 })).toEqual(rotateFeature(box, CENTER, -30))
    expect(() => rotateFeatureAroundAxis(box, { center: CENTER, axis: [0, 0, 0], angleDegrees: 10 })).toThrow(/no length/)
  })
  it('gives a flat polygon altitudes when tilted, from the terrain under it', () => {
    const flat = { ...createRectangle(CENTER, 1000, 1000), id: 'f' } as DrawFeature
    const tilted = rotateFeatureAroundAxis(flat, { center: [...CENTER, 400], axis: [0, 1, 0], angleDegrees: 20 }, 400)
    const heights = (tilted.geometry as Polygon).coordinates[0]!.map(position => position[2]!)

    expect(heights.every(height => Number.isFinite(height))).toBe(true)
    expect(Math.max(...heights) - Math.min(...heights)).toBeCloseTo(1000 * Math.sin((20 * Math.PI) / 180), -1)
  })
  it('scales along one axis: east keeps the length and the height, up from the base keeps the footprint', () => {
    const box = rectangle()
    const wider = scaleFeatureAlongAxis(box, { center: [...CENTER, 150], axis: [1, 0, 0], factor: 2 })

    expectBox(wider)
    expect(measure(wider)).toMatchObject({ widthMeters: expect.closeTo(2000, 0) as unknown, lengthMeters: expect.closeTo(2000, 0) as unknown })
    expect(altitudes(wider)).toEqual(altitudes(box))
    const taller = scaleFeatureAlongAxis(box, { center: [...CENTER, 0], axis: [0, 0, 1], factor: 2 })

    expect(Math.min(...altitudes(taller))).toBeCloseTo(0, 3)
    expect(Math.max(...altitudes(taller))).toBeCloseTo(600, 3)
    expect(measure(taller).widthMeters).toBeCloseTo(1000, 0)
    expect(() => scaleFeatureAlongAxis(box, { center: CENTER, axis: [1, 0, 0], factor: 0 })).toThrow(/positive number/)
  })
  it('offsets a feature east, north and up, giving one on the terrain altitudes only when it rises', () => {
    const flat = { ...createRectangle(CENTER, 1000, 1000), id: 'f' } as DrawFeature
    const moved = offsetFeature(flat, [500, 0, 0])

    expect(featureCenter(moved)[0]).toBeGreaterThan(CENTER[0])
    expect(featureCenter(moved)[1]).toBeCloseTo(CENTER[1], 6)
    expect(baseAltitudeOf(moved)).toBeNull()
    expect(baseAltitudeOf(offsetFeature(flat, [0, 0, 50], 100))).toBe(150)
  })
})

describe('3D transforms, axes through any tilt', () => {
  it("finds a feature's own axes: a turned box's edges, a tilted box's top", () => {
    const turned = { ...createRectangle(CENTER, 1000, 2000, { rotationDegrees: 30, baseHeightMeters: 0, heightMeters: 10 }), id: 't' } as DrawFeature
    const [x, y, z] = featureAxes(turned)
    const radians = (30 * Math.PI) / 180

    expect(x[0]).toBeCloseTo(Math.cos(radians), 2)
    expect(x[1]).toBeCloseTo(-Math.sin(radians), 2)
    expect(y[0]).toBeCloseTo(Math.sin(radians), 2)
    expect(z).toEqual([0, 0, 1])
    const tilted = rotateFeatureAroundAxis(rectangle(), { center: [...CENTER, 150], axis: [1, 0, 0], angleDegrees: 20 })

    expect(featureAxes(tilted)[2][2]).toBeCloseTo(Math.cos((20 * Math.PI) / 180), 3)
    expect(featureAxes({ ...createCircle(CENTER, 100), id: 'c' } as DrawFeature)).toEqual([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ])
  })
  it('keeps a tilted box’s axes on its own edges through any tilt, and a sphere’s z straight up', () => {
    for (const [axis, degrees] of [
      [[1, 0, 0], 20],
      [[1, 0, 0], 50],
      [[1, 0, 0], 60],
      [[1, 0, 0], 85],
      [[0, 1, 0], 60],
      [[0, 1, 0], -70],
    ] as Array<[[number, number, number], number]>) {
      const tilted = rotateFeatureAroundAxis(rectangle(), { center: [...CENTER, 150], axis, angleDegrees: degrees })
      const [x, y, z] = featureAxes(tilted)

      // The box's top normal and its width edge, turned with it.
      expect(dot(z, rotateVector([0, 0, 1], axis, degrees))).toBeGreaterThan(0.999)
      expect(Math.abs(dot(x, rotateVector([1, 0, 0], axis, degrees)))).toBeGreaterThan(0.999)
      expect(Math.abs(dot(y, rotateVector([0, 1, 0], axis, degrees)))).toBeGreaterThan(0.999)
    }

    const ball = { ...createSphere(CENTER, 100, { baseHeightMeters: 50 }), id: 'b' } as DrawFeature

    expect(featureAxes(ball)[2][2]).toBeGreaterThan(0.9999)
    // A polygon in the air: its own normal, facing up.
    const slab = rotateFeatureAroundAxis({ ...createRectangle(CENTER, 1000, 1000, { baseHeightMeters: 400 }), id: 's' } as DrawFeature, {
      center: [...CENTER, 400],
      axis: [0, 1, 0],
      angleDegrees: 30,
    })

    expect(dot(featureAxes(slab)[2], rotateVector([0, 0, 1], [0, 1, 0], 30))).toBeGreaterThan(0.999)
  })
})

describe('3D transforms, scaling altitudes', () => {
  it('scales the altitudes of any feature with altitudes, so a tilted polygon keeps its slope, and keeps draped ones draped', () => {
    const slab = rotateFeatureAroundAxis({ ...createRectangle(CENTER, 1000, 1000, { baseHeightMeters: 400 }), id: 's' } as DrawFeature, {
      center: [...CENTER, 400],
      axis: [0, 1, 0],
      angleDegrees: 20,
    })
    const before = altitudes(slab)
    const scaled = scaleFeature(slab, featureCenter(slab), 2)
    const after = altitudes(scaled)

    expect(Math.min(...after)).toBeCloseTo(Math.min(...before), 6)
    expect(Math.max(...after) - Math.min(...after)).toBeCloseTo(2 * (Math.max(...before) - Math.min(...before)), 3)
    const flat = { ...createRectangle(CENTER, 1000, 1000), id: 'f' } as DrawFeature

    expect((scaleFeature(flat, CENTER, 2).geometry as Polygon).coordinates[0]!.every(position => position.length === 2)).toBe(true)
  })
})

describe('free-form pivots', () => {
  it('turns a polygon around its vertex average, which stays put', () => {
    const triangle: DrawFeature = {
      type: 'Feature',
      id: 't',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [6.6, 46.45],
            [6.62, 46.45],
            [6.6, 46.47],
            [6.6, 46.45],
          ],
        ],
      },
    }
    const center = featureCenter(triangle)

    expect(center[0]).toBeCloseTo(6.6 + 0.02 / 3, 9)
    expect(center[1]).toBeCloseTo(46.45 + 0.02 / 3, 9)
    const after = featureCenter(rotateFeature(triangle, center, 40))

    expect(distanceMeters(center, after)).toBeLessThan(5)
  })
})
