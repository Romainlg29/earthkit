/** A `ShapeTable` as a GeoJSON source's `data`: how it crosses to the worker and turns back into GeoJSON. Worker-safe. */

import type { GeoJSON } from 'geojson'

import { ShapeTable } from '../ShapeTable.js'
import type { ShapeTableTransferable } from './types.js'

/** A table inside a worker message: `postMessage` copies its arrays and would drop the class around them. */
const POSTED_KEY = '__earthkitShapeTable__'

interface PostedTable {
  [POSTED_KEY]: ShapeTableTransferable
}

/** A table as `postMessage` copies it (without a transfer list: the sender keeps its own); anything else as it is. */
export const toPostedData = (data: unknown): unknown => (data instanceof ShapeTable ? { [POSTED_KEY]: data.toTransferable() } : data)

/** The table a source's `data` holds, whether it came through a message or not; null for anything else. */
export const shapeTableOf = (data: unknown): ShapeTable | null => {
  if (data instanceof ShapeTable) return data

  if (typeof data !== 'object' || data === null || !(POSTED_KEY in data)) return null

  return ShapeTable.fromTransferable((data as PostedTable)[POSTED_KEY])
}

/**
 * The last GeoJSON made from each table's arrays, held weakly: an update reaches several readers in one turn, which
 * share one conversion (no reader changes it), and nothing here outlives what they keep.
 */
const conversions = new WeakMap<ShapeTableTransferable, WeakRef<GeoJSON & object>>()

const convert = (table: ShapeTable): GeoJSON => {
  const arrays = table.toTransferable()
  let data = conversions.get(arrays)?.deref()

  if (data === undefined) {
    data = table.toGeoJson()
    conversions.set(arrays, new WeakRef(data))
  }

  return data
}

/** GeoJSON data for the code that reads features: a table is rebuilt into objects. */
export const toGeoJsonData = <Data>(data: Data): Exclude<Data, ShapeTable> | GeoJSON => {
  const table = shapeTableOf(data)

  return table === null ? (data as Exclude<Data, ShapeTable>) : convert(table)
}
