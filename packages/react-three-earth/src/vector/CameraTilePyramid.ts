import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Frustum, Matrix4, Sphere, Vector3, Vector4, type Camera } from 'three'

import type { ViewMorph } from '../view/ViewMorph.js'
import { longitudeToMercatorX, mercatorScaleFactor, mercatorYToLatitude, wrapMercatorXNear } from '../view/webMercator.js'
import { mercatorRowToLatitude } from '../view/webMercatorShared.js'

/** A Web Mercator tile (XYZ, y down from the north). */
export interface PyramidTile {
  x: number
  y: number
  z: number
}

export interface CameraTilePyramidInput {
  camera: Camera
  widthPixels: number
  heightPixels: number
  /**
   * Scene position of a point on the surface (height 0), on the globe or the flat map. Writes `target`. On the flat
   * map, place every point of a tile on the world copy of `tileCenterLongitudeRadians`, so a tile never spans two copies.
   */
  toScenePosition: (longitudeRadians: number, latitudeRadians: number, target: Vector3, tileCenterLongitudeRadians: number) => Vector3
  /**
   * On the globe, the part of the Earth the camera can see: a cap around the point under the camera, out to the
   * horizon (`horizonCap`). Null on the flat map, where tile bounds also lose the Earth's bulge.
   */
  visibleCap: VisibleCap | null
  /** Height of the camera above the ground, in scene metres: no tile is nearer than this. */
  cameraHeightMeters: number
  /** Deepest tile zoom. */
  maximumZoom: number
  /** Most tiles returned; past it, tiles stop splitting. Default: 128. */
  maximumTiles?: number
  /**
   * A tile splits when its half-edge spans more than this on the screen, in CSS pixels. Default: 512, as MapLibre:
   * a 512-pixel tile of zoom z is drawn while the camera's zoom is between z and z + 1.
   */
  splitPixels?: number
}

/** The ground seen from a camera above the globe: every point within `angleRadians` (along the surface) of the point below it. */
export interface VisibleCap {
  longitudeRadians: number
  latitudeRadians: number
  angleRadians: number
}

/**
 * The cap of the globe a camera at this ECEF position can see, out to the horizon and a little past it, where
 * mountains still rise above it.
 */
export const horizonCap = (cameraPosition: Vector3): VisibleCap => {
  const distance = cameraPosition.length()
  const heightMeters = Math.max(1, distance - EARTH_RADIUS_METERS)
  const toHorizon = Math.acos(EARTH_RADIUS_METERS / (EARTH_RADIUS_METERS + heightMeters))
  const pastHorizon = Math.acos(EARTH_RADIUS_METERS / (EARTH_RADIUS_METERS + MAXIMUM_TERRAIN_HEIGHT_METERS))

  return {
    longitudeRadians: Math.atan2(cameraPosition.y, cameraPosition.x),
    latitudeRadians: Math.asin(Math.max(-1, Math.min(1, cameraPosition.z / Math.max(distance, 1)))),
    // Geocentric rather than geodetic latitude and a spherical Earth: a degree of slack covers the difference.
    angleRadians: Math.min(Math.PI, toHorizon + pastHorizon + Math.PI / 180),
  }
}

/** Angle along a sphere between two points, in radians (haversine). */
const angleBetween = (longitudeA: number, latitudeA: number, longitudeB: number, latitudeB: number): number => {
  const sinLatitude = Math.sin((latitudeB - latitudeA) / 2)
  const sinLongitude = Math.sin((longitudeB - longitudeA) / 2)
  const haversine = sinLatitude * sinLatitude + Math.cos(latitudeA) * Math.cos(latitudeB) * sinLongitude * sinLongitude

  return 2 * Math.asin(Math.min(1, Math.sqrt(haversine)))
}

/**
 * True when no point of the tile lies in the cap: the tile is behind the horizon.
 *
 * @hot
 */
const isOutsideCap = (cap: VisibleCap, bounds: TileBounds): boolean => {
  const { west, south, east, north } = bounds
  // The tile's point nearest the cap's centre: its longitude and latitude clamped into the tile.
  const eastOfWest = (((cap.longitudeRadians - west) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const inside = eastOfWest <= east - west

  if (inside) {
    return (
      angleBetween(cap.longitudeRadians, cap.latitudeRadians, cap.longitudeRadians, Math.min(north, Math.max(south, cap.latitudeRadians))) > cap.angleRadians
    )
  }

  // Outside its longitudes: the nearest point lies on one of its two meridian edges.
  return Math.min(angleToMeridianEdge(cap, west, bounds), angleToMeridianEdge(cap, east, bounds)) > cap.angleRadians
}

/**
 * Angle from the cap's centre to a meridian edge of the tile: where the great circle from the centre meets the
 * meridian at a right angle, clamped to the tile's latitudes.
 *
 * @hot
 */
const angleToMeridianEdge = (cap: VisibleCap, edge: number, bounds: TileBounds): number => {
  const difference = wrapAngle(cap.longitudeRadians - edge)
  const cosine = Math.cos(difference)
  const foot = cosine > 1e-9 ? Math.atan(Math.tan(cap.latitudeRadians) / cosine) : cap.latitudeRadians >= 0 ? Math.PI / 2 : -Math.PI / 2
  const latitude = Math.min(bounds.north, Math.max(bounds.south, foot))

  return angleBetween(cap.longitudeRadians, cap.latitudeRadians, edge, latitude)
}

/** A tile's edges, in radians. */
interface TileBounds {
  west: number
  south: number
  east: number
  north: number
}

const wrapAngle = (radians: number): number => {
  return radians - 2 * Math.PI * Math.round(radians / (2 * Math.PI))
}

/** Terrain can rise this far above the ellipsoid: tile bounds include it. */
const MAXIMUM_TERRAIN_HEIGHT_METERS = 9000
const EARTH_RADIUS_METERS = 6_378_137
/** Below this zoom tiles are too large for nine samples to bound them: they always split. */
const ALWAYS_SPLIT_BELOW_ZOOM = 2
const SAMPLES_PER_SIDE = 3

const frustum = new Frustum()
const viewProjection = new Matrix4()
const sphere = new Sphere()
const clip = new Vector4()
const cameraPosition = new Vector3()
const samples = Array.from({ length: SAMPLES_PER_SIDE * SAMPLES_PER_SIDE }, () => new Vector3())
const screen = Array.from({ length: SAMPLES_PER_SIDE * SAMPLES_PER_SIDE }, () => ({ x: 0, y: 0 }))
const tileBounds: TileBounds = { west: 0, south: 0, east: 0, north: 0 }
/** The sample indices at either end of each edge of the sample grid (half a tile edge long), in pairs. */
const SAMPLE_EDGES = new Uint8Array(
  Array.from({ length: SAMPLES_PER_SIDE * SAMPLES_PER_SIDE }, (_value, here) => {
    const row = Math.floor(here / SAMPLES_PER_SIDE)
    const column = here % SAMPLES_PER_SIDE
    const right = column + 1 < SAMPLES_PER_SIDE ? [here, here + 1] : []
    const below = row + 1 < SAMPLES_PER_SIDE ? [here, here + SAMPLES_PER_SIDE] : []

    return [...right, ...below]
  }).flat(),
)

/** Latitude of a Web Mercator row edge (`row` from 0 at the north to 2^z at the south), in radians. */
export const tileRowToLatitude = (row: number, z: number): number => {
  return mercatorRowToLatitude(row / 2 ** z)
}

/**
 * The tiles symbols are laid out from, chosen from the camera rather than from terrain regions (whose levels vary
 * across the screen and would repeat or drop labels at their seams). Like MapLibre's source cache: one zoom per area
 * of the screen, deeper where the ground is close. A quadtree descends from zoom 0, dropping tiles outside the view
 * or behind the horizon, and splits a tile while it covers more than `splitPixels` per half-edge on the screen. The
 * returned tiles do not overlap. Shared with 3D extrusions (W12).
 */
export const computeCameraTilePyramid = (input: CameraTilePyramidInput): PyramidTile[] => {
  const { camera, maximumZoom, maximumTiles = 128, splitPixels = 512 } = input

  camera.updateMatrixWorld()
  cameraPosition.setFromMatrixPosition(camera.matrixWorld)
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, (camera as { reversedDepth?: boolean }).reversedDepth ?? false)
  const result: PyramidTile[] = []
  let queue: PyramidTile[] = [{ x: 0, y: 0, z: 0 }]

  while (queue.length > 0) {
    const next: PyramidTile[] = []

    for (let index = 0; index < queue.length; index++) {
      const tile = queue[index]!
      const decision = classify(tile, input, splitPixels)

      if (decision === 'cull') continue

      // Leaves already kept plus everything still queued: splitting must not pass the limit.
      const committed = result.length + next.length + (queue.length - index)

      if (decision === 'split' && tile.z < maximumZoom && committed + 3 <= maximumTiles) {
        const { x, y, z } = tile

        next.push(
          { x: x * 2, y: y * 2, z: z + 1 },
          { x: x * 2 + 1, y: y * 2, z: z + 1 },
          { x: x * 2, y: y * 2 + 1, z: z + 1 },
          { x: x * 2 + 1, y: y * 2 + 1, z: z + 1 },
        )
      } else result.push(tile)
    }

    queue = next
  }

  return result
}

/**
 * Whether a tile is culled (behind the horizon or out of view), split (too large on the screen) or kept.
 *
 * @hot
 */
const classify = (tile: PyramidTile, input: CameraTilePyramidInput, splitPixels: number): 'cull' | 'split' | 'keep' => {
  const { x, y, z } = tile
  const count = 2 ** z
  const cap = input.visibleCap

  tileBounds.west = (x / count) * 2 * Math.PI - Math.PI
  tileBounds.east = ((x + 1) / count) * 2 * Math.PI - Math.PI
  tileBounds.north = tileRowToLatitude(y, z)
  tileBounds.south = tileRowToLatitude(y + 1, z)
  if (cap !== null && isOutsideCap(cap, tileBounds)) return 'cull'

  if (z < ALWAYS_SPLIT_BELOW_ZOOM) return 'split'

  sampleTile(tile, input)
  if (!boundsInView(count, cap !== null)) return 'cull'

  const pixels = projectSamples(input) ? longestScreenEdge() : behindCameraPixels(input)

  return pixels > splitPixels ? 'split' : 'keep'
}

/**
 * Fills `samples` with a grid of the tile's points in the scene.
 *
 * @hot
 */
const sampleTile = ({ x, y, z }: PyramidTile, input: CameraTilePyramidInput): void => {
  const count = 2 ** z
  const centerLongitude = (tileBounds.west + tileBounds.east) / 2

  for (let row = 0; row < SAMPLES_PER_SIDE; row++) {
    const latitude = tileRowToLatitude(y + row / (SAMPLES_PER_SIDE - 1), z)

    for (let column = 0; column < SAMPLES_PER_SIDE; column++) {
      const longitude = ((x + column / (SAMPLES_PER_SIDE - 1)) / count) * 2 * Math.PI - Math.PI

      input.toScenePosition(longitude, latitude, samples[row * SAMPLES_PER_SIDE + column]!, centerLongitude)
    }
  }
}

/**
 * Whether the sphere around the samples, widened for the bulge and terrain, meets the view.
 *
 * @hot
 */
const boundsInView = (count: number, globe: boolean): boolean => {
  sphere.setFromPoints(samples)
  // The ground bulges between samples on the globe, and terrain rises above the ellipsoid.
  const halfAngle = Math.min(Math.PI / 2, Math.PI / count)
  // Terrain margin: up to the highest summit, but no more than the tile's own size, so small tiles near the camera
  // are not kept (and split) far outside the view.
  const tileSize = longestSampleEdge() * 2

  const margin = Math.min(MAXIMUM_TERRAIN_HEIGHT_METERS, tileSize) + (globe ? EARTH_RADIUS_METERS * (1 - Math.cos(halfAngle / 2)) : 0)

  sphere.radius += margin

  return frustum.intersectsSphere(sphere)
}

/**
 * Projects the samples into `screen`, in CSS pixels; false when one lies behind the camera.
 *
 * @hot
 */
const projectSamples = ({ widthPixels, heightPixels }: CameraTilePyramidInput): boolean => {
  for (let index = 0; index < samples.length; index++) {
    clip.set(samples[index]!.x, samples[index]!.y, samples[index]!.z, 1).applyMatrix4(viewProjection)
    if (clip.w <= 1e-6) return false

    screen[index]!.x = ((clip.x / clip.w + 1) / 2) * widthPixels
    screen[index]!.y = ((1 - clip.y / clip.w) / 2) * heightPixels
  }

  return true
}

/**
 * The size on the screen of a tile reaching behind the camera, where projected sizes mean nothing: estimated from its
 * distance, never nearer than the camera's height.
 *
 * @hot
 */
const behindCameraPixels = (input: CameraTilePyramidInput): number => {
  const halfEdge = longestSampleEdge()
  let nearest = Infinity

  for (const sample of samples) nearest = Math.min(nearest, sample.distanceTo(cameraPosition))

  const focalLengthPixels = (input.camera.projectionMatrix.elements[5]! * input.heightPixels) / 2

  return (halfEdge * focalLengthPixels) / Math.max(nearest - halfEdge, input.cameraHeightMeters, 1)
}

/**
 * The longest edge of the sample grid in the scene, in metres.
 *
 * @hot
 */
const longestSampleEdge = (): number => {
  let longestSquared = 0

  for (let edge = 0; edge < SAMPLE_EDGES.length / 2; edge++) {
    longestSquared = Math.max(longestSquared, samples[SAMPLE_EDGES[edge * 2]!]!.distanceToSquared(samples[SAMPLE_EDGES[edge * 2 + 1]!]!))
  }

  return Math.sqrt(longestSquared)
}

/**
 * The longest edge of the sample grid on the screen (`screen`), in CSS pixels.
 *
 * @hot
 */
const longestScreenEdge = (): number => {
  let longestSquared = 0

  for (let edge = 0; edge < SAMPLE_EDGES.length / 2; edge++) {
    const from = screen[SAMPLE_EDGES[edge * 2]!]!
    const to = screen[SAMPLE_EDGES[edge * 2 + 1]!]!

    longestSquared = Math.max(longestSquared, (from.x - to.x) ** 2 + (from.y - to.y) ** 2)
  }

  return Math.sqrt(longestSquared)
}

/** What `computeViewTilePyramid` chooses tiles from. */
export interface ViewTilePyramidInput {
  camera: Camera
  widthPixels: number
  heightPixels: number
  view: ViewMorph
  maximumZoom: number
  /** The terrain height at the screen centre, in metres. Default: 0. */
  groundHeightMeters?: number
}

/**
 * The camera's tiles on the globe (`view.morph` 0) or on the flat map (1), for labels facing the viewer and 3D
 * extrusions, with the ground taken at `groundHeightMeters` (the terrain at the screen centre): on a plateau tiles are
 * nearer than the ellipsoid, so deeper. Not meant for frames inside the morph, where the ground is between the two.
 */
export const computeViewTilePyramid = (input: ViewTilePyramidInput): PyramidTile[] => {
  const { camera, widthPixels, heightPixels, view, maximumZoom, groundHeightMeters = 0 } = input
  const flat = view.morph === 1

  camera.updateMatrixWorld()
  const position = new Vector3().setFromMatrixPosition(camera.matrixWorld)

  return computeCameraTilePyramid({
    camera,
    widthPixels,
    heightPixels,
    toScenePosition: (longitude, latitude, target, centerLongitude) => {
      samplePlace.longitudeRadians = longitude
      samplePlace.latitudeRadians = latitude
      samplePlace.heightMeters = groundHeightMeters
      samplePlace.referenceLongitudeRadians = centerLongitude

      return toScenePosition(view, flat, samplePlace, target)
    },
    visibleCap: flat ? null : horizonCap(position),
    cameraHeightMeters: Math.max(1, cameraHeightAboveSurface(view, flat, position) - groundHeightMeters * (flat ? flatHeightScale(view, position) : 1)),
    maximumZoom,
  })
}

/** A geographic point to place in the scene. */
export interface ScenePlace {
  longitudeRadians: number
  latitudeRadians: number
  heightMeters: number
  /** On the flat map, the point goes on this longitude's world copy (its own longitude for the copy nearest the camera). */
  referenceLongitudeRadians: number
}

const samplePlace: ScenePlace = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0, referenceLongitudeRadians: 0 }

/**
 * Scene position of a geographic point: on the globe, or on the flat map's world copy nearest the camera (the copy of
 * `referenceLongitudeRadians`, so points of one tile stay together).
 */
export const toScenePosition = (view: ViewMorph, flat: boolean, place: ScenePlace, target: Vector3): Vector3 => {
  const { longitudeRadians, latitudeRadians, heightMeters, referenceLongitudeRadians } = place

  if (!flat) return WGS84_ELLIPSOID.getCartographicToPosition(latitudeRadians, longitudeRadians, heightMeters, target) as Vector3

  const flatPoint = view.geodeticToFlat(longitudeRadians, latitudeRadians, heightMeters, target)
  const referenceX = longitudeToMercatorX(referenceLongitudeRadians)

  flatPoint.x += wrapMercatorXNear(referenceX, view.worldCopyReferenceXMeters) - referenceX

  return flatPoint.applyMatrix4(view.flatToEarth)
}

const surfacePoint = new Vector3()
// 3d-tiles-renderer's getPositionToCartographic writes this target's `lat`, `lon` and `height`.
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** On the flat map heights grow by the Web Mercator scale factor: its value under the camera. */
const flatHeightScale = (view: ViewMorph, cameraPosition: Vector3): number => {
  return mercatorScaleFactor(mercatorYToLatitude(surfacePoint.copy(cameraPosition).applyMatrix4(view.earthToFlat).y))
}

/** The camera's height above the ellipsoid (the map's plane on the flat map), in scene metres. */
const cameraHeightAboveSurface = (view: ViewMorph, flat: boolean, cameraPosition: Vector3): number => {
  if (flat) return surfacePoint.copy(cameraPosition).applyMatrix4(view.earthToFlat).z * view.scale

  WGS84_ELLIPSOID.getPositionToCartographic(cameraPosition, cartographic)

  return cartographic.height
}
