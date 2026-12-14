import { MathUtils } from 'three'

import type { AnimationOptions, FlyToOptions } from '../cameraAnimation.js'
import { constrainView } from '../cameraLimits.js'
import { readCameraTarget, type CameraTarget, type FollowOptions } from '../cameraTracking.js'
import type { Earth } from '../Earth.js'
import type { EarthCamera, MapView, MapViewChange } from '../EarthCamera.js'
import type { ElevatedTuple, GroundedTuple } from '../geographicTuple.js'
import { wrapLongitudeDegrees } from '../projection.js'
import type { AnimationPlan } from './CameraAnimationPlanner.js'
import type { AnimationStartOptions, CameraAnimator } from './CameraAnimator.js'
import type { CameraLimitKeeper } from './CameraLimitKeeper.js'
import type { ViewAround } from './MapViewPlacement.js'

/** Reads of a still target's terrain height between two raycasts. */
const TERRAIN_HEIGHT_REFRESH_READS = 30
/** Seconds an orbit takes to reach its speed. */
const ORBIT_EASE_IN_SECONDS = 1

/** A follow or an orbit: the camera kept on a target, first flying to it. */
interface Tracking extends ViewAround {
  kind: 'follow' | 'orbit'
  target: CameraTarget
  degreesPerSecond: number
  /** False during the flight to the target. */
  locked: boolean
  /** True when the target had no position when the flight was planned: it locks at once, and waits. */
  arrivalSkipped: boolean
  /** Seconds since it locked, for the orbit's ease-in. */
  lockedSeconds: number
  /** The point the camera was last placed around; null until the target had a position. */
  center: ElevatedTuple | null
  /** The terrain's height under the target at its last raycast, and the reads since. */
  terrainHeight: { longitudeDegrees: number; latitudeDegrees: number; heightMeters: number; reads: number }
}

/** The parts of an `EarthCamera` its follows and orbits read and move. */
export interface CameraTrackerOptions {
  earth: Earth
  camera: EarthCamera
  limits: CameraLimitKeeper
  animator: () => CameraAnimator
  /** The camera's `animate`, so a subclass override sees the flight to the target. */
  animate: (options: AnimationOptions, plan: (start: MapView) => AnimationPlan | null, keeps: AnimationStartOptions) => Promise<boolean>
  planFlight: (start: MapView, change: MapViewChange, options: FlyToOptions) => AnimationPlan
  /** The camera's `placeView`, so a subclass override places every tracked frame. */
  placeView: (change: MapViewChange) => void
  readViewAround: (center: ElevatedTuple, target: ViewAround) => void
  distanceToZoom: (distanceMeters: number, latitudeDegrees: number) => number
}

/**
 * Keeps an `EarthCamera` on a target: `follow` and `orbit`, from the flight to the target to the frames that hold it.
 *
 * @internal
 */
export class CameraTracker {
  protected tracking: Tracking | null = null

  constructor(protected readonly options: CameraTrackerOptions) {}

  /** What holds the camera: a `follow`, an `orbit` (including the flight to the target), or null. */
  get mode(): 'follow' | 'orbit' | null {
    return this.tracking?.kind ?? null
  }

  /** True once a follow or an orbit holds its target (its flight landed). */
  get locked(): boolean {
    return this.tracking?.locked === true
  }

  /** The centre a locked follow holds, for a change that leaves the centre alone; null otherwise. */
  get followCenter(): ElevatedTuple | null {
    const tracking = this.tracking

    return tracking?.locked === true && tracking.kind === 'follow' ? tracking.center : null
  }

  /** Starts a follow or an orbit, stopping whatever runs. Returns the function that ends it. */
  start(kind: Tracking['kind'], target: CameraTarget, degreesPerSecond: number, options: FollowOptions): () => void {
    const tracking: Tracking = {
      kind,
      target,
      degreesPerSecond,
      locked: false,
      arrivalSkipped: false,
      lockedSeconds: 0,
      center: null,
      headingDegrees: 0,
      pitchDegrees: 0,
      distanceMeters: 0,
      terrainHeight: { longitudeDegrees: Number.NaN, latitudeDegrees: Number.NaN, heightMeters: 0, reads: 0 },
    }

    // Whatever runs (a previous follow too) stops before this one takes over.
    this.options.camera.stop()
    this.tracking = tracking
    // Locks on as the flight lands, in the same frame (a promise would settle after it).
    const settled = (completed: boolean) => {
      if (this.tracking !== tracking) return

      if (!completed && !tracking.arrivalSkipped) {
        this.end()

        return
      }

      tracking.locked = true
      this.options.earth.requestFrame()
    }

    void this.options.animate(options, start => this.planArrival(tracking, start, options), { keepsTracking: true, settled })

    return () => {
      if (this.tracking !== tracking) return

      if (!tracking.locked) this.options.animator().stop()

      this.end()
    }
  }

  end(): void {
    if (this.tracking === null) return

    this.tracking = null
    // The limits check the camera again from where the tracking left it, not along a move from before it.
    this.options.limits.invalidate()
  }

  /** Ends the tracking unless an animation started with `keeps` leaves it going. */
  endUnless({ keepsFollow = false, keepsTracking = false }: AnimationStartOptions): void {
    if (keepsTracking || (keepsFollow && this.locked && this.tracking?.kind === 'follow')) return

    this.end()
  }

  /** User input: ends an orbit, a flight to a target, or a follow the user panned away. */
  handleUserInput(gesture: 'pan' | 'other'): void {
    const tracking = this.tracking

    if (tracking === null) return

    if (tracking.kind === 'orbit' || gesture === 'pan' || !tracking.locked) this.end()
  }

  /** The centre a locked tracking holds this frame, remembered; undefined when none holds. */
  heldCenter(): ElevatedTuple | null | undefined {
    const tracking = this.tracking

    if (tracking?.locked !== true) return undefined

    const center = this.readPosition(tracking) ?? tracking.center

    tracking.center = center

    return center
  }

  /**
   * Places the camera around the tracked target for this frame. True while it needs frames of its own (an orbit).
   *
   * @hot
   */
  step(deltaSeconds: number): boolean {
    const tracking = this.tracking

    if (tracking === null || !tracking.locked) return false

    const turns = tracking.degreesPerSecond !== 0

    if (!this.options.camera.ready || this.options.earth.view.transitioning) return turns

    // A zoom or a turn easing while following: its frames keep the target centred (`heldCenter`).
    if (this.options.animator().running) return false

    tracking.lockedSeconds += deltaSeconds
    const center = this.readCenter(tracking)

    if (center === null) return turns

    if (turns) {
      const easeIn = MathUtils.smoothstep(tracking.lockedSeconds, 0, ORBIT_EASE_IN_SECONDS)

      tracking.headingDegrees = wrapLongitudeDegrees(tracking.headingDegrees + tracking.degreesPerSecond * easeIn * deltaSeconds)
    }

    this.placeAround(tracking, center)

    return turns
  }

  /** The target's position this frame (the last centre when it has none), after reading the user's view around it. */
  protected readCenter(tracking: Tracking): ElevatedTuple | null {
    const previous = tracking.center

    if (previous !== null) this.options.readViewAround(previous, tracking)

    const position = this.readPosition(tracking)

    if (position === null) return previous

    if (previous === null) {
      // The target had no position until now: keep the view's heading, tilt and distance, around it.
      const view = this.options.camera.getView()

      tracking.headingDegrees = view.headingDegrees
      tracking.pitchDegrees = view.pitchDegrees
      tracking.distanceMeters = view.distanceMeters
    }

    return position
  }

  /** Places the camera around a centre, inside the limits. */
  protected placeAround(tracking: Tracking, center: ElevatedTuple): void {
    const zoom = this.options.distanceToZoom(tracking.distanceMeters, center[1])
    const limited = constrainView({ center, zoom, pitchDegrees: tracking.pitchDegrees }, this.options.limits.limits)
    const centerLimited = limited.center[0] !== center[0] || limited.center[1] !== center[1]
    const placed: ElevatedTuple = centerLimited
      ? [limited.center[0], limited.center[1], this.options.camera.queryTerrainElevation(limited.center) ?? center[2]]
      : center

    this.options.placeView({ center: placed, zoom: limited.zoom, headingDegrees: tracking.headingDegrees, pitchDegrees: limited.pitchDegrees })
    tracking.center = placed
  }

  /** The flight to a target: `flyTo` its position at the start, shifted by how far it moved since. */
  protected planArrival(tracking: Tracking, start: MapView, options: FollowOptions): AnimationPlan | null {
    const position = this.readPosition(tracking)

    if (position === null) {
      tracking.arrivalSkipped = true

      return null
    }

    const { zoom, distanceMeters, headingDegrees, pitchDegrees } = options
    const flight = this.options.planFlight(start, { center: position, zoom, distanceMeters, headingDegrees, pitchDegrees }, options)

    return {
      durationSeconds: flight.durationSeconds,
      frame: progress => {
        const frame = flight.frame(progress)
        const now = this.readPosition(tracking) ?? position
        const center: ElevatedTuple = [
          frame.center[0] + wrapLongitudeDegrees(now[0] - position[0]) * progress,
          frame.center[1] + (now[1] - position[1]) * progress,
          frame.center[2] + (now[2] - position[2]) * progress,
        ]

        tracking.center = center

        return { ...frame, center }
      },
    }
  }

  /** The target's position now, on the terrain when it has no height; null when it has none. */
  protected readPosition(tracking: Tracking): ElevatedTuple | null {
    const position = readCameraTarget(tracking.target)

    if (position === null || !Number.isFinite(position[0]) || !Number.isFinite(position[1])) return null

    const height = position[2]

    return [position[0], position[1], typeof height === 'number' ? height : this.terrainHeight(tracking, position)]
  }

  /**
   * The terrain's height under a target without one. A raycast only when the target moved, or every
   * `TERRAIN_HEIGHT_REFRESH_READS` reads for a still one (finer tiles load as the camera nears it).
   */
  protected terrainHeight(tracking: Tracking, position: GroundedTuple): number {
    const [longitudeDegrees, latitudeDegrees] = position
    const cached = tracking.terrainHeight

    if (cached.longitudeDegrees === longitudeDegrees && cached.latitudeDegrees === latitudeDegrees && cached.reads < TERRAIN_HEIGHT_REFRESH_READS) {
      cached.reads++

      return cached.heightMeters
    }

    cached.heightMeters = this.options.camera.queryTerrainElevation(position) ?? tracking.center?.[2] ?? 0
    cached.longitudeDegrees = longitudeDegrees
    cached.latitudeDegrees = latitudeDegrees
    cached.reads = 0

    return cached.heightMeters
  }
}
