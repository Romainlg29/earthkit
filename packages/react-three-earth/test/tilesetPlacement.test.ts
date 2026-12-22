import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import type { Box3, Sphere } from 'three'
import { MathUtils, Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { toCartesian } from '../src/core/camera.js'
import { measureRegion, type TileVolume } from '../src/core/tileset/TilesetPlacement.js'
import { tilesetMatrix } from '../src/core/tileset/tilesetPlacementMatrix.js'

const NOWHERE = { position: null, headingDegrees: 0, heightOffsetMeters: 0 }

/** A tile's box, `halfSizeMeters` about the origin of `frame`. */
const volumeAt = (frame: Matrix4, halfSizeMeters: number): TileVolume => ({
  getSphere: (target: Sphere) => void target.set(new Vector3().setFromMatrixPosition(frame), halfSizeMeters * Math.sqrt(3)),
  getOBB: (box: Box3, matrix: Matrix4) => {
    box.min.setScalar(-halfSizeMeters)
    box.max.setScalar(halfSizeMeters)
    matrix.copy(frame)
  },
})
const eastNorthUp = (longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): Matrix4 =>
  WGS84_ELLIPSOID.getEastNorthUpFrame(MathUtils.degToRad(latitudeDegrees), MathUtils.degToRad(longitudeDegrees), heightMeters, new Matrix4())

describe('where a tileset stands', () => {
  it('puts the origin of a capture in its own coordinates at the position, z up and y north', () => {
    const matrix = tilesetMatrix(new Vector3(5, 5, 5), 0, { position: [2.35, 48.86, 35], headingDegrees: 0, heightOffsetMeters: 3 })

    expect(new Vector3().applyMatrix4(matrix).distanceTo(toCartesian([2.35, 48.86, 38]))).toBeLessThan(1e-6)
    expect(new Vector3(0, 0, 100).applyMatrix4(matrix).distanceTo(toCartesian([2.35, 48.86, 138]))).toBeLessThan(1e-6)
    expect(new Vector3(0, 100, 0).applyMatrix4(matrix).z).toBeGreaterThan(toCartesian([2.35, 48.86, 38]).z)
  })

  it('turns clockwise from north', () => {
    const position: [number, number, number] = [0, 0, 0]
    const matrix = tilesetMatrix(new Vector3(), 0, { position, headingDegrees: 90, heightOffsetMeters: 0 })
    // North of the capture now faces east, which is +y at 0°, 0°.
    const north = new Vector3(0, 1, 0).transformDirection(matrix)

    expect(north.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-9)
  })

  it('leaves a tileset that is on the Earth where its author put it, to the bit', () => {
    expect(tilesetMatrix(toCartesian([10, 45, 100]), 80, NOWHERE).equals(new Matrix4())).toBe(true)
  })

  it('moves a tileset that is on the Earth so that the middle of its foot stands at the position', () => {
    const center = toCartesian([10, 45, 100])
    const matrix = tilesetMatrix(center, 80, { position: [-90, 10, 500], headingDegrees: 0, heightOffsetMeters: 0 })

    expect(
      toCartesian([10, 45, 80])
        .applyMatrix4(matrix)
        .distanceTo(toCartesian([-90, 10, 500])),
    ).toBeLessThan(1e-6)
    expect(center.applyMatrix4(matrix).distanceTo(toCartesian([-90, 10, 520]))).toBeLessThan(1e-6)
  })

  it('raises a tileset by the height offset alone', () => {
    const center = toCartesian([10, 45, 100])
    const matrix = tilesetMatrix(center, 80, { ...NOWHERE, heightOffsetMeters: 25 })

    expect(center.applyMatrix4(matrix).distanceTo(toCartesian([10, 45, 125]))).toBeLessThan(1e-6)
  })
})

describe('the region of a tile', () => {
  it('holds the corners of its box', () => {
    const [west, south, east, north, bottom, top] = measureRegion(volumeAt(eastNorthUp(10, 0, 1000), 100), new Matrix4()) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ]

    expect(MathUtils.radToDeg(west)).toBeCloseTo(10 - 100 / 111_320, 5)
    expect(MathUtils.radToDeg(east)).toBeCloseTo(10 + 100 / 111_320, 5)
    expect(MathUtils.radToDeg(south)).toBeCloseTo(-100 / 110_574, 5)
    expect(MathUtils.radToDeg(north)).toBeCloseTo(100 / 110_574, 5)
    expect(bottom).toBeCloseTo(900, 1)
    expect(top).toBeCloseTo(1100, 1)
  })

  it('stays narrow across the antimeridian', () => {
    const [west, , east] = measureRegion(volumeAt(eastNorthUp(180, 0, 0), 1000), new Matrix4()) as [number, number, number]

    expect(MathUtils.radToDeg(east - west)).toBeCloseTo(2000 / 111_320, 4)
  })
})
