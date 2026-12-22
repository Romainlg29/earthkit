import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Vector3, type Camera } from 'three'

import type { GeographicBounds } from '../camera.js'
import type { EarthCamera } from '../EarthCamera.js'
import type { GeographicTuple } from '../geographicTuple.js'
import { ellipsoidHorizonPoint, wrapLongitudeDegrees } from '../projection.js'
import type { CameraRays } from './CameraRays.js'

/** Points along each screen edge when measuring the bounds. */
const BOUNDS_SAMPLES_PER_EDGE = 8
/** Halvings that find where an edge crosses the horizon. */
const HORIZON_BISECTION_STEPS = 12
/** Points along the globe's outline when it shows on screen. */
const HORIZON_SAMPLES = 32

const cameraPosition = new Vector3()
const horizonPoint = new Vector3()
const screenPoint = { xPixels: 0, yPixels: 0 }
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** What `readScreenBounds` reads of an `EarthCamera`. */
export interface ScreenBoundsContext {
  camera: EarthCamera
  rays: CameraRays
  requireCamera: () => Camera
  requireViewport: () => { width: number; height: number }
}

/** The box around the positions included so far. */
class BoundsAccumulator {
  west = Infinity
  east = -Infinity
  south = Infinity
  north = -Infinity

  constructor(
    protected readonly onFlatMap: boolean,
    protected readonly centerLongitudeDegrees: number,
  ) {}

  include(position: GeographicTuple): void {
    // On the globe, unwrapped around the centre so a box across the antimeridian stays one box. Flat-map
    // longitudes are already continuous across the map.
    const longitude = this.onFlatMap ? position[0] : this.centerLongitudeDegrees + wrapLongitudeDegrees(position[0] - this.centerLongitudeDegrees)

    this.west = Math.min(this.west, longitude)
    this.east = Math.max(this.east, longitude)
    this.south = Math.min(this.south, position[1])
    this.north = Math.max(this.north, position[1])
  }

  toBounds(): GeographicBounds {
    const { west, east, south, north } = this

    if (west === Infinity) return { westDegrees: -180, southDegrees: -90, eastDegrees: 180, northDegrees: 90 }

    if (east - west >= 360) return { westDegrees: -180, southDegrees: south, eastDegrees: 180, northDegrees: north }

    const eastWrapped = wrapLongitudeDegrees(east)

    return { westDegrees: wrapLongitudeDegrees(west), southDegrees: south, eastDegrees: eastWrapped === -180 ? 180 : eastWrapped, northDegrees: north }
  }
}

/** What the walk around the screen hands its positions to. */
interface PositionSink {
  include(position: GeographicTuple): void
}

/** Walks one screen edge; where it crosses the horizon, bisects to the last point on the ground. */
const includeEdge = (rays: CameraRays, edge: readonly [number, number, number, number], bounds: PositionSink): void => {
  const [startX, startY, endX, endY] = edge
  const at = (amount: number) => rays.unprojectOnSurface(startX + (endX - startX) * amount, startY + (endY - startY) * amount)
  let previous = at(0)

  for (let index = 1; index <= BOUNDS_SAMPLES_PER_EDGE; index++) {
    const amount = index / BOUNDS_SAMPLES_PER_EDGE
    const current = at(amount)

    if ((previous === null) !== (current === null)) {
      const before = amount - 1 / BOUNDS_SAMPLES_PER_EDGE
      const horizon = at(bisectHorizon(at, previous === null ? amount : before, previous === null ? before : amount))

      if (horizon !== null) bounds.include(horizon)
    }

    // After the horizon, so the positions stay in the order of the walk.
    if (current !== null) bounds.include(current)

    previous = current
  }
}

/** The share along an edge nearest the horizon that still meets the ground. */
const bisectHorizon = (at: (amount: number) => unknown, groundStart: number, skyStart: number): number => {
  let ground = groundStart
  let sky = skyStart

  for (let step = 0; step < HORIZON_BISECTION_STEPS; step++) {
    const middle = (ground + sky) / 2

    if (at(middle) === null) sky = middle
    else ground = middle
  }

  return ground
}

/** The screen's edges, clockwise from the top left. */
const screenEdges = (width: number, height: number) =>
  [
    [0, 0, width, 0],
    [width, 0, width, height],
    [width, height, 0, height],
    [0, height, 0, 0],
  ] as const

/** The globe's outline, where it is on screen. */
const includeHorizon = (context: ScreenBoundsContext, bounds: PositionSink): void => {
  cameraPosition.setFromMatrixPosition(context.requireCamera().matrixWorld)
  for (let index = 0; index < HORIZON_SAMPLES; index++) {
    const point = ellipsoidHorizonPoint(cameraPosition, (index / HORIZON_SAMPLES) * 2 * Math.PI, horizonPoint)

    if (point === null || !context.rays.toScreen(point, screenPoint).inViewport) continue

    WGS84_ELLIPSOID.getPositionToCartographic(point, cartographic)
    bounds.include([MathUtils.radToDeg(cartographic.lon), MathUtils.radToDeg(cartographic.lat)])
  }
}

/** The globe's outline where it is on screen (the whole globe may sit inside the screen), and the poles in view. */
const includeGlobeOutline = (context: ScreenBoundsContext, bounds: BoundsAccumulator): void => {
  includeHorizon(context, bounds)
  for (const latitudeDegrees of [90, -90]) {
    if (!context.camera.project([0, latitudeDegrees]).visible) continue

    if (latitudeDegrees > 0) bounds.north = 90
    else bounds.south = -90

    bounds.west = -180
    bounds.east = 180
  }
}

/**
 * `EarthCamera.getBounds`: the longitude-latitude box around what the screen shows, on the ellipsoid (the map's plane
 * in 2D), from points along the screen's edges.
 *
 * @internal
 */
export const readScreenBounds = (context: ScreenBoundsContext): GeographicBounds => {
  context.requireCamera()
  const { width, height } = context.requireViewport()
  const onFlatMap = context.camera.onFlatMap
  const centerHit = context.rays.unprojectOnSurface(width / 2, height / 2)
  // The reference for unwrapping longitudes; only a real hit bounds the box.
  const center = centerHit ?? context.camera.getView().center
  const bounds = new BoundsAccumulator(onFlatMap, center[0])

  for (const edge of screenEdges(width, height)) includeEdge(context.rays, edge, bounds)

  if (centerHit !== null) bounds.include(centerHit)

  if (!onFlatMap) includeGlobeOutline(context, bounds)

  return bounds.toBounds()
}

/**
 * `EarthCamera.getFootprint`: the outline of the ground on screen, clockwise as seen, on the ellipsoid (the map's plane in
 * 2D). A whole globe on screen gives its horizon.
 *
 * @internal
 */
export const readScreenFootprint = (context: ScreenBoundsContext): GeographicTuple[] => {
  context.requireCamera()
  const { width, height } = context.requireViewport()
  const outline: GeographicTuple[] = []
  const sink: PositionSink = { include: ([longitude, latitude]) => outline.push([wrapLongitudeDegrees(longitude), latitude]) }

  for (const edge of screenEdges(width, height)) includeEdge(context.rays, edge, sink)

  if (outline.length === 0 && !context.camera.onFlatMap) includeHorizon(context, sink)

  return outline
}
