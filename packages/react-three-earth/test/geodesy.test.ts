import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import {
  earthCenteredToGeodetic,
  geodeticToEarthCentered,
  greatCircleDistanceMeters,
  meridianRadiusOfCurvatureMeters,
  primeVerticalRadiusOfCurvatureMeters,
  type GeodeticRadians,
} from '../src/geodesy.js'

const DEGREES = Math.PI / 180

describe('geodesy', () => {
  it('measures great-circle distances on the mean sphere', () => {
    // A quarter of a meridian of the 6,371,008.8 m sphere.
    expect(greatCircleDistanceMeters([0, 0], [0, 90])).toBeCloseTo((Math.PI / 2) * 6_371_008.8, 6)
    expect(greatCircleDistanceMeters([10, 20], [10, 20])).toBe(0)
    // Across the antimeridian the short way.
    expect(greatCircleDistanceMeters([179.5, 0], [-179.5, 0])).toBeCloseTo(DEGREES * 6_371_008.8, 6)
  })

  it('converts geodetic positions to earth-centred metres like 3d-tiles-renderer, and back', () => {
    const target = new Float64Array(6)
    const scratch = new Float64Array(3)
    const expected = new Vector3()
    const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

    for (const [longitude, latitude, height] of [
      [0, 0, 0],
      [2.35, 48.85, 35],
      [-122.4, 37.8, 8848],
      [151.2, -33.9, -400],
    ] as const) {
      geodeticToEarthCentered(longitude * DEGREES, latitude * DEGREES, height, scratch)
      target.set(scratch, 3)
      WGS84_ELLIPSOID.getCartographicToPosition(latitude * DEGREES, longitude * DEGREES, height, expected)
      expect(Math.hypot(target[3]! - expected.x, target[4]! - expected.y, target[5]! - expected.z)).toBeLessThan(1e-6)
      earthCenteredToGeodetic(target[3]!, target[4]!, target[5]!, geodetic)
      expect(geodetic.longitude / DEGREES).toBeCloseTo(longitude, 9)
      expect(geodetic.latitude / DEGREES).toBeCloseTo(latitude, 9)
      expect(geodetic.heightMeters).toBeCloseTo(height, 4)
    }
  })

  it('gives the ellipsoid radii of curvature at the equator and the pole', () => {
    const equatorialRadiusMeters = 6_378_137
    const polarRadiusMeters = equatorialRadiusMeters * (1 - 1 / 298.257223563)

    expect(meridianRadiusOfCurvatureMeters(0)).toBeCloseTo((polarRadiusMeters * polarRadiusMeters) / equatorialRadiusMeters, 6)
    expect(primeVerticalRadiusOfCurvatureMeters(0)).toBe(equatorialRadiusMeters)
    // At a pole both equal a² / b.
    expect(meridianRadiusOfCurvatureMeters(Math.PI / 2)).toBeCloseTo((equatorialRadiusMeters * equatorialRadiusMeters) / polarRadiusMeters, 6)
    expect(primeVerticalRadiusOfCurvatureMeters(Math.PI / 2)).toBeCloseTo((equatorialRadiusMeters * equatorialRadiusMeters) / polarRadiusMeters, 6)
  })
})
