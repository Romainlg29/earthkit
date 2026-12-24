import type { GeographicBounds } from '../core/camera.js'
import { geodeticToEarthCentered } from '../core/geodesy.js'

import { PolygonTest, type PolygonGeometry } from './polygonTest.js'

const DEGREES = Math.PI / 180
/**
 * Under the ellipsoid's smallest radius of curvature (6 335 km). Two places at or above it whose verticals are an angle
 * apart are then at least `2 * radius * sin(angle / 2)` apart in a straight line; below it, the depth comes off the radius.
 */
const SMALLEST_CURVATURE_RADIUS_METERS = 6_300_000
/** Keeps what lies on a limit in: a smoothed level flight is a rounding error off its height. Under a millimetre. */
const ROUNDING_DEGREES = 1e-9
const ROUNDING_METERS = 1e-6

/** The heights a volume lies between. */
export interface HeightLimits {
  /** Default: no lower limit. */
  minimumHeightMeters?: number
  /** Default: no upper limit. */
  maximumHeightMeters?: number
}

/** A longitude-latitude box between two heights. West greater than east crosses the antimeridian. */
export interface BoxVolume extends GeographicBounds, HeightLimits {}

/**
 * A region of any outline between two heights: an airspace, a country. Sides run straight in longitude and latitude, as GeoJSON
 * says, and the short way round: one of more than 180 degrees needs points between, except in a four-cornered box around the
 * world. A position right on a side may count either way.
 */
export interface PolygonVolume extends HeightLimits {
  /** A GeoJSON `Polygon`, with its holes, or `MultiPolygon`: the `geometry` of a feature. */
  polygon: PolygonGeometry
}

/** Everything within a straight-line distance of a point. */
export interface SphereVolume {
  /** `[longitudeDegrees, latitudeDegrees, heightMeters]`. Default height: 0. */
  center: readonly [longitudeDegrees: number, latitudeDegrees: number, heightMeters?: number]
  radiusMeters: number
}

/** What `queryVolume` searches: a box or a sphere, its limits included, or a polygon. */
export type GeographicVolume = BoxVolume | SphereVolume | PolygonVolume

/** Positions as one array per coordinate, the fastest to search. A position with a NaN is in no volume. */
export interface PositionColumns {
  /** From -180 to 180, or from 0 to 360. */
  longitudesDegrees: Float64Array | Float32Array
  latitudesDegrees: Float64Array | Float32Array
  heightsMeters: Float64Array | Float32Array
  /** How many positions to search, from the first. Default: all. */
  count?: number
}

const point = new Float64Array(3)

/**
 * A volume made ready to test positions one at a time, for those the app does not hold in typed arrays. For arrays,
 * `queryVolume` is faster. One test can be set to another volume, and allocates nothing per position.
 *
 * @example
 * ```ts
 * import { VolumeTest } from '@earthkit/globe/query'
 *
 * const nearParis = new VolumeTest().set({ center: [2.35, 48.86], radiusMeters: 50_000 })
 *
 * console.log(nearParis.contains(2.55, 49.01, 1200)) // true
 * ```
 */
export class VolumeTest {
  /**
   * The box around the volume: its middle longitude from -180 to 180, what it reaches on both sides, its latitudes and heights.
   *
   * @internal
   */
  middle = 0
  halfWidth = 0
  south = 0
  north = 0
  lowest = 0
  highest = 0
  protected shape: 'box' | 'sphere' | 'polygon' = 'box'
  protected readonly polygon = new PolygonTest()
  protected centerX = 0
  protected centerY = 0
  protected centerZ = 0
  protected squaredRadius = 0

  /** The volume to test positions against from now on. Before the first, a single point. */
  set(volume: GeographicVolume): this {
    if ('radiusMeters' in volume) this.setSphere(volume)
    else if ('polygon' in volume) this.setPolygon(volume)
    else this.setBox(volume)

    return this
  }

  /** Whether a position is in the volume. One with a NaN is in none. @hot */
  contains(longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): boolean {
    const across = Math.abs(longitudeDegrees - this.middle)

    return (
      latitudeDegrees >= this.south &&
      latitudeDegrees <= this.north &&
      heightMeters >= this.lowest &&
      heightMeters <= this.highest &&
      (across <= this.halfWidth || Math.abs(across - 360) <= this.halfWidth) &&
      (this.shape === 'box' || this.isWithinShape(longitudeDegrees, latitudeDegrees, heightMeters))
    )
  }

  /**
   * Writes the indices of the positions in the volume, in order, and returns how many. Checks no length: `queryVolume` does.
   *
   * @internal
   * @hot
   */
  search(positions: PositionColumns, target: Uint32Array): number {
    const found = this.searchBox(positions, target)

    return this.shape === 'box' ? found : this.keepWithinShape(positions, target, found)
  }

  /**
   * Without a branch on the positions: where half of them pass a test the processor guesses wrong, which made this up to
   * three times slower. Wrapping longitudes with `Math.floor` costs as much, hence the two distances to the middle.
   *
   * @hot
   */
  protected searchBox(positions: PositionColumns, target: Uint32Array): number {
    const { longitudesDegrees, latitudesDegrees, heightsMeters, count = longitudesDegrees.length } = positions
    const { middle, halfWidth, south, north, lowest, highest } = this
    let found = 0

    for (let index = 0; index < count; index++) {
      const latitude = latitudesDegrees[index]!
      const height = heightsMeters[index]!
      const across = Math.abs(longitudesDegrees[index]! - middle)
      const isInside =
        Number(latitude >= south) &
        Number(latitude <= north) &
        Number(height >= lowest) &
        Number(height <= highest) &
        (Number(across <= halfWidth) | Number(Math.abs(across - 360) <= halfWidth))

      // Always written, and kept only when `found` moves past it.
      target[found] = index
      found += isInside
    }

    return found
  }

  /** @hot */
  protected keepWithinShape({ longitudesDegrees, latitudesDegrees, heightsMeters }: PositionColumns, target: Uint32Array, count: number): number {
    let found = 0

    for (let candidate = 0; candidate < count; candidate++) {
      const index = target[candidate]!

      if (this.isWithinShape(longitudesDegrees[index]!, latitudesDegrees[index]!, heightsMeters[index]!)) target[found++] = index
    }

    return found
  }

  /** @hot */
  protected isWithinShape(longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): boolean {
    if (this.shape === 'polygon') return this.polygon.contains(longitudeDegrees, latitudeDegrees)

    return this.isWithinRadius(longitudeDegrees, latitudeDegrees, heightMeters)
  }

  /** @hot */
  protected isWithinRadius(longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): boolean {
    geodeticToEarthCentered(longitudeDegrees * DEGREES, latitudeDegrees * DEGREES, heightMeters, point)
    const x = point[0]! - this.centerX
    const y = point[1]! - this.centerY
    const z = point[2]! - this.centerZ

    return x * x + y * y + z * z <= this.squaredRadius
  }

  protected setBox(box: BoxVolume): void {
    const { westDegrees, southDegrees, eastDegrees, northDegrees } = box

    const isFinite = Number.isFinite(westDegrees) && Number.isFinite(southDegrees) && Number.isFinite(eastDegrees) && Number.isFinite(northDegrees)

    if (!isFinite) {
      throw new Error(
        `queryVolume: a box needs finite westDegrees, southDegrees, eastDegrees and northDegrees, got ${westDegrees}, ${southDegrees}, ${eastDegrees} and ${northDegrees}.`,
      )
    }

    if (!(southDegrees <= northDegrees)) throw new Error(`queryVolume: southDegrees (${southDegrees}) must not be above northDegrees (${northDegrees}).`)

    const width = eastDegrees - westDegrees
    const halfWidth = width >= 360 ? 180 : (width - 360 * Math.floor(width / 360)) / 2

    this.shape = 'box'
    this.setLongitudes(westDegrees + halfWidth, halfWidth)
    this.setLimits(southDegrees, northDegrees)
    this.setHeights(box)
  }

  protected setPolygon(volume: PolygonVolume): void {
    const { polygon } = this

    this.shape = 'polygon'
    polygon.set(volume.polygon)
    const halfWidth = Math.min(180, (polygon.eastDegrees - polygon.westDegrees) / 2)

    // Without an outline the limits stay at infinity, and nothing is between them.
    this.setLongitudes(halfWidth >= 0 ? polygon.westDegrees + halfWidth : 0, halfWidth)
    this.setLimits(polygon.southDegrees, polygon.northDegrees)
    this.setHeights(volume)
  }

  protected setSphere({ center, radiusMeters }: SphereVolume): void {
    const longitudeDegrees = center[0]
    const latitudeDegrees = center[1]
    const heightMeters = center[2] ?? 0
    const isFinite = Number.isFinite(longitudeDegrees) && Number.isFinite(latitudeDegrees) && Number.isFinite(heightMeters)

    if (!isFinite || !(radiusMeters >= 0)) {
      throw new Error(`queryVolume: a sphere needs a finite center and a radiusMeters of 0 or more, got [${center.join(', ')}] and ${radiusMeters}.`)
    }

    geodeticToEarthCentered(longitudeDegrees * DEGREES, latitudeDegrees * DEGREES, heightMeters, point)
    this.shape = 'sphere'
    this.centerX = point[0]!
    this.centerY = point[1]!
    this.centerZ = point[2]!
    this.squaredRadius = (radiusMeters + ROUNDING_METERS) ** 2
    this.setBoxAround(longitudeDegrees, latitudeDegrees, heightMeters, radiusMeters)
  }

  /** The longitudes and latitudes a sphere can reach; all longitudes when it holds a pole. */
  protected setBoxAround(longitudeDegrees: number, latitudeDegrees: number, heightMeters: number, radiusMeters: number): void {
    const lowest = heightMeters - radiusMeters
    const curvatureRadius = SMALLEST_CURVATURE_RADIUS_METERS + Math.min(0, lowest)
    // Down to the Earth's core, any direction is within reach.
    const reach = curvatureRadius > 0 ? 2 * Math.asin(Math.min(1, radiusMeters / (2 * curvatureRadius))) : Math.PI
    const reachDegrees = reach / DEGREES + ROUNDING_DEGREES
    const holdsPole = Math.abs(latitudeDegrees) + reachDegrees >= 90
    const halfWidth = holdsPole ? 180 : Math.asin(Math.min(1, Math.sin(reach) / Math.cos(latitudeDegrees * DEGREES))) / DEGREES

    this.setLimits(latitudeDegrees - reachDegrees, latitudeDegrees + reachDegrees)
    this.lowest = lowest - ROUNDING_METERS
    this.highest = heightMeters + radiusMeters + ROUNDING_METERS
    this.setLongitudes(longitudeDegrees, halfWidth)
  }

  protected setLimits(southDegrees: number, northDegrees: number): void {
    this.south = southDegrees - ROUNDING_DEGREES
    this.north = northDegrees + ROUNDING_DEGREES
  }

  protected setHeights({ minimumHeightMeters = -Infinity, maximumHeightMeters = Infinity }: HeightLimits): void {
    if (!(minimumHeightMeters <= maximumHeightMeters)) {
      throw new Error(`queryVolume: minimumHeightMeters (${minimumHeightMeters}) must not be above maximumHeightMeters (${maximumHeightMeters}).`)
    }

    this.lowest = minimumHeightMeters - ROUNDING_METERS
    this.highest = maximumHeightMeters + ROUNDING_METERS
  }

  protected setLongitudes(middleDegrees: number, halfWidthDegrees: number): void {
    this.middle = middleDegrees - 360 * Math.floor((middleDegrees + 180) / 360)
    this.halfWidth = halfWidthDegrees + ROUNDING_DEGREES
  }
}

const volumeTest = new VolumeTest()

/**
 * How many positions there are to search.
 *
 * @internal
 */
export const countPositions = (
  { longitudesDegrees, latitudesDegrees, heightsMeters, count = longitudesDegrees.length }: PositionColumns,
  caller: string,
): number => {
  const shortest = Math.min(longitudesDegrees.length, latitudesDegrees.length, heightsMeters.length)

  if (count > shortest) throw new Error(`${caller}: the position arrays must hold at least ${count} values, the shortest holds ${shortest}.`)

  return count
}

/**
 * Finds the positions in a volume (the aircraft over a region between two heights, everything within 50 km of a point), for
 * positions the app holds itself, up to millions. Writes their indices into `target`, in order, and returns how many. It tests
 * every position, so there is no index to keep as they move, and allocates nothing per position. For many volumes at once,
 * use a `PositionGrid`; for objects in an `@earthkit/tracks`
 * `Tracks`, its own `queryVolume`.
 *
 * @param target - As long as the positions searched: any number of them can be in the volume.
 * @example
 * ```ts
 * import { queryVolume } from '@earthkit/globe/query'
 *
 * const positions = {
 *   longitudesDegrees: new Float64Array([2.35, -73.78]),
 *   latitudesDegrees: new Float64Array([48.86, 40.64]),
 *   heightsMeters: new Float64Array([10_500, 900]),
 * }
 * const found = new Uint32Array(2)
 * const count = queryVolume(
 *   { westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51, minimumHeightMeters: 8000 },
 *   positions,
 *   found,
 * )
 * console.log(found.subarray(0, count)) // [0]
 * ```
 */
export const queryVolume = (volume: GeographicVolume, positions: PositionColumns, target: Uint32Array): number => {
  const count = countPositions(positions, 'queryVolume')

  if (count > target.length) throw new Error(`queryVolume: target must hold at least ${count} values, it holds ${target.length}.`)

  return volumeTest.set(volume).search(positions, target)
}
