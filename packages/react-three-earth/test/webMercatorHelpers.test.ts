import { describe, expect, it } from 'vitest'

import { wrapLongitudeDegrees as exportedWrap } from '../src/core/projection.js'
import {
  WEB_MERCATOR_MAX_LATITUDE_DEGREES,
  latitudeDegreesToNormalizedMercatorY,
  mercatorRowToLatitude,
  wrapLongitudeDegrees,
} from '../src/view/webMercatorShared.js'

describe('wrapLongitudeDegrees', () => {
  it('is still exported from projection', () => {
    expect(exportedWrap).toBe(wrapLongitudeDegrees)
  })

  it('brings degrees into [-180, 180)', () => {
    expect(wrapLongitudeDegrees(0)).toBe(0)
    expect(wrapLongitudeDegrees(180)).toBe(-180)
    expect(wrapLongitudeDegrees(-180)).toBe(-180)
    expect(wrapLongitudeDegrees(540)).toBe(-180)
    expect(wrapLongitudeDegrees(190)).toBe(-170)
    expect(wrapLongitudeDegrees(-190)).toBe(170)
    expect(wrapLongitudeDegrees(179.5)).toBe(179.5)
    expect(wrapLongitudeDegrees(NaN)).toBeNaN()
  })

  it('keeps the sign of a wrapped zero positive', () => {
    expect(Object.is(wrapLongitudeDegrees(-0), 0)).toBe(true)
    expect(Object.is(wrapLongitudeDegrees(360), 0)).toBe(true)
  })
})

describe('latitudeDegreesToNormalizedMercatorY', () => {
  it('is 0.5 at the equator and symmetric about it', () => {
    expect(latitudeDegreesToNormalizedMercatorY(0)).toBe(0.5)
    expect(latitudeDegreesToNormalizedMercatorY(40) + latitudeDegreesToNormalizedMercatorY(-40)).toBeCloseTo(1, 12)
  })

  it('reaches the square edges at the maximum latitude and clamps beyond', () => {
    expect(WEB_MERCATOR_MAX_LATITUDE_DEGREES).toBeCloseTo(85.0511287798, 9)
    expect(latitudeDegreesToNormalizedMercatorY(WEB_MERCATOR_MAX_LATITUDE_DEGREES)).toBeCloseTo(1, 12)
    expect(latitudeDegreesToNormalizedMercatorY(-WEB_MERCATOR_MAX_LATITUDE_DEGREES)).toBeCloseTo(0, 12)
    expect(latitudeDegreesToNormalizedMercatorY(90)).toBe(latitudeDegreesToNormalizedMercatorY(WEB_MERCATOR_MAX_LATITUDE_DEGREES))
    expect(latitudeDegreesToNormalizedMercatorY(NaN)).toBeNaN()
  })
})

describe('mercatorRowToLatitude', () => {
  it('runs from the north edge at 0 to the south edge at 1', () => {
    const maximum = (WEB_MERCATOR_MAX_LATITUDE_DEGREES * Math.PI) / 180

    expect(mercatorRowToLatitude(0)).toBeCloseTo(maximum, 12)
    expect(mercatorRowToLatitude(0.5)).toBe(0)
    expect(mercatorRowToLatitude(1)).toBeCloseTo(-maximum, 12)
  })

  it('matches the tile row formula bit for bit at power-of-two counts', () => {
    for (const z of [0, 1, 5, 12, 22]) {
      for (const row of [0, 0.5, 1, 3, 2 ** z / 3, 2 ** z - 1, 2 ** z]) {
        expect(mercatorRowToLatitude(row / 2 ** z)).toBe(Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** z))))
      }
    }
  })
})
