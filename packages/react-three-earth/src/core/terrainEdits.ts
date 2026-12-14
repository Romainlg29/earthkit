// Terrain edits: ground flattened, raised or lowered by an app, as one pure function of the source height and the edits.
// No three.js, so a worker or a server computes exactly the heights the terrain draws.

import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from './geodesy.js'

const RADIANS_PER_DEGREE = Math.PI / 180

/**
 * Levels the ground inside a polygon to one height, easing back to the source terrain across a band around it, so there
 * is no cliff. Corners are in the edit set's local frame (see `TerrainEditSet`), in metres.
 */
export interface TerrainFlattenEdit {
  readonly type: 'flatten'
  /** The polygon's corners as `[eastMeters, northMeters]`, open or closed, in either orientation. */
  readonly ring: readonly (readonly [number, number])[]
  /** The level inside the polygon, metres above the WGS84 ellipsoid (the terrain's own heights). */
  readonly heightMeters: number
  /** Width of the band outside the polygon that eases back to the source terrain, in metres. 0 for a sharp edge. */
  readonly blendWidthMeters: number
}

/**
 * Raises and lowers the ground by height deltas on a regular east-north grid, interpolated bilinearly (a terraforming
 * brush). The grid's outer ring must be 0, so the edit meets the untouched terrain.
 */
export interface TerrainHeightDeltaEdit {
  readonly type: 'heightDeltas'
  /** East of the grid's first value (its south-west corner), in metres in the edit set's local frame. */
  readonly southWestEastMeters: number
  /** North of the grid's first value, in metres in the edit set's local frame. */
  readonly southWestNorthMeters: number
  /** Distance between neighbouring values, in metres. */
  readonly spacingMeters: number
  /** Values per row, 2 to 65 535. */
  readonly columns: number
  /** Rows, 2 to 65 535. */
  readonly rows: number
  /** `columns × rows` deltas in metres, row by row from the south. Stored as float32. */
  readonly deltasMeters: ArrayLike<number>
}

/** One terrain edit. */
export type TerrainEdit = TerrainFlattenEdit | TerrainHeightDeltaEdit

/** Where a `TerrainEditSet` sits: its local frame's origin, on the ellipsoid. */
export interface TerrainEditSetOptions {
  /** Longitude of the local frame's origin, in degrees. */
  readonly originLongitudeDegrees: number
  /** Latitude of the local frame's origin, in degrees, within ±85. */
  readonly originLatitudeDegrees: number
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

/** An edit checked and ready to sample. */
type PreparedEdit = PreparedFlatten | PreparedHeightDeltas

interface PreparedFlatten {
  readonly type: 'flatten'
  /** Corners as east, north pairs. */
  readonly ring: Float64Array
  readonly heightMeters: number
  readonly blendWidthMeters: number
  readonly minimumEastMeters: number
  readonly minimumNorthMeters: number
  readonly maximumEastMeters: number
  readonly maximumNorthMeters: number
}

interface PreparedHeightDeltas {
  readonly type: 'heightDeltas'
  readonly southWestEastMeters: number
  readonly southWestNorthMeters: number
  readonly spacingMeters: number
  readonly columns: number
  readonly rows: number
  readonly deltasMeters: Float32Array
}

/** Margin added around an edit set's geographic bounds, radians (about 6 m): the local frame's curvature and rounding. */
const GEOGRAPHIC_BOUNDS_MARGIN_RADIANS = 1e-6
/** Origins stop short of the poles, where longitude spans collapse. */
const MAXIMUM_ORIGIN_LATITUDE_DEGREES = 85

const earthCentered = new Float64Array(3)
const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * The edits of one place (an airport, a building site), in a local east-north frame around an origin, in metres: the
 * ellipsoid's tangent plane at the origin. A position maps to the frame by its point on the ellipsoid (height 0), so
 * the frame does not move with height.
 *
 * `editedHeightMeters` is plain IEEE double arithmetic in a fixed order, with no transcendental function: the same
 * maths in another language gives the same bits from the same east and north. `toLocal` and the constructor use `sin`,
 * `cos` and `atan2` (through the geodesy), which can differ in the last bit between runtimes: a port that must match
 * bit for bit uses an fdlibm port for them (V8's maths is fdlibm; in Rust, the `libm` crate), or takes local metres.
 * Invalid edits throw, with the fix in the message.
 */
export class TerrainEditSet {
  readonly originLongitudeDegrees: number
  readonly originLatitudeDegrees: number
  /** The edits as given, oldest first. */
  readonly edits: readonly TerrainEdit[]
  /** Where any edit changes the ground, in longitude and latitude, with a small margin. */
  readonly geographicBounds: GeographicBoundsRadians
  protected readonly prepared: readonly PreparedEdit[]
  /** The origin in earth-centred metres, and the east and north unit vectors there. */
  protected readonly origin: Float64Array
  protected readonly eastAxis: Float64Array
  protected readonly northAxis: Float64Array

  constructor({ originLongitudeDegrees, originLatitudeDegrees, edits }: TerrainEditSetOptions) {
    if (!Number.isFinite(originLongitudeDegrees) || !Number.isFinite(originLatitudeDegrees) || Math.abs(originLatitudeDegrees) > MAXIMUM_ORIGIN_LATITUDE_DEGREES) {
      throw new Error(
        `TerrainEditSet: the origin must be a finite longitude and a latitude within ±${MAXIMUM_ORIGIN_LATITUDE_DEGREES}°, got ${originLongitudeDegrees}, ${originLatitudeDegrees}.`,
      )
    }
    this.originLongitudeDegrees = originLongitudeDegrees
    this.originLatitudeDegrees = originLatitudeDegrees
    this.edits = edits
    this.prepared = edits.map((edit, index) => prepareEdit(edit, index))

    const longitude = originLongitudeDegrees * RADIANS_PER_DEGREE
    const latitude = originLatitudeDegrees * RADIANS_PER_DEGREE
    this.origin = new Float64Array(3)
    geodeticToEarthCentered(longitude, latitude, 0, this.origin)
    const sinLongitude = Math.sin(longitude)
    const cosLongitude = Math.cos(longitude)
    const sinLatitude = Math.sin(latitude)
    const cosLatitude = Math.cos(latitude)
    this.eastAxis = Float64Array.of(-sinLongitude, cosLongitude, 0)
    this.northAxis = Float64Array.of(-sinLatitude * cosLongitude, -sinLatitude * sinLongitude, cosLatitude)
    this.geographicBounds = this.computeGeographicBounds()
  }

  /** The position's point in the local frame, into `target`. Longitude and latitude in radians. */
  toLocal(longitudeRadians: number, latitudeRadians: number, target: LocalPointMeters): LocalPointMeters {
    geodeticToEarthCentered(longitudeRadians, latitudeRadians, 0, earthCentered)
    const x = earthCentered[0]! - this.origin[0]!
    const y = earthCentered[1]! - this.origin[1]!
    const z = earthCentered[2]! - this.origin[2]!
    target.eastMeters = this.eastAxis[0]! * x + this.eastAxis[1]! * y
    target.northMeters = this.northAxis[0]! * x + this.northAxis[1]! * y + this.northAxis[2]! * z
    return target
  }

  /** True when the position (radians) may be edited: inside `geographicBounds`. */
  covers(longitudeRadians: number, latitudeRadians: number): boolean {
    const bounds = this.geographicBounds
    return longitudeRadians >= bounds.west && longitudeRadians <= bounds.east && latitudeRadians >= bounds.south && latitudeRadians <= bounds.north
  }

  /** The edited ground height at a point of the local frame, from the source terrain's height there, in metres. */
  editedHeightMeters(sourceHeightMeters: number, eastMeters: number, northMeters: number): number {
    let heightMeters = sourceHeightMeters
    for (const edit of this.prepared) {
      if (edit.type === 'flatten') {
        const weight = flattenWeight(edit, eastMeters, northMeters)
        if (weight > 0) heightMeters += (edit.heightMeters - heightMeters) * weight
      } else {
        const deltaMeters = sampleGrid(edit, eastMeters, northMeters)
        if (deltaMeters !== null) heightMeters += deltaMeters
      }
    }
    return heightMeters
  }

  protected computeGeographicBounds(): GeographicBoundsRadians {
    let minimumEast = Infinity
    let minimumNorth = Infinity
    let maximumEast = -Infinity
    let maximumNorth = -Infinity
    for (const edit of this.prepared) {
      if (edit.type === 'flatten') {
        minimumEast = Math.min(minimumEast, edit.minimumEastMeters)
        minimumNorth = Math.min(minimumNorth, edit.minimumNorthMeters)
        maximumEast = Math.max(maximumEast, edit.maximumEastMeters)
        maximumNorth = Math.max(maximumNorth, edit.maximumNorthMeters)
      } else {
        minimumEast = Math.min(minimumEast, edit.southWestEastMeters)
        minimumNorth = Math.min(minimumNorth, edit.southWestNorthMeters)
        maximumEast = Math.max(maximumEast, edit.southWestEastMeters + (edit.columns - 1) * edit.spacingMeters)
        maximumNorth = Math.max(maximumNorth, edit.southWestNorthMeters + (edit.rows - 1) * edit.spacingMeters)
      }
    }
    const bounds: GeographicBoundsRadians = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity }
    if (minimumEast === Infinity) return bounds
    // The rectangle's corners and edge midpoints on the ellipsoid: enough for the few kilometres an edit set spans.
    // A set across the antimeridian gets bounds from about -π to π: correct, but every tile in its latitude band is
    // then checked vertex by vertex. Put such a set's origin on one side and keep it from crossing where that matters.
    for (const east of [minimumEast, (minimumEast + maximumEast) / 2, maximumEast]) {
      for (const north of [minimumNorth, (minimumNorth + maximumNorth) / 2, maximumNorth]) {
        earthCenteredToGeodetic(
          this.origin[0]! + this.eastAxis[0]! * east + this.northAxis[0]! * north,
          this.origin[1]! + this.eastAxis[1]! * east + this.northAxis[1]! * north,
          this.origin[2]! + this.northAxis[2]! * north,
          geodetic,
        )
        bounds.west = Math.min(bounds.west, geodetic.longitude)
        bounds.east = Math.max(bounds.east, geodetic.longitude)
        bounds.south = Math.min(bounds.south, geodetic.latitude)
        bounds.north = Math.max(bounds.north, geodetic.latitude)
      }
    }
    bounds.west -= GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    bounds.south -= GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    bounds.east += GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    bounds.north += GEOGRAPHIC_BOUNDS_MARGIN_RADIANS
    return bounds
  }
}

const localPoint: LocalPointMeters = { eastMeters: 0, northMeters: 0 }

/**
 * The edited ground height at a position (radians), from the source terrain's height there: every edit set that covers
 * it, in order. Worker-safe and without three.js, so a worker or a server computes exactly the heights the terrain draws.
 */
export function sampleEditedHeightMeters(sourceHeightMeters: number, editSets: readonly TerrainEditSet[], longitudeRadians: number, latitudeRadians: number): number {
  let heightMeters = sourceHeightMeters
  for (const editSet of editSets) {
    if (!editSet.covers(longitudeRadians, latitudeRadians)) continue
    editSet.toLocal(longitudeRadians, latitudeRadians, localPoint)
    heightMeters = editSet.editedHeightMeters(heightMeters, localPoint.eastMeters, localPoint.northMeters)
  }
  return heightMeters
}

function prepareEdit(edit: TerrainEdit, index: number): PreparedEdit {
  const where = `TerrainEditSet: edit ${index} (${edit.type})`
  if (edit.type === 'flatten') {
    if (!Number.isFinite(edit.heightMeters) || !Number.isFinite(edit.blendWidthMeters)) throw new Error(`${where}: heightMeters and blendWidthMeters must be finite numbers.`)
    if (edit.blendWidthMeters < 0) throw new Error(`${where}: blendWidthMeters must be 0 or more metres.`)
    const ring = new Float64Array(edit.ring.length * 2)
    let minimumEastMeters = Infinity
    let minimumNorthMeters = Infinity
    let maximumEastMeters = -Infinity
    let maximumNorthMeters = -Infinity
    edit.ring.forEach(([east, north], corner) => {
      if (!Number.isFinite(east) || !Number.isFinite(north)) throw new Error(`${where}: corner ${corner} is not a pair of finite numbers [eastMeters, northMeters].`)
      ring[corner * 2] = east
      ring[corner * 2 + 1] = north
      minimumEastMeters = Math.min(minimumEastMeters, east)
      minimumNorthMeters = Math.min(minimumNorthMeters, north)
      maximumEastMeters = Math.max(maximumEastMeters, east)
      maximumNorthMeters = Math.max(maximumNorthMeters, north)
    })
    if (edit.ring.length < 3 || twiceSignedArea(ring) === 0) {
      throw new Error(`${where}: the ring must enclose an area: give three or more distinct corners, not all on one line and not crossing itself into a figure eight.`)
    }
    const blend = edit.blendWidthMeters
    return {
      type: 'flatten',
      ring,
      heightMeters: edit.heightMeters,
      blendWidthMeters: blend,
      minimumEastMeters: minimumEastMeters - blend,
      minimumNorthMeters: minimumNorthMeters - blend,
      maximumEastMeters: maximumEastMeters + blend,
      maximumNorthMeters: maximumNorthMeters + blend,
    }
  }
  const { southWestEastMeters, southWestNorthMeters, spacingMeters, columns, rows } = edit
  if (!Number.isFinite(southWestEastMeters) || !Number.isFinite(southWestNorthMeters) || !Number.isFinite(spacingMeters)) {
    throw new Error(`${where}: southWestEastMeters, southWestNorthMeters and spacingMeters must be finite numbers.`)
  }
  if (spacingMeters <= 0) throw new Error(`${where}: spacingMeters must be above 0.`)
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 2 || columns > 65_535 || rows > 65_535 || edit.deltasMeters.length !== columns * rows) {
    throw new Error(`${where}: give columns and rows from 2 to 65 535 and exactly columns × rows deltasMeters, row by row from the south.`)
  }
  const deltasMeters = Float32Array.from(edit.deltasMeters)
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const value = deltasMeters[row * columns + column]!
      if (!Number.isFinite(value)) throw new Error(`${where}: delta ${row * columns + column} is not a finite number.`)
      const onBorder = row === 0 || row === rows - 1 || column === 0 || column === columns - 1
      if (onBorder && value !== 0) throw new Error(`${where}: set the outer ring of deltasMeters to 0 so the edit meets the untouched terrain without a cliff.`)
    }
  }
  return { type: 'heightDeltas', southWestEastMeters, southWestNorthMeters, spacingMeters, columns, rows, deltasMeters }
}

function twiceSignedArea(ring: Float64Array): number {
  const count = ring.length / 2
  let previousEast = ring[(count - 1) * 2]!
  let previousNorth = ring[(count - 1) * 2 + 1]!
  let sum = 0
  for (let corner = 0; corner < count; corner++) {
    const east = ring[corner * 2]!
    const north = ring[corner * 2 + 1]!
    sum += previousEast * north - east * previousNorth
    previousEast = east
    previousNorth = north
  }
  return sum
}

/** 1 inside the polygon and on its edges, 0 beyond the blend band, `1 − 3t² + 2t³` across it (t: distance over width). */
function flattenWeight(edit: PreparedFlatten, east: number, north: number): number {
  if (east < edit.minimumEastMeters || east > edit.maximumEastMeters || north < edit.minimumNorthMeters || north > edit.maximumNorthMeters) return 0
  const ring = edit.ring
  const count = ring.length / 2
  let inside = false
  let nearestSquared = Infinity
  let previousEast = ring[(count - 1) * 2]!
  let previousNorth = ring[(count - 1) * 2 + 1]!
  for (let corner = 0; corner < count; corner++) {
    const currentEast = ring[corner * 2]!
    const currentNorth = ring[corner * 2 + 1]!
    if (currentNorth > north !== previousNorth > north) {
      const crossingEast = currentEast + ((north - currentNorth) * (previousEast - currentEast)) / (previousNorth - currentNorth)
      if (east < crossingEast) inside = !inside
    }
    nearestSquared = Math.min(nearestSquared, segmentDistanceSquared(east, north, previousEast, previousNorth, currentEast, currentNorth))
    previousEast = currentEast
    previousNorth = currentNorth
  }
  if (inside || nearestSquared === 0) return 1
  const blend = edit.blendWidthMeters
  if (nearestSquared >= blend * blend) return 0
  const fraction = Math.sqrt(nearestSquared) / blend
  return 1 - fraction * fraction * (3 - 2 * fraction)
}

function segmentDistanceSquared(east: number, north: number, startEast: number, startNorth: number, endEast: number, endNorth: number): number {
  const segmentEast = endEast - startEast
  const segmentNorth = endNorth - startNorth
  const offsetEast = east - startEast
  const offsetNorth = north - startNorth
  const lengthSquared = segmentEast * segmentEast + segmentNorth * segmentNorth
  const along = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, (offsetEast * segmentEast + offsetNorth * segmentNorth) / lengthSquared))
  const gapEast = offsetEast - along * segmentEast
  const gapNorth = offsetNorth - along * segmentNorth
  return gapEast * gapEast + gapNorth * gapNorth
}

/** Bilinear value of the grid at a point, or null outside it. */
function sampleGrid(grid: PreparedHeightDeltas, east: number, north: number): number | null {
  const columnPosition = (east - grid.southWestEastMeters) / grid.spacingMeters
  const rowPosition = (north - grid.southWestNorthMeters) / grid.spacingMeters
  if (!(columnPosition >= 0 && columnPosition <= grid.columns - 1 && rowPosition >= 0 && rowPosition <= grid.rows - 1)) return null
  const column = Math.min(Math.floor(columnPosition), grid.columns - 2)
  const row = Math.min(Math.floor(rowPosition), grid.rows - 2)
  const eastFraction = columnPosition - column
  const northFraction = rowPosition - row
  const values = grid.deltasMeters
  const southWest = values[row * grid.columns + column]!
  const southEast = values[row * grid.columns + column + 1]!
  const northWest = values[(row + 1) * grid.columns + column]!
  const northEast = values[(row + 1) * grid.columns + column + 1]!
  const south = southWest + (southEast - southWest) * eastFraction
  const northValue = northWest + (northEast - northWest) * eastFraction
  return south + (northValue - south) * northFraction
}
