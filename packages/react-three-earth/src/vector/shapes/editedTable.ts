/**
 * A `ShapeTable` with the `updateData` changes made since: the table stays as it is, and the changes are held beside
 * it in the order GeoJSON data keeps features in (a changed feature keeps its place, a new one comes last). Worker-safe.
 */

import type { Feature, FeatureCollection } from 'geojson'

import type { ShapeTable } from '../ShapeTable.js'
import {
  applyGeoJsonDiffToStore,
  missingIdError,
  type FeatureStore,
  type GeoJsonFeatureId,
  type GeoJsonSourceDiff,
  type StoreChanges,
} from '../worker/geoJsonData.js'
import { idIndexOf, type IdIndex } from './idIndex.js'

/** The changes as `postMessage` copies them. */
export interface PostedEdits {
  promoteId: string | undefined
  isBaseGone: boolean
  removed: number[]
  replacedRows: number[]
  appendedIds: GeoJsonFeatureId[]
  /** The features of `replacedRows`, then of `appendedIds`: one plain array, which crosses to a worker in pieces. */
  features: Feature[]
}

/** What the data reads as, shared by copies of the same state, so a style read back compares equal to it. */
interface Reading {
  data: FeatureCollection | null
}

const readings = new WeakMap<object, Reading>()

/** The key two values of one state of edited data share; the value itself for anything else. */
export const dataIdentity = (data: unknown): unknown => {
  if (data instanceof EditedTable) return data.identity

  return typeof data === 'object' && data !== null ? (readings.get(data) ?? data) : data
}

export class EditedTable implements FeatureStore {
  readonly table: ShapeTable
  readonly promoteId: string | undefined
  /** Rises with every change. */
  revision = 0
  /** After `removeAll`: nothing of the table is left. */
  protected isBaseGone = false
  /** Per table row (the first of its id): taken out. */
  protected readonly removed = new Set<number>()
  /** Per table row (the first of its id): the feature now in its place. */
  protected readonly replaced = new Map<number, Feature>()
  /** Features after the table's, in order. */
  protected readonly appended = new Map<GeoJsonFeatureId, Feature>()
  protected reading: Reading = { data: null }
  protected index: IdIndex | null = null
  protected sourceId = ''

  constructor(table: ShapeTable, promoteId: string | undefined) {
    this.table = table
    this.promoteId = promoteId
  }

  static fromPosted(table: ShapeTable, edits: PostedEdits): EditedTable {
    const edited = new EditedTable(table, edits.promoteId)

    edited.isBaseGone = edits.isBaseGone

    for (const row of edits.removed) edited.removed.add(row)

    const { replacedRows, appendedIds, features } = edits

    for (let i = 0; i < replacedRows.length; i++) edited.replaced.set(replacedRows[i]!, features[i]!)

    for (let i = 0; i < appendedIds.length; i++) edited.appended.set(appendedIds[i]!, features[replacedRows.length + i]!)

    return edited
  }

  toPosted(): PostedEdits {
    const { promoteId, isBaseGone, removed, replaced, appended } = this
    const features = [...replaced.values()]

    for (const feature of appended.values()) features.push(feature)

    return { promoteId, isBaseGone, removed: [...removed], replacedRows: [...replaced.keys()], appendedIds: [...appended.keys()], features }
  }

  /** A copy that changes on its own, over the same table. It costs the size of the changes. */
  fork(): EditedTable {
    const copy = new EditedTable(this.table, this.promoteId)

    copy.isBaseGone = this.isBaseGone

    for (const row of this.removed) copy.removed.add(row)

    for (const [row, feature] of this.replaced) copy.replaced.set(row, feature)

    for (const [id, feature] of this.appended) copy.appended.set(id, feature)

    copy.reading = this.reading

    return copy
  }

  get identity(): object {
    return this.reading
  }

  /** Applies a diff as `updateData` applies it to GeoJSON; a diff that throws changes nothing. */
  apply(diff: GeoJsonSourceDiff, sourceId: string): StoreChanges {
    this.sourceId = sourceId
    // Every feature needs an id before any change, unless all of them go
    if (diff.removeAll !== true && !this.isBaseGone) this.index = this.indexOfRows()

    const changes = applyGeoJsonDiffToStore(this, diff, this.promoteId, sourceId)

    this.revision++
    this.reading = { data: null }

    return changes
  }

  protected indexOfRows(): IdIndex {
    return idIndexOf(this.table, this.promoteId, () => missingIdError(this.sourceId))
  }

  /** The first table row of an id, or -1; also for an id since removed. */
  protected rowOf(id: GeoJsonFeatureId): number {
    return this.isBaseGone ? -1 : (this.index ??= this.indexOfRows()).first(id)
  }

  /** Every table row of an id: what the table's tiles leave out once the feature changed. */
  rowsOf(id: GeoJsonFeatureId): number[] {
    const row = this.rowOf(id)

    return row < 0 ? [] : [row, ...(this.index!.repeatsOf(row) ?? [])]
  }

  has(id: GeoJsonFeatureId): boolean {
    if (this.appended.has(id)) return true

    const row = this.rowOf(id)

    return row >= 0 && !this.removed.has(row)
  }

  get(id: GeoJsonFeatureId): Feature | undefined {
    const appended = this.appended.get(id)

    if (appended !== undefined) return appended

    const row = this.rowOf(id)

    return row < 0 || this.removed.has(row) ? undefined : this.featureAt(row)
  }

  set(id: GeoJsonFeatureId, feature: Feature): void {
    const row = this.appended.has(id) ? -1 : this.rowOf(id)

    if (row < 0 || this.removed.has(row)) this.appended.set(id, feature)
    else this.replaced.set(row, feature)
  }

  delete(id: GeoJsonFeatureId): void {
    if (this.appended.delete(id)) return

    const row = this.rowOf(id)

    if (row < 0) return

    this.removed.add(row)
    this.replaced.delete(row)
  }

  clear(): void {
    this.isBaseGone = true
    this.removed.clear()
    this.replaced.clear()
    this.appended.clear()
  }

  /** The feature at a table row now: of rows sharing an id, GeoJSON data keeps the last one's. */
  protected featureAt(row: number): Feature {
    return this.replaced.get(row) ?? this.table.getFeature(this.index?.repeatsOf(row)?.at(-1) ?? row)
  }

  /** The data's features in order: a table row where the table still has it, else a feature. */
  entries(): Array<number | Feature> {
    const entries: Array<number | Feature> = []
    // A copy has no index yet, and without one a repeated id would come back after its removal
    const index = this.isBaseGone ? null : (this.index ??= this.indexOfRows())

    for (let row = 0; !this.isBaseGone && row < this.table.length; row++) {
      if (this.removed.has(row) || index?.isRepeat(row) === true) continue

      entries.push(this.replaced.get(row) ?? index?.repeatsOf(row)?.at(-1) ?? row)
    }

    for (const feature of this.appended.values()) entries.push(feature)

    return entries
  }

  /** The data as GeoJSON, rebuilt when first read after a change. */
  toGeoJson(): FeatureCollection {
    if (this.reading.data === null) {
      const features = this.entries().map(entry => (typeof entry === 'number' ? this.table.getFeature(entry) : entry))

      this.reading.data = { type: 'FeatureCollection', features }
      readings.set(this.reading.data, this.reading)
    }

    return this.reading.data
  }
}
