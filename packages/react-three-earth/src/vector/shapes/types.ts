/** The layout a `ShapeTable` hands to another thread. Worker-safe: no three.js, no DOM. */

import type { GeoJsonBounds } from '../worker/geoJsonData.js'

/**
 * How a `ShapeTable` stores longitudes and latitudes: `'centimeter'` as 32-bit integers of 1e-7 degree (about 1 cm),
 * `'full'` as 64-bit floats, exactly as given.
 *
 * @example
 * ```ts
 * import type { ShapePrecision } from '@earthkit/globe/vector'
 *
 * const precision: ShapePrecision = 'centimeter'
 * ```
 */
export type ShapePrecision = 'centimeter' | 'full'

/**
 * The geometry type of each code in `types`; 0 is a null geometry.
 *
 * @internal
 */
export const SHAPE_TYPE_NAMES = [null, 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon'] as const

declare const opaque: unique symbol

/**
 * A `ShapeTable` as a plain object of typed arrays, which `postMessage` can copy or transfer. Its contents are private
 * and change between versions: pass it to `ShapeTable.fromTransferable`, from the same version of the library.
 *
 * @example
 * ```ts
 * import { ShapeTable, type ShapeTableTransferable } from '@earthkit/globe/vector'
 *
 * const receive = (data: ShapeTableTransferable): ShapeTable => ShapeTable.fromTransferable(data)
 * ```
 */
export interface ShapeTableTransferable {
  readonly [opaque]: true
}

/**
 * Raise it whenever `ShapeTableData` changes meaning.
 *
 * @internal
 */
export const SHAPE_TABLE_VERSION = 1

/** The values of the features that have one. `rows` lists those features, ascending; null when slot `i` is feature `i`. */
interface ColumnSlots {
  name: string
  rows: Uint32Array | null
}

/**
 * One property (or the ids). `presence` holds 0 missing, 1 null or 2 a number, and is null when every slot is a number.
 * A dictionary's `codes` hold 0 missing, 1 null, or an entry's index plus 2; each entry is UTF-8 text in `bytes`.
 *
 * @internal
 */
export type ShapeColumn = ColumnSlots &
  (
    | { kind: 'number'; presence: Uint8Array | null; values: Int8Array | Int16Array | Int32Array | Float64Array }
    | { kind: 'dictionary'; codes: Uint8Array | Uint16Array | Uint32Array; entryKinds: Uint8Array; entryEnds: Uint32Array; bytes: Uint8Array }
  )

/**
 * The arrays behind a `ShapeTableTransferable`, for the library's own code. A null offsets array counts 0, 1, 2…
 * (read it with `offsetAt`).
 *
 * @internal
 */
export interface ShapeArrays {
  version: number
  precision: ShapePrecision
  /** What `toGeoJson` gives back: the input was a collection, one feature or a bare geometry. */
  root: 'collection' | 'feature' | 'geometry'
  /** One byte that no transfer can leave in place: empty once the buffers moved away. */
  attached: Uint8Array
  /** One geometry type code per feature. */
  types: Uint8Array
  /** Feature `i` holds the parts `featureOffsets[i]` to `featureOffsets[i + 1]`. */
  featureOffsets: Uint32Array | null
  /** The rings of each part. */
  partOffsets: Uint32Array | null
  /** The positions of each ring. */
  ringOffsets: Uint32Array | null
  /** Longitude, latitude, longitude, latitude…: degrees × 1e7 (`Int32Array`) or degrees (`Float64Array`). */
  coordinates: Int32Array | Float64Array
  /** One height per position, NaN where it has none; 32-bit at `'centimeter'`. Null when no position has one. */
  heights: Float32Array | Float64Array | null
  bounds: GeoJsonBounds | null
  /** Per feature: 0 has properties, 1 null, 2 none at all. Null when every feature has properties. */
  propertyStates: Uint8Array | null
  /** Null when no feature has an id. */
  ids: ShapeColumn | null
  properties: ShapeColumn[]
}

/** @internal */
export type ShapeTableData = ShapeTableTransferable & ShapeArrays

/**
 * The typed arrays of a transferable, for the library's own workers.
 *
 * @internal
 */
export const shapeTableData = (data: ShapeTableTransferable | ShapeArrays): ShapeTableData => data as ShapeTableData

/**
 * Where element `index` starts.
 *
 * @internal
 */
export const offsetAt = (offsets: Uint32Array | null, index: number): number => (offsets === null ? index : offsets[index]!)
