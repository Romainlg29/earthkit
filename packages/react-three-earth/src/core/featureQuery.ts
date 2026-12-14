import type { RenderedSourceFeature } from '../vector/worker/types.js'
import type { MapStyleSource } from './sources.js'
import type { GeographicTuple } from './geographicTuple.js'
import { latitudeDegreesToNormalizedMercatorY } from '../view/webMercatorShared.js'
import type { ScreenPosition } from './projection.js'
import type { MercatorPoint } from '../vector/worker/types.js'

export type { FeatureGeometry, MercatorPoint, SourceFeature, RenderedSourceFeature } from '../vector/worker/types.js'
export type { RenderedFeatureQueryOptions, SourceFeatureQueryOptions } from '../vector/MapStyleOverlay.js'

/** A feature `earth.queryRenderedFeatures` found, with the `MapStyleSource` that drew it. */
export interface RenderedFeature extends RenderedSourceFeature {
  /**
   * The source whose style drew the feature: call `feature.mapStyleSource.setFeatureState(feature, state)` to
   * highlight it (the feature carries `source`, `sourceLayer` and `id`).
   */
  mapStyleSource: MapStyleSource
}

/**
 * Where to look for features on the screen, in CSS pixels from the canvas's top-left corner: a point, or a box
 * given by two opposite corners.
 */
export type ScreenQueryGeometry = ScreenPosition | readonly [ScreenPosition, ScreenPosition]

/** Points sampled along each edge of a box query, corners included, to follow its outline on the ground. */
const BOX_SAMPLES_PER_EDGE = 4
/** Cells per side of the grid sampled when part of a box's outline is on the sky. */
const BOX_GRID_SIZE = 12

/**
 * A geographic position in normalised Web Mercator (y grows to the north, clamped to the projection's edge).
 *
 * @example
 * ```ts
 * import { geographicToMercator } from '@earthkit/globe'
 *
 * const point = geographicToMercator([2.35, 48.85])
 * console.log(point.x, point.y)
 * ```
 */
export const geographicToMercator = ([longitudeDegrees, latitudeDegrees]: GeographicTuple): MercatorPoint => {
  return { x: (longitudeDegrees + 180) / 360, y: latitudeDegreesToNormalizedMercatorY(latitudeDegrees) }
}

/**
 * The ground under a screen point or box, in normalised Web Mercator: one point, or the box's outline (its edges
 * sampled, as perspective and the globe bend it). When part of the outline is on the sky, the hull of a grid of
 * samples inside the box that hit the ground; null when nothing of it does. Longitudes are unwrapped along the outline, so a box over the antimeridian stays one polygon.
 *
 * @example
 * ```ts
 * import { screenToMercatorQuery, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const query = screenToMercatorQuery({ xPixels: 400, yPixels: 300 }, (screen) => earth.camera.unproject(screen))
 * console.log(query)
 * ```
 */
export const screenToMercatorQuery = (geometry: ScreenQueryGeometry, unproject: (screen: ScreenPosition) => GeographicTuple | null): MercatorPoint[] | null => {
  if (!Array.isArray(geometry)) {
    const position = unproject(geometry as ScreenPosition)

    return position === null ? null : [geographicToMercator(position)]
  }

  const [first, second] = geometry as readonly [ScreenPosition, ScreenPosition]
  const left = Math.min(first.xPixels, second.xPixels)
  const right = Math.max(first.xPixels, second.xPixels)
  const top = Math.min(first.yPixels, second.yPixels)
  const bottom = Math.max(first.yPixels, second.yPixels)

  if (right - left < 1 && bottom - top < 1) return screenToMercatorQuery({ xPixels: left, yPixels: top }, unproject)

  const box: ScreenBox = { left, right, top, bottom }

  // Part of the outline is on the sky (a box over the horizon, or the whole globe inside it): fall back to the grid.
  return sampleBoxOutline(box, unproject) ?? sampleBoxGrid(box, unproject)
}

interface ScreenBox {
  left: number
  right: number
  top: number
  bottom: number
}

/** Points along the box's edges, unwrapped across the antimeridian; null when part of the outline misses the ground. */
const sampleBoxOutline = ({ left, right, top, bottom }: ScreenBox, unproject: (screen: ScreenPosition) => GeographicTuple | null): MercatorPoint[] | null => {
  const corners: ScreenPosition[] = [
    { xPixels: left, yPixels: top },
    { xPixels: right, yPixels: top },
    { xPixels: right, yPixels: bottom },
    { xPixels: left, yPixels: bottom },
  ]
  const points: MercatorPoint[] = []
  let missed = false

  for (let corner = 0; corner < 4; corner++) {
    const from = corners[corner]!
    const to = corners[(corner + 1) % 4]!

    for (let step = 0; step < BOX_SAMPLES_PER_EDGE; step++) {
      const share = step / BOX_SAMPLES_PER_EDGE
      const position = unproject({ xPixels: from.xPixels + (to.xPixels - from.xPixels) * share, yPixels: from.yPixels + (to.yPixels - from.yPixels) * share })

      if (position === null) {
        missed = true
        continue
      }

      const point = geographicToMercator(position)
      const previous = points.at(-1)

      if (previous !== undefined) point.x += Math.round(previous.x - point.x) // unwrap across the antimeridian

      points.push(point)
    }
  }

  return missed ? null : points
}

/** The hull of a grid over the box that hits the ground, unwrapped around the ground under the box's centre. */
const sampleBoxGrid = ({ left, right, top, bottom }: ScreenBox, unproject: (screen: ScreenPosition) => GeographicTuple | null): MercatorPoint[] | null => {
  const reference = unproject({ xPixels: (left + right) / 2, yPixels: (top + bottom) / 2 })
  const grid: MercatorPoint[] = []
  let referenceX = reference === null ? null : geographicToMercator(reference).x

  for (let row = 0; row <= BOX_GRID_SIZE; row++) {
    for (let column = 0; column <= BOX_GRID_SIZE; column++) {
      const position = unproject({ xPixels: left + ((right - left) * column) / BOX_GRID_SIZE, yPixels: top + ((bottom - top) * row) / BOX_GRID_SIZE })

      if (position === null) continue

      const point = geographicToMercator(position)

      referenceX ??= point.x
      point.x += Math.round(referenceX - point.x)
      grid.push(point)
    }
  }

  const hull = convexHull(grid)

  return hull.length >= 3 ? hull : null
}

/** The z of the cross product of `first - origin` and `second - origin`: positive for a counter-clockwise turn. */
const cross = (origin: MercatorPoint, first: MercatorPoint, second: MercatorPoint): number =>
  (first.x - origin.x) * (second.y - origin.y) - (first.y - origin.y) * (second.x - origin.x)

/** The convex hull of points, counter-clockwise (Andrew's monotone chain). */
const convexHull = (points: readonly MercatorPoint[]): MercatorPoint[] => {
  const sorted = [...points].sort((left, right) => left.x - right.x || left.y - right.y)

  if (sorted.length < 3) return sorted

  const lower: MercatorPoint[] = []

  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, point) <= 0) lower.pop()

    lower.push(point)
  }

  const upper: MercatorPoint[] = []

  for (const point of sorted.reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, point) <= 0) upper.pop()

    upper.push(point)
  }

  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}
