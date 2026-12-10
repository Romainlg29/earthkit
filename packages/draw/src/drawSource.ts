import type { Feature, GeoJSON } from 'geojson'
import { type GeoJsonFeatureId, type GeoJsonSource } from '@earthkit/globe/vector'
import { EventDispatcher } from 'three'

import type { DrawEventMap } from './drawTypes.js'
import { isDrawableFeature, type FeatureStore, type FeatureStoreChange } from './FeatureStore.js'
import type { DrawFeature } from './types.js'

/** The key a source knows a feature by: its `promoteId` property, or its id. */
const keyOf = (feature: Feature, promoteId: string | undefined): unknown => (promoteId === undefined ? feature.id : feature.properties?.[promoteId])

const hasKey = (feature: Feature, promoteId: string | undefined): boolean => {
  const key = keyOf(feature, promoteId)

  return typeof key === 'string' || typeof key === 'number'
}

const featuresOfData = (data: GeoJSON): readonly Feature[] => {
  if (data.type === 'FeatureCollection') return data.features

  return data.type === 'Feature' ? [data] : []
}

/**
 * What `Draw` needs to edit a `GeoJsonSource` in place (`setSource`): the source's features as Draw's, and Draw's changes
 * written back under the keys the source knows its features by.
 *
 * @internal
 */
export abstract class DrawSourceEditing extends EventDispatcher<DrawEventMap> {
  abstract readonly store: FeatureStore
  protected abstract readonly makeId: () => string
  /** The GeoJSON source edited in place (`setSource`), or null. */
  protected source: GeoJsonSource | null = null
  /**
   * For features of the source whose Draw id is not their own: the id the source knows them by (a number, or the
   * `promoteId` property) and their GeoJSON `id` as it was. Features with a string `id` and no `promoteId` need none.
   */
  protected readonly sourceKeys = new Map<string, { key: GeoJsonFeatureId; featureId: GeoJsonFeatureId | undefined }>()
  /** The edited source's `promoteId`, read when editing starts. */
  protected sourcePromoteId: string | undefined
  /** Set while the store is filled from the source: those changes are not written back. */
  protected fillingFromSource = false

  /**
   * The editable features of a source, as Draw features: the source's own objects where their id is a string and
   * there is no `promoteId`, shallow copies (sharing the geometry) otherwise. Gives features without an id one first.
   */
  protected featuresOfSource(source: GeoJsonSource): DrawFeature[] {
    const data = source.data

    if (typeof data === 'string') {
      throw new Error(
        `Draw.setSource: GeoJsonSource "${source.id}" loads its data from a URL; fetch the GeoJSON in the app and pass the object as its \`data\`, then edit it.`,
      )
    }

    const promoteId = source.toSpecification().promoteId

    if (data.type !== 'FeatureCollection' && data.type !== 'Feature') {
      throw new Error(`Draw.setSource: GeoJsonSource "${source.id}" holds a bare ${data.type} geometry; give it a Feature or a FeatureCollection to edit.`)
    }

    const list = this.keyedFeatures(source, featuresOfData(data), promoteId)

    this.sourcePromoteId = promoteId
    this.sourceKeys.clear()

    return this.drawFeaturesOf(source, list, promoteId)
  }

  /** The features, each with a key: those without one get one made, written to the source once. */
  protected keyedFeatures(source: GeoJsonSource, list: readonly Feature[], promoteId: string | undefined): readonly Feature[] {
    if (list.every(feature => hasKey(feature, promoteId))) return list

    // Ids already taken are not made again.
    const taken = new Set(list.map(feature => keyOf(feature, promoteId)))
    // Once, so every feature can be updated by id from now on.
    const keyed = list.map((feature): Feature => {
      if (hasKey(feature, promoteId)) return feature

      let id = this.makeId()

      while (taken.has(id)) id = this.makeId()

      taken.add(id)

      return promoteId === undefined ? { ...feature, id } : { ...feature, properties: { ...feature.properties, [promoteId]: id } }
    })

    source.setData({ type: 'FeatureCollection', features: [...keyed] })

    return keyed
  }

  protected drawFeaturesOf(source: GeoJsonSource, list: readonly Feature[], promoteId: string | undefined): DrawFeature[] {
    const seen = new Set<string>()
    const features: DrawFeature[] = []

    for (const feature of list) {
      const key = keyOf(feature, promoteId) as GeoJsonFeatureId
      const id = String(key)
      const own = promoteId === undefined && typeof key === 'string' && feature.properties !== null && feature.properties !== undefined
      const drawFeature = (own ? feature : { ...feature, id, properties: feature.properties ?? {} }) as DrawFeature

      if (!isDrawableFeature(drawFeature)) continue

      if (seen.has(id)) {
        throw new Error(
          `Draw.setSource: GeoJsonSource "${source.id}" has two features whose id reads ${JSON.stringify(id)} (the same id, or 1 and "1"); give each feature a distinct id.`,
        )
      }

      seen.add(id)
      if (!own) this.sourceKeys.set(id, { key, featureId: feature.id })

      features.push(drawFeature)
    }

    return features
  }

  /** The id the source knows a Draw feature by. */
  protected sourceKey(id: string): GeoJsonFeatureId {
    return this.sourceKeys.get(id)?.key ?? id
  }

  /** A Draw feature as the source holds it: its own id (a number, or none with `promoteId`) and the promoted property. */
  protected toSourceFeature(feature: DrawFeature): Feature {
    const promoteId = this.sourcePromoteId

    if (promoteId === undefined) {
      const entry = this.sourceKeys.get(feature.id)

      return entry === undefined ? feature : { ...feature, id: entry.key }
    }

    let entry = this.sourceKeys.get(feature.id)

    if (entry === undefined) {
      // New: the source finds it by the promoted property, kept as the app gave it (a number stays a number).
      const given: unknown = feature.properties?.[promoteId]

      entry = { key: (typeof given === 'number' || typeof given === 'string') && String(given) === feature.id ? given : feature.id, featureId: undefined }
      this.sourceKeys.set(feature.id, entry)
    }

    const { id: _drawId, ...rest } = feature
    const properties = rest.properties?.[promoteId] === entry.key ? rest.properties : { ...rest.properties, [promoteId]: entry.key }

    return entry.featureId === undefined ? { ...rest, properties } : { ...rest, id: entry.featureId, properties }
  }

  /** Writes a store change to the edited source, as one `updateData`. */
  protected writeToSource(change: FeatureStoreChange): void {
    const source = this.source

    if (source === null || this.fillingFromSource) return

    // Removed features keep their keys: an undo adds them back under the id the source knew.
    const remove = change.removed.map(feature => this.sourceKey(feature.id))
    const add: Feature[] = []

    for (const id of [...change.added, ...change.updated]) {
      const feature = this.store.get(id)

      if (feature !== undefined) add.push(this.toSourceFeature(feature))
    }

    if (remove.length > 0 || add.length > 0) source.updateData({ ...(remove.length > 0 ? { remove } : {}), ...(add.length > 0 ? { add } : {}) })
  }
}
