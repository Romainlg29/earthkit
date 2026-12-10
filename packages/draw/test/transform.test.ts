import type { LineString, MultiPolygon, Polygon, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { createCircle, createRectangle, createRegularPolygon, createSphere, destination } from '../src/shapes.js'
import {
  baseAltitudeOf,
  extrudeFeature,
  featureAxes,
  featureCenter,
  featureRotationDegrees,
  liftFeature,
  meshTopOf,
  moveMeshTop,
  offsetFeature,
  placeOnTerrain,
  rotateFeature,
  rotateFeatureAroundAxis,
  scaleFeature,
  scaleFeatureAlongAxis,
  stretchFeature,
  transformFrame,
} from '../src/transform.js'
import type { DrawFeature } from '../src/types.js'
import { distanceMeters, CENTER, rectangle, measure, altitudes, expectBox, vertexDistances, topFace, dot, rotateVector } from './helpers/transformHelpers.js'

describe('transforms (1 of 4)', () => {
  it('turns a mesh around the vertical through its center, keeping its size, altitudes and faces', () => {
    const turned = rotateFeature(rectangle(), CENTER, 90)

    expectBox(turned)
    expect(altitudes(turned)).toEqual(altitudes(rectangle()))
    const { widthMeters, lengthMeters } = measure(turned)

    expect(widthMeters).toBeCloseTo(1000, 0)
    expect(lengthMeters).toBeCloseTo(2000, 0)
    // Now 2000 m east-west: the first two corners (formerly 1000 m apart, west-east) run north-south.
    const ring = (turned.geometry as MultiPolygon).coordinates[0]![0]!

    expect(Math.abs(ring[0]![0]! - ring[1]![0]!)).toBeLessThan(1e-4)
    expect(featureRotationDegrees(rotateFeature(rectangle(), CENTER, -30))).toBeCloseTo(-30, 4)
    expect(featureRotationDegrees(rotateFeature(rectangle(), CENTER, 100))).toBeCloseTo(10, 4)
    expect(turned.properties).toEqual({})
  })
  it('scales around the center: positions, and a mesh in 3D from its base', () => {
    const scaled = scaleFeature(rectangle(), CENTER, 2)

    expectBox(scaled)
    expect(measure(scaled).widthMeters).toBeCloseTo(2000, 0)
    expect(measure(scaled).lengthMeters).toBeCloseTo(4000, 0)
    expect(Math.max(...altitudes(scaled))).toBeCloseTo(600, 6)
    expect(Math.min(...altitudes(scaled))).toBe(0)
    const circle = { ...createCircle(CENTER, 500), id: 'c' } as DrawFeature

    for (const position of (scaleFeature(circle, CENTER, 0.5).geometry as Polygon).coordinates[0]!) expect(distanceMeters(CENTER, position)).toBeCloseTo(250, 3)

    // A ball resting at 100 m stays round and resting there.
    const ball = { ...createSphere(CENTER, 100, { baseHeightMeters: 100 }), id: 'b' } as DrawFeature
    const big = scaleFeature(ball, featureCenter(ball), 3)

    expect(Math.min(...altitudes(big))).toBeCloseTo(100, 6)
    expect(Math.max(...altitudes(big))).toBeCloseTo(700, 6)
    expect(() => scaleFeature(circle, CENTER, 0)).toThrow(/positive number/)
  })
})

describe('transforms (2 of 4)', () => {
  it('extrudes flat polygons into prisms and lines into walls, from their altitudes or the terrain', () => {
    const flat = { ...createRectangle(CENTER, 1000, 2000), id: 'flat', properties: { name: 'hall' } } as DrawFeature
    const box = extrudeFeature(flat, 300, (longitude: number) => 100 + (longitude - CENTER[0]) * 1000)

    expectBox(box)
    expect(box.properties).toEqual({ name: 'hall' })
    expect(meshTopOf(box)!.topMeters).toBeCloseTo(Math.max(...altitudes(box).filter(altitude => altitude < 300)) + 300, 6)
    const slab = { ...createRectangle(CENTER, 100, 100, { baseHeightMeters: 2500 }), id: 's' } as DrawFeature

    expect(Math.min(...altitudes(extrudeFeature(slab, 50, () => 0)))).toBe(2500)
    const line: DrawFeature = {
      type: 'Feature',
      id: 'l',
      properties: {},
      geometry: { type: 'LineString', coordinates: [CENTER, destination(CENTER, 100, 90), destination(CENTER, 200, 80)] },
    }
    const wall = extrudeFeature(line, 4, 10)

    expect((wall.geometry as MultiPolygon).coordinates).toHaveLength(2)
    expect(Math.max(...altitudes(wall))).toBe(14)
    // Meshes and points stay as they are.
    expect(extrudeFeature(box, 10)).toBe(box)
  })
  it('moves the top face of a prism, keeping it at least 1 m above the rest', () => {
    const taller = moveMeshTop(rectangle(), 200)

    expectBox(taller)
    expect(Math.max(...altitudes(taller))).toBeCloseTo(500, 6)
    expect(Math.min(...altitudes(taller))).toBe(0)
    expect(Math.max(...altitudes(moveMeshTop(rectangle(), -1000)))).toBeCloseTo(1, 6)
    // A sphere has no level top face.
    const ball = { ...createSphere(CENTER, 100), id: 'b' } as DrawFeature

    expect(meshTopOf(ball)).toBeNull()
    expect(moveMeshTop(ball, 50)).toBe(ball)
  })
})

describe('transforms (3 of 4)', () => {
  it('puts the gizmo around the feature: corners on its box at its base, the knob beyond its top', () => {
    const frame = transformFrame(rectangle())

    expect(distanceMeters(frame.center, CENTER)).toBeLessThan(0.05)
    expect(frame.rotationDegrees).toBe(0)
    expect(frame.corners).toHaveLength(4)
    for (const corner of frame.corners) expect(distanceMeters(CENTER, corner)).toBeCloseTo(Math.hypot(500, 1000), -1)

    // 1000 m to the top edge, then a quarter of the 2000 m length.
    expect(distanceMeters(CENTER, frame.rotationHandle!)).toBeCloseTo(1500, -1)
    expect(frame.baseHeightMeters).toBe(0)
    expect(frame.topHeightMeters).toBe(300)
    // Circles face north and turn too; points have no box.
    const circleFrame = transformFrame({ ...createCircle(CENTER, 100), id: 'c' } as DrawFeature)

    expect(circleFrame.rotationDegrees).toBe(0)
    expect(circleFrame.rotationHandle).not.toBeNull()
    expect(transformFrame({ type: 'Feature', id: 'p', properties: {}, geometry: { type: 'Point', coordinates: CENTER } }).corners).toEqual([])
    expect(transformFrame({ ...createCircle(CENTER, 100), id: 'c' } as DrawFeature).baseHeightMeters).toBeNull()
    // Side handles in the middle of each edge (bottom, right, top, left).
    expect(
      frame.sideHandles.map(side => [side.axis, side.sideMeters, side.fixedMeters].map(value => (typeof value === 'number' ? Math.round(value) : value))),
    ).toEqual([
      ['along', -1000, 1000],
      ['across', 500, -500],
      ['along', 1000, -1000],
      ['across', -500, 500],
    ])
    expect(distanceMeters(CENTER, frame.sideHandles[1]!.position)).toBeCloseTo(500, 0)
    const line: DrawFeature = {
      type: 'Feature',
      id: 'l',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [179.9, 0],
          [180.1, 0],
        ],
      },
    }

    expect(featureCenter(line)[0]).toBeCloseTo(180, 9)
  })
})

describe('transforms (4 of 4)', () => {
  it('turns the gizmo with the feature: the tightest box around a turned box, a hexagon, a ball', () => {
    const turned = { ...createRectangle(CENTER, 1000, 2000, { rotationDegrees: 30, baseHeightMeters: 0, heightMeters: 10 }), id: 't' } as DrawFeature
    const frame = transformFrame(turned)

    expect(frame.rotationDegrees).toBeCloseTo(30, 4)
    expect(frame.sideHandles[1]!.sideMeters).toBeCloseTo(500, 0)
    const ball = { ...createSphere(CENTER, 100), id: 'b' } as DrawFeature
    const ballFrame = transformFrame(ball)

    expect(Math.abs(ballFrame.rotationDegrees)).toBeLessThanOrEqual(45)
    expect(ballFrame.baseHeightMeters).toBeCloseTo(0, 6)
    expect(ballFrame.topHeightMeters).toBeCloseTo(200, 6)
    expect(Math.abs(transformFrame({ ...createRegularPolygon(CENTER, 500, 6), id: 'h' } as DrawFeature).rotationDegrees)).toBeLessThanOrEqual(45)
  })
})

describe('stretching and lifting (1 of 2)', () => {
  it('stretches a box across, keeping the opposite edge where it was, its height and its faces', () => {
    const box = rectangle()
    const frame = transformFrame(box)
    const right = frame.sideHandles.find(side => side.axis === 'across' && side.sideMeters > 0)!
    const stretched = stretchFeature(box, frame, 'across', right.fixedMeters, 1.5)

    expectBox(stretched)
    expect(altitudes(stretched)).toEqual(altitudes(box))
    const shape = measure(stretched)

    expect(shape.widthMeters).toBeCloseTo(1500, 1)
    expect(shape.lengthMeters).toBeCloseTo(2000, 1)
    expect(distanceMeters(CENTER, shape.center)).toBeCloseTo(250, 0)
    // The west corners (the first and the last of the top face) stay; the east ones move 500 m east.
    const top = (feature: DrawFeature) => (feature.geometry as MultiPolygon).coordinates[0]![0]!

    expect(distanceMeters(top(box)[0]!, top(stretched)[0]!)).toBeLessThan(0.01)
    expect(distanceMeters(top(box)[3]!, top(stretched)[3]!)).toBeLessThan(0.01)
    expect(distanceMeters(top(box)[1]!, top(stretched)[1]!)).toBeCloseTo(500, 1)
    // A turned rectangle stretches along its own length.
    const turned = { ...createRectangle(CENTER, 1000, 2000, { rotationDegrees: 30 }), id: 't' } as DrawFeature
    const turnedFrame = transformFrame(turned)

    expect(measure(stretchFeature(turned, turnedFrame, 'along', -1000, 0.5))).toMatchObject({
      widthMeters: expect.closeTo(1000, 1) as unknown,
      lengthMeters: expect.closeTo(1000, 1) as unknown,
      rotationDegrees: expect.closeTo(30, 1) as unknown,
    })
    const point: DrawFeature = { type: 'Feature', id: 'p', properties: {}, geometry: { type: 'Point', coordinates: CENTER } }

    expect(stretchFeature(point, frame, 'across', 0, 2)).toBe(point)
    expect(() => stretchFeature(box, frame, 'across', 0, -1)).toThrow(/positive number/)
  })
})

describe('stretching and lifting (2 of 2)', () => {
  it('lifts features into the air from the terrain or their altitude, a mesh whole, and back down', () => {
    const flat = { ...createRectangle(CENTER, 1000, 2000), id: 'f' } as DrawFeature
    const lifted = liftFeature(flat, 200, 50)

    for (const altitude of altitudes(lifted)) expect(altitude).toBe(250)

    expect(baseAltitudeOf(lifted)).toBe(250)
    expect(baseAltitudeOf(flat)).toBeNull()
    const line: DrawFeature = {
      type: 'Feature',
      id: 'l',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [6.6, 46.45, 100],
          [6.61, 46.45, 300],
        ],
      },
    }

    expect((liftFeature(line, -50).geometry as LineString).coordinates.map(position => position[2])).toEqual([50, 250])
    const box = liftFeature(rectangle(), 400)

    expectBox(box)
    expect(baseAltitudeOf(box)).toBe(400)
    expect(Math.max(...altitudes(box))).toBe(700)
    expect((placeOnTerrain(lifted).geometry as Polygon).coordinates[0]!.every((position: Position) => position.length === 2)).toBe(true)
    // A mesh needs its altitudes: it stays as it is.
    expect(placeOnTerrain(box)).toBe(box)
  })
  it('lifts a feature on the terrain from the height under each position, and fills the gaps of mixed altitudes', () => {
    const flat = { ...createRectangle(CENTER, 1000, 2000), id: 'f' } as DrawFeature
    const relief = (longitude: number, latitude: number) => (longitude - 6.6) * 10_000 + (latitude - 46.45) * 1000
    const lifted = liftFeature(flat, 100, relief)

    for (const position of (lifted.geometry as Polygon).coordinates[0]!) expect(position[2]).toBeCloseTo(relief(position[0]!, position[1]!) + 100, 9)

    // Any altitude puts the feature in the air (as it is drawn): its base is the lowest, the others come from the terrain.
    const mixed: DrawFeature = {
      type: 'Feature',
      id: 'm',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [6.6, 46.45],
          [6.61, 46.45, 400],
        ],
      },
    }

    expect(baseAltitudeOf(mixed)).toBe(400)
    expect((liftFeature(mixed, 10, () => 50).geometry as LineString).coordinates.map(position => position[2])).toEqual([60, 410])
  })
})

describe('3D transforms (1 of 3)', () => {
  it('tilts a box around an axis through its middle, keeping every distance and its faces', () => {
    const box = rectangle()
    const tilted = rotateFeatureAroundAxis(box, [...CENTER, 150], [1, 0, 0], 30)

    expectBox(tilted)
    const before = vertexDistances(box)

    vertexDistances(tilted).forEach((distance, index) => expect(distance).toBeCloseTo(before[index]!, 3))
    // Its top face is no longer level: the north edge rose.
    const top = topFace(tilted)

    expect(Math.max(...top) - Math.min(...top)).toBeGreaterThan(900)
    // Around up it is `rotateFeature`, counter-clockwise from above.
    expect(rotateFeatureAroundAxis(box, [...CENTER, 0], [0, 0, 1], 30)).toEqual(rotateFeature(box, CENTER, -30))
    expect(() => rotateFeatureAroundAxis(box, CENTER, [0, 0, 0], 10)).toThrow(/no length/)
  })
  it('gives a flat polygon altitudes when tilted, from the terrain under it', () => {
    const flat = { ...createRectangle(CENTER, 1000, 1000), id: 'f' } as DrawFeature
    const tilted = rotateFeatureAroundAxis(flat, [...CENTER, 400], [0, 1, 0], 20, 400)
    const heights = (tilted.geometry as Polygon).coordinates[0]!.map(position => position[2]!)

    expect(heights.every(height => Number.isFinite(height))).toBe(true)
    expect(Math.max(...heights) - Math.min(...heights)).toBeCloseTo(1000 * Math.sin((20 * Math.PI) / 180), -1)
  })
  it('scales along one axis: east keeps the length and the height, up from the base keeps the footprint', () => {
    const box = rectangle()
    const wider = scaleFeatureAlongAxis(box, [...CENTER, 150], [1, 0, 0], 2)

    expectBox(wider)
    expect(measure(wider)).toMatchObject({ widthMeters: expect.closeTo(2000, 0) as unknown, lengthMeters: expect.closeTo(2000, 0) as unknown })
    expect(altitudes(wider)).toEqual(altitudes(box))
    const taller = scaleFeatureAlongAxis(box, [...CENTER, 0], [0, 0, 1], 2)

    expect(Math.min(...altitudes(taller))).toBeCloseTo(0, 3)
    expect(Math.max(...altitudes(taller))).toBeCloseTo(600, 3)
    expect(measure(taller).widthMeters).toBeCloseTo(1000, 0)
    expect(() => scaleFeatureAlongAxis(box, CENTER, [1, 0, 0], 0)).toThrow(/positive number/)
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

describe('3D transforms (2 of 3)', () => {
  it("finds a feature's own axes: a turned box's edges, a tilted box's top", () => {
    const turned = { ...createRectangle(CENTER, 1000, 2000, { rotationDegrees: 30, baseHeightMeters: 0, heightMeters: 10 }), id: 't' } as DrawFeature
    const [x, y, z] = featureAxes(turned)
    const radians = (30 * Math.PI) / 180

    expect(x[0]).toBeCloseTo(Math.cos(radians), 2)
    expect(x[1]).toBeCloseTo(-Math.sin(radians), 2)
    expect(y[0]).toBeCloseTo(Math.sin(radians), 2)
    expect(z).toEqual([0, 0, 1])
    const tilted = rotateFeatureAroundAxis(rectangle(), [...CENTER, 150], [1, 0, 0], 20)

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
      const tilted = rotateFeatureAroundAxis(rectangle(), [...CENTER, 150], axis, degrees)
      const [x, y, z] = featureAxes(tilted)

      // The box's top normal and its width edge, turned with it.
      expect(dot(z, rotateVector([0, 0, 1], axis, degrees))).toBeGreaterThan(0.999)
      expect(Math.abs(dot(x, rotateVector([1, 0, 0], axis, degrees)))).toBeGreaterThan(0.999)
      expect(Math.abs(dot(y, rotateVector([0, 1, 0], axis, degrees)))).toBeGreaterThan(0.999)
    }

    const ball = { ...createSphere(CENTER, 100, { baseHeightMeters: 50 }), id: 'b' } as DrawFeature

    expect(featureAxes(ball)[2][2]).toBeGreaterThan(0.9999)
    // A polygon in the air: its own normal, facing up.
    const slab = rotateFeatureAroundAxis(
      { ...createRectangle(CENTER, 1000, 1000, { baseHeightMeters: 400 }), id: 's' } as DrawFeature,
      [...CENTER, 400],
      [0, 1, 0],
      30,
    )

    expect(dot(featureAxes(slab)[2], rotateVector([0, 0, 1], [0, 1, 0], 30))).toBeGreaterThan(0.999)
  })
})
