import { MathUtils } from 'three'

import {
  createFlightPath,
  flightDurationSeconds,
  greatCircleCenterPath,
  interpolateDegrees,
  mercatorCenterPath,
  mercatorDistancePixels,
  type AnimationOptions,
  type CenterPath,
  type FlyToOptions,
} from '../cameraAnimation.js'
import { constrainView } from '../cameraLimits.js'
import type { EarthCamera, MapView, MapViewChange } from '../EarthCamera.js'
import type { ElevatedTuple, GeographicTuple } from '../geographicTuple.js'
import type { CameraLimitKeeper } from './CameraLimitKeeper.js'
import { movesCenter } from './MapViewPlacement.js'

/** MapLibre's default `easeTo` duration. */
const DEFAULT_EASE_DURATION_SECONDS = 0.5
/** Points along a flight sampled for its lowest zoom. */
const FLIGHT_ZOOM_SAMPLES = 64

/** One frame of an animation: every field but the distance, and a centre with its height. */
export type AnimationFrame = Partial<Omit<MapView, 'center'>> & { center: ElevatedTuple }

/** What an animation does from its start view: its length and the view at each progress (0 to 1). */
export interface AnimationPlan {
  durationSeconds: number
  frame: (progress: number) => AnimationFrame
}

/** The parts of an `EarthCamera` its animation plans read. */
export interface CameraAnimationPlannerOptions {
  camera: EarthCamera
  limits: CameraLimitKeeper
  distanceToZoom: (distanceMeters: number, latitudeDegrees: number) => number
}

/** The lowest zoom change along a flight path, sampled. */
const lowestZoomChange = (flight: { length: number; zoomChange: (step: number) => number }): number => {
  let lowest = 0

  for (let index = 0; index <= FLIGHT_ZOOM_SAMPLES; index++) lowest = Math.min(lowest, flight.zoomChange((index / FLIGHT_ZOOM_SAMPLES) * flight.length))

  return lowest
}

/**
 * Plans an `EarthCamera`'s animations: the view at each step of an ease or a flight from a start view to a change.
 *
 * @internal
 */
export class CameraAnimationPlanner {
  constructor(protected readonly options: CameraAnimationPlannerOptions) {}

  planEase(start: MapView, change: MapViewChange, options: AnimationOptions): AnimationPlan {
    const end = this.resolveTarget(start, change)
    const endHeight = this.followEndHeight(change, end)
    const path = this.centerPath(start, end)

    return {
      durationSeconds: options.durationSeconds ?? DEFAULT_EASE_DURATION_SECONDS,
      frame: progress => {
        const [longitudeDegrees, latitudeDegrees] = path(progress)

        return {
          center: [longitudeDegrees, latitudeDegrees, MathUtils.lerp(start.center[2], endHeight(), progress)],
          zoom: MathUtils.lerp(start.zoom, end.zoom, progress),
          headingDegrees: progress >= 1 ? end.headingDegrees : interpolateDegrees(start.headingDegrees, end.headingDegrees, progress),
          pitchDegrees: MathUtils.lerp(start.pitchDegrees, end.pitchDegrees, progress),
        }
      },
    }
  }

  planFlight(start: MapView, change: MapViewChange, options: FlyToOptions): AnimationPlan {
    const end = this.resolveTarget(start, change)
    const flight = this.createFlight(start, end, options)

    // Nothing to fly over (only heading or pitch change): ease, as MapLibre does.
    if (flight.length === 0) return this.planEase(start, change, options)

    const endHeight = this.followEndHeight(change, end)
    let durationSeconds = options.durationSeconds ?? flightDurationSeconds(flight, options)

    if (options.maximumDurationSeconds !== undefined && durationSeconds > options.maximumDurationSeconds) durationSeconds = 0

    const path = this.centerPath(start, end)

    return {
      durationSeconds,
      frame: progress => {
        const step = progress * flight.length
        const [longitudeDegrees, latitudeDegrees] = path(progress >= 1 ? 1 : flight.centerAmount(step))

        return {
          center: [longitudeDegrees, latitudeDegrees, MathUtils.lerp(start.center[2], endHeight(), progress)],
          zoom: progress >= 1 ? end.zoom : start.zoom + flight.zoomChange(step),
          headingDegrees: progress >= 1 ? end.headingDegrees : interpolateDegrees(start.headingDegrees, end.headingDegrees, progress),
          pitchDegrees: MathUtils.lerp(start.pitchDegrees, end.pitchDegrees, progress),
        }
      },
    }
  }

  /**
   * The flight path. A flight whose top would zoom out past the minimum zoom flies lower, with its speed planned for
   * that height (rather than racing over the ground at the clamped zoom).
   */
  protected createFlight(start: MapView, end: Required<Omit<MapView, 'distanceMeters'>>, options: FlyToOptions): ReturnType<typeof createFlightPath> {
    const { camera } = this.options
    const { topPixels, rightPixels, bottomPixels, leftPixels } = camera.padding
    const flightOptions = {
      startWidthPixels: Math.max(camera.viewportWidthPixels - leftPixels - rightPixels, camera.viewportHeightPixels - topPixels - bottomPixels, 1),
      distancePixels: mercatorDistancePixels(start.center, end.center, start.zoom),
      zoomChange: end.zoom - start.zoom,
      curve: options.curve,
      minimumZoomChange: options.minimumZoom === undefined ? undefined : options.minimumZoom - start.zoom,
    }
    const flight = createFlightPath(flightOptions)
    const minimumZoom = this.options.limits.limits.minimumZoom

    if (minimumZoom !== undefined && flight.length > 0 && start.zoom + lowestZoomChange(flight) < minimumZoom) {
      return createFlightPath({ ...flightOptions, minimumZoomChange: Math.min(minimumZoom, start.zoom, end.zoom) - start.zoom })
    }

    return flight
  }

  /** The full end view of a change made from `start`. */
  protected resolveTarget(start: MapView, change: MapViewChange): Required<Omit<MapView, 'distanceMeters'>> {
    const longitudeDegrees = change.center?.[0] ?? start.center[0]
    const latitudeDegrees = change.center?.[1] ?? start.center[1]
    const heightMeters = this.targetHeight(start, change, longitudeDegrees, latitudeDegrees)
    const zoom = change.zoom ?? (change.distanceMeters === undefined ? start.zoom : this.options.distanceToZoom(change.distanceMeters, latitudeDegrees))
    // Animations end inside the limits; `planFlight` keeps a flight's top above the minimum zoom.
    const limited = constrainView(
      { center: [longitudeDegrees, latitudeDegrees], zoom, pitchDegrees: change.pitchDegrees ?? start.pitchDegrees },
      this.options.limits.limits,
    )
    const limitedCenterMoved = limited.center[0] !== longitudeDegrees || limited.center[1] !== latitudeDegrees

    return {
      center: [
        limited.center[0],
        limited.center[1],
        limitedCenterMoved ? (this.options.camera.queryTerrainElevation(limited.center) ?? heightMeters) : heightMeters,
      ],
      zoom: limited.zoom,
      headingDegrees: change.headingDegrees ?? start.headingDegrees,
      pitchDegrees: limited.pitchDegrees,
    }
  }

  protected targetHeight(start: MapView, change: MapViewChange, longitudeDegrees: number, latitudeDegrees: number): number {
    const requestedHeight = change.center?.[2]

    if (typeof requestedHeight === 'number') return requestedHeight

    if (!movesCenter(change)) return start.center[2]

    return this.options.camera.queryTerrainElevation([longitudeDegrees, latitudeDegrees]) ?? 0
  }

  /**
   * The end centre's height, frame by frame. Without a number height in `center`, a new centre sits on the terrain, and
   * the terrain there loads finer as the camera nears it (coarse tiles can sit kilometres below the ground), so it is
   * read again each frame.
   */
  protected followEndHeight(change: MapViewChange, end: { center: ElevatedTuple }): () => number {
    if (typeof change.center?.[2] === 'number' || !movesCenter(change)) return () => end.center[2]

    let heightMeters = end.center[2]
    const position: GeographicTuple = [end.center[0], end.center[1]]

    return () => (heightMeters = this.options.camera.queryTerrainElevation(position) ?? heightMeters)
  }

  protected centerPath(start: MapView, end: { center: GeographicTuple }): CenterPath {
    // A straight line on the map; the shortest way on the globe.
    return this.options.camera.onFlatMap ? mercatorCenterPath(start.center, end.center) : greatCircleCenterPath(start.center, end.center)
  }
}
