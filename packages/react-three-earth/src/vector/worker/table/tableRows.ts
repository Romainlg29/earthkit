/** A `ShapeTable`'s rows as a source reads them: which its filter keeps, their ids, and the hidden ones. */

import type { FeatureFilter } from '@maplibre/maplibre-gl-style-spec'
import type { Feature } from 'geojson'

import { assignProperty, ColumnReader } from '../../shapes/readers.js'
import { SHAPE_TYPE_NAMES, shapeTableData, type ShapeArrays } from '../../shapes/types.js'
import type { ShapeTable } from '../../ShapeTable.js'
import type { GeoJsonBounds } from '../geoJsonData.js'
import { propertyReferences } from '../propertyReferences.js'
import { boundsOfRows } from './boundsOfRows.js'

export interface TableRowsOptions {
  layerName: string
  promoteId: string | undefined
  generateId: boolean
  filter: FeatureFilter | null
  /** The filter as written, to read only the properties it names. */
  filterExpression: unknown
}

export class TableRows {
  readonly table: ShapeTable
  protected readonly arrays: ShapeArrays
  protected readonly ids: ColumnReader | null
  protected readonly names: ReadonlySet<string>
  protected readonly columnLists = new WeakMap<ReadonlySet<string>, readonly string[]>()
  /** Per set of hidden ids, a mark per row it names: ids are decoded once, not per tile. */
  protected readonly hiddenRows = new WeakMap<ReadonlySet<unknown>, Uint8Array>()
  /** The rows the source filter keeps; null without one. */
  protected readonly drawn: Uint32Array | null
  protected readonly promoteId: string | undefined
  /** A mark per row that `updateData` changed or removed since: no longer drawn. Null before any. */
  protected superseded: Uint8Array | null = null

  constructor(table: ShapeTable, { promoteId, filter, filterExpression }: TableRowsOptions) {
    this.table = table
    this.arrays = shapeTableData(table.toTransferable())
    this.promoteId = promoteId
    this.ids = this.arrays.ids === null ? null : new ColumnReader(this.arrays.ids)
    this.names = new Set(this.arrays.properties.map(column => column.name))
    this.drawn = filter === null ? null : this.filterRows(filter, propertyReferences([filterExpression]))
  }

  /** The id `hiddenFeatureIds` names a row by. */
  originalIdOf(row: number): unknown {
    return this.promoteId === undefined ? this.ids?.read(row) : this.table.getProperty(row, this.promoteId)
  }

  columnsAmong(names: ReadonlySet<string>): readonly string[] {
    let columns = this.columnLists.get(names)

    if (columns === undefined) {
      columns = [...names].filter(name => this.names.has(name))
      this.columnLists.set(names, columns)
    }

    return columns
  }

  /** The row's values of these names, or all of them for null. */
  propertiesAmong(row: number, names: ReadonlySet<string> | null): Record<string, unknown> {
    if (names === null) return this.table.getProperties(row) ?? {}

    const properties: Record<string, unknown> = {}

    for (const name of this.columnsAmong(names)) {
      const value = this.table.getProperty(row, name)

      if (value !== undefined) assignProperty(properties, name, value)
    }

    return properties
  }

  /** Leaves these rows out from now on. */
  supersede(rows: readonly number[]): void {
    for (const row of rows) (this.superseded ??= new Uint8Array(this.table.length))[row] = 1
  }

  /** How many rows the source filter keeps, superseded ones included. */
  get drawnCount(): number {
    return this.drawn?.length ?? this.table.length
  }

  /** A row's place among the drawn ones (its `generateId` id), or undefined when the filter leaves it out. */
  placeOf(row: number): number | undefined {
    if (this.drawn === null) return row

    const place = searchPlace(this.drawn, row)

    return this.drawn[place] === row ? place : undefined
  }

  /** West, south, east, north of the drawn rows in degrees; null without positions. */
  get bounds(): GeoJsonBounds | null {
    if (this.superseded !== null) return boundsOfRows(this.arrays, this.liveRows())

    return this.drawn === null ? this.table.bounds : boundsOfRows(this.arrays, this.drawn)
  }

  protected liveRows(): Uint32Array {
    const rows = new Uint32Array(this.drawnCount)
    let count = 0

    for (let i = 0; i < rows.length; i++) {
      const row = this.drawn?.[i] ?? i

      if (this.superseded![row] !== 1) rows[count++] = row
    }

    return rows.subarray(0, count)
  }

  /** The drawn features that hiding `next` instead of `previous` hides or shows again. */
  featuresToggled(previous: ReadonlySet<unknown>, next: ReadonlySet<unknown>): Feature[] {
    const features: Feature[] = []
    // The marks the tiles read, so each set is resolved once
    const before = previous.size === 0 ? null : this.marksOf(previous)
    const after = next.size === 0 ? null : this.marksOf(next)

    for (let i = 0; i < this.drawnCount; i++) {
      const row = this.drawn === null ? i : this.drawn[i]!

      if (this.superseded?.[row] !== 1 && (before?.[row] ?? 0) !== (after?.[row] ?? 0)) features.push(this.table.getFeature(row))
    }

    return features
  }

  protected marksOf(ids: ReadonlySet<unknown>): Uint8Array {
    let marks = this.hiddenRows.get(ids)

    if (marks === undefined) {
      marks = new Uint8Array(this.table.length)

      for (let row = 0; row < marks.length; row++) if (ids.has(this.originalIdOf(row))) marks[row] = 1

      this.hiddenRows.set(ids, marks)
    }

    return marks
  }

  protected filterRows(filter: FeatureFilter, names: ReadonlySet<string> | null): Uint32Array {
    const rows = new Uint32Array(this.table.length)
    let count = 0

    for (let row = 0; row < this.table.length; row++) {
      const properties = this.propertiesAmong(row, names)
      const type = SHAPE_TYPE_NAMES[this.arrays.types[row]!] ?? 'Unknown'
      const id = this.ids?.read(row)

      if (filter.filter({ zoom: 0 }, { type, properties, ...(id === undefined ? {} : { id }) } as never)) rows[count++] = row
    }

    return rows.slice(0, count)
  }
}

/** Where a value is, or would be, in an ascending array. */
const searchPlace = (values: Uint32Array, value: number): number => {
  let low = 0
  let high = values.length - 1

  while (low < high) {
    const middle = (low + high) >>> 1

    if (values[middle]! < value) low = middle + 1
    else high = middle
  }

  return low
}
