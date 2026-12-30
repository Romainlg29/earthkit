/**
 * A GeoJSON source over a `ShapeTable`: the shapes are projected once, and each tile is cut from them when asked, with
 * the features, ids and order geojson-vt would give. No pyramid and no object per feature is kept.
 */

import type { FeatureFilter } from '@maplibre/maplibre-gl-style-spec'
import type { Feature } from 'geojson'

import { ColumnReader } from '../../shapes/readers.js'
import { SHAPE_TYPE_NAMES, shapeTableData, type ShapeArrays } from '../../shapes/types.js'
import type { ShapeTable } from '../../ShapeTable.js'
import type { GeoJsonBounds } from '../geoJsonData.js'
import { propertyReferences } from '../propertyReferences.js'
import type { VectorTileLike } from '../tileProviders.js'
import { boundsOfRows } from './boundsOfRows.js'
import { BoxTree } from './boxTree.js'
import { TileCutter, type CutSettings } from './cutTile.js'
import { projectShapes, tileTypeOf } from './projectShapes.js'
import { tableTile, type TableFeatureSource } from './tableFeature.js'

export interface TableSourceOptions extends CutSettings {
  layerName: string
  promoteId: string | undefined
  generateId: boolean
  filter: FeatureFilter | null
  /** The filter as written, to read only the properties it names. */
  filterExpression: unknown
}

export class TableSource implements TableFeatureSource {
  readonly table: ShapeTable
  protected readonly arrays: ShapeArrays
  protected readonly options: TableSourceOptions
  protected readonly cutter: TileCutter
  protected readonly ids: ColumnReader | null
  protected readonly names: ReadonlySet<string>
  protected readonly columnLists = new WeakMap<ReadonlySet<string>, readonly string[]>()
  /** Per set of hidden ids, a mark per row it names: ids are decoded once, not per tile. */
  protected readonly hiddenRows = new WeakMap<ReadonlySet<unknown>, Uint8Array>()
  /** The rows the source filter keeps; null without one. */
  protected readonly drawn: Uint32Array | null

  constructor(table: ShapeTable, options: TableSourceOptions) {
    this.table = table
    this.arrays = shapeTableData(table.toTransferable())
    this.options = options
    this.ids = this.arrays.ids === null ? null : new ColumnReader(this.arrays.ids)
    this.names = new Set(this.arrays.properties.map(column => column.name))
    this.drawn = options.filter === null ? null : this.filterRows(options.filter)

    const tree = { extent: options.extent, buffer: options.buffer, tolerance: options.tolerance, maximumZoom: options.maximumZoom }
    const shapes = projectShapes(this.arrays, this.drawn, tree)

    this.cutter = new TileCutter(this.arrays, shapes, new BoxTree(shapes.boxes), options)
  }

  typeOf(row: number): 1 | 2 | 3 {
    return tileTypeOf(this.arrays, row) as 1 | 2 | 3
  }

  /** The id the tile gives a row, as geojson-vt does: its own, or its place among the drawn ones (`generateId`). */
  idOf(row: number): unknown {
    if (!this.options.generateId) return this.ids?.read(row)

    return this.drawn === null ? row : placeOf(this.drawn, row)
  }

  /** The id `hiddenFeatureIds` names a row by. */
  originalIdOf(row: number): unknown {
    const { promoteId } = this.options

    return promoteId === undefined ? this.ids?.read(row) : this.table.getProperty(row, promoteId)
  }

  columnsAmong(names: ReadonlySet<string>): readonly string[] {
    let columns = this.columnLists.get(names)

    if (columns === undefined) {
      columns = [...names].filter(name => this.names.has(name))
      this.columnLists.set(names, columns)
    }

    return columns
  }

  /** West, south, east, north of the drawn rows in degrees; null without positions. */
  get bounds(): GeoJsonBounds | null {
    return this.drawn === null ? this.table.bounds : boundsOfRows(this.arrays, this.drawn)
  }

  /** The drawn features that hiding `next` instead of `previous` hides or shows again. */
  featuresToggled(previous: ReadonlySet<unknown>, next: ReadonlySet<unknown>): Feature[] {
    const features: Feature[] = []
    // The marks the tiles read, so each set is resolved once
    const before = previous.size === 0 ? null : this.marksOf(previous)
    const after = next.size === 0 ? null : this.marksOf(next)

    for (let i = 0; i < (this.drawn?.length ?? this.table.length); i++) {
      const row = this.drawn === null ? i : this.drawn[i]!

      if ((before?.[row] ?? 0) !== (after?.[row] ?? 0)) features.push(this.table.getFeature(row))
    }

    return features
  }

  /** One tile without the hidden features, or null when nothing is left of it. */
  tile(z: number, x: number, y: number, hidden: ReadonlySet<unknown>): VectorTileLike | null {
    const tiles = 2 ** z
    const cut = this.cutter.cut(z, ((x % tiles) + tiles) % tiles, y, hidden.size === 0 ? null : this.marksOf(hidden))

    return cut.rows.length === 0 ? null : tableTile(this, cut, this.options.layerName)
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

  protected filterRows(filter: FeatureFilter): Uint32Array {
    const names = propertyReferences([this.options.filterExpression])
    const rows = new Uint32Array(this.table.length)
    let count = 0

    for (let row = 0; row < this.table.length; row++) {
      const properties = names === null ? (this.table.getProperties(row) ?? {}) : this.propertiesAmong(row, names)
      const type = SHAPE_TYPE_NAMES[this.arrays.types[row]!] ?? 'Unknown'
      const id = this.ids?.read(row)

      if (filter.filter({ zoom: 0 }, { type, properties, ...(id === undefined ? {} : { id }) } as never)) rows[count++] = row
    }

    return rows.slice(0, count)
  }

  protected propertiesAmong(row: number, names: ReadonlySet<string>): Record<string, unknown> {
    const values: Array<[string, unknown]> = []

    for (const name of this.columnsAmong(names)) {
      const value = this.table.getProperty(row, name)

      if (value !== undefined) values.push([name, value])
    }

    return Object.fromEntries(values)
  }
}

/** The index of a value that an ascending array holds. */
const placeOf = (values: Uint32Array, value: number): number => {
  let low = 0
  let high = values.length - 1

  while (low < high) {
    const middle = (low + high) >>> 1

    if (values[middle]! < value) low = middle + 1
    else high = middle
  }

  return low
}
