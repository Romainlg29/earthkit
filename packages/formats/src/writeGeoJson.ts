import type { FeatureCollection, Geometry } from 'geojson'

import { checkCrs, checkId } from './validate.js'
import { yieldToPage } from './yieldToPage.js'

/** The output format and how to interrupt a write. */
export interface WriteGeoJsonOptions {
  /** Write one feature per line, without a collection wrapper or its metadata. Defaults to false. */
  newlineDelimited?: boolean
  /** Stop between pieces. The promise rejects with the signal's reason. */
  signal?: AbortSignal
}

const PART_CHARACTERS = 32 * 1024
const VALUE_BUDGET = 8192

// Only actual GeoJSON members carry a CRS. Foreign members can have the same names, even inside properties.
type Role = 'collection' | 'feature' | 'geometry'
const memberRole = (object: object, key: string, role?: Role): Role | undefined => {
  if (role === 'collection' && key === 'features') return 'feature'

  if (role === 'feature' && key === 'geometry') return 'geometry'

  if (role === 'geometry' && key === 'geometries' && 'type' in object && object.type === 'GeometryCollection') return 'geometry'
}

// A bounded check before JSON.stringify, which would otherwise silently turn Infinity and NaN into null.
// Charge for every child too, so one large coordinate array can never pass as a small value.
const remaining = (value: unknown, budget: number, role?: Role): number => {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Use finite numbers for all GeoJSON coordinates, heights and properties.')

  if (typeof value === 'string') return budget - value.length - 3

  if (value === null || typeof value !== 'object') return budget - 16

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length && budget > 0; index++) budget = remaining(value[index], budget, role)
  } else return remainingMembers(value, budget, role)

  return budget - 3
}

const remainingMembers = (value: object, budget: number, role?: Role): number => {
  if (role !== undefined) checkCrs(value)

  if (role === 'feature' && 'id' in value) checkId(value.id)

  for (const key of Object.keys(value)) {
    budget = remaining((value as Record<string, unknown>)[key], budget - key.length - 3, memberRole(value, key, role))
    if (budget <= 0) break
  }

  return budget - 3
}

// Most features fit one native stringify. Split larger values at child boundaries, including long lines
// and rings. Escaping string slices separately also preserves surrogate pairs across a cut.
const encode = function* (value: unknown, role?: Role): Generator<string> {
  if (remaining(value, VALUE_BUDGET, role) > 0) {
    yield JSON.stringify(value) ?? 'null'
  } else if (typeof value === 'string') {
    yield '"'
    for (let start = 0; start < value.length; start += VALUE_BUDGET) yield JSON.stringify(value.slice(start, start + VALUE_BUDGET)).slice(1, -1)

    yield '"'
  } else if (Array.isArray(value)) {
    yield '['
    for (let index = 0; index < value.length; index++) {
      if (index !== 0) yield ','

      yield* encode(value[index], role)
    }

    yield ']'
  } else yield* objectMembers(value as object, role)
}

const objectMembers = function* (object: object, role?: Role): Generator<string> {
  let separator = ''

  yield '{'
  for (const key of Object.keys(object)) {
    const value = (object as Record<string, unknown>)[key]

    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue

    yield separator
    yield* encode(key)
    yield ':'
    yield* encode(value, memberRole(object, key, role))
    separator = ','
  }

  yield '}'
}

const records = function* (data: FeatureCollection<Geometry | null>, newlineDelimited: boolean): Generator<string> {
  checkCrs(data)
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Pass a GeoJSON FeatureCollection to writeGeoJson.')

  if (!newlineDelimited) {
    yield* objectMembers(data, 'collection')

    return
  }

  for (const feature of data.features) {
    yield* encode(feature, 'feature')
    yield '\n'
  }
}

/**
 * Export a GeoJSON collection as a UTF-8 Blob, in pieces so the browser can paint during a long write.
 * Supply JSON-compatible data with finite numbers and leave it unchanged until the promise settles.
 * Use longitude first in WGS 84 and strings for ids outside the safe integer range. Heights are unchanged.
 * Newline-delimited output has one feature per line and omits the collection's own members.
 *
 * @example
 * ```ts
 * import { writeGeoJson } from '@earthkit/formats/geojson'
 * import type { Draw } from '@earthkit/draw'
 *
 * declare const draw: Draw
 * const file = await writeGeoJson(draw.getFeatures(), { newlineDelimited: true })
 * ```
 */
export const writeGeoJson = async (data: FeatureCollection<Geometry | null>, { newlineDelimited = false, signal }: WriteGeoJsonOptions = {}): Promise<Blob> => {
  signal?.throwIfAborted()
  const parts: Blob[] = []
  let pending = ''
  let start = performance.now()
  let count = 0

  for (const text of records(data, newlineDelimited)) {
    pending += text
    if (pending.length >= PART_CHARACTERS) {
      parts.push(new Blob([pending]))
      pending = ''
    } else if (++count < 64) continue

    count = 0
    if (performance.now() - start >= 3) {
      await yieldToPage()
      signal?.throwIfAborted()
      start = performance.now()
    }
  }

  if (pending.length > 0) parts.push(new Blob([pending]))

  return new Blob(parts, { type: newlineDelimited ? 'application/x-ndjson' : 'application/geo+json' })
}
