import { MathUtils, Ray, Vector3, type Camera } from 'three'

import { wrapMercatorXNear } from '../view/webMercator.js'
import { toCartesian, type GeographicBounds } from './camera.js'
import type { ElevatedTuple, GeographicTuple, GroundedTuple } from './geographicTuple.js'
import {
  fromMercatorMeters,
  prefersReducedMotion,
  toMercatorMeters,
  toViewPadding,
  type AnimationOptions,
  type FitBoundsOptions,
  type FlyToOptions,
  type PaddingPixels,
  type ViewPadding,
} from './cameraAnimation.js'
import { constrainView, type CameraLimits, type LimitedView } from './cameraLimits.js'
import { DEFAULT_ORBIT_DEGREES_PER_SECOND, type CameraTarget, type FollowOptions, type OrbitOptions } from './cameraTracking.js'
import type { Earth } from './Earth.js'
import { CameraAnimationPlanner, type AnimationPlan } from './earthCamera/CameraAnimationPlanner.js'
import { CameraAnimator, type AnimationStartOptions } from './earthCamera/CameraAnimator.js'
import { CameraFitter } from './earthCamera/CameraFitter.js'
import { CameraLimitKeeper } from './earthCamera/CameraLimitKeeper.js'
import { CameraRays } from './earthCamera/CameraRays.js'
import { CameraTracker } from './earthCamera/CameraTracker.js'
import { MapViewPlacement, movesCenter } from './earthCamera/MapViewPlacement.js'
import { readScreenBounds, readScreenFootprint } from './earthCamera/screenBounds.js'
import { geographicBoundsOf, isGeographicBounds, type BoundsInput } from './geographicBounds.js'
import { isOccludedByEllipsoid } from './horizon.js'
import { type ProjectedPosition, type ScreenPosition } from './projection.js'
import { focalLengthPixels, zoomToGroundMetersPerPixel, zoomToMercatorMetersPerPixel } from './zoom.js'

/** Where the camera is and looks, the way a map describes it. Returned by `EarthCamera.getView`. */
export interface MapView {
  /**
   * The point at the centre of the screen, as `[longitudeDegrees, latitudeDegrees, heightMeters]`. The height is the
   * terrain's when it is loaded there, otherwise 0.
   */
  center: ElevatedTuple
  /** MapLibre-equivalent zoom (512-pixel tiles) at the centre of the screen. Continuous. */
  zoom: number
  /** Compass direction the camera faces, clockwise from north. */
  headingDegrees: number
  /** Angle below the horizon: -90 looks straight down, 0 at the horizon. */
  pitchDegrees: number
  /** Distance from the camera to the centre point. */
  distanceMeters: number
}

/**
 * What `EarthCamera.jumpTo` changes. Fields left out keep their current value; `zoom` stays the same
 * when only the centre moves. Give `zoom` or `distanceMeters`; when both are given, `zoom` wins. A `center` without
 * a height (or with `'terrain'`) sits on the loaded terrain (0 where none is loaded).
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * earth.camera.jumpTo({ center: [6.86, 45.83], zoom: 12, pitchDegrees: -30 })
 * ```
 */
export type MapViewChange = Partial<Omit<MapView, 'center'>> & { center?: GroundedTuple }

/** A box as given, or the box around GeoJSON or positions. */
const toBounds = (input: GeographicBounds | BoundsInput): GeographicBounds | null => {
  return isGeographicBounds(input) ? input : geographicBoundsOf(input)
}

const cameraPosition = new Vector3()
const scenePoint = new Vector3()
const flatScenePoint = new Vector3()

/**
 * The map-level view of an `Earth`'s camera: centre, zoom, heading and pitch, bounds, and conversions
 * between geographic positions and screen pixels, on the globe and on the flat map. `Earth` creates one
 * (`earth.camera`) and hands it the camera and viewport size in every `update`.
 *
 * On the globe the centre and `unproject` follow the loaded terrain (ellipsoid where none is loaded); on the
 * flat map they follow its relief. While the view morphs, the view closer to its end is used, except by
 * `project`, which follows the morphing ground exactly.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * await earth.camera.flyTo({ center: [139.69, 35.69], zoom: 10, pitchDegrees: 45 })
 * console.log(earth.camera.getView())
 * ```
 */
export class EarthCamera {
  /** The camera the Earth is seen through. Set by every `earth.update`, or with `setCamera`. */
  camera: Camera | null = null
  /** Size of the canvas in CSS pixels. Set by every `earth.update`, or with `setViewportSize`. */
  viewportWidthPixels = 0
  viewportHeightPixels = 0
  /** Space kept clear on each side of the screen. Default: none. Set it with `setPadding`. */
  padding: ViewPadding = toViewPadding(0)
  protected placedView = false
  /** Screen rays and where they meet the terrain, the ellipsoid or the flat map. */
  protected readonly rays: CameraRays
  /** Reads the view from the camera and places the camera for a view. */
  protected readonly placement: MapViewPlacement
  /** The limits (`setLimits`) and the check that keeps the camera inside them. */
  protected readonly limitKeeper: CameraLimitKeeper
  /** Plans the eases and flights (`easeTo`, `flyTo`) within the limits. */
  protected readonly planner: CameraAnimationPlanner
  /** The running animation (`easeTo`, `flyTo` and the rest). */
  protected readonly animator: CameraAnimator
  /** The `follow` or `orbit` holding the camera. */
  protected readonly tracker: CameraTracker
  /** Fits the camera to bounds on screen (`fitBounds`). */
  protected readonly fitter: CameraFitter

  constructor(protected readonly earth: Earth) {
    const requireCamera = () => this.requireCamera()
    const requireViewport = () => this.requireViewport()
    const placeView = (change: MapViewChange) => this.placeView(change)

    this.rays = new CameraRays({ earth, camera: this, requireCamera, requireViewport })
    this.placement = new MapViewPlacement({ earth, camera: this, rays: this.rays, requireCamera, requireViewport })
    this.limitKeeper = new CameraLimitKeeper({ camera: this, requireCamera, readView: followTerrain => this.readView(followTerrain), placeView })
    const distanceToZoom = (distanceMeters: number, latitudeDegrees: number) => this.placement.distanceToZoom(distanceMeters, latitudeDegrees)

    this.planner = new CameraAnimationPlanner({ camera: this, limits: this.limitKeeper, distanceToZoom })
    this.animator = new CameraAnimator({
      earth,
      camera: this,
      limits: this.limitKeeper,
      placeView,
      endTrackingUnless: keeps => this.tracker.endUnless(keeps),
      trackedCenter: () => this.tracker.heldCenter(),
    })
    this.tracker = new CameraTracker({
      earth,
      camera: this,
      limits: this.limitKeeper,
      animator: () => this.animator,
      animate: (options, plan, keeps) => this.animate(options, plan, keeps),
      planFlight: (start, change, options) => this.planner.planFlight(start, change, options),
      placeView,
      readViewAround: (center, target) => this.placement.readAround(center, target),
      distanceToZoom,
    })
    const paddingOffset = () => this.placement.paddingOffset()

    this.fitter = new CameraFitter({ camera: this, rays: this.rays, requireCamera, requireViewport, placeView, paddingOffset })
  }

  /**
   * Bounds the camera stays within (MapLibre's `minZoom`, `maxZoom`, `minPitch`, `maxPitch` and `maxBounds`). Replaces
   * the previous limits; fields left out are unlimited, and `{}` removes every limit. Every way the camera moves
   * keeps to them: the controls, `jumpTo`, the animations (they end inside the limits) and the app's own camera code,
   * which `earth.update` corrects before the frame draws. A camera outside new limits moves inside on the next frame.
   */
  setLimits(limits: CameraLimits): void {
    this.limitKeeper.set(limits)
    this.earth.requestFrame()
  }

  /** True when `setLimits` set at least one limit. */
  get hasLimits(): boolean {
    return this.limitKeeper.active
  }

  /** The limits `setLimits` set, as validated. Read-only: change them with `setLimits`. */
  getLimits(): Readonly<CameraLimits> {
    return this.limitKeeper.limits
  }

  /** The view moved inside the limits: what an animation ends on, or what `jumpTo` would place. */
  constrainView<View extends LimitedView>(view: View): View {
    return constrainView(view, this.limitKeeper.limits)
  }

  /**
   * Moves the camera inside the limits when it left them. `earth.update` calls it every frame, after the animation and
   * before the tiles; it reads the view only on frames where the camera or viewport changed, and not during an
   * animation. Returns true when it moved the camera. A move that crossed a zoom limit is cut short where it reaches the
   * limit, along the camera's own path (a wheel zooming towards the cursor stops there rather than sliding the map);
   * tilt and the centre are held around the centre of the screen.
   *
   * @hot
   */
  applyLimits(): boolean {
    if (!this.limitKeeper.active || !this.ready || this.earth.view.transitioning) return false

    // An animation's plan keeps to the limits, and a follow or an orbit places every frame inside them itself.
    if (this.animator.started || this.tracker.locked) return false

    return this.limitKeeper.apply()
  }

  setCamera(camera: Camera): void {
    this.camera = camera
  }

  setViewportSize(widthPixels: number, heightPixels: number): void {
    this.viewportWidthPixels = widthPixels
    this.viewportHeightPixels = heightPixels
  }

  /** Whether `jumpTo`, an animation or the earth's initial view placed the camera (a style's root view then no longer applies). */
  get hasPlacedView(): boolean {
    return this.placedView
  }

  /** True once there is a perspective camera and a viewport size, so every method can run. */
  get ready(): boolean {
    return (
      (this.camera as { isPerspectiveCamera?: boolean } | null)?.isPerspectiveCamera === true && this.viewportWidthPixels > 0 && this.viewportHeightPixels > 0
    )
  }

  /** True when positions are read on the flat map rather than the globe. */
  get onFlatMap(): boolean {
    return this.earth.view.morph > 0.5
  }

  /**
   * The centre of the screen (of the area `padding` leaves), zoom, heading, pitch and distance. With
   * padding, `distanceMeters` is measured along the camera's axis, so zoom stays the scale at the centre.
   */
  getView(): MapView {
    return this.readView(true)
  }

  /** `getView` on the ellipsoid (the map's plane in 2D), without raycasting the terrain. For the per-frame events. */
  readEllipsoidView(): MapView {
    return this.readView(false)
  }

  /** Ground metres per pixel at the centre for a camera this far away (along its axis): the scale the `zoom` events follow. */
  distanceToGroundMetersPerPixel(distanceMeters: number): number {
    const focalLength = focalLengthPixels(this.requireCamera(), this.requireViewport().height)

    return distanceMeters / focalLength
  }

  /**
   * Moves the camera at once, and stops a running animation. Fields left out keep their current value.
   * Without a height in `center` (or with `'terrain'`), a new centre sits on the loaded terrain (0 where none is loaded). During a morph
   * to the flat map the morph flies the camera itself: jump once `earth.view.transitioning` is false. When
   * the screen centre shows sky, `getView` stands in the horizon point (or the point under the camera), so
   * changing only zoom, heading or pitch re-aims the camera at that point.
   */
  jumpTo(change: MapViewChange): void {
    this.placedView = true
    this.animator.stop()
    // A jump that leaves the centre alone (a zoom, a turn) keeps a follow going, around the target.
    const center = movesCenter(change) ? null : this.tracker.followCenter

    if (center === null) this.tracker.end()

    this.placeView(center === null ? change : { center, ...change })
    // A jump is held around its centre, not cut short along the way.
    this.limitKeeper.invalidate()
    this.applyLimits()
    this.earth.requestFrame()
  }

  /**
   * Space kept clear on each side of the screen, in CSS pixels (MapLibre's `padding`), for example under a
   * side panel: the view's centre, `jumpTo`, the animations and `fitBounds` use the middle of the area it
   * leaves. Changing it does not move the camera; the centre `getView` reports moves instead.
   */
  setPadding(padding: PaddingPixels): void {
    this.padding = toViewPadding(padding)
  }

  /**
   * True while an animation (`easeTo`, `flyTo` and the rest) runs or waits for the camera or a morph. Also during
   * the flight that starts `follow` and `orbit`; not once they hold the target (read `trackingMode`).
   */
  get animating(): boolean {
    return this.animator.running
  }

  /**
   * Stops a running animation where it is (its promise resolves to false), and a `follow` or an `orbit`. `jumpTo`
   * and the start of another animation stop them too, except that a follow keeps going through those that leave
   * the centre alone.
   */
  stop(): void {
    this.animator.stop()
    this.tracker.end()
  }

  /** True while the camera controls hold a press, so `moveend` waits for its release. Written by `EarthViewControls`. */
  pressHeld = false

  /**
   * What the controls call on user input (`<EarthControls>` and `EarthViewControls` do it for you): stops a running
   * animation and an `orbit`. A `follow` keeps going while the user zooms, turns and tilts around the target, and
   * stops when they pan it away (`gesture: 'pan'`). Custom controls call it the same way.
   */
  handleUserInput(gesture: 'pan' | 'other' = 'other'): void {
    this.animator.stop()
    this.tracker.handleUserInput(gesture)
  }

  /** What holds the camera: a `follow`, an `orbit` (including the flight to the target), or null. */
  get trackingMode(): 'follow' | 'orbit' | null {
    return this.tracker.mode
  }

  /**
   * Keeps a moving target at the centre of the screen (of the area `padding` leaves): an `AnchorHtml`, an `Anchor`
   * holding a model, a position object the app mutates, or a function (see `CameraTarget`). The camera first flies
   * there (`options` set the zoom, heading and pitch it arrives at), then follows it every frame, inside the limits.
   * The user can zoom, turn and tilt around the target meanwhile, as can changes that leave the centre alone; panning,
   * `stop` and changes that move the centre end it. Returns a function that ends this follow. With
   * `frameloop="demand"`, move the target with something that asks for a frame (`anchor.setPosition`).
   * @example useEffect(() => camera.follow(anchor, { zoom: 15, pitchDegrees: -60 }), [camera, anchor])
   */
  follow(target: CameraTarget, options: FollowOptions = {}): () => void {
    return this.tracker.start('follow', target, 0, options)
  }

  /**
   * Circles slowly around a point (the centre of the screen when left out), or around a moving target (see
   * `follow`): the camera flies there, then turns at `degreesPerSecond`, keeping its zoom and tilt. Any user
   * input ends it, as do `stop`, `jumpTo` and any animation. Returns a function that ends this orbit.
   * @example const stopOrbit = earth.camera.orbit([6.86, 45.83], { zoom: 12, pitchDegrees: -30 })
   */
  orbit(target?: CameraTarget, options: OrbitOptions = {}): () => void {
    let center: ElevatedTuple | null = null
    // The centre of the screen when the orbit starts (on the first frame before the camera is known).
    const resolved = target ?? (() => (center ??= this.ready ? this.getView().center : null))
    const reduceMotion = options.essential !== true && prefersReducedMotion()

    return this.tracker.start('orbit', resolved, reduceMotion ? 0 : (options.degreesPerSecond ?? DEFAULT_ORBIT_DEGREES_PER_SECOND), options)
  }

  /**
   * Animates to a view along a straight line: centre, zoom, heading and pitch change together. Resolves to
   * true at the end, false when stopped (`stop`, `jumpTo`, another animation, user input or a morph).
   */
  easeTo(change: MapViewChange, options: AnimationOptions = {}): Promise<boolean> {
    return this.animate(options, start => this.planner.planEase(start, change, options), { keepsFollow: !movesCenter(change) })
  }

  /**
   * Flies to a view, zooming out and back in along the way like MapLibre's `flyTo` (van Wijk and Nuij):
   * the duration follows the distance (`speed`, `screenSpeed`) unless `durationSeconds` is given. Resolves
   * like `easeTo`.
   */
  flyTo(change: MapViewChange, options: FlyToOptions = {}): Promise<boolean> {
    return this.animate(options, start => this.planner.planFlight(start, change, options), { keepsFollow: !movesCenter(change) })
  }

  /** Eases to a zoom, keeping the centre, heading and pitch. */
  zoomTo(zoom: number, options?: AnimationOptions): Promise<boolean> {
    return this.easeTo({ zoom }, options)
  }

  /** Eases to a heading (clockwise from north), the short way round. */
  rotateTo(headingDegrees: number, options?: AnimationOptions): Promise<boolean> {
    return this.easeTo({ headingDegrees }, options)
  }

  /** Eases the heading back to north. */
  resetNorth(options?: AnimationOptions): Promise<boolean> {
    return this.rotateTo(0, options)
  }

  /** Eases to north, looking straight down. */
  resetNorthPitch(options?: AnimationOptions): Promise<boolean> {
    return this.easeTo({ headingDegrees: 0, pitchDegrees: -90 }, options)
  }

  /** Eases the centre to a position, keeping zoom, heading and pitch. */
  panTo(position: GroundedTuple, options?: AnimationOptions): Promise<boolean> {
    return this.easeTo({ center: position }, options)
  }

  /**
   * Eases the centre by a screen offset, in CSS pixels: the point that shows `offset` away from the centre
   * becomes the centre (positive x right, positive y down).
   */
  panBy(offset: ScreenPosition, options?: AnimationOptions): Promise<boolean> {
    if (!this.ready) return Promise.resolve(false)

    const { width, height } = this.requireViewport()
    const { rightPixels, downPixels } = this.placement.paddingOffset()
    const under = this.unproject({ xPixels: width / 2 + rightPixels + offset.xPixels, yPixels: height / 2 + downPixels + offset.yPixels })

    if (under !== null) return this.panTo(under, options)

    // Sky there: move along the map, seen from above with the current heading.
    const view = this.getView()
    const heading = MathUtils.degToRad(view.headingDegrees)
    const metersPerPixel = zoomToMercatorMetersPerPixel(view.zoom)
    const center = toMercatorMeters(view.center[0], view.center[1])
    const upward = -offset.yPixels
    const eastward = (offset.xPixels * Math.cos(heading) + upward * Math.sin(heading)) * metersPerPixel
    const northward = (-offset.xPixels * Math.sin(heading) + upward * Math.cos(heading)) * metersPerPixel

    return this.panTo(fromMercatorMeters(center.xMeters + eastward, center.yMeters + northward), options)
  }

  /**
   * The view that shows a longitude-latitude box inside the screen, less `padding` and `options.paddingPixels`:
   * centre, zoom, heading and pitch, for `jumpTo`, `easeTo` or `flyTo`. Fitted on screen, for the globe's curvature
   * and tilted views too (a box starting past the horizon zooms out until all of it shows). Takes a box, or GeoJSON
   * and lists of positions (see `geographicBoundsOf`). Null before the first frame, when the padding leaves no room
   * (a warning says so), or when the input holds no coordinate.
   */
  cameraForBounds(input: GeographicBounds | BoundsInput, options: FitBoundsOptions = {}): MapViewChange | null {
    if (!this.ready) return null

    const bounds = toBounds(input)

    return bounds === null ? null : this.fitter.fit(bounds, options)
  }

  /**
   * Animates to the view that shows a longitude-latitude box (see `cameraForBounds`): flies, or eases with
   * `linear: true`. Resolves like `easeTo`, and to false at once when the box cannot fit. Takes a box, or
   * GeoJSON and lists of positions to frame (see `geographicBoundsOf`).
   * @example earth.camera.fitBounds(flights.map(flight => [flight.lon, flight.lat]), { paddingPixels: 40, maximumZoom: 12 })
   */
  fitBounds(input: GeographicBounds | BoundsInput, options: FitBoundsOptions = {}): Promise<boolean> {
    const bounds = toBounds(input)

    if (bounds === null) return Promise.resolve(false)

    const plan = (start: MapView, change: MapViewChange) =>
      options.linear === true ? this.planner.planEase(start, change, options) : this.planner.planFlight(start, change, options)

    if (!this.ready) {
      // Before the first frame: fit once the camera is known.
      return this.animate(options, start => {
        const change = this.cameraForBounds(bounds, options)

        return change === null ? null : plan(start, change)
      })
    }

    const change = this.cameraForBounds(bounds, options)

    if (change === null) return Promise.resolve(false)

    return options.linear === true ? this.easeTo(change, options) : this.flyTo(change, options)
  }

  /**
   * Advances the running animation by `deltaSeconds`. `earth.update` calls it before choosing tiles.
   * Returns true while an animation still needs frames.
   *
   * @hot
   */
  advanceAnimation(deltaSeconds: number): boolean {
    const animating = this.animator.step(deltaSeconds)
    // After the animation, so a follow that just arrived holds the target from this frame on.
    const tracking = this.tracker.step(deltaSeconds)

    return animating || tracking
  }

  /**
   * `jumpTo` without stopping an animation that waits for the first frame: `earth.update` applies
   * `initialView` with it, so an animation called at mount starts from the initial view.
   */
  jumpToInitialView(change: MapViewChange): void {
    this.placedView = true
    this.placeView(change)
    this.earth.requestFrame()
  }

  /** Ground metres one CSS pixel spans at the centre of the screen. */
  getGroundResolutionMetersPerPixel(): number {
    const { zoom, center } = this.getView()

    return zoomToGroundMetersPerPixel(zoom, center[1])
  }

  /**
   * The longitude-latitude box around what the screen shows, on the ellipsoid (the map's plane in 2D),
   * from points along the screen's edges. Where an edge goes from ground to sky, the box reaches the
   * horizon, and on the globe the horizon's visible part bounds it too. It crosses the antimeridian when
   * `westDegrees > eastDegrees`, and spans every longitude when a pole is in view.
   */
  getBounds(): GeographicBounds {
    return readScreenBounds({ camera: this, rays: this.rays, requireCamera: () => this.requireCamera(), requireViewport: () => this.requireViewport() })
  }

  /**
   * The outline of the ground on screen as positions in order, on the ellipsoid (the map's plane in 2D): four sides when the
   * camera looks down, cut at the horizon when it looks up, the horizon's circle when the whole globe shows. For an overview
   * map. Empty where only sky shows.
   */
  getFootprint(): GeographicTuple[] {
    return readScreenFootprint({
      camera: this,
      rays: this.rays,
      requireCamera: () => this.requireCamera(),
      requireViewport: () => this.requireViewport(),
    })
  }

  /**
   * Where a geographic position (`[longitudeDegrees, latitudeDegrees, heightMeters?]`) appears on the screen, in CSS
   * pixels from the canvas's top-left corner, into `target` (a new object when left out). `visible` is false behind the
   * camera, outside the viewport or beyond the globe's horizon (terrain does not hide points). Follows the ground
   * through the morph.
   */
  project(position: GeographicTuple, target?: ProjectedPosition): ProjectedPosition {
    const projected = target ?? { xPixels: 0, yPixels: 0, visible: false }
    const camera = this.requireCamera()
    const point = this.toScenePosition(position, scenePoint)
    const { inFront, inViewport } = this.rays.toScreen(point, projected, camera)
    const behindHorizon = !this.onFlatMap && isOccludedByEllipsoid(cameraPosition.setFromMatrixPosition(camera.matrixWorld), point)

    projected.visible = inFront && inViewport && !behindHorizon

    return projected
  }

  /**
   * The geographic position `[longitudeDegrees, latitudeDegrees, heightMeters]` under a screen point (CSS pixels from
   * the canvas's top-left corner), on the loaded terrain or a tileset that counts as ground, or on the ellipsoid (the map's plane in 2D) where none is
   * loaded. Null when the point shows sky.
   */
  unproject(screen: ScreenPosition): ElevatedTuple | null {
    return this.rays.unproject(screen)
  }

  /** The ray in the scene from the camera through a screen point (CSS pixels from the canvas's top-left corner), into `target`. */
  screenRay({ xPixels, yPixels }: ScreenPosition, target = new Ray()): Ray {
    return this.rays.setScreenRay(xPixels, yPixels, target)
  }

  /**
   * How far the loaded terrain is under a screen point, in metres, tilesets left out. Null where none is loaded, and
   * on sky.
   */
  distanceToTerrain(screen: ScreenPosition): number | null {
    return this.rays.distanceToTerrain(screen)
  }

  /**
   * Ellipsoidal height of the loaded terrain at a position, in metres, at the level of detail loaded there.
   * The top of a tileset that counts as ground (`Tileset.ground`) where one stands. Null where no tile is loaded.
   */
  queryTerrainElevation(position: GroundedTuple): number | null {
    return this.rays.queryTerrainElevation(position)
  }

  /** The scene position of a geographic position: on the globe, the flat map, or in between during the morph. */
  toScenePosition(position: GeographicTuple, target = new Vector3()): Vector3 {
    toCartesian(position, target)
    const view = this.earth.view
    const morph = view.morph

    if (morph === 0) return target

    const latitude = MathUtils.degToRad(position[1])
    const flat = view.geodeticToFlat(MathUtils.degToRad(position[0]), latitude, position[2] ?? 0, flatScenePoint)

    // The copy of the world nearest the camera on the flat map (the anchor's during the morph).
    flat.x = wrapMercatorXNear(flat.x, view.worldCopyReferenceXMeters)

    return target.lerp(flat.applyMatrix4(view.flatToEarth), morph)
  }

  /** `getView`, on the ellipsoid (the map's plane in 2D) when `followTerrain` is false: no terrain raycast. */
  protected readView(followTerrain: boolean): MapView {
    return this.placement.read(followTerrain)
  }

  /** `jumpTo` without stopping animations or asking for a frame: what each animation frame calls. */
  protected placeView(change: MapViewChange): void {
    this.placement.place(change)
  }

  /**
   * Starts an animation. `keepsFollow`: it leaves the centre alone, so a follow keeps the target centred through it.
   * `keepsTracking`: a follow's or an orbit's own flight. `settled` runs as it ends, before the promise settles.
   */
  protected animate(options: AnimationOptions, plan: (start: MapView) => AnimationPlan | null, keeps: AnimationStartOptions = {}): Promise<boolean> {
    this.placedView = true

    return this.animator.start(options, plan, keeps)
  }

  protected requireCamera(): Camera {
    if (this.camera === null) {
      throw new Error('EarthCamera: no camera yet. It is set by the first earth.update(camera, renderer); before that, call earth.camera.setCamera(camera).')
    }

    this.camera.updateMatrixWorld()

    return this.camera
  }

  protected requireViewport(): { width: number; height: number } {
    if (this.viewportWidthPixels <= 0 || this.viewportHeightPixels <= 0) {
      throw new Error(
        'EarthCamera: no viewport size yet. It is set by the first earth.update(camera, renderer); before that, call earth.camera.setViewportSize(width, height).',
      )
    }

    return { width: this.viewportWidthPixels, height: this.viewportHeightPixels }
  }
}
