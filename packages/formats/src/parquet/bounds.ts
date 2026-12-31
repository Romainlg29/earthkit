import type { Geometry } from 'geojson'
import type { RowGroup } from 'hyparquet'

import { positionsOf } from '../crs/reproject.js'
import type { GeoJsonFeature } from '../validate.js'
import type { Covering } from './geoMetadata.js'

/** `[west, south, east, north]` in degrees. West past east crosses the antimeridian. */
export type Bounds = [west: number, south: number, east: number, north: number]

const overlaps = ([west, south, east, north]: Bounds, [left, bottom, right, top]: Bounds): boolean => {
  if (south > top || north < bottom) return false

  return left <= right ? west <= right && east >= left : east >= left || west <= right
}

/** Whether a feature's box meets the bounds. A feature with no geometry does not.
 * @internal */
export const meets = ({ geometry }: GeoJsonFeature, bounds: Bounds): boolean => {
  if (geometry === null) return false

  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity

  for (const [longitude, latitude] of positionsOf(geometry as Geometry)) {
    west = Math.min(west, longitude!)
    south = Math.min(south, latitude!)
    east = Math.max(east, longitude!)
    north = Math.max(north, latitude!)
  }

  return overlaps([west, south, east, north], bounds)
}

/** What a float32 box may be off by, relative to its value: GeoParquet writers often store the box as floats. */
const FLOAT_STEP = 2 ** -23

const statisticsOf = (group: RowGroup, path: string[]) => {
  const chunk = group.columns.find(column => column.meta_data?.path_in_schema.join('.') === path.join('.'))
  const statistics = chunk?.meta_data?.statistics
  const { min_value: least, max_value: most } = statistics ?? {}

  // A row with no box may still have a geometry
  const usable = typeof least === 'number' && typeof most === 'number' && Number(statistics!.null_count ?? -1) === 0

  return usable ? { least: least - Math.abs(least) * FLOAT_STEP, most: most + Math.abs(most) * FLOAT_STEP } : null
}

/** Whether a row group may hold a feature within the bounds, from the statistics of its covering columns.
 * @internal */
export const mayMeet = (group: RowGroup, covering: Covering, bounds: Bounds): boolean => {
  const west = statisticsOf(group, covering.xmin)
  const south = statisticsOf(group, covering.ymin)
  const east = statisticsOf(group, covering.xmax)
  const north = statisticsOf(group, covering.ymax)

  if (west === null || south === null || east === null || north === null) return true

  // Extremes hide a box across the antimeridian (west past east). Longitude is left out when the group surely has one,
  // or could hide one narrower than half the globe, which needs a west and an east this far apart
  const crosses = west.least > east.most || west.most - east.least > 180
  const [from, to] = crosses ? [-Infinity, Infinity] : [west.least, east.most]

  return overlaps([from, south.least, to, north.most], bounds)
}
