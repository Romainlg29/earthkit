// Terrain edits: ground flattened, raised or lowered by an app, as one pure function of the source height and the edits.
// No three.js, so a worker or a server computes exactly the heights the terrain draws.
import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from './geodesy.js'
import type { GeographicTuple } from './geographicTuple.js'
import { flattenWeight, prepareEdit, sampleDeltaGrid, type LocalBounds, type PreparedEdit, type TerrainEdit } from './terrainEditShapes.js'

const RADIANS_PER_DEGREE = Math.PI / 180

/** Where a `TerrainEditSet` sits, and its edits. */
export interface TerrainEditSetOptions {
  /** The local frame's origin on the ellipsoid, `[longitudeDegrees, latitudeDegrees]`, its latitude within ±85. */
  readonly origin: GeographicTuple
  /** The edits, applied in this order: each one changes the result of the ones before it. */
  readonly edits: readonly TerrainEdit[]
}

/** A rectangle in longitude and latitude, in radians. */
export interface GeographicBoundsRadians {
  west: number
  south: number
  east: number
  north: number
}

/** A point of an edit set's local frame, in metres. */
export interface LocalPointMeters {
  eastMeters: number
  northMeters: number
}

/** Margin added around an edit set's geographic bounds, radians (about 6 m): the local frame's curvature and rounding. */
const GEOGRAPHIC_BOUNDS_MARGIN_RADIANS = 1e-6
/** Origins stop short of the poles, where longitude spans collapse. */
const MAXIMUM_ORIGIN_LATITUDE_DEGREES = 85

const earthCentered = new Float64Array(3)
const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * The edits of one place (an airport, a building site), in a local east-north frame around an origin, in metres: the
 * ellipsoid's tangent plane there, which does not move with height. Give it to `<Terrain edits>` or
 * `Terrain.setTerrainEdits`. Invalid edits throw, with the fix in the message. A port to another language that must
 * match bit for bit: see the `edit-terrain` skill.
 *
 * @example
 * ```ts
 * import { TerrainEditSet, type Terrain } from '@earthkit/globe'
 *
 * declare const terrain: Terrain
 *
 * const pad = new TerrainEditSet({
 *   origin: [6.6345, 45.3925],
 *   edits: [{ type: 'flatten', ring: [[-50, -50], [50, -50], [50, 50], [-50, 50]], heightMeters: 1850, blendWidthMeters: 40 }],
 * })
 *
 * terrain.setTerrainEdits([pad])
 * ```
 */
export class TerrainEditSet {
  /** The local frame's origin, `[longitudeDegrees, latitudeDegrees]`. */
  readonly origin: GeographicTuple
  /** The edits as given, oldest first. */
  readonly edits: readonly TerrainEdit[]
  /** Where any edit changes the ground, in longitude and latitude, with a small margin. */
  readonly geographicBounds: GeographicBoundsRadians
  protected readonly prepared: readonly PreparedEdit[]
  /** The origin in earth-centred metres, and the east and north unit vectors there. */
  protected readonly originEarthCentered = new Float64Array(3)
  protected readonly eastAxis: Float64Array
  protected readonly northAxis: Float64Array

  constructor({ origin, edits }: TerrainEditSetOptions) {
    const [longitudeDegrees, latitudeDegrees] = origin

    if (!Number.isFinite(longitudeDegrees) || !Number.isFinite(latitudeDegrees) || Math.abs(latitudeDegrees) > MAXIMUM_ORIGIN_LATITUDE_DEGREES) {
      throw new Error(
        `TerrainEditSet: the origin must be a finite longitude and a latitude within ±${MAXIMUM_ORIGIN_LATITUDE_DEGREES}°, got ${longitudeDegrees}, ${latitudeDegrees}.`,
      )
    }

    this.origin = origin
    this.edits = edits
    this.prepared = edits.map((edit, index) => prepareEdit(edit, index))

    const longitude = longitudeDegrees * RADIANS_PER_DEGREE
    const latitude = latitudeDegrees * RADIANS_PER_DEGREE

    geodeticToEarthCentered(longitude, latitude, 0, this.originEarthCentered)
    const sinLongitude = Math.sin(longitude)
    const cosLongitude = Math.cos(longitude)
    const sinLatitude = Math.sin(latitude)

    this.eastAxis = Float64Array.of(-sinLongitude, cosLongitude, 0)
    this.northAxis = Float64Array.of(-sinLatitude * cosLongitude, -sinLatitude * sinLongitude, Math.cos(latitude))
    this.geographicBounds = this.computeGeographicBounds()
  }

  /**
   * The position's point in the local frame, into `target`. Longitude and latitude in radians.
   *
   * @hot
   */
  toLocal(longitudeRadians: number, latitudeRadians: number, target: LocalPointMeters): LocalPointMeters {
    geodeticToEarthCentered(longitudeRadians, latitudeRadians, 0, earthCentered)
    const x = earthCentered[0]! - this.originEarthCentered[0]!
    const y = earthCentered[1]! - this.originEarthCentered[1]!
    const z = earthCentered[2]! - this.originEarthCentered[2]!

    target.eastMeters = this.eastAxis[0]! * x + this.eastAxis[1]! * y
    target.northMeters = this.northAxis[0]! * x + this.northAxis[1]! * y + this.northAxis[2]! * z

    return target
  }

  /**
   * True when the position (radians) may be edited: inside `geographicBounds`.
   *
   * @hot
   */
  covers(longitudeRadians: number, latitudeRadians: number): boolean {
    const bounds = this.geographicBounds

    return longitudeRadians >= bounds.west && longitudeRadians <= bounds.east && latitudeRadians >= bounds.south && latitudeRadians <= bounds.north
  }

  /**
   * The edited ground height at a point of the local frame, from the source terrain's height there, in metres. Plain
   * double arithmetic in a fixed order, with no transcendental function: the same bits in any language.
   *
   * @hot
   */
  editedHeightMeters(sourceHeightMeters: number, eastMeters: number, northMeters: number): number {
    let heightMeters = sourceHeightMeters

    for (const edit of this.prepared) {
      if (edit.type === 'flatten') {
        const weight = flattenWeight(edit, eastMeters, northMeters)

        if (weight > 0) heightMeters += (edit.heightMeters - heightMeters) * weight
      } else {
        heightMeters += sampleDeltaGrid(edit, eastMeters, northMeters)
      }
    }

    return heightMeters
  }

  protected computeGeographicBounds(): GeographicBoundsRadians {
    const local: LocalBounds = { minimumEast: Infinity, minimumNorth: Infinity, maximumEast: -Infinity, maximumNorth: -Infinity }

    for (const { bounds } of this.prepared) {
      local.minimumEast = Math.min(local.minimumEast, bounds.minimumEast)
      local.minimumNorth = Math.min(local.minimumNorth, bounds.minimumNorth)
      local.maximumEast = Math.max(local.maximumEast, bounds.maximumEast)
      local.maximumNorth = Math.max(local.maximumNorth, bounds.maximumNorth)
    }

    const bounds: GeographicBoundsRadians = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity }

    if (this.prepared.length === 0) return bounds

    // The rectangle's corners and edge midpoints on the ellipsoid: enough for the few kilometres an edit set spans.
    // Across the antimeridian the bounds run from about -π to π: correct, only slower (see the skill).
    for (const east of [local.minimumEast, (local.minimumEast + local.maximumEast) / 2, local.maximumEast]) {
      for (const north of [local.minimumNorth, (local.minimumNorth + local.maximumNorth) / 2, local.maximumNorth]) {
        this.growBounds(bounds, east, north)
      }
    }

    bounds.west -= GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    bounds.south -= GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    bounds.east += GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    bounds.north += GEOGRAPHIC_BOUNDS_MARGIN_RADIANS

    return bounds
  }

  protected growBounds(bounds: GeographicBoundsRadians, east: number, north: number): void {
    const { originEarthCentered: origin, eastAxis, northAxis } = this

    earthCenteredToGeodetic(
      origin[0]! + eastAxis[0]! * east + northAxis[0]! * north,
      origin[1]! + eastAxis[1]! * east + northAxis[1]! * north,
      origin[2]! + northAxis[2]! * north,
      geodetic,
    )
    bounds.west = Math.min(bounds.west, geodetic.longitude)
    bounds.east = Math.max(bounds.east, geodetic.longitude)
    bounds.south = Math.min(bounds.south, geodetic.latitude)
    bounds.north = Math.max(bounds.north, geodetic.latitude)
  }
}

const localPoint: LocalPointMeters = { eastMeters: 0, northMeters: 0 }

/**
 * The edited ground height at a position (radians), from the source terrain's height there: every edit set that covers
 * it, in order. Worker-safe and without three.js, so a worker or a server computes exactly the heights the terrain draws.
 *
 * @example
 * ```ts
 * import { sampleEditedHeightMeters, TerrainEditSet } from '@earthkit/globe'
 *
 * declare const edits: TerrainEditSet[]
 *
 * const radians = Math.PI / 180
 * const heightMeters = sampleEditedHeightMeters(1846.2, edits, 6.6345 * radians, 45.3925 * radians)
 * ```
 *
 * @hot
 */
export const sampleEditedHeightMeters = (
  sourceHeightMeters: number,
  editSets: readonly TerrainEditSet[],
  longitudeRadians: number,
  latitudeRadians: number,
): number => {
  let heightMeters = sourceHeightMeters

  for (const editSet of editSets) {
    if (!editSet.covers(longitudeRadians, latitudeRadians)) continue

    editSet.toLocal(longitudeRadians, latitudeRadians, localPoint)
    heightMeters = editSet.editedHeightMeters(heightMeters, localPoint.eastMeters, localPoint.northMeters)
  }

  return heightMeters
}
