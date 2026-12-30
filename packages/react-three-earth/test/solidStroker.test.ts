import { describe, expect, it } from 'vitest'

import { ShapeBuilder, type LineStyle, type Point } from '../src/vector/worker/ShapeBuilder.js'
import type { ShapeMesh } from '../src/vector/worker/types.js'

/** The general stroke, which every line went through before `SolidStroker`: the reference for what is covered. */
class ReferenceBuilder extends ShapeBuilder {
  protected override isSolidStroke(): boolean {
    return false
  }
}

const strokeWith = (builder: ShapeBuilder, points: readonly Point[], style: LineStyle): ShapeMesh | null => {
  builder.setGroup(0)
  builder.setColor([1, 2, 3, 128])
  builder.addLine(points, style)

  return builder.build()
}

const isInTriangle = (mesh: ShapeMesh, first: number, x: number, y: number): boolean => {
  let sign = 0

  for (let corner = 0; corner < 3; corner++) {
    const from = mesh.indices[first + corner]! * 2
    const to = mesh.indices[first + ((corner + 1) % 3)]! * 2
    const fromX = mesh.positions[from]!
    const fromY = mesh.positions[from + 1]!
    const cross = (mesh.positions[to]! - fromX) * (y - fromY) - (mesh.positions[to + 1]! - fromY) * (x - fromX)

    if (cross === 0 || cross * sign < 0) return false

    sign = Math.sign(cross)
  }

  return true
}

/** How many triangles cover each sample of a grid: what a translucent stroke looks like. */
const coverage = (mesh: ShapeMesh): number[] => {
  const counts: number[] = []

  for (let y = -20.13; y < 125; y += 2.37) {
    for (let x = -20.07; x < 125; x += 2.41) {
      let count = 0

      for (let first = 0; first < mesh.indices.length; first += 3) if (isInTriangle(mesh, first, x, y)) count++

      counts.push(count)
    }
  }

  return counts
}

const pointsOf = (...coordinates: [number, number][]): Point[] => coordinates.map(([x, y]) => ({ x, y }))

const OPEN_LINES: Record<string, Point[]> = {
  'a segment': pointsOf([0, 0], [100, 0]),
  'a right angle': pointsOf([0, 0], [100, 0], [100, 100]),
  'a sharp turn right': pointsOf([0, 0], [100, 0], [10, 40]),
  'a sharp turn left': pointsOf([0, 100], [100, 100], [10, 60]),
  'a line that folds back': pointsOf([0, 50], [100, 50], [30, 50]),
  'repeated points': pointsOf([0, 0], [0, 0], [100, 0], [100, 0], [100, 100], [100, 100]),
}

const RINGS: Record<string, Point[]> = {
  'a square': pointsOf([0, 0], [100, 0], [100, 100], [0, 100], [0, 0]),
  'a square wound the other way': pointsOf([0, 0], [0, 100], [100, 100], [100, 0], [0, 0]),
  'a ring with repeated ends': pointsOf([0, 0], [0, 0], [100, 0], [100, 100], [0, 0], [0, 0]),
  'a ring with an inward corner before its start': pointsOf([0, 0], [100, 50], [0, 100], [40, 50], [0, 0]),
  'a ring with a sharp corner away from its start': pointsOf([50, 0], [100, 0], [0, 40], [50, 0]),
}

const STYLES: LineStyle[] = [{ width: 10 }, { width: 10, join: 'bevel' }, { width: 6, join: 'miter', miterLimit: 10 }, { width: 10, miterLimit: 1.1 }]

describe('SolidStroker', () => {
  it.each(Object.entries({ ...OPEN_LINES, 'a square': RINGS['a square']!, 'a square wound the other way': RINGS['a square wound the other way']! }))(
    'covers %s as the general stroke does',
    (_name, points) => {
      for (const style of [STYLES[0]!, STYLES[2]!]) {
        const solid = strokeWith(new ShapeBuilder(), points, style)!

        expect(coverage(solid)).toEqual(coverage(strokeWith(new ReferenceBuilder(), points, style)!))
      }
    },
  )

  it.each(Object.entries({ ...OPEN_LINES, ...RINGS }))('covers the same area of %s in every style, with no more vertices', (_name, points) => {
    for (const style of STYLES) {
      const solid = strokeWith(new ShapeBuilder(), points, style)!
      const reference = strokeWith(new ReferenceBuilder(), points, style)!

      expect(coverage(solid).map(count => count > 0)).toEqual(coverage(reference).map(count => count > 0))
      expect(solid.positions.length).toBeLessThanOrEqual(reference.positions.length)
      expect(solid.colors.length).toBe(solid.positions.length * 2)
    }
  })

  it('fills the corner a ring starts at once, so a translucent outline has no darker spot there', () => {
    const sharpStart = pointsOf([100, 50], [10, 90], [10, 10], [100, 50])
    const mostAt = (points: Point[]) => coverage(strokeWith(new ShapeBuilder(), points, { width: 10, miterLimit: 1.1 })!)
    const startedElsewhere = pointsOf([10, 90], [10, 10], [100, 50], [10, 90])

    expect(mostAt(sharpStart)).toEqual(mostAt(startedElsewhere))
  })

  it('draws nothing for a line without length', () => {
    expect(strokeWith(new ShapeBuilder(), [], { width: 10 })).toBeNull()
    expect(strokeWith(new ShapeBuilder(), pointsOf([5, 5]), { width: 10 })).toBeNull()
    expect(strokeWith(new ShapeBuilder(), pointsOf([5, 5], [5, 5]), { width: 10 })).toBeNull()
  })

  it('gives every vertex the colour and slot of its line', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.setColor([1, 2, 3, 4])
    builder.addLine(OPEN_LINES['a segment']!, { width: 2 })
    builder.setColor([5, 6, 7, 8])
    builder.setColorSlot(9)
    builder.addLine(OPEN_LINES['a segment']!, { width: 2 })
    const mesh = builder.build()!

    expect([...mesh.colorSlots!]).toEqual([0, 0, 0, 0, 9, 9, 9, 9])
    expect([...mesh.colors.subarray(12, 20)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('leaves a solid line after a blurred shape sharp, with an edge entry for each vertex', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addCircle({ x: 0, y: 0 }, 10, 0.5)
    const blurred = builder.vertexCount

    builder.addLine(OPEN_LINES['a right angle']!, { width: 2 })
    const mesh = builder.build()!
    const shares = mesh.edges!.filter((_value, index) => index % 2 === 1)

    expect(mesh.edges!.length).toBe(mesh.positions.length)
    expect([...shares.subarray(blurred)].every(share => share === 0)).toBe(true)
  })
})
