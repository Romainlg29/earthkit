/** Tile features over table rows, read like decoded vector tile ones: objects are made only for what the style asks. Worker-safe. */

import type { GeoJsonProperties } from 'geojson'

import { assignProperty } from '../../shapes/readers.js'
import type { ShapeTable } from '../../ShapeTable.js'
import type { Point } from '../ShapeBuilder.js'
import { tileFeatureGeometry, type VectorTileFeatureLike, type VectorTileLike } from '../tileProviders.js'
import { TILE_EXTENT } from '../types.js'
import { METRIC_VALUES, type CutTile } from './cutTile.js'

/** What a tile's features read from their source. */
export interface TableFeatureSource {
  table: ShapeTable
  typeOf(row: number): 1 | 2 | 3
  idOf(row: number): unknown
  /** The row's values of these names. */
  propertiesAmong(row: number, names: ReadonlySet<string> | null): Record<string, unknown>
}

type Properties = Record<string, number | string | boolean>

/** A row's id and properties; a subclass gives its geometry. */
export abstract class TableRowFeature implements VectorTileFeatureLike {
  readonly type: 1 | 2 | 3
  readonly id: number | string | undefined
  protected readonly source: TableFeatureSource
  protected readonly row: number
  protected all: GeoJsonProperties = null

  constructor(source: TableFeatureSource, row: number, id: unknown) {
    this.source = source
    this.row = row
    this.type = source.typeOf(row)
    this.id = (id ?? undefined) as number | string | undefined
  }

  abstract loadGeometry(): Point[][]

  abstract bbox(): number[]

  get properties(): Properties {
    this.all ??= this.source.table.getProperties(this.row) ?? {}

    return this.all
  }

  property(name: string): unknown {
    return this.source.table.getProperty(this.row, name)
  }

  propertiesFor(names: ReadonlySet<string>): Properties {
    return this.source.propertiesAmong(this.row, names) as Properties
  }

  toGeoJSON(x: number, y: number, z: number): ReturnType<VectorTileFeatureLike['toGeoJSON']> {
    return { geometry: tileFeatureGeometry(this.type, this.loadGeometry(), TILE_EXTENT, { x, y, z }) }
  }
}

/** A feature of a cut tile. */
class CutFeature extends TableRowFeature {
  protected readonly tile: CutTile
  protected readonly index: number

  constructor(source: TableFeatureSource, tile: CutTile, index: number) {
    const row = tile.rows[index]!

    super(source, row, source.idOf(row))
    this.tile = tile
    this.index = index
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
}

/** A piece of a line with line metrics: the row's properties and, as geojson-vt tags them, where the piece lies. */
class MeasuredFeature extends CutFeature {
  override get properties(): Properties {
    this.all ??= this.measured(this.source.table.getProperties(this.row) ?? {})

    return this.all
  }

  /** The metrics come whatever the names: the line gradient reads them, and no style names them. */
  override propertiesFor(names: ReadonlySet<string>): Properties {
    return this.measured(super.propertiesFor(names))
  }

  protected measured(properties: NonNullable<GeoJsonProperties>): Properties {
    const metrics = this.tile.metrics!
    const at = this.index * METRIC_VALUES

    assignProperty(properties, 'mapbox_clip_feature_len', metrics[at])
    assignProperty(properties, 'mapbox_clip_seg_len', metrics[at + 1])
    assignProperty(properties, 'mapbox_clip_start', metrics[at + 2])
    assignProperty(properties, 'mapbox_clip_end', metrics[at + 3])

    return properties as Properties
  }
}

/** A tile of one layer; a feature is made on first use and kept, for the next style layer. */
export const oneLayerTile = (layerName: string, length: number, create: (index: number) => VectorTileFeatureLike): VectorTileLike => {
  const features = new Array<VectorTileFeatureLike | undefined>(length)

  return { layers: { [layerName]: { extent: TILE_EXTENT, length, feature: index => (features[index] ??= create(index)) } } }
}

/** The cut tile as a tile of one layer. */
export const tableTile = (source: TableFeatureSource, tile: CutTile, layerName: string): VectorTileLike =>
  oneLayerTile(layerName, tile.rows.length, index => {
    const isMeasured = tile.metrics !== null && source.typeOf(tile.rows[index]!) === 2

    return isMeasured ? new MeasuredFeature(source, tile, index) : new CutFeature(source, tile, index)
  })
