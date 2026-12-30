/**
 * A GeoJSON source over a `ShapeTable`: the shapes are projected once, and each tile is cut from them when asked, with
 * the features, ids and order geojson-vt would give. No pyramid and no object per feature is kept.
 */

import type { ShapeTable } from '../../ShapeTable.js'
import type { VectorTileLike } from '../tileProviders.js'
import { BoxTree } from './boxTree.js'
import { TileCutter, type CutSettings } from './cutTile.js'
import { projectShapes, tileTypeOf } from './projectShapes.js'
import { tableTile, type TableFeatureSource } from './tableFeature.js'
import { TableRows, type TableRowsOptions } from './tableRows.js'

export type TableSourceOptions = CutSettings & TableRowsOptions

export class TableSource extends TableRows implements TableFeatureSource {
  protected readonly cutter: TileCutter
  protected readonly generateId: boolean
  protected readonly layerName: string

  constructor(table: ShapeTable, options: TableSourceOptions) {
    super(table, options)
    this.generateId = options.generateId
    this.layerName = options.layerName

    const { extent, buffer, tolerance, maximumZoom, lineMetrics } = options
    const shapes = projectShapes(this.arrays, this.drawn, { extent, buffer, tolerance, maximumZoom, lineMetrics })

    this.cutter = new TileCutter(this.arrays, shapes, new BoxTree(shapes.boxes), options)
  }

  typeOf(row: number): 1 | 2 | 3 {
    return tileTypeOf(this.arrays, row) as 1 | 2 | 3
  }

  /** The id the tile gives a row, as geojson-vt does: its own, or its place among the drawn ones (`generateId`). */
  idOf(row: number): unknown {
    if (!this.generateId) return this.ids?.read(row)

    return this.drawn === null ? row : placeOf(this.drawn, row)
  }

  /** One tile without the hidden features, or null when nothing is left of it. */
  tile(z: number, x: number, y: number, hidden: ReadonlySet<unknown>): VectorTileLike | null {
    const tiles = 2 ** z
    const cut = this.cutter.cut(z, ((x % tiles) + tiles) % tiles, y, hidden.size === 0 ? null : this.marksOf(hidden))

    return cut.rows.length === 0 ? null : tableTile(this, cut, this.layerName)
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
