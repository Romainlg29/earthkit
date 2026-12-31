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

const statisticOf = (group: RowGroup, path: string[], side: 'max_value' | 'min_value'): number | undefined => {
  const chunk = group.columns.find(column => column.meta_data?.path_in_schema.join('.') === path.join('.'))
  const value = chunk?.meta_data?.statistics?.[side]

  return typeof value === 'number' ? value : undefined
}

/** Whether a row group may hold a feature within the bounds, from the statistics of its covering columns.
 * @internal */
export const mayMeet = (group: RowGroup, covering: Covering, bounds: Bounds): boolean => {
  const west = statisticOf(group, covering.xmin, 'min_value')
  const south = statisticOf(group, covering.ymin, 'min_value')
  const east = statisticOf(group, covering.xmax, 'max_value')
  const north = statisticOf(group, covering.ymax, 'max_value')

  if (west === undefined || south === undefined || east === undefined || north === undefined) return true

  // A box that crosses the antimeridian has its west past its east, which the extremes cannot be judged by
  return west > east || overlaps([west, south, east, north], bounds)
}
