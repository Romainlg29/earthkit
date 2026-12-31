/** A compact binary table of map shapes. Worker-safe: no three.js, no DOM. */

import type { Feature, GeoJSON, GeoJsonProperties } from 'geojson'

import { decodeGeometry, encodeGeometries } from './shapes/geometry.js'
import { encodeProperties, NO_PROPERTIES, NULL_PROPERTIES } from './shapes/properties.js'
import { ColumnReader, PropertyReader } from './shapes/readers.js'
import { SHAPE_TABLE_VERSION, shapeTableData, type ShapeArrays, type ShapePrecision, type ShapeTableData, type ShapeTableTransferable } from './shapes/types.js'
import type { GeoJsonBounds } from './worker/geoJsonData.js'

export type { ShapePrecision, ShapeTableTransferable } from './shapes/types.js'

/**
 * Options of `ShapeTable.fromGeoJson`.
 *
 * @example
 * ```ts
 * import type { ShapeTableOptions } from '@earthkit/globe/vector'
 *
 * const options: ShapeTableOptions = { precision: 'full' }
 * ```
 */
export interface ShapeTableOptions {
  /**
   * `'centimeter'` (the default) takes 8 bytes per position and is within 1 cm; `'full'` takes 16 and is exact.
   * Heights are 32-bit floats at `'centimeter'`, read to the millimetre (exact up to about 16 km); satellite altitudes
   * need `'full'`.
   */
  precision?: ShapePrecision
}

/** The input as a list of features, and what kind of GeoJSON it was. */
const rootOf = (data: GeoJSON): { root: ShapeArrays['root']; features: readonly Feature[] } => {
  if (data?.type === 'FeatureCollection' && Array.isArray(data.features)) return { root: 'collection', features: data.features }

  if (data?.type === 'Feature') return { root: 'feature', features: [data] }

  if (typeof data?.type === 'string' && data.type !== 'FeatureCollection') {
    return { root: 'geometry', features: [{ type: 'Feature', geometry: data, properties: {} }] }
  }

  throw new Error('ShapeTable.fromGeoJson: the data is not GeoJSON; pass a FeatureCollection, a Feature or a geometry, already parsed.')
}

const viewsOf = (data: ShapeArrays): ArrayBufferView[] => {
  const columns = data.ids === null ? data.properties : [data.ids, ...data.properties]
  const views: ArrayBufferView[] = []

  for (const holder of [data, ...columns]) {
    for (const value of Object.values(holder)) {
      if (ArrayBuffer.isView(value)) views.push(value)
    }
  }

  return views
}

/** Throws for a table whose buffers moved to another thread, which would otherwise read as empty. */
const checkAttached = (data: ShapeArrays): void => {
  if (data.attached.length === 0) {
    throw new Error(
      'ShapeTable: its buffers were transferred, so there is nothing left to read; use ShapeTable.fromTransferable on the receiving side, or post it without a transfer list.',
    )
  }
}

/**
 * Map shapes and their properties in typed arrays, several times smaller than GeoJSON objects and movable to a worker
 * without a copy. Third coordinates, ids and properties are kept, nested values as JSON; `bbox` and other foreign
 * members are not. A `GeometryCollection` or a position with more than three numbers throws.
 *
 * @example
 * ```ts
 * import { ShapeTable } from '@earthkit/globe/vector'
 *
 * declare const worker: Worker
 *
 * const table = ShapeTable.fromGeoJson({ type: 'Feature', geometry: { type: 'Point', coordinates: [2.35, 48.85] }, properties: { name: 'Paris' } })
 *
 * table.getProperty(0, 'name') // 'Paris'
 * // Moves the arrays: this table can no longer be read
 * worker.postMessage(table.toTransferable(), table.transferables())
 * ```
 */
export class ShapeTable {
  protected readonly data: ShapeTableData
  protected readonly idReader: ColumnReader | null
  protected readonly propertyReader: PropertyReader

  protected constructor(data: ShapeTableData) {
    this.data = data
    this.idReader = data.ids === null ? null : new ColumnReader(data.ids)
    this.propertyReader = new PropertyReader(data.properties, data.types.length)
  }

  /** Builds a table from parsed GeoJSON. Throws an error naming the feature it cannot hold. */
  static fromGeoJson(data: GeoJSON, options: ShapeTableOptions = {}): ShapeTable {
    const precision = options.precision ?? 'centimeter'

    if (precision !== 'centimeter' && precision !== 'full') {
      throw new Error(`ShapeTable.fromGeoJson: unknown precision ${JSON.stringify(precision)}; use 'centimeter' or 'full'.`)
    }

    const { root, features } = rootOf(data)
    const geometries = encodeGeometries(features, precision)
    const attached = new Uint8Array(1)
    const arrays = { version: SHAPE_TABLE_VERSION, precision, root, attached, ...geometries, ...encodeProperties(features) }

    return new this(shapeTableData(arrays))
  }

  /** A table over the arrays of `toTransferable`, without copying them. */
  static fromTransferable(data: ShapeTableTransferable): ShapeTable {
    const arrays = shapeTableData(data)

    if (arrays?.version !== SHAPE_TABLE_VERSION) {
      throw new Error(
        `ShapeTable.fromTransferable: this is not a table of version ${SHAPE_TABLE_VERSION}; pass what toTransferable returned, with the same version of @earthkit/globe on both sides.`,
      )
    }

    checkAttached(arrays)

    return new this(arrays)
  }

  /** The number of features. */
  get length(): number {
    return this.arrays.types.length
  }

  get precision(): ShapePrecision {
    return this.arrays.precision
  }

  /** The memory the table's buffers take. */
  get byteLength(): number {
    return this.transferables().reduce((total, buffer) => total + buffer.byteLength, 0)
  }

  /** West, south, east, north in degrees, longitudes not wrapped; null without positions. */
  get bounds(): GeoJsonBounds | null {
    const bounds = this.arrays.bounds

    return bounds === null ? null : [...bounds]
  }

  /** One feature, rebuilt as a new GeoJSON object. */
  getFeature(index: number): Feature {
    this.checkIndex(index)

    const feature = { type: 'Feature', geometry: decodeGeometry(this.data, index) } as Feature
    const id = this.idReader?.read(index)

    if (this.data.propertyStates?.[index] !== NO_PROPERTIES) feature.properties = this.getProperties(index)

    if (id !== undefined) feature.id = id as string | number

    return feature
  }

  /** One feature's properties, without rebuilding its geometry; null when it has none. */
  getProperties(index: number): GeoJsonProperties {
    this.checkIndex(index)

    const state = this.data.propertyStates?.[index]

    return state === NULL_PROPERTIES || state === NO_PROPERTIES ? null : this.propertyReader.readAll(index)
  }

  /** One property of one feature: `undefined` when the feature lacks it, which differs from `null`. */
  getProperty(index: number, name: string): unknown {
    this.checkIndex(index)

    return this.propertyReader.read(index, name)
  }

  /** The data as GeoJSON again: the same kind of object as the input, with `'centimeter'` positions rounded. */
  toGeoJson(): GeoJSON {
    const { root } = this.arrays

    if (root === 'geometry') return decodeGeometry(this.data, 0)!

    if (root === 'feature') return this.getFeature(0)

    return { type: 'FeatureCollection', features: Array.from({ length: this.length }, (_unused, index) => this.getFeature(index)) }
  }

  /** The table as a plain object for `postMessage`. It shares the table's arrays. */
  toTransferable(): ShapeTableTransferable {
    return this.arrays
  }

  /** The arrays' buffers, for `postMessage`'s transfer list; after the transfer this table throws when read. */
  transferables(): ArrayBuffer[] {
    return [...new Set(viewsOf(this.arrays).map(view => view.buffer as ArrayBuffer))]
  }

  /** The data, once it is known to be still here. */
  protected get arrays(): ShapeTableData {
    checkAttached(this.data)

    return this.data
  }

  protected checkIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.length) {
      throw new RangeError(`ShapeTable: no feature ${index}; pass an integer from 0 to length - 1 (length is ${this.length}).`)
    }
  }
}
