import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, Mesh } from 'three'
import { describe, expect, it } from 'vitest'

import { measureWaterline, waterlineFromShape, waterlineHalfWidthAt } from '../src/waterline.js'

/** A hull 40 m long, 8 m wide, 4 m deep (x starboard, y forward, z up, the keel at 0), its bow a wedge over the front 10 m. */
const wedgeHull = (): BufferGeometry => {
  // Waterline outline at every height: stern corners, shoulders, stem.
  const outline = [
    [-4, -20],
    [4, -20],
    [4, 10],
    [0, 20],
    [-4, 10],
  ] as const
  const positions: number[] = []

  for (let index = 0; index < outline.length; index++) {
    const [x0, y0] = outline[index]!
    const [x1, y1] = outline[(index + 1) % outline.length]!

    // Each side a vertical quad from the keel to 4 m: two triangles.
    positions.push(x0, y0, 0, x1, y1, 0, x1, y1, 4, x0, y0, 0, x1, y1, 4, x0, y0, 4)
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))

  return geometry
}

describe('measureWaterline', () => {
  it('measures where the draft cuts the model: its stern, stem and the bow narrowing to it', () => {
    const hull = new Group()

    hull.add(new Mesh(wedgeHull()))
    const waterline = measureWaterline(hull, 1.5)!

    expect(waterline.sternForwardMeters).toBeCloseTo(-20, 4)
    expect(waterline.stemForwardMeters).toBeCloseTo(20, 4)
    expect(waterline.maximumHalfWidthMeters).toBeCloseTo(4, 4)
    expect(waterlineHalfWidthAt(waterline, 0)).toBeCloseTo(4, 3)
    expect(waterlineHalfWidthAt(waterline, 15)).toBeCloseTo(2, 1)
    expect(waterlineHalfWidthAt(waterline, 20)).toBeCloseTo(0, 3)
    // The entrance starts at the shoulders, 10 m aft of the stem.
    expect(waterline.shoulderForwardMeters).toBeGreaterThan(9)
    expect(waterline.shoulderForwardMeters).toBeLessThanOrEqual(10.01)
  })

  it("takes the meshes' own transforms, not the root's, and skips hidden ones", () => {
    const hull = new Group()

    hull.rotation.x = 0.3
    const model = new Mesh(wedgeHull())

    model.scale.setScalar(2)
    model.position.y = 5
    hull.add(model)
    const hidden = new Mesh(new BoxGeometry(100, 100, 100))

    hidden.visible = false
    hull.add(hidden)
    const waterline = measureWaterline(hull, 1.5)!

    expect(waterline.stemForwardMeters).toBeCloseTo(45, 3)
    expect(waterline.sternForwardMeters).toBeCloseTo(-35, 3)
    expect(waterline.maximumHalfWidthMeters).toBeCloseTo(8, 3)
  })

  it('measures a flat bow as wide as its face, and nothing when no mesh reaches the plane', () => {
    const hull = new Group()
    const box = new Mesh(new BoxGeometry(6, 30, 3))

    box.position.z = 1.5
    hull.add(box)
    const waterline = measureWaterline(hull, 1)!

    expect(waterlineHalfWidthAt(waterline, 15)).toBeCloseTo(3, 4)
    expect(measureWaterline(hull, 5)).toBeNull()
    expect(measureWaterline(new Group(), 1)).toBeNull()
  })
})

describe('waterlineFromShape', () => {
  it('keeps the full beam aft and narrows to a point over the front quarter', () => {
    const waterline = waterlineFromShape({ lengthMeters: 40, beamMeters: 10 })

    expect(waterlineHalfWidthAt(waterline, -10)).toBeCloseTo(5, 4)
    expect(waterlineHalfWidthAt(waterline, 20)).toBeCloseTo(0, 4)
    expect(waterline.shoulderForwardMeters).toBeCloseTo(10, 4)
  })
})
