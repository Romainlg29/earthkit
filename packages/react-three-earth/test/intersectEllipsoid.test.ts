import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Ray, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { intersectEllipsoid } from '../src/core/projection.js'

const RADIUS = 6_378_137

describe('intersectEllipsoid', () => {
  it.each([
    ['from outside', new Vector3(2 * RADIUS, RADIUS / 3, RADIUS / 2), new Vector3(-1, -0.1, -0.2)],
    ['grazing', new Vector3(RADIUS * 3, 0, 6_356_000), new Vector3(-1, 0, 0)],
    ['from inside', new Vector3(1000, 2000, 3000), new Vector3(0.3, 0.5, 0.8)],
    ['missing', new Vector3(2 * RADIUS, 0, 0), new Vector3(0, 1, 0)],
    ['pointing away', new Vector3(2 * RADIUS, 0, 0), new Vector3(1, 0, 0)],
  ])('matches 3DTilesRenderer %s', (_name, origin, direction) => {
    const ray = new Ray(origin, direction.normalize())
    const expected = WGS84_ELLIPSOID.intersectRay(ray, new Vector3())
    const point = intersectEllipsoid(ray, new Vector3())

    if (expected === null) expect(point).toBeNull()
    else expect(point!.distanceTo(expected as Vector3)).toBeLessThan(1e-6)
  })
})
