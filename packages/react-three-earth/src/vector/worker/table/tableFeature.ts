/** A cut tile read like a decoded vector tile: objects are made only for what the style asks. Worker-safe. */

import type { GeoJsonProperties } from 'geojson'

import { assignProperty } from '../../shapes/readers.js'
import type { ShapeTable } from '../../ShapeTable.js'
import type { Point } from '../ShapeBuilder.js'
import { tileFeatureGeometry, type VectorTileFeatureLike, type VectorTileLike } from '../tileProviders.js'
import { TILE_EXTENT } from '../types.js'
import type { CutTile } from './cutTile.js'

/** What a tile's features read from their source. */
export interface TableFeatureSource {
  table: ShapeTable
  typeOf(row: number): 1 | 2 | 3
  idOf(row: number): unknown
  /** The names among these that the table has a column for. */
  columnsAmong(names: ReadonlySet<string>): readonly string[]
}

class TableTileFeature implements VectorTileFeatureLike {
  readonly type: 1 | 2 | 3
  readonly id: number | string | undefined
  protected readonly source: TableFeatureSource
  protected readonly tile: CutTile
  protected readonly index: number
  protected readonly row: number
  protected all: GeoJsonProperties = null

  constructor(source: TableFeatureSource, tile: CutTile, index: number) {
    this.source = source
    this.tile = tile
    this.index = index
    this.row = tile.rows[index]!
    this.type = source.typeOf(this.row)

    const id = source.idOf(this.row)

    this.id = (id ?? undefined) as number | string | undefined
  }

  get properties(): Record<string, number | string | boolean> {
    this.all ??= this.source.table.getProperties(this.row) ?? {}

    return this.all
  }

  property(name: string): unknown {
    return this.source.table.getProperty(this.row, name)
  }

  propertiesFor(names: ReadonlySet<string>): Record<string, number | string | boolean> {
    const properties: NonNullable<GeoJsonProperties> = {}
    const columns = this.source.columnsAmong(names)

    for (const name of columns) {
      const value = this.source.table.getProperty(this.row, name)

      if (value !== undefined) assignProperty(properties, name, value)
    }

    return properties
  }

  loadGeometry(): Point[][] {
    const { coordinates, ringEnds, featureEnds } = this.tile
    const first = this.index === 0 ? 0 : featureEnds[this.index - 1]!
    const last = featureEnds[this.index]!
    const rings = new Array<Point[]>(last - first)

    for (let ring = first; ring < last; ring++) {
      const start = ring === 0 ? 0 : ringEnds[ring - 1]!
      const points = new Array<Point>((ringEnds[ring]! - start) / 2)

      for (let i = 0; i < points.length; i++) points[i] = { x: coordinates[start + i * 2]!, y: coordinates[start + i * 2 + 1]! }

      rings[ring - first] = points
    }

    return rings
  }

  bbox(): number[] {
    const { coordinates, ringEnds, featureEnds } = this.tile
    const first = this.index === 0 ? 0 : featureEnds[this.index - 1]!
    const end = ringEnds[featureEnds[this.index]! - 1]!
    const box = [Infinity, Infinity, -Infinity, -Infinity]

    for (let at = first === 0 ? 0 : ringEnds[first - 1]!; at < end; at += 2) {
      box[0] = Math.min(box[0]!, coordinates[at]!)
      box[1] = Math.min(box[1]!, coordinates[at + 1]!)
      box[2] = Math.max(box[2]!, coordinates[at]!)
      box[3] = Math.max(box[3]!, coordinates[at + 1]!)
    }

    return box
  }

  toGeoJSON(x: number, y: number, z: number): ReturnType<VectorTileFeatureLike['toGeoJSON']> {
    return { geometry: tileFeatureGeometry(this.type, this.loadGeometry(), TILE_EXTENT, { x, y, z }) }
  }
}

/** The cut tile as a tile of one layer; a feature is made on first use and kept, for the next style layer. */
export const tableTile = (source: TableFeatureSource, tile: CutTile, layerName: string): VectorTileLike => {
  const features = new Array<VectorTileFeatureLike | undefined>(tile.rows.length)

  return {
    layers: {
      [layerName]: {
        extent: TILE_EXTENT,
        length: features.length,
        feature: index => (features[index] ??= new TableTileFeature(source, tile, index)),
      },
    },
  }
}
