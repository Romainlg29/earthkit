/**
 * Clusters of a `ShapeTable`'s points. Supercluster indexes the table's positions with each point's row number for its
 * properties, so no feature or property object is made per point; rows are read when a tile or a query asks.
 */

import type { Feature, Point as PointGeometry } from 'geojson'
import type { LegacyFeature } from 'geojson-vt'
import Supercluster from 'supercluster'

import type { ShapeTable } from '../../ShapeTable.js'
import { toTileFeature } from '../geoJsonTiles.js'
import { propertyReferences } from '../propertyReferences.js'
import type { Point } from '../ShapeBuilder.js'
import type { VectorTileFeatureLike, VectorTileLike } from '../tileProviders.js'
import { POINT, positionStart, tileTypeOf } from './projectShapes.js'
import { oneLayerTile, TableRowFeature, type TableFeatureSource } from './tableFeature.js'
import { TableRows, type TableRowsOptions } from './tableRows.js'

export interface ClusterSettings {
  /** Supercluster's options, without `map`. */
  supercluster: Record<string, unknown>
  /** `clusterProperties`: supercluster's `map`, and the expressions it was compiled from. */
  map: ((properties: Record<string, unknown>) => Record<string, unknown>) | undefined
  mapExpressions: unknown
}

export type TableClustersOptions = TableRowsOptions & ClusterSettings

/** A single point of a tile. */
class PointFeature extends TableRowFeature {
  protected readonly x: number
  protected readonly y: number

  constructor(source: TableFeatureSource, entry: LegacyFeature, id: unknown) {
    super(source, entry.tags as unknown as number, id)

    const [x, y] = (entry.geometry as Array<[number, number]>)[0]!

    this.x = x
    this.y = y
  }

  loadGeometry(): Point[][] {
    return [[{ x: this.x, y: this.y }]]
  }

  bbox(): number[] {
    return [this.x, this.y, this.x, this.y]
  }
}

export class TableClusters extends TableRows implements TableFeatureSource {
  protected readonly index: Supercluster
  protected readonly generateId: boolean
  protected readonly layerName: string

  constructor(table: ShapeTable, options: TableClustersOptions) {
    super(table, options)
    this.generateId = options.generateId
    this.layerName = options.layerName
    this.index = this.load(options)
  }

  typeOf(): 1 {
    return POINT
  }

  idOf(row: number): unknown {
    return this.ids?.read(row)
  }

  tile(z: number, x: number, y: number, hidden: ReadonlySet<unknown>): VectorTileLike | null {
    const found = (this.index.getTile(z, x, y)?.features ?? []) as unknown as LegacyFeature[]
    const marks = hidden.size === 0 ? null : this.marksOf(hidden)
    // A cluster carries its properties, a single point its row number
    const entries = marks === null ? found : found.filter(({ tags }) => typeof tags !== 'number' || marks[tags] !== 1)

    if (entries.length === 0) return null

    return oneLayerTile(this.layerName, entries.length, index => this.tileFeature(entries[index]!))
  }

  protected tileFeature(entry: LegacyFeature): VectorTileFeatureLike {
    const row = entry.tags as unknown

    if (typeof row !== 'number') return toTileFeature(entry, entry.id)

    return new PointFeature(this, entry, this.generateId ? entry.id : this.idOf(row))
  }

  getClusterExpansionZoom(clusterId: number): number {
    return this.index.getClusterExpansionZoom(clusterId)
  }

  getChildren(clusterId: number): Feature[] {
    return this.index.getChildren(clusterId).map(feature => this.withRow(feature as Feature<PointGeometry>))
  }

  getLeaves(clusterId: number, limit?: number, offset?: number): Feature[] {
    return this.index.getLeaves(clusterId, limit, offset).map(feature => this.withRow(feature as Feature<PointGeometry>))
  }

  /** A queried point with its row's properties and id in place of the row number. */
  protected withRow(feature: Feature<PointGeometry>): Feature {
    const row = feature.properties as unknown

    if (typeof row !== 'number') return feature

    const id = this.idOf(row) as number | string | undefined
    // Not `getFeature`, which decodes the geometry: every leaf of a large MultiPoint would decode all of it
    const properties = this.table.getProperties(row)

    return { type: 'Feature', properties, geometry: feature.geometry, ...(id === undefined ? {} : { id }) }
  }

  protected load({ supercluster, map, mapExpressions }: TableClustersOptions): Supercluster {
    const names = propertyReferences([mapExpressions])
    const reader = map === undefined ? {} : { map: (row: unknown) => map(this.propertiesAmong(row as number, names)) }

    return new Supercluster({ ...supercluster, ...reader } as never).load(this.points() as never)
  }

  /**
   * The drawn rows' points as supercluster's `load` reads them: a `length`, and Point features it takes the coordinates
   * and properties of. One object serves them all, as `load` keeps neither it nor its geometry.
   */
  protected points(): Iterable<unknown> & { length: number } {
    const { arrays, drawn } = this
    const rows = drawn?.length ?? this.table.length
    const degrees = arrays.precision === 'centimeter' ? 1e7 : 1
    const coordinates = [0, 0]
    const feature = { geometry: { type: 'Point', coordinates }, properties: 0 }
    let length = 0

    for (let i = 0; i < rows; i++) {
      const row = drawn === null ? i : drawn[i]!

      if (tileTypeOf(arrays, row) === POINT) length += positionStart(arrays, row + 1) - positionStart(arrays, row)
    }

    return {
      length,
      *[Symbol.iterator]() {
        for (let i = 0; i < rows; i++) {
          const row = drawn === null ? i : drawn[i]!

          if (tileTypeOf(arrays, row) !== POINT) continue

          for (let position = positionStart(arrays, row); position < positionStart(arrays, row + 1); position++) {
            coordinates[0] = arrays.coordinates[position * 2]! / degrees
            coordinates[1] = arrays.coordinates[position * 2 + 1]! / degrees
            feature.properties = row
            yield feature
          }
        }
      },
    }
  }
}
