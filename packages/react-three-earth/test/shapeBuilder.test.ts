import { describe, expect, it } from 'vitest'

import { ShapeBuilder, splitIntoDashes } from '../src/vector/worker/ShapeBuilder.js'
import { triangleArea } from './helpers/vectorTileFixtures.js'
import { square } from './helpers/geometryFixtures.js'

describe('ShapeBuilder, polygons and mitred lines', () => {
  it('triangulates polygons with holes', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.setColor([1, 2, 3, 4])
    const hole = [
      { x: 25, y: 25 },
      { x: 25, y: 75 },
      { x: 75, y: 75 },
      { x: 75, y: 25 },
    ]

    builder.addPolygons([[square(0, 100).map(([x, y]) => ({ x, y })), hole]])
    const mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeCloseTo(100 * 100 - 50 * 50)
    expect([...mesh.colors.subarray(0, 4)]).toEqual([1, 2, 3, 4])
  })

  it('strokes a straight line to its width, mitred corners without overlap', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { width: 10 },
    )
    let mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeCloseTo(1000)

    const corner = new ShapeBuilder()

    corner.setGroup(0)
    corner.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      { width: 10, join: 'miter' },
    )
    mesh = corner.build()!
    // Two 100 × 10 bands meeting at a right angle, mitred: 2 × 1000 exactly.
    expect(triangleArea(mesh.positions, mesh.indices)).toBeCloseTo(2000)
  })
})

describe('ShapeBuilder, caps and dashes', () => {
  it('adds round caps and splits dashes', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { width: 10, cap: 'round' },
    )
    const mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(1000 + 0.9 * Math.PI * 25)
    const dashes = splitIntoDashes(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      [10, 10],
    )

    expect(dashes).toHaveLength(5)
    expect(dashes[1]).toEqual([
      { x: 20, y: 0 },
      { x: 30, y: 0 },
    ])
  })

  it('extends square caps past the line ends', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      { width: 2, cap: 'square' },
    )
    const { positions, indices } = builder.build()!

    expect(triangleArea(positions, indices)).toBeCloseTo(20 + 2 * 2)
    const xs = [...positions].filter((_value, index) => index % 2 === 0)

    expect(Math.min(...xs)).toBeCloseTo(-1)
    expect(Math.max(...xs)).toBeCloseTo(11)
  })
})

describe('ShapeBuilder, dots and round joins', () => {
  it('draws zero-length dashes with round caps as dots', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { width: 4, cap: 'round', dashes: [0, 20] },
    )
    const mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(5 * 0.9 * Math.PI * 4)
  })

  it('fills round joins on the outer side only, around the line vertex, also with a gap', () => {
    const turn = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ]
    const solid = new ShapeBuilder()

    solid.setGroup(0)
    solid.addLine(turn, { width: 10, join: 'round' })
    let mesh = solid.build()!

    // Two full 100 × 10 bands plus a quarter disc of radius 5 (polygonal, so slightly less).
    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(2000 + (0.95 * (Math.PI * 25)) / 4)
    expect(triangleArea(mesh.positions, mesh.indices)).toBeLessThan(2000 + (Math.PI * 25) / 4 + 0.01)

    const casing = new ShapeBuilder()

    casing.setGroup(0)
    casing.addLine(turn, { width: 2, gapWidth: 10, join: 'round' })
    mesh = casing.build()!
    // The outer band (radii 5 to 7) gets a quarter annulus; the inner band none.
    const bands = 2 * 2 * 100 * 2

    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(bands + (0.95 * (Math.PI * (49 - 25))) / 4)
    expect(triangleArea(mesh.positions, mesh.indices)).toBeLessThan(bands + (Math.PI * (49 - 25)) / 4 + 0.01)
  })
})

describe('ShapeBuilder, draw groups', () => {
  it('records draw groups for consecutive layers of a source', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addCircle({ x: 0, y: 0 }, 1)
    builder.setGroup(2)
    builder.addCircle({ x: 0, y: 0 }, 1)
    const { groups, indices } = builder.build()!

    expect(groups).toEqual([
      { group: 0, start: 0, count: indices.length / 2 },
      { group: 2, start: indices.length / 2, count: indices.length / 2 },
    ])
  })
})
