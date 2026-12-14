import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { earthCenteredToGeodetic } from '../src/core/geodesy.js'
import {
  latitudeToMercatorY,
  longitudeToMercatorX,
  mercatorScaleFactor,
  mercatorYToLatitude,
  unwrapLongitude,
  WEB_MERCATOR_HALF_EXTENT_METERS,
  WEB_MERCATOR_MAX_LATITUDE_RADIANS,
  wrapMercatorXNear,
} from '../src/view/webMercator.js'
import { degrees } from './helpers/viewFixtures.js'
import { createCartographicTarget } from './helpers/cartographicTarget.js'

describe('Web Mercator', () => {
  it('makes the world a square ending at about 85.0511°', () => {
    expect(MathUtils.radToDeg(WEB_MERCATOR_MAX_LATITUDE_RADIANS)).toBeCloseTo(85.0511, 4)
    expect(latitudeToMercatorY(WEB_MERCATOR_MAX_LATITUDE_RADIANS)).toBeCloseTo(WEB_MERCATOR_HALF_EXTENT_METERS, 3)
    expect(longitudeToMercatorX(Math.PI)).toBeCloseTo(WEB_MERCATOR_HALF_EXTENT_METERS, 6)
    // Poles clamp to the edge instead of going to infinity
    expect(latitudeToMercatorY(Math.PI / 2)).toBeCloseTo(WEB_MERCATOR_HALF_EXTENT_METERS, 3)
  })

  it('round-trips latitudes', () => {
    for (const latitude of [-80, -35.3606, 0, 12.5, 60, 85]) {
      expect(MathUtils.radToDeg(mercatorYToLatitude(latitudeToMercatorY(degrees(latitude))))).toBeCloseTo(latitude, 10)
    }
  })

  it('enlarges lengths by 1 / cos(latitude)', () => {
    expect(mercatorScaleFactor(0)).toBe(1)
    expect(mercatorScaleFactor(degrees(60))).toBeCloseTo(2, 12)
  })

  it('places x on the copy of the world nearest the anchor', () => {
    const anchor = longitudeToMercatorX(degrees(179))
    const west = longitudeToMercatorX(degrees(-179))

    expect(wrapMercatorXNear(west, anchor)).toBeCloseTo(longitudeToMercatorX(degrees(181)), 6)
    expect(wrapMercatorXNear(anchor, anchor)).toBe(anchor)
  })

  it('unwraps longitudes around a reference', () => {
    expect(unwrapLongitude(-Math.PI + 0.01, Math.PI - 0.01)).toBeCloseTo(Math.PI + 0.01, 12)
    expect(unwrapLongitude(0.5, 0)).toBe(0.5)
  })
})

describe('earthCenteredToGeodetic', () => {
  it('matches the iterative WGS84 conversion to a tenth of a millimetre on and above terrain', () => {
    const cartographic = createCartographicTarget()
    const result = { longitude: 0, latitude: 0, heightMeters: 0 }
    const position = new Vector3()

    for (const [longitude, latitude, height] of [
      [138.7274, 35.3606, 3776],
      [-70, -89.9, 2800],
      [0, 0, -400],
      [179.999, 89.999, 10],
      [12, 45, 100_000],
    ] as const) {
      WGS84_ELLIPSOID.getCartographicToPosition(degrees(latitude), degrees(longitude), height, position)
      earthCenteredToGeodetic(position.x, position.y, position.z, result)
      WGS84_ELLIPSOID.getPositionToCartographic(position, cartographic)
      expect(result.longitude).toBeCloseTo(cartographic.lon, 12)
      // 2e-11 rad is 0.13 mm on the ground
      expect(Math.abs(result.latitude - degrees(latitude))).toBeLessThan(2e-11)
      expect(Math.abs(result.heightMeters - height)).toBeLessThan(1e-4)
    }
  })
})
