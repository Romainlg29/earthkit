import { Ellipsoid, WGS84_ELLIPSOID } from '3d-tiles-renderer'
import type { Vector3 } from 'three'
import { PerspectiveCamera, Raycaster, Vector2, Vector3 as Vector } from 'three'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { computeCameraTilePyramid, computeViewTilePyramid, horizonCap, type PyramidTile } from '../src/vector/CameraTilePyramid.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { createCartographicTarget } from './helpers/cartographicTarget.js'

const WIDTH = 1000
const HEIGHT = 650

const pyramidFor = (
  view: { center: [number, number]; distanceMeters: number; headingDegrees: number; pitchDegrees: number },
  limits: { maximumZoom?: number; maximumTiles?: number; marginMeters?: number } = {},
): PyramidTile[] => {
  const camera = new PerspectiveCamera(60, WIDTH / HEIGHT, 1, 1e8)

  setCameraView(camera, view)
  camera.updateMatrixWorld()
  const cameraPosition = camera.position.clone()

  return computeCameraTilePyramid({
    camera,
    widthPixels: WIDTH,
    heightPixels: HEIGHT,
    toScenePosition: ({ longitudeRadians, latitudeRadians, heightMeters }, target) =>
      WGS84_ELLIPSOID.getCartographicToPosition(latitudeRadians, longitudeRadians, heightMeters, target) as Vector3,
    visibleCap: horizonCap(cameraPosition),
    cameraHeightMeters: (WGS84_ELLIPSOID.getPositionToCartographic(cameraPosition, createCartographicTarget()) as { height: number }).height,
    maximumZoom: 22,
    ...limits,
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

describe('computeCameraTilePyramid near the ground', () => {
  const view = { center: [138.75, 35.4] as [number, number], distanceMeters: 600, headingDegrees: 30, pitchDegrees: -45 }

  it.each([0, 150])('holds all the ground on the screen, up to its corners, %i m over the ellipsoid', heightMeters => {
    const ground = new Ellipsoid(...(WGS84_ELLIPSOID.radius.toArray().map(radius => radius + heightMeters) as [number, number, number]))
    const tiles = pyramidFor(view)
    const camera = new PerspectiveCamera(60, WIDTH / HEIGHT, 1, 1e8)
    const raycaster = new Raycaster()
    const point = new Vector()

    setCameraView(camera, view)
    camera.updateMatrixWorld()
    for (let step = 0; step < 121; step++) {
      raycaster.setFromCamera(new Vector2((step % 11) / 5 - 1, Math.floor(step / 11) / 5 - 1), camera)
      expect(ground.intersectRay(raycaster.ray, point)).not.toBeNull()
      const up = WGS84_ELLIPSOID.getPositionToNormal(point, new Vector()) as Vector
      const x = Math.atan2(up.y, up.x) / (2 * Math.PI) + 0.5
      const y = 0.5 - Math.atanh(up.z) / (2 * Math.PI)

      expect(tiles.some(tile => Math.floor(x * 2 ** tile.z) === tile.x && Math.floor(y * 2 ** tile.z) === tile.y)).toBe(true)
    }
  })

  it('leaves out the tiles beside and behind the camera, but for the margin asked for', () => {
    const tiles = pyramidFor(view).length

    // 126 when a tile was in view as soon as the sphere around it was.
    expect(tiles).toBeLessThan(110)
    expect(pyramidFor(view, { marginMeters: 1000 }).length).toBeGreaterThan(tiles)
  })
})

describe('computeCameraTilePyramid at its limits', () => {
  const view = { center: [138.75, 35.4] as [number, number], distanceMeters: 5000, headingDegrees: 30, pitchDegrees: -40 }
  const count = (tiles: PyramidTile[], zoom: number) => tiles.filter(tile => tile.z === zoom).length
  const unsplit = (tiles: PyramidTile[]) => tiles.filter(tile => tile.unsplit === true)

  it('spends the tiles it may return near the camera, and tells which it left whole', () => {
    const free = pyramidFor(view, { maximumTiles: 10_000 })
    const deepest = Math.max(...free.map(tile => tile.z))
    const capped = pyramidFor(view, { maximumTiles: Math.round(free.length * 0.8) })

    expect(unsplit(free)).toEqual([])
    expect(capped.length).toBeLessThan(free.length)
    expect(count(capped, deepest)).toBe(count(free, deepest))
    expect(unsplit(capped).length).toBeGreaterThan(0)
    expect(unsplit(capped).every(tile => tile.z < deepest)).toBe(true)
    expect(overlapping(capped)).toBe(false)
  })

  it('tells the tiles the maximum zoom left whole from those small enough on the screen', () => {
    const maximumZoom = Math.max(...pyramidFor(view).map(tile => tile.z)) - 1
    const tiles = pyramidFor(view, { maximumZoom })

    expect(unsplit(tiles).length).toBeGreaterThan(0)
    expect(unsplit(tiles).length).toBeLessThan(count(tiles, maximumZoom))
    expect(unsplit(tiles).every(tile => tile.z === maximumZoom)).toBe(true)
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
