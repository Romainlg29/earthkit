import type { FeatureCollection, Geometry } from 'geojson'

import { LocatedError, messageOf } from './errors.js'
import { COLLECTION, FEATURE, ITEM_FIELDS, type RecordBatch } from './splitRecords.js'
import { checkCrs, checkGeometry, hasPositions, readFeature, type GeoJsonFeature } from './validate.js'

const decoder = new TextDecoder('utf-8', { fatal: true })
const parse = (bytes: Uint8Array): unknown => JSON.parse(decoder.decode(bytes))

/**
 * The features and warnings of a file, from its batches in order.
 * @internal
 */
export class RecordReader {
  protected collection: FeatureCollection<Geometry | null> = { type: 'FeatureCollection', features: [] }
  protected readonly features: GeoJsonFeature[] = []
  protected missingGeometry = 0
  protected records = 0
  protected hasCollection = false

  read(batch: RecordBatch): void {
    const { items } = batch
    const count = items.length / ITEM_FIELDS
    const values = this.parseBatch(batch, count)

    for (let index = 0; index < count; index++) {
      const line = items[index * ITEM_FIELDS + 1]!
      const kind = items[index * ITEM_FIELDS + 2]!

      try {
        this.add(values[index], kind)
      } catch (error) {
        throw new LocatedError(line, messageOf(error), kind === FEATURE ? this.features.length : undefined, error)
      }
    }
  }

  finish(): { data: FeatureCollection<Geometry | null>; warnings: string[] } {
    const { missingGeometry, features } = this
    const warnings: string[] = []

    if (missingGeometry > 0) {
      warnings.push(`${missingGeometry} ${missingGeometry === 1 ? 'feature has' : 'features have'} no geometry. Add a geometry to show each one on the map.`)
    }

    if (this.hasCollection && this.records > 1) {
      // No one record's bbox or other metadata describes the combined collection.
      this.collection = { type: 'FeatureCollection', features }
      warnings.push('Combined records into one collection. Read collections separately to keep their individual metadata.')
    }

    this.collection.features = features

    return { data: this.collection, warnings }
  }

  /** One parse for the whole batch. Only when it fails is each item parsed alone, to say which one is wrong. */
  protected parseBatch({ bytes, items }: RecordBatch, count: number): unknown[] {
    let failure: unknown

    try {
      const values = parse(bytes) as unknown[]

      if (values.length === count) return values
    } catch (error) {
      failure = error
    }

    let start = 1
    let featureIndex = this.features.length

    for (let index = 0; index < items.length; index += ITEM_FIELDS) {
      const kind = items[index + 2]!

      try {
        parse(bytes.subarray(start, items[index]))
      } catch (error) {
        const problem = `${messageOf(error)}. Check the JSON here and that the file is in UTF-8.`

        throw new LocatedError(items[index + 1]!, problem, kind === FEATURE ? featureIndex : undefined, error)
      }

      if (kind !== COLLECTION) featureIndex++

      start = items[index]! + 1
    }

    throw new LocatedError(items[1]!, 'The JSON of these records is not valid.', undefined, failure)
  }

  protected add(value: unknown, kind: number): void {
    if (kind === FEATURE) {
      this.addFeature(readFeature(value))

      return
    }

    const record = value as FeatureCollection<Geometry | null> | GeoJsonFeature | Geometry

    if (record.type === 'FeatureCollection') this.addCollection(record, kind)
    else if (kind === COLLECTION) throw new Error('Use type "FeatureCollection" for an object with a features array.')
    else this.addFeature(record.type === 'Feature' ? readFeature(record) : { type: 'Feature', properties: {}, geometry: checkGeometry(record) })

    this.records++
  }

  protected addCollection(record: FeatureCollection<Geometry | null>, kind: number): void {
    if (kind !== COLLECTION || !Array.isArray(record.features)) throw new Error('Give the FeatureCollection a features array.')

    checkCrs(record)
    this.hasCollection = true
    if (this.records === 0) this.collection = record
  }

  protected addFeature(feature: GeoJsonFeature): void {
    if (feature.geometry === null || !hasPositions(feature.geometry)) this.missingGeometry++

    this.features.push(feature)
  }
}
