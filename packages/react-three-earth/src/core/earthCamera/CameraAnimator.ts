import { defaultEasing, prefersReducedMotion, type AnimationOptions } from '../cameraAnimation.js'
import type { Earth } from '../Earth.js'
import type { EarthCamera, MapView, MapViewChange } from '../EarthCamera.js'
import type { ElevatedTuple } from '../geographicTuple.js'
import type { AnimationPlan } from './CameraAnimationPlanner.js'
import type { CameraLimitKeeper } from './CameraLimitKeeper.js'

/** The longest first animation step: one frame at 60 fps. */
const FIRST_STEP_SECONDS = 1 / 60

interface RunningAnimation {
  /** Builds the plan from the view at the start; null when there is nothing to do. */
  plan: (start: MapView) => AnimationPlan | null
  /** Null until the animation starts (the camera is known and no morph runs). */
  frame: AnimationPlan['frame'] | null
  durationSeconds: number
  elapsedSeconds: number
  easing: (time: number) => number
  reduceMotion: boolean
  /** False until the first frame advanced it. */
  stepped: boolean
  resolve: (completed: boolean) => void
  /** Called as it ends, before the promise settles: a follow's flight locks on in the same frame. */
  settled: ((completed: boolean) => void) | null
}

/** How an animation started with `CameraAnimator.start` treats a follow, and what runs as it ends. */
export interface AnimationStartOptions {
  /** It leaves the centre alone, so a follow keeps the target centred through it. */
  keepsFollow?: boolean
  /** A follow's or an orbit's own flight. */
  keepsTracking?: boolean
  /** Runs as it ends, before the promise settles. */
  settled?: ((completed: boolean) => void) | null
}

/** The parts of an `EarthCamera` its animations read and move. */
export interface CameraAnimatorOptions {
  earth: Earth
  camera: EarthCamera
  limits: CameraLimitKeeper
  /** The camera's `placeView`, so a subclass override places every animation frame. */
  placeView: (change: MapViewChange) => void
  /** Ends a follow or an orbit unless `keeps` says the animation leaves it going. */
  endTrackingUnless: (keeps: AnimationStartOptions) => void
  /** The centre a locked follow or orbit holds this frame (the target where it is now), or undefined when none holds. */
  trackedCenter: () => ElevatedTuple | null | undefined
}

/** Ends an animation: its `settled` hook first, then its promise. */
const settleAnimation = (animation: RunningAnimation, completed: boolean): void => {
  animation.settled?.(completed)
  animation.resolve(completed)
}

/**
 * Runs an `EarthCamera`'s animations: one at a time, started when the camera is known, stepped by `earth.update`.
 *
 * @internal
 */
export class CameraAnimator {
  protected animation: RunningAnimation | null = null

  constructor(protected readonly options: CameraAnimatorOptions) {}

  /** True while an animation runs or waits for the camera or a morph. */
  get running(): boolean {
    return this.animation !== null
  }

  /** True once the running animation has started (its plan made from the camera's view). */
  get started(): boolean {
    return this.animation?.frame != null
  }

  /** Starts an animation, stopping the one running. */
  start(options: AnimationOptions, plan: (start: MapView) => AnimationPlan | null, keeps: AnimationStartOptions = {}): Promise<boolean> {
    this.stop()
    this.options.endTrackingUnless(keeps)

    let resolve!: (completed: boolean) => void
    const promise = new Promise<boolean>(settle => {
      resolve = settle
    })
    const animation: RunningAnimation = {
      plan,
      frame: null,
      durationSeconds: 0,
      elapsedSeconds: 0,
      easing: options.easing ?? defaultEasing,
      reduceMotion: options.essential !== true && prefersReducedMotion(),
      stepped: false,
      resolve,
      settled: keeps.settled ?? null,
    }

    this.animation = animation
    // Start now when the camera is known (MapLibre captures the start view at the call), else on the first frame.
    if (this.options.camera.ready && !this.options.earth.view.transitioning && this.begin(animation) && animation.durationSeconds === 0) {
      this.stepFrame(animation)
    }

    this.options.earth.requestFrame()

    return promise
  }

  /** Stops the running animation where it is: its promise resolves to false. */
  stop(): void {
    const animation = this.animation

    if (animation === null) return

    this.animation = null
    settleAnimation(animation, false)
  }

  /**
   * Advances the running animation by `deltaSeconds`. True while it still needs frames.
   *
   * @hot
   */
  step(deltaSeconds: number): boolean {
    const animation = this.animation

    if (animation === null) return false

    if (this.options.earth.view.transitioning) {
      // The morph flies the camera: a running animation stops, one not started yet waits.
      if (animation.frame !== null) this.options.camera.stop()

      return this.animation !== null
    }

    if (animation.frame === null) {
      if (!this.options.camera.ready) return true

      if (!this.begin(animation)) return false
    }

    // The first step counts one frame at most: the time before it is the host's idle time (a vanilla host
    // that renders on demand may not have updated for seconds), not animation time.
    const stepSeconds = animation.stepped ? deltaSeconds : Math.min(deltaSeconds, FIRST_STEP_SECONDS)

    animation.elapsedSeconds += stepSeconds
    animation.stepped = true
    this.stepFrame(animation)

    return this.animation !== null
  }

  /** Plans the animation from the current view. False (and resolved false) when there is nothing to do. */
  protected begin(animation: RunningAnimation): boolean {
    const plan = animation.plan(this.options.camera.getView())

    if (plan === null) {
      this.animation = null
      settleAnimation(animation, false)

      return false
    }

    animation.frame = plan.frame
    animation.durationSeconds = animation.reduceMotion ? 0 : Math.max(0, plan.durationSeconds)

    return true
  }

  protected stepFrame(animation: RunningAnimation): void {
    const time = animation.durationSeconds === 0 ? 1 : Math.min(1, animation.elapsedSeconds / animation.durationSeconds)
    const change: MapViewChange = animation.frame!(time >= 1 ? 1 : animation.easing(time))
    // The flight's top is planned above the minimum zoom, but only approximately: hold each frame's zoom too.
    const { minimumZoom, maximumZoom } = this.options.limits.limits

    if (change.zoom !== undefined) change.zoom = Math.min(maximumZoom ?? Infinity, Math.max(minimumZoom ?? -Infinity, change.zoom))

    // A zoom or a turn while following: around the target where it is now.
    const center = this.options.trackedCenter()

    if (center !== undefined && center !== null) change.center = center

    this.options.placeView(change)
    if (time >= 1) {
      this.animation = null
      settleAnimation(animation, true)
    }
  }
}
