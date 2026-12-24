import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Frustum, Matrix4, Sphere, Vector3, type Camera } from 'three'

import { WGS84_FIRST_ECCENTRICITY_SQUARED, WGS84_SEMI_MAJOR_AXIS_METERS } from '../core/geodesy.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import { longitudeToMercatorX, mercatorScaleFactor, mercatorYToLatitude, wrapMercatorXNear } from '../view/webMercator.js'
import { mercatorRowToLatitude } from '../view/webMercatorShared.js'

/** A Web Mercator tile (XYZ, y down from the north). */
export interface PyramidTile {
  x: number
  y: number
  z: number
  /** The view asks for deeper tiles here than `maximumZoom` or `maximumTiles` allows: it is nearer than its zoom tells. */
  unsplit?: boolean
}

export interface CameraTilePyramidInput {
  camera: Camera
  widthPixels: number
  heightPixels: number
  /**
   * Scene position of a point on the surface, on the globe or the flat map. Writes `target`. On the flat
   * map, place every point of a tile on the world copy of its `referenceLongitudeRadians`, so a tile never spans two copies.
   */
  toScenePosition: (place: Readonly<ScenePlace>, target: Vector3) => Vector3
  /**
   * On the globe, the part of the Earth the camera can see: a cap around the point under the camera, out to the
   * horizon (`horizonCap`). Null on the flat map, where tile bounds also lose the Earth's bulge.
   */
  visibleCap: VisibleCap | null
  /** The ground's height above the ellipsoid, in metres. Default: 0. */
  groundHeightMeters?: number
  /** Height of the camera above the ground, in scene metres: no tile is nearer than this. */
  cameraHeightMeters: number
  /** Deepest tile zoom. */
  maximumZoom: number
  /** Most tiles returned: the largest on the screen split first, and past it the rest stay whole. Default: 128. */
  maximumTiles?: number
  /**
   * A tile splits when its half-edge spans more than this on the screen, in CSS pixels. Default: 512, as MapLibre:
   * a 512-pixel tile of zoom z is drawn while the camera's zoom is between z and z + 1.
   */
  splitPixels?: number
  /** Ground kept around the view, in metres, at least a quarter of each tile. Default: 0. */
  marginMeters?: number
}

/** The ground seen from a camera above the globe: every point within `angleRadians` (along the surface) of the point below it. */
export interface VisibleCap {
  longitudeRadians: number
  latitudeRadians: number
  angleRadians: number
}

const createVisibleCap = (): VisibleCap => ({ longitudeRadians: 0, latitudeRadians: 0, angleRadians: 0 })

/**
 * The cap of the globe a camera at this ECEF position can see, out to the horizon and a little past it, where
 * mountains still rise above it.
 */
export const horizonCap = (cameraPosition: Vector3, target: VisibleCap = createVisibleCap()): VisibleCap => {
  const distance = cameraPosition.length()
  const heightMeters = Math.max(1, distance - EARTH_RADIUS_METERS)
  const toHorizon = Math.acos(EARTH_RADIUS_METERS / (EARTH_RADIUS_METERS + heightMeters))
  const pastHorizon = Math.acos(EARTH_RADIUS_METERS / (EARTH_RADIUS_METERS + MAXIMUM_TERRAIN_HEIGHT_METERS))

  target.longitudeRadians = Math.atan2(cameraPosition.y, cameraPosition.x)
  target.latitudeRadians = Math.asin(Math.max(-1, Math.min(1, cameraPosition.z / Math.max(distance, 1))))
  // Geocentric rather than geodetic latitude and a spherical Earth: a degree of slack covers the difference.
  target.angleRadians = Math.min(Math.PI, toHorizon + pastHorizon + Math.PI / 180)

  return target
}

/** A point on a sphere, in radians: scratch, since V8 allocates each fraction handed to a function it does not inline. */
const nearestPoint = { longitude: 0, latitude: 0 }

/** Whether `nearestPoint` lies out of the cap, by the haversine of the angle between them. @hot */
const isNearestPointOutside = (cap: VisibleCap): boolean => {
  const sinLatitude = Math.sin((nearestPoint.latitude - cap.latitudeRadians) / 2)
  const sinLongitude = Math.sin((nearestPoint.longitude - cap.longitudeRadians) / 2)
  const haversine = sinLatitude * sinLatitude + Math.cos(cap.latitudeRadians) * Math.cos(nearestPoint.latitude) * sinLongitude * sinLongitude
  const sinReach = Math.sin(cap.angleRadians / 2)

  return haversine > sinReach * sinReach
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

  if (eastOfWest <= east - west) {
    nearestPoint.longitude = cap.longitudeRadians
    nearestPoint.latitude = Math.min(north, Math.max(south, cap.latitudeRadians))

    return isNearestPointOutside(cap)
  }

  // Outside its longitudes: the nearest point lies on one of its two meridian edges.
  nearestPoint.longitude = west
  if (!isMeridianEdgeOutside(cap, bounds)) return false

  nearestPoint.longitude = east

  return isMeridianEdgeOutside(cap, bounds)
}

/**
 * Whether the tile's meridian edge at `nearestPoint.longitude` lies out of the cap. Its nearest point is where the great
 * circle from the cap's centre meets the meridian at a right angle, clamped to the tile's latitudes.
 *
 * @hot
 */
const isMeridianEdgeOutside = (cap: VisibleCap, bounds: TileBounds): boolean => {
  const cosine = Math.cos(cap.longitudeRadians - nearestPoint.longitude)
  const foot = cosine > 1e-9 ? Math.atan(Math.tan(cap.latitudeRadians) / cosine) : cap.latitudeRadians >= 0 ? Math.PI / 2 : -Math.PI / 2

  nearestPoint.latitude = Math.min(bounds.north, Math.max(bounds.south, foot))

  return isNearestPointOutside(cap)
}

/** A tile's edges, in radians. */
interface TileBounds {
  west: number
  south: number
  east: number
  north: number
}

/** Terrain can rise this far above the ellipsoid: tile bounds include it. */
const MAXIMUM_TERRAIN_HEIGHT_METERS = 9000
const EARTH_RADIUS_METERS = 6_378_137
/** Below this zoom tiles are too large for nine samples to bound them: they always split. */
const ALWAYS_SPLIT_BELOW_ZOOM = 2
const SAMPLES_PER_SIDE = 3
/** From this zoom a tile (6° wide at most) is flat enough for one direction up. */
const FLAT_FROM_ZOOM = 6
/** How far terrain is taken to rise and fall from the ground at the screen centre, in sizes of the tile it stands in. */
const RELIEF_SHARE = 1.75
/** The ground kept around the view, as a share of each tile's size: what the camera is about to show has started loading. */
const MARGIN_SHARE = 0.25

const frustum = new Frustum()
const viewProjection = new Matrix4()
const sphere = new Sphere()
const alongRow = new Vector3()
const columnUp = new Vector3()
const cameraPosition = new Vector3()
const samples = Array.from({ length: SAMPLES_PER_SIDE * SAMPLES_PER_SIDE }, () => new Vector3())
/** The samples on the screen, in CSS pixels: x and y in turn. */
const screen = new Float64Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE * 2)
/** The latitudes of the tile's rows of samples, in radians. */
const rowLatitudes = new Float64Array(SAMPLES_PER_SIDE)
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

/** A tile of the pyramid under way, with its size on the screen in CSS pixels (Infinity for those that always split). */
interface SizedTile {
  x: number
  y: number
  z: number
  unsplit: boolean
  pixels: number
}

/** A list of tiles reused from one pyramid to the next: entries past `count` are left over. */
interface TileList {
  readonly tiles: SizedTile[]
  count: number
}

const kept: TileList = { tiles: [], count: 0 }
const waiting: TileList = { tiles: [], count: 0 }
/** The tile being split. */
const largest: SizedTile = { x: 0, y: 0, z: 0, unsplit: false, pixels: 0 }

/**
 * The tiles symbols are laid out from, chosen from the camera rather than from terrain regions (whose levels vary
 * across the screen and would repeat or drop labels at their seams). Like MapLibre's source cache: one zoom per area
 * of the screen, deeper where the ground is close. A quadtree descends from zoom 0, dropping tiles outside the view
 * or behind the horizon, and splits a tile while it covers more than `splitPixels` per half-edge on the screen. The
 * returned tiles do not overlap. Shared with 3D extrusions (W12).
 */
export const computeCameraTilePyramid = (input: CameraTilePyramidInput): PyramidTile[] => {
  choosePyramidTiles(input)

  return listKeptTiles()
}

const listKeptTiles = (): PyramidTile[] => {
  return kept.tiles.slice(0, kept.count).map(({ x, y, z, unsplit }) => (unsplit ? { x, y, z, unsplit } : { x, y, z }))
}

/**
 * Leaves the pyramid's tiles in `kept`.
 *
 * @hot
 */
const choosePyramidTiles = (input: CameraTilePyramidInput): void => {
  const { camera, maximumTiles = 128 } = input

  camera.updateMatrixWorld()
  cameraPosition.setFromMatrixPosition(camera.matrixWorld)
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, (camera as { reversedDepth?: boolean }).reversedDepth ?? false)
  kept.count = 0
  waiting.count = 0
  addTile(0, 0, 0, input)

  // Largest on the screen first, so that past the limit the tiles left whole are far ones, not those under the camera.
  while (waiting.count > 0 && kept.count + waiting.count + 3 <= maximumTiles) {
    takeLargest()
    const { x, y, z } = largest

    for (let child = 0; child < 4; child++) addTile(x * 2 + (child % 2), y * 2 + (child >> 1), z + 1, input)
  }

  for (let index = 0; index < waiting.count; index++) {
    const { x, y, z } = waiting.tiles[index]!

    append(kept, x, y, z).unsplit = true
  }
}

const createSizedTile = (): SizedTile => ({ x: 0, y: 0, z: 0, unsplit: false, pixels: 0 })

/** Adds a tile at the end of a list, and returns it. @hot */
const append = (list: TileList, x: number, y: number, z: number): SizedTile => {
  const tile = (list.tiles[list.count] ??= createSizedTile())

  list.count++
  tile.x = x
  tile.y = y
  tile.z = z
  tile.unsplit = false

  return tile
}

/** Puts a tile with those to split or those kept, or leaves it out when it is out of view. @hot */
const addTile = (x: number, y: number, z: number, input: CameraTilePyramidInput): void => {
  if (!measureOnScreen(x, y, z, input)) return

  if (measured.pixels <= (input.splitPixels ?? 512)) append(kept, x, y, z)
  else if (z >= input.maximumZoom) append(kept, x, y, z).unsplit = true
  else append(waiting, x, y, z).pixels = measured.pixels
}

/** Takes the largest waiting tile into `largest`; the list is at most `maximumTiles` long, so it is not kept sorted. @hot */
const takeLargest = (): void => {
  const { tiles } = waiting
  let position = 0

  for (let index = 1; index < waiting.count; index++) if (tiles[index]!.pixels > tiles[position]!.pixels) position = index

  copyTile(tiles[position]!, largest)
  waiting.count--
  if (position < waiting.count) copyTile(tiles[waiting.count]!, tiles[position]!)
}

/** @hot */
const copyTile = (source: SizedTile, target: SizedTile): void => {
  target.x = source.x
  target.y = source.y
  target.z = source.z
  target.unsplit = source.unsplit
  target.pixels = source.pixels
}

/** The size of the last tile measured, in CSS pixels, and of its sample grid's longest edge: fields, since V8 allocates a fraction a function returns. */
const measured = { pixels: 0, edgeMeters: 0 }
/** How far the tile's ground may rise or fall, and the ground kept around the view: what `columnInView` reads. */
const column = { reachMeters: 0, marginMeters: 0 }

/**
 * Writes a tile's size on the screen to `measured`; false when it is behind the horizon or out of view.
 *
 * @hot
 */
const measureOnScreen = (x: number, y: number, z: number, input: CameraTilePyramidInput): boolean => {
  const count = 2 ** z
  const cap = input.visibleCap

  tileBounds.west = (x / count) * 2 * Math.PI - Math.PI
  tileBounds.east = ((x + 1) / count) * 2 * Math.PI - Math.PI
  // `tileRowToLatitude`, its fractions kept in this function.
  for (let row = 0; row < SAMPLES_PER_SIDE; row++) {
    rowLatitudes[row] = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + row / (SAMPLES_PER_SIDE - 1))) / count)))
  }

  tileBounds.north = rowLatitudes[0]!
  tileBounds.south = rowLatitudes[SAMPLES_PER_SIDE - 1]!
  if (cap !== null && isOutsideCap(cap, tileBounds)) return false

  if (z < ALWAYS_SPLIT_BELOW_ZOOM) {
    measured.pixels = Infinity

    return true
  }

  sampleTile(x, z, input)
  if (!boundsInView(z, input)) return false

  if (projectSamples(input)) measureScreenEdges()
  else measureBehindCamera(input)

  return true
}

/**
 * Fills `samples` with a grid of the tile's points in the scene.
 *
 * @hot
 */
const sampleTile = (x: number, z: number, input: CameraTilePyramidInput): void => {
  const count = 2 ** z

  samplePlace.referenceLongitudeRadians = (tileBounds.west + tileBounds.east) / 2
  samplePlace.heightMeters = input.groundHeightMeters ?? 0
  for (let row = 0; row < SAMPLES_PER_SIDE; row++) {
    samplePlace.latitudeRadians = rowLatitudes[row]!

    for (let column = 0; column < SAMPLES_PER_SIDE; column++) {
      const longitude = ((x + column / (SAMPLES_PER_SIDE - 1)) / count) * 2 * Math.PI - Math.PI

      samplePlace.longitudeRadians = longitude
      input.toScenePosition(samplePlace, samples[row * SAMPLES_PER_SIDE + column]!)
    }
  }
}

/**
 * Whether the tile's ground, raised and lowered as far as its terrain is taken to reach, meets the view or its margin.
 *
 * @hot
 */
const boundsInView = (z: number, { visibleCap, marginMeters = 0 }: CameraTilePyramidInput): boolean => {
  measureSampleEdges()
  const tileSize = measured.edgeMeters * 2
  // The ground bulges between samples on the globe, and terrain rises above the ellipsoid.
  const bulge = visibleCap === null ? 0 : EARTH_RADIUS_METERS * (1 - Math.cos(Math.min(Math.PI / 2, Math.PI / 2 ** z) / 2))

  // Up to the highest summit, but no more than the tile's own size allows, so small tiles near the camera are not kept
  // (and split) far outside the view.
  if (z >= FLAT_FROM_ZOOM) {
    const reach = Math.min(MAXIMUM_TERRAIN_HEIGHT_METERS, tileSize * RELIEF_SHARE) + bulge

    column.reachMeters = reach
    column.marginMeters = Math.max(marginMeters, tileSize * MARGIN_SHARE)

    return columnInView()
  }

  sphere.setFromPoints(samples)
  sphere.radius += Math.min(MAXIMUM_TERRAIN_HEIGHT_METERS, tileSize) + bulge

  return frustum.intersectsSphere(sphere)
}

/**
 * Whether the column over and under the tile's ground meets the view: a sphere around it, as wide as it is high, also
 * met it from beside or behind the camera, for one tile in six.
 *
 * @hot
 */
const columnInView = (): boolean => {
  const { reachMeters, marginMeters } = column

  const corner = samples[0]!

  alongRow.subVectors(samples[SAMPLES_PER_SIDE - 1]!, corner)
  columnUp
    .subVectors(samples[samples.length - SAMPLES_PER_SIDE]!, corner)
    .cross(alongRow)
    .normalize()
  for (let planeIndex = 0; planeIndex < frustum.planes.length; planeIndex++) {
    const { normal, constant } = frustum.planes[planeIndex]!
    let nearest = -Infinity

    for (let index = 0; index < samples.length; index++) {
      const { x, y, z } = samples[index]!

      nearest = Math.max(nearest, normal.x * x + normal.y * y + normal.z * z + constant)
    }

    const leaning = Math.abs(normal.x * columnUp.x + normal.y * columnUp.y + normal.z * columnUp.z)

    if (nearest < -leaning * reachMeters - marginMeters) return false
  }

  return true
}

/**
 * Projects the samples into `screen`, in CSS pixels; false when one lies behind the camera.
 *
 * @hot
 */
const projectSamples = ({ widthPixels, heightPixels }: CameraTilePyramidInput): boolean => {
  const { elements } = viewProjection

  // Local numbers, not a `Vector4`: V8 allocated each fraction written to one.
  for (let index = 0; index < samples.length; index++) {
    const { x, y, z } = samples[index]!
    const depth = elements[3] * x + elements[7] * y + elements[11] * z + elements[15]

    if (depth <= 1e-6) return false

    screen[index * 2] = (((elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) / depth + 1) / 2) * widthPixels
    screen[index * 2 + 1] = ((1 - (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) / depth) / 2) * heightPixels
  }

  return true
}

/**
 * Measures a tile reaching behind the camera, where projected sizes mean nothing: estimated from its
 * distance, never nearer than the camera's height.
 *
 * @hot
 */
const measureBehindCamera = (input: CameraTilePyramidInput): void => {
  measureSampleEdges()
  const halfEdge = measured.edgeMeters
  let nearest = Infinity

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!
    const x = sample.x - cameraPosition.x
    const y = sample.y - cameraPosition.y
    const z = sample.z - cameraPosition.z

    nearest = Math.min(nearest, Math.sqrt(x * x + y * y + z * z))
  }

  const focalLengthPixels = (input.camera.projectionMatrix.elements[5]! * input.heightPixels) / 2

  measured.pixels = (halfEdge * focalLengthPixels) / Math.max(nearest - halfEdge, input.cameraHeightMeters, 1)
}

/**
 * Measures the longest edge of the sample grid in the scene.
 *
 * @hot
 */
const measureSampleEdges = (): void => {
  let longestSquared = 0

  for (let edge = 0; edge < SAMPLE_EDGES.length / 2; edge++) {
    const from = samples[SAMPLE_EDGES[edge * 2]!]!
    const to = samples[SAMPLE_EDGES[edge * 2 + 1]!]!

    longestSquared = Math.max(longestSquared, (from.x - to.x) ** 2 + (from.y - to.y) ** 2 + (from.z - to.z) ** 2)
  }

  measured.edgeMeters = Math.sqrt(longestSquared)
}

/**
 * Measures the longest edge of the sample grid on the screen (`screen`).
 *
 * @hot
 */
const measureScreenEdges = (): void => {
  let longestSquared = 0

  for (let edge = 0; edge < SAMPLE_EDGES.length / 2; edge++) {
    const from = SAMPLE_EDGES[edge * 2]! * 2
    const to = SAMPLE_EDGES[edge * 2 + 1]! * 2

    longestSquared = Math.max(longestSquared, (screen[from]! - screen[to]!) ** 2 + (screen[from + 1]! - screen[to + 1]!) ** 2)
  }

  measured.pixels = Math.sqrt(longestSquared)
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
  /** Ground kept around the view, in metres (`CameraTilePyramidInput.marginMeters`). Default: 0. */
  marginMeters?: number
}

/**
 * The camera's tiles on the globe (`view.morph` 0) or on the flat map (1), for labels facing the viewer and 3D
 * extrusions, with the ground taken at `groundHeightMeters` (the terrain at the screen centre): on a plateau tiles are
 * nearer than the ellipsoid, so deeper. Not meant for frames inside the morph, where the ground is between the two.
 */
export const computeViewTilePyramid = (input: ViewTilePyramidInput): readonly PyramidTile[] => new ViewTilePyramid().follow(input).tiles

/** `computeViewTilePyramid`, frame after frame: its list stays the same object while the camera's tiles do. */
export class ViewTilePyramid {
  /** The camera's tiles at the last `follow`: a new array when they changed. */
  tiles: readonly PyramidTile[] = []
  protected view: ViewMorph | null = null
  protected flat = false
  protected readonly cap = createVisibleCap()
  protected input: CameraTilePyramidInput | null = null
  protected readonly placeSample = (place: Readonly<ScenePlace>, target: Vector3): Vector3 => toScenePosition(this.view!, this.flat, place, target)

  /** @hot */
  follow({ camera, widthPixels, heightPixels, view, maximumZoom, groundHeightMeters = 0, marginMeters }: ViewTilePyramidInput): this {
    const flat = view.morph === 1
    const input = (this.input ??= createPyramidInput(camera, this.placeSample))

    camera.updateMatrixWorld()
    viewPosition.setFromMatrixPosition(camera.matrixWorld)
    this.view = view
    this.flat = flat
    input.camera = camera
    input.widthPixels = widthPixels
    input.heightPixels = heightPixels
    input.visibleCap = flat ? null : horizonCap(viewPosition, this.cap)
    input.groundHeightMeters = groundHeightMeters
    input.cameraHeightMeters = Math.max(
      1,
      cameraHeightAboveSurface(view, flat, viewPosition) - groundHeightMeters * (flat ? flatHeightScale(view, viewPosition) : 1),
    )
    input.maximumZoom = maximumZoom
    input.marginMeters = marginMeters
    choosePyramidTiles(input)
    if (!keptTilesAre(this.tiles)) this.tiles = listKeptTiles()

    return this
  }
}

const createPyramidInput = (camera: Camera, placeSample: CameraTilePyramidInput['toScenePosition']): CameraTilePyramidInput => ({
  camera,
  widthPixels: 0,
  heightPixels: 0,
  toScenePosition: placeSample,
  visibleCap: null,
  groundHeightMeters: 0,
  cameraHeightMeters: 1,
  maximumZoom: 0,
  marginMeters: undefined,
})

/** @hot */
const keptTilesAre = (tiles: readonly PyramidTile[]): boolean => {
  if (tiles.length !== kept.count) return false

  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index]!
    const other = kept.tiles[index]!

    if (tile.x !== other.x || tile.y !== other.y || tile.z !== other.z || (tile.unsplit === true) !== other.unsplit) return false
  }

  return true
}

/** A geographic point to place in the scene. */
export interface ScenePlace {
  longitudeRadians: number
  latitudeRadians: number
  heightMeters: number
  /** On the flat map, the point goes on this longitude's world copy (its own longitude for the copy nearest the camera). */
  referenceLongitudeRadians: number
}

/** `geodeticToEarthCentered` from and into objects: V8 allocates each fraction handed to a function it does not inline. @hot */
const placeOnGlobe = (place: Readonly<ScenePlace>, target: Vector3): Vector3 => {
  const sinLatitude = Math.sin(place.latitudeRadians)
  const cosLatitude = Math.cos(place.latitudeRadians)
  const primeVerticalRadius = WGS84_SEMI_MAJOR_AXIS_METERS / Math.sqrt(1 - WGS84_FIRST_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude)
  const axisDistance = (primeVerticalRadius + place.heightMeters) * cosLatitude

  target.x = axisDistance * Math.cos(place.longitudeRadians)
  target.y = axisDistance * Math.sin(place.longitudeRadians)
  target.z = (primeVerticalRadius * (1 - WGS84_FIRST_ECCENTRICITY_SQUARED) + place.heightMeters) * sinLatitude

  return target
}

const samplePlace: ScenePlace = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0, referenceLongitudeRadians: 0 }

/**
 * Scene position of a geographic point: on the globe, or on the flat map's world copy nearest the camera (the copy of
 * `referenceLongitudeRadians`, so points of one tile stay together).
 */
export const toScenePosition = (view: ViewMorph, flat: boolean, place: Readonly<ScenePlace>, target: Vector3): Vector3 => {
  if (!flat) return placeOnGlobe(place, target)

  const { longitudeRadians, latitudeRadians, heightMeters, referenceLongitudeRadians } = place

  const flatPoint = view.geodeticToFlat(longitudeRadians, latitudeRadians, heightMeters, target)
  const referenceX = longitudeToMercatorX(referenceLongitudeRadians)

  flatPoint.x += wrapMercatorXNear(referenceX, view.worldCopyReferenceXMeters) - referenceX

  return flatPoint.applyMatrix4(view.flatToEarth)
}

const surfacePoint = new Vector3()
const viewPosition = new Vector3()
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
