/** Turns the features' properties and ids into columns. Worker-safe. */

import type { Feature } from 'geojson'

import { ColumnWriter } from './columns.js'
import { describeFeature } from './errors.js'
import { packColumns } from './pack.js'
import type { ShapeArrays, ShapeColumn } from './types.js'

const HAS_PROPERTIES = 0

export const NULL_PROPERTIES = 1
export const NO_PROPERTIES = 2

const stateOf = (features: readonly Feature[], index: number): number => {
  const properties = features[index]!.properties as unknown

  if (properties === undefined) return NO_PROPERTIES

  if (properties === null) return NULL_PROPERTIES

  if (typeof properties !== 'object' || Array.isArray(properties)) {
    throw new Error(`ShapeTable.fromGeoJson: ${describeFeature(features, index)} has properties that are not an object; use an object or null.`)
  }

  return HAS_PROPERTIES
}

/** The columns by name, each told of every value it will hold. */
const measureColumns = (features: readonly Feature[], states: Uint8Array): Map<string, ColumnWriter> => {
  const columns = new Map<string, ColumnWriter>()

  for (let i = 0; i < features.length; i++) {
    states[i] = stateOf(features, i)

    if (states[i] !== HAS_PROPERTIES) continue

    const properties = features[i]!.properties!

    for (const name in properties) {
      if (!Object.hasOwn(properties, name)) continue

      const value = properties[name] as unknown

      if (value === undefined) continue

      let column = columns.get(name)

      if (column === undefined) {
        column = new ColumnWriter(name)
        columns.set(name, column)
      }

      column.measure(value)
    }
  }

  return columns
}

const writeProperties = (features: readonly Feature[], states: Uint8Array, columns: Map<string, ColumnWriter>): void => {
  for (let i = 0; i < features.length; i++) {
    if (states[i] !== HAS_PROPERTIES) continue

    const properties = features[i]!.properties!

    for (const name in properties) {
      if (!Object.hasOwn(properties, name)) continue

      const value = properties[name] as unknown

      if (value !== undefined && !columns.get(name)!.write(i, value)) {
        throw new Error(
          `ShapeTable.fromGeoJson: ${describeFeature(features, i)} has a value in property "${name}" that JSON cannot hold (a BigInt, a function, a cycle or a toJSON returning undefined); use a JSON value.`,
        )
      }
    }
  }
}

const encodeIds = (features: readonly Feature[]): ShapeColumn | null => {
  const ids = new ColumnWriter('id')
  let hasId = false

  for (const { id } of features) {
    if (id === undefined) continue

    ids.measure(id)
    hasId = true
  }

  if (!hasId) return null

  ids.allocate(features.length)

  for (let i = 0; i < features.length; i++) {
    const { id } = features[i]!

    if (id !== undefined && !ids.write(i, id)) {
      throw new Error(`ShapeTable.fromGeoJson: ${describeFeature(features, i)} has an id that JSON cannot hold; use a number or a string.`)
    }
  }

  return ids.finish(features.length)
}

/** The id and property columns, and which features have no properties object at all. */
export const encodeProperties = (features: readonly Feature[]): Pick<ShapeArrays, 'ids' | 'properties' | 'propertyStates'> => {
  const count = features.length
  const states = new Uint8Array(count)
  const columns = measureColumns(features, states)

  for (const column of columns.values()) column.allocate(count)

  writeProperties(features, states, columns)

  const ids = encodeIds(features)
  const properties = Array.from(columns.values(), column => column.finish(count))
  const packed = packColumns(ids === null ? properties : [ids, ...properties])

  return {
    ids: ids === null ? null : packed.shift()!,
    properties: packed,
    propertyStates: states.some(state => state !== HAS_PROPERTIES) ? states : null,
  }
}
