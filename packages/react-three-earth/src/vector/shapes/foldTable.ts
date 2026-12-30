/**
 * Makes one `ShapeTable` of an edited one: the rows it keeps are copied array to array and column by column, and only
 * the changed features are encoded. No object is made for the others. Worker-safe.
 */

import type { Feature } from 'geojson'

import { ShapeTable } from '../ShapeTable.js'
import type { GeoJsonBounds } from '../worker/geoJsonData.js'
import { ColumnWriter } from './columns.js'
import type { EditedTable } from './editedTable.js'
import { compact } from './geometry.js'
import { joinDictionaries } from './joinDictionaries.js'
import { packColumns } from './pack.js'
import { ColumnReader } from './readers.js'
import { offsetAt, SHAPE_TABLE_VERSION, shapeTableData, type ShapeArrays, type ShapeColumn } from './types.js'

type Coordinates = ShapeArrays['coordinates']

/** Where each row of the new table comes from: a row of the old one, or of the changed features (as `~row`). */
interface Picks {
  base: ShapeArrays
  changed: ShapeArrays
  rows: Int32Array
}

/** The rows, parts, rings and positions of one pick. */
interface Extent {
  arrays: ShapeArrays
  row: number
  firstPart: number
  endPart: number
  firstRing: number
  endRing: number
  firstPosition: number
  endPosition: number
}

const extentOf = ({ base, changed, rows }: Picks, index: number, into: Extent): Extent => {
  const pick = rows[index]!
  const arrays = pick < 0 ? changed : base
  const row = pick < 0 ? ~pick : pick

  into.arrays = arrays
  into.row = row
  into.firstPart = offsetAt(arrays.featureOffsets, row)
  into.endPart = offsetAt(arrays.featureOffsets, row + 1)
  into.firstRing = offsetAt(arrays.partOffsets, into.firstPart)
  into.endRing = offsetAt(arrays.partOffsets, into.endPart)
  into.firstPosition = offsetAt(arrays.ringOffsets, into.firstRing)
  into.endPosition = offsetAt(arrays.ringOffsets, into.endRing)

  return into
}

const emptyExtent = (arrays: ShapeArrays): Extent => ({
  arrays,
  row: 0,
  firstPart: 0,
  endPart: 0,
  firstRing: 0,
  endRing: 0,
  firstPosition: 0,
  endPosition: 0,
})

const boundsOf = (coordinates: Coordinates, scale: number): GeoJsonBounds | null => {
  const bounds: GeoJsonBounds = [Infinity, Infinity, -Infinity, -Infinity]

  for (let at = 0; at < coordinates.length; at += 2) {
    bounds[0] = Math.min(bounds[0], coordinates[at]!)
    bounds[1] = Math.min(bounds[1], coordinates[at + 1]!)
    bounds[2] = Math.max(bounds[2], coordinates[at]!)
    bounds[3] = Math.max(bounds[3], coordinates[at + 1]!)
  }

  return coordinates.length === 0 ? null : [bounds[0] / scale, bounds[1] / scale, bounds[2] / scale, bounds[3] / scale]
}

class GeometryFold {
  protected readonly picks: Picks
  protected readonly types: Uint8Array
  protected readonly featureOffsets: Uint32Array
  protected readonly partOffsets: Uint32Array
  protected readonly ringOffsets: Uint32Array
  protected readonly coordinates: Coordinates
  protected readonly heights: ShapeArrays['heights']
  protected parts = 0
  protected rings = 0
  protected positions = 0

  constructor(picks: Picks) {
    const { base, changed, rows } = picks
    const extent = emptyExtent(base)
    let parts = 0
    let rings = 0
    let positions = 0

    for (let i = 0; i < rows.length; i++) {
      extentOf(picks, i, extent)
      parts += extent.endPart - extent.firstPart
      rings += extent.endRing - extent.firstRing
      positions += extent.endPosition - extent.firstPosition
    }

    this.picks = picks
    this.types = new Uint8Array(rows.length)
    this.featureOffsets = new Uint32Array(rows.length + 1)
    this.partOffsets = new Uint32Array(parts + 1)
    this.ringOffsets = new Uint32Array(rings + 1)

    const Values = base.precision === 'centimeter' ? Int32Array : Float64Array
    const Heights = base.precision === 'centimeter' ? Float32Array : Float64Array

    this.coordinates = new Values(positions * 2)
    this.heights = base.heights === null && changed.heights === null ? null : new Heights(positions).fill(Number.NaN)
  }

  run(): Pick<ShapeArrays, 'types' | 'featureOffsets' | 'partOffsets' | 'ringOffsets' | 'coordinates' | 'heights' | 'bounds'> {
    const extent = emptyExtent(this.picks.base)

    for (let i = 0; i < this.types.length; i++) this.copy(i, extentOf(this.picks, i, extent))

    return {
      types: this.types,
      featureOffsets: compact(this.featureOffsets),
      partOffsets: compact(this.partOffsets),
      ringOffsets: compact(this.ringOffsets),
      coordinates: this.coordinates,
      heights: this.heights?.some(height => !Number.isNaN(height)) === true ? this.heights : null,
      bounds: boundsOf(this.coordinates, this.picks.base.precision === 'centimeter' ? 1e7 : 1),
    }
  }

  protected copy(index: number, extent: Extent): void {
    const { arrays, row, firstPart, endPart, firstRing, endRing, firstPosition, endPosition } = extent

    this.types[index] = arrays.types[row]!

    for (let part = firstPart; part < endPart; part++) {
      this.parts++
      this.partOffsets[this.parts] = this.rings + offsetAt(arrays.partOffsets, part + 1) - firstRing
    }

    for (let ring = firstRing; ring < endRing; ring++) {
      this.rings++
      this.ringOffsets[this.rings] = this.positions + offsetAt(arrays.ringOffsets, ring + 1) - firstPosition
    }

    this.featureOffsets[index + 1] = this.parts
    this.coordinates.set(arrays.coordinates.subarray(firstPosition * 2, endPosition * 2), this.positions * 2)
    if (arrays.heights !== null) this.heights!.set(arrays.heights.subarray(firstPosition, endPosition), this.positions)

    this.positions += endPosition - firstPosition
  }
}

/** A dictionary this large is mostly names, which take long to decode and encode again row by row. */
const MINIMUM_JOINED_ENTRIES = 4096

/** One column of the new table from the old one's and the changes'; null when no row has a value. */
const foldColumn = (rows: Int32Array, name: string, base: ShapeColumn | undefined, changed: ShapeColumn | undefined): ShapeColumn | null => {
  const isLarge = base?.kind === 'dictionary' && base.rows === null && base.entryEnds.length > MINIMUM_JOINED_ENTRIES

  if (isLarge && (changed === undefined || (changed.kind === 'dictionary' && changed.rows === null))) return joinDictionaries(rows, base, changed)

  const fromBase = base === undefined ? null : new ColumnReader(base)
  const fromChanged = changed === undefined ? null : new ColumnReader(changed)
  const read = (pick: number): unknown => (pick < 0 ? fromChanged?.read(~pick) : fromBase?.read(pick))
  const writer = new ColumnWriter(name)
  let size = 0

  for (let i = 0; i < rows.length; i++) {
    const value = read(rows[i]!)

    if (value === undefined) continue

    writer.measure(value)
    size++
  }

  if (size === 0) return null

  writer.allocate(rows.length)

  for (let i = 0; i < rows.length; i++) {
    const value = read(rows[i]!)

    // Every value was read out of a table, so JSON holds it
    if (value !== undefined) writer.write(i, value)
  }

  return writer.finish(rows.length)
}

const foldColumns = ({ base, changed, rows }: Picks): Pick<ShapeArrays, 'ids' | 'properties' | 'propertyStates'> => {
  const before = new Map(base.properties.map(column => [column.name, column]))
  const after = new Map(changed.properties.map(column => [column.name, column]))
  const names = new Set([...before.keys(), ...after.keys()])
  const properties: ShapeColumn[] = []

  for (const name of names) {
    const column = foldColumn(rows, name, before.get(name), after.get(name))

    if (column !== null) properties.push(column)
  }

  const ids = foldColumn(rows, 'id', base.ids ?? undefined, changed.ids ?? undefined)
  const states = Uint8Array.from(rows, pick => (pick < 0 ? changed.propertyStates?.[~pick] : base.propertyStates?.[pick]) ?? 0)
  const packed = packColumns(ids === null ? properties : [ids, ...properties])

  return { ids: ids === null ? null : packed.shift()!, properties: packed, propertyStates: states.some(state => state !== 0) ? states : null }
}

/**
 * The edited data as one table of the same precision. Throws as `ShapeTable.fromGeoJson` does when a changed feature
 * is one a table cannot hold.
 */
export const foldTable = (edited: EditedTable): ShapeTable => {
  const entries = edited.entries()
  const features: Feature[] = []
  const rows = new Int32Array(entries.length)

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!

    if (typeof entry === 'number') rows[i] = entry
    else rows[i] = ~(features.push(entry) - 1)
  }

  const { precision } = edited.table
  const changed = ShapeTable.fromGeoJson({ type: 'FeatureCollection', features }, { precision })
  const picks: Picks = { base: shapeTableData(edited.table.toTransferable()), changed: shapeTableData(changed.toTransferable()), rows }
  const geometry = new GeometryFold(picks).run()

  return ShapeTable.fromTransferable(
    shapeTableData({
      version: SHAPE_TABLE_VERSION,
      precision,
      root: 'collection',
      attached: new Uint8Array(1),
      ...geometry,
      ...foldColumns(picks),
    }),
  )
}
