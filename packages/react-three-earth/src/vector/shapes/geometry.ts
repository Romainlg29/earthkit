/** Flattens GeoJSON geometries into offsets and one interleaved coordinate array, and back. Worker-safe. */

import type { Feature, Geometry, Position } from 'geojson'

import type { GeoJsonBounds } from '../worker/geoJsonData.js'
import { describeFeature } from './errors.js'
import { offsetAt, SHAPE_TYPE_NAMES, type ShapeArrays, type ShapePrecision } from './types.js'

/** Degrees × this is a `'centimeter'` coordinate. */
const SCALE = 1e7
const INT32_MINIMUM = -2147483648
const INT32_MAXIMUM = 2147483647

/** What a walk over a geometry reports: its parts, their rings, and a Point's one position. */
interface GeometrySink {
  part(): void
  ring(positions: readonly unknown[]): void
  point(position: readonly unknown[]): void
}

class Walker {
  protected readonly features: readonly Feature[]
  index = 0

  constructor(features: readonly Feature[]) {
    this.features = features
  }

  fail(problem: string): never {
    throw new Error(`ShapeTable.fromGeoJson: ${describeFeature(this.features, this.index)} ${problem}`)
  }

  list(value: unknown): readonly unknown[] {
    if (!Array.isArray(value)) this.fail('has coordinates that are not nested arrays as its geometry type needs.')

    return value
  }

  /** Reports the feature's geometry to the sink and returns its type code. */
  walk(geometry: Geometry | null | undefined, sink: GeometrySink): number {
    if (geometry === null || geometry === undefined) return 0

    if (geometry.type === 'GeometryCollection') {
      this.fail('is a GeometryCollection, which a table cannot hold; split it into one feature per geometry, or keep the data as GeoJSON.')
    }

    const code = SHAPE_TYPE_NAMES.indexOf(geometry.type)

    if (code < 1) this.fail(`has a geometry of unknown type ${JSON.stringify(geometry.type)}.`)

    const coordinates = this.list(geometry.coordinates)

    if (geometry.type === 'MultiPolygon') {
      for (const rings of coordinates) this.walkRings(this.list(rings), sink)
    } else if (geometry.type === 'Polygon' || geometry.type === 'MultiLineString') {
      this.walkRings(coordinates, sink)
    } else {
      sink.part()

      if (geometry.type === 'Point') sink.point(coordinates)
      else sink.ring(coordinates)
    }

    return code
  }

  protected walkRings(rings: readonly unknown[], sink: GeometrySink): void {
    sink.part()

    for (const ring of rings) sink.ring(this.list(ring))
  }
}

class Counter implements GeometrySink {
  parts = 0
  rings = 0
  positions = 0

  part(): void {
    this.parts++
  }

  ring(positions: readonly unknown[]): void {
    this.rings++
    this.positions += positions.length
  }

  point(position: readonly unknown[]): void {
    this.rings++
    if (position.length > 0) this.positions++
  }
}

class Writer implements GeometrySink {
  readonly partOffsets: Uint32Array
  readonly ringOffsets: Uint32Array
  readonly coordinates: Int32Array | Float64Array
  heights: Float32Array | Float64Array | null = null
  readonly bounds: GeoJsonBounds = [Infinity, Infinity, -Infinity, -Infinity]
  parts = 0
  protected rings = 0
  protected positions = 0
  protected readonly walker: Walker
  protected readonly isCentimeter: boolean

  constructor(walker: Walker, counted: Counter, precision: ShapePrecision) {
    this.walker = walker
    this.isCentimeter = precision === 'centimeter'
    this.partOffsets = new Uint32Array(counted.parts + 1)
    this.ringOffsets = new Uint32Array(counted.rings + 1)

    const Coordinates = this.isCentimeter ? Int32Array : Float64Array

    this.coordinates = new Coordinates(counted.positions * 2)
  }

  part(): void {
    this.parts++
    this.partOffsets[this.parts] = this.rings
  }

  ring(positions: readonly unknown[]): void {
    for (let i = 0; i < positions.length; i++) this.position(positions[i])

    this.endRing()
  }

  point(position: readonly unknown[]): void {
    if (position.length > 0) this.position(position)

    this.endRing()
  }

  protected endRing(): void {
    this.rings++
    this.ringOffsets[this.rings] = this.positions
    this.partOffsets[this.parts] = this.rings
  }

  /** @hot */
  protected position(position: unknown): void {
    if (!Array.isArray(position) || position.length < 2 || position.length > 3) {
      this.walker.fail('has a position that is not [longitude, latitude] or [longitude, latitude, height].')
    }

    const at = this.positions * 2

    this.coordinates[at] = this.store(position[0])
    this.coordinates[at + 1] = this.store(position[1])
    this.widen(at)
    if (position.length === 3) this.height(position[2])

    this.positions++
  }

  /** @hot */
  protected store(degrees: unknown): number {
    if (!Number.isFinite(degrees)) this.walker.fail('has a position with a coordinate that is not a finite number.')

    if (!this.isCentimeter) return degrees as number

    const value = Math.round((degrees as number) * SCALE)

    if (value < INT32_MINIMUM || value > INT32_MAXIMUM) {
      this.walker.fail("has a coordinate outside ±214.7 degrees; wrap its longitudes, or build the table with precision: 'full'.")
    }

    return value
  }

  /** @hot */
  protected widen(at: number): void {
    const x = this.coordinates[at]!
    const y = this.coordinates[at + 1]!
    const bounds = this.bounds

    bounds[0] = Math.min(bounds[0], x)
    bounds[1] = Math.min(bounds[1], y)
    bounds[2] = Math.max(bounds[2], x)
    bounds[3] = Math.max(bounds[3], y)
  }

  /** @hot */
  protected height(value: unknown): void {
    if (!Number.isFinite(value)) this.walker.fail('has a position with a height that is not a finite number.')

    if (this.isCentimeter && !Number.isFinite(Math.fround(value as number))) {
      this.walker.fail("has a height too large for 32 bits; build the table with precision: 'full'.")
    }

    const Heights = this.isCentimeter ? Float32Array : Float64Array

    this.heights ??= new Heights(this.coordinates.length / 2).fill(Number.NaN)
    this.heights[this.positions] = value as number
  }

  degreeBounds(): GeoJsonBounds | null {
    if (this.positions === 0) return null

    const scale = this.isCentimeter ? SCALE : 1
    const [west, south, east, north] = this.bounds

    return [west / scale, south / scale, east / scale, north / scale]
  }
}

/** Null when the offsets only count 0, 1, 2…, as a point's rings do: `offsetAt` gives the same without the array. */
export const compact = (offsets: Uint32Array): Uint32Array | null => {
  for (let i = 0; i < offsets.length; i++) {
    if (offsets[i] !== i) return offsets
  }

  return null
}

/** The geometry columns of a table. */
type GeometryColumns = Pick<ShapeArrays, 'types' | 'featureOffsets' | 'partOffsets' | 'ringOffsets' | 'coordinates' | 'heights' | 'bounds'>

/** Counts first, so each array is made once and nothing is allocated per position. */
export const encodeGeometries = (features: readonly Feature[], precision: ShapePrecision): GeometryColumns => {
  const walker = new Walker(features)
  const counter = new Counter()

  for (walker.index = 0; walker.index < features.length; walker.index++) {
    const feature = features[walker.index] as unknown

    if (feature === null || typeof feature !== 'object') walker.fail('is not a Feature object.')

    walker.walk(features[walker.index]!.geometry, counter)
  }

  const writer = new Writer(walker, counter, precision)
  const types = new Uint8Array(features.length)
  const featureOffsets = new Uint32Array(features.length + 1)

  for (walker.index = 0; walker.index < features.length; walker.index++) {
    types[walker.index] = walker.walk(features[walker.index]!.geometry, writer)
    featureOffsets[walker.index + 1] = writer.parts
  }

  return {
    types,
    featureOffsets: compact(featureOffsets),
    partOffsets: compact(writer.partOffsets),
    ringOffsets: compact(writer.ringOffsets),
    coordinates: writer.coordinates,
    heights: writer.heights,
    bounds: writer.degreeBounds(),
  }
}

const decodePosition = (table: ShapeArrays, at: number): Position => {
  const scale = table.precision === 'centimeter' ? SCALE : 1
  // Dividing gives the nearest double to the decimal; multiplying by 1e-7 does not
  const longitude = table.coordinates[at * 2]! / scale
  const latitude = table.coordinates[at * 2 + 1]! / scale
  const stored = table.heights?.[at]

  if (stored === undefined || Number.isNaN(stored)) return [longitude, latitude]

  // Rounding to the millimetre gives 12.3 back from its 32-bit float, 12.300000190734863
  const height = table.precision === 'centimeter' ? Math.round(stored * 1000) / 1000 : stored

  return [longitude, latitude, height]
}

const decodeRing = (table: ShapeArrays, ring: number): Position[] => {
  const start = offsetAt(table.ringOffsets, ring)
  const positions = new Array<Position>(offsetAt(table.ringOffsets, ring + 1) - start)

  for (let i = 0; i < positions.length; i++) positions[i] = decodePosition(table, start + i)

  return positions
}

const decodeRings = (table: ShapeArrays, part: number): Position[][] => {
  const rings: Position[][] = []

  const end = offsetAt(table.partOffsets, part + 1)

  for (let ring = offsetAt(table.partOffsets, part); ring < end; ring++) rings.push(decodeRing(table, ring))

  return rings
}

/** One feature's geometry, rebuilt. */
export const decodeGeometry = (table: ShapeArrays, index: number): Geometry | null => {
  const type = SHAPE_TYPE_NAMES[table.types[index]!]

  if (type === null || type === undefined) return null

  const first = offsetAt(table.featureOffsets, index)

  if (type === 'MultiPolygon') {
    const polygons: Position[][][] = []

    const end = offsetAt(table.featureOffsets, index + 1)

    for (let part = first; part < end; part++) polygons.push(decodeRings(table, part))

    return { type, coordinates: polygons }
  }

  const rings = decodeRings(table, first)

  if (type === 'Polygon' || type === 'MultiLineString') return { type, coordinates: rings }

  if (type === 'Point') return { type, coordinates: rings[0]![0] ?? [] }

  return { type, coordinates: rings[0]! }
}
