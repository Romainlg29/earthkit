/** A `ShapeTable` as a GeoJSON source's `data`: how it crosses to the worker and turns back into GeoJSON. Worker-safe. */

import type { GeoJSON } from 'geojson'

import { ShapeTable } from '../ShapeTable.js'
import { EditedTable, type PostedEdits } from './editedTable.js'
import type { ShapeTableTransferable } from './types.js'

/** A table inside a worker message: `postMessage` copies its arrays and would drop the class around them. */
const POSTED_KEY = '__earthkitShapeTable__'

interface PostedTable {
  [POSTED_KEY]: ShapeTableTransferable
  edits?: PostedEdits
}

/** A table as `postMessage` copies it (without a transfer list: the sender keeps its own); anything else as it is. */
export const toPostedData = (data: unknown): unknown => {
  if (data instanceof EditedTable) return { [POSTED_KEY]: data.table.toTransferable(), edits: data.toPosted() }

  return data instanceof ShapeTable ? { [POSTED_KEY]: data.toTransferable() } : data
}

/** Whether `data` is a table as `toPostedData` made it. */
export const isPosted = (data: unknown): data is PostedTable => typeof data === 'object' && data !== null && POSTED_KEY in data

/** The table a source's `data` holds unchanged, whether it came through a message or not; null for anything else. */
export const shapeTableOf = (data: unknown): ShapeTable | null => {
  if (data instanceof ShapeTable) return data

  return isPosted(data) && data.edits === undefined ? ShapeTable.fromTransferable(data[POSTED_KEY]) : null
}

/** The edited table a source's `data` holds after `updateData`, through a message or not; null for anything else. */
export const editedTableOf = (data: unknown): EditedTable | null => {
  if (data instanceof EditedTable) return data

  return isPosted(data) && data.edits !== undefined ? EditedTable.fromPosted(ShapeTable.fromTransferable(data[POSTED_KEY]), data.edits) : null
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
  const edited = editedTableOf(data)

  if (edited !== null) return edited.toGeoJson()

  const table = shapeTableOf(data)

  return table === null ? (data as Exclude<Data, ShapeTable>) : convert(table)
}
