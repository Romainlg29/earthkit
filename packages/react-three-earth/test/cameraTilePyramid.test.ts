import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import type { Vector3 } from 'three'
import { PerspectiveCamera } from 'three'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { computeCameraTilePyramid, computeViewTilePyramid, horizonCap, type PyramidTile } from '../src/vector/CameraTilePyramid.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { createCartographicTarget } from './helpers/cartographicTarget.js'

const WIDTH = 1000
const HEIGHT = 650

const pyramidFor = (view: { center: [number, number]; distanceMeters: number; headingDegrees: number; pitchDegrees: number }): PyramidTile[] => {
  const camera = new PerspectiveCamera(60, WIDTH / HEIGHT, 1, 1e8)

  setCameraView(camera, view)
  camera.updateMatrixWorld()
  const cameraPosition = camera.position.clone()

  return computeCameraTilePyramid({
    camera,
    widthPixels: WIDTH,
    heightPixels: HEIGHT,
    toScenePosition: (longitude, latitude, target) => WGS84_ELLIPSOID.getCartographicToPosition(latitude, longitude, 0, target) as Vector3,
    visibleCap: horizonCap(cameraPosition),
    cameraHeightMeters: (WGS84_ELLIPSOID.getPositionToCartographic(cameraPosition, createCartographicTarget()) as { height: number }).height,
    maximumZoom: 22,
  })
}

describe('computeCameraTilePyramid', () => {
  it('covers a top-down view with a few tiles of the camera zoom', () => {
    // 60 km straight down at 35° N: about zoom 9.2 on a 650-pixel-high, 60° view.
    const tiles = pyramidFor({ center: [138.75, 35.4], distanceMeters: 60_000, headingDegrees: 0, pitchDegrees: -90 })
    const zooms = new Set(tiles.map(tile => tile.z))

    expect([...zooms]).toEqual([9])
    expect(tiles.length).toBeGreaterThanOrEqual(4)
    expect(tiles.length).toBeLessThanOrEqual(12)
  })
})

const overlapping = (tiles: PyramidTile[]): boolean => {
  const ranges = tiles.map(({ x, y, z }) => [x / 2 ** z, y / 2 ** z, (x + 1) / 2 ** z, (y + 1) / 2 ** z] as const)

  return ranges.some((rangeA, i) =>
    ranges.some((rangeB, j) => i !== j && rangeA[0] < rangeB[2] && rangeB[0] < rangeA[2] && rangeA[1] < rangeB[3] && rangeB[1] < rangeA[3]),
  )
}

describe('computeCameraTilePyramid, pitched and from afar', () => {
  it('goes deeper near the camera and shallower towards the horizon, without overlaps', () => {
    const tiles = pyramidFor({ center: [138.75, 35.4], distanceMeters: 25_000, headingDegrees: 30, pitchDegrees: -40 })
    const zooms = tiles.map(tile => tile.z)

    expect(Math.min(...zooms)).toBeLessThan(10)
    expect(Math.max(...zooms)).toBeGreaterThan(10)
    expect(overlapping(tiles)).toBe(false)
  })

  it('stays bounded looking along the ground (no splitting down to the deepest zoom under the camera)', () => {
    const tiles = pyramidFor({ center: [138.73, 35.25], distanceMeters: 12_000, headingDegrees: 0, pitchDegrees: -10 })

    expect(tiles.length).toBeLessThanOrEqual(128)
    expect(Math.max(...tiles.map(tile => tile.z))).toBeLessThanOrEqual(16)
    expect(overlapping(tiles)).toBe(false)
  })

  it('leaves out tiles behind the horizon', () => {
    // From 8000 km above Japan: Japan is in, the Atlantic (the far side of the globe) is not.
    const tiles = pyramidFor({ center: [138, 36], distanceMeters: 8_000_000, headingDegrees: 0, pitchDegrees: -90 })
    const covers = (longitude: number, latitude: number) =>
      tiles.some(({ x, y, z }) => {
        const count = 2 ** z
        const tileX = ((longitude + 180) / 360) * count
        const latitudeRadians = (latitude * Math.PI) / 180
        const tileY = ((1 - Math.log(Math.tan(latitudeRadians) + 1 / Math.cos(latitudeRadians)) / Math.PI) / 2) * count

        return Math.floor(tileX) === x && Math.floor(tileY) === y
      })

    expect(covers(138, 36)).toBe(true)
    expect(covers(-30, 30)).toBe(false)
  })
})

describe('computeViewTilePyramid', () => {
  it('takes the ground at the terrain height under the view: on a plateau tiles are deeper', () => {
    const view = new ViewMorph()
    const camera = new PerspectiveCamera(60, WIDTH / HEIGHT, 1, 1e8)

    // 1.2 km straight down onto a 3900 m plateau: the camera stands 5.1 km above the ellipsoid.
    setCameraView(camera, { center: [-90, 0, 3900], distanceMeters: 1200, headingDegrees: 0, pitchDegrees: -90 })
    const onEllipsoid = Math.max(...computeViewTilePyramid({ camera, widthPixels: WIDTH, heightPixels: HEIGHT, view, maximumZoom: 22 }).map(tile => tile.z))
    const onPlateau = Math.max(
      ...computeViewTilePyramid({ camera, widthPixels: WIDTH, heightPixels: HEIGHT, view, maximumZoom: 22, groundHeightMeters: 3900 }).map(tile => tile.z),
    )

    expect(onPlateau - onEllipsoid).toBe(2)
  })
})
