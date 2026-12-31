/** The box around some rows of a table, for the areas a filtered source covers. */

import { offsetAt, type ShapeArrays } from '../../shapes/types.js'
import type { GeoJsonBounds } from '../geoJsonData.js'

const positionStart = (table: ShapeArrays, row: number): number => offsetAt(table.ringOffsets, offsetAt(table.partOffsets, offsetAt(table.featureOffsets, row)))

/** West, south, east, north in degrees; null when the rows have no position. */
export const boundsOfRows = (table: ShapeArrays, rows: Uint32Array): GeoJsonBounds | null => {
  const degrees = table.precision === 'centimeter' ? 1e7 : 1
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity

  for (const row of rows) {
    const end = positionStart(table, row + 1)

    for (let position = positionStart(table, row); position < end; position++) {
      const longitude = table.coordinates[position * 2]!
      const latitude = table.coordinates[position * 2 + 1]!

      west = Math.min(west, longitude)
      south = Math.min(south, latitude)
      east = Math.max(east, longitude)
      north = Math.max(north, latitude)
    }
  }

  return west > east ? null : [west / degrees, south / degrees, east / degrees, north / degrees]
}
