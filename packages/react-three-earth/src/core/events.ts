import type { Camera, Object3DEventMap } from 'three'

import { wrapLongitudeDegrees } from '../view/webMercatorShared.js'
import type { ElevatedTuple } from './geographicTuple.js'
import type { ScreenPosition } from './projection.js'

/**
 * A pointer event on the map, with where it happened on Earth. `click`, `doubleclick`, `contextmenu` and
 * `pointermove` carry it.
 */
export interface EarthPointerEvent {
  /** Where the pointer is, in CSS pixels from the canvas's top-left corner. */
  screen: ScreenPosition
  /**
   * The position under the pointer, on the loaded terrain (`earth.camera.unproject`), or null on sky.
   * Computed when first read, so read it in the listener.
   */
  readonly geographic: ElevatedTuple | null
  /** The DOM event. Call `originalEvent.preventDefault()` to stop the browser's own handling. */
  originalEvent: MouseEvent
}

/**
 * Events an `Earth` dispatches, on top of three's `Object3D` events: `earth.addEventListener('moveend', listener)`, or `useEarthEvent('moveend',
 * listener)` in React. The camera and loading events fire from `earth.update`, at most once per frame, in this order: `movestart`, `zoomstart`,
 * `rotatestart`, `pitchstart`, `move`, `zoom`, `rotate`, `pitch`, `zoomend`, `rotateend`, `pitchend`, `moveend`, `load`, `idle`, then `update`.
 * `framerequest` fires at once, from `earth.requestFrame`. The pointer events (`click`, `doubleclick`, `contextmenu`, `pointermove`, `pointerout`)
 * fire from the DOM once `earth.attachPointerEvents(canvas)` is called; `<Earth>` does it.
 */
export interface EarthEventMap extends Object3DEventMap {
  /**
   * The first time the Earth is idle: the first view is fully loaded and drawn. Fires once, just before
   * the first `idle`.
   */
  load: object
  /**
   * Nothing left to do: the camera is still, no morph runs, no terrain tile or imagery is loading or
   * waiting to be composed, the atmosphere is ready, no plugin is loading and no shader compiles in the
   * background. Fires again after the next change settles.
   */
  idle: object
  /** The camera started moving, from the controls, `earth.camera.jumpTo`, the morph or your own code. */
  movestart: object
  /** The camera moved since the last frame. Fires every frame while it moves. */
  move: object
  /** The camera stopped: the first frame it did not move after moving. */
  moveend: object
  /**
   * The scale at the centre of the screen (ground metres per pixel) started changing. On the globe this is
   * the camera's distance, not `getView().zoom`, which also changes with latitude while panning.
   */
  zoomstart: object
  /** The scale at the centre changed since the last frame. */
  zoom: object
  /** The scale at the centre stopped changing. */
  zoomend: object
  /** The heading started changing. */
  rotatestart: object
  /** The heading changed since the last frame. */
  rotate: object
  /** The heading stopped changing. */
  rotateend: object
  /** The pitch started changing. */
  pitchstart: object
  /** The pitch changed since the last frame. */
  pitch: object
  /** The pitch stopped changing. */
  pitchend: object
  /** A click on the map: pressed and released within 3 pixels (a drag is not a click). */
  click: EarthPointerEvent
  /** A double click on the map. */
  doubleclick: EarthPointerEvent
  /** A right click, or a long press on touch screens. */
  contextmenu: EarthPointerEvent
  /** The pointer moved over the map, dragging or not. */
  pointermove: EarthPointerEvent
  /** The pointer left the map's element (MapLibre's `mouseout`). Layer events use it to end `pointerleave`. */
  pointerout: EarthPointerEvent
  /**
   * The Earth needs a frame although nothing in the scene changed yet, for example after
   * `earth.camera.jumpTo`. Hosts that render on demand (R3F `frameloop="demand"`) call their invalidate;
   * `<Earth>` does it for you.
   */
  framerequest: object
  /**
   * The result of `getAttributions()` may have changed: a source was added or removed, or a style finished
   * loading its metadata. `AttributionControl` follows it.
   */
  attributionchange: object
  /**
   * The end of every `earth.update`: the camera, the morph and the tiles are final for the frame about to be
   * drawn. Anchored elements place themselves here, so they never lag behind the map. Move the camera before
   * `earth.update` (as `EarthControls` does) for anything listening here to see it in the same frame.
   */
  update: object
  /** A plugin's asynchronous `install` rejected; the plugin was removed. */
  pluginerror: { pluginName: string; error: unknown }
}

/**
 * The names of the events an `Earth` emits.
 */
export type EarthEventType = Exclude<keyof EarthEventMap, keyof Object3DEventMap>

/** The parts of the view the `zoom`, `rotate` and `pitch` events follow. */
export interface ViewSample {
  groundMetersPerPixel: number
  headingDegrees: number
  pitchDegrees: number
}

/** What the Earth did this frame, as `EarthEventTracker.update` needs it. */
export interface EarthFrameState {
  /** The camera's pose or the viewport changed since the last frame. */
  cameraMoved: boolean
  /** Something is still loading, composing or morphing. */
  busy: boolean
  /** The view this frame, when the camera moved. Without it, no `zoom`, `rotate` or `pitch` events. */
  view?: ViewSample
  /** The camera controls hold a press: a pause in a drag is not the end of the move. */
  pressHeld?: boolean
}

/** Changes smaller than these are noise, not a zoom, rotation or tilt. */
const ZOOM_CHANGE_THRESHOLD = 1e-5
const ANGLE_CHANGE_THRESHOLD_DEGREES = 1e-4

type ViewQuantity = 'zoom' | 'rotate' | 'pitch'
const VIEW_QUANTITIES: readonly ViewQuantity[] = ['zoom', 'rotate', 'pitch']

/**
 * Turns per-frame state into the `move*`, `load` and `idle` events, in order. Pure bookkeeping, so it can
 * be tested and reused without a renderer.
 *
 * @example
 * ```ts
 * import { EarthEventTracker } from '@earthkit/globe'
 *
 * const tracker = new EarthEventTracker()
 * // Once per frame, with what the frame did; it returns the events to emit, in order
 * const events = tracker.update({ cameraMoved: true, busy: false })
 * console.log(events)
 * ```
 */
export class EarthEventTracker {
  moving = false
  idle = false
  loaded = false
  /** Which of zoom, rotate and pitch are changing. */
  readonly changing: Record<ViewQuantity, boolean> = { zoom: false, rotate: false, pitch: false }

  protected readonly events: EarthEventType[] = []
  protected lastView: ViewSample | null = null

  /** The events to dispatch for this frame, in order. The array is reused by the next call. */
  update({ cameraMoved, busy, view, pressHeld }: EarthFrameState): readonly EarthEventType[] {
    const events = this.events

    events.length = 0
    const changed = this.compareView(view, cameraMoved)

    if (cameraMoved) this.pushMoveEvents(changed)

    // Held until the press ends, so a drag that pauses ends once, on release, with its zoom, rotation and tilt.
    const holding = pressHeld === true && this.moving

    for (let index = 0; index < VIEW_QUANTITIES.length; index++) {
      const quantity = VIEW_QUANTITIES[index]!

      if (holding) {
        this.changing[quantity] ||= changed[quantity]
        continue
      }

      if (this.changing[quantity] && !changed[quantity]) events.push(`${quantity}end`)

      this.changing[quantity] = changed[quantity]
    }

    if (!cameraMoved && this.moving && !holding) {
      this.moving = false
      events.push('moveend')
    }

    if (cameraMoved || busy) this.idle = false
    else if (!this.idle && !holding) this.pushIdleEvents()

    return events
  }

  /** `movestart` and the quantities' starts on the first frame they move, then `move` and the quantities that changed. */
  protected pushMoveEvents(changed: Readonly<Record<ViewQuantity, boolean>>): void {
    const events = this.events

    if (!this.moving) events.push('movestart')

    this.moving = true
    for (let index = 0; index < VIEW_QUANTITIES.length; index++) {
      const quantity = VIEW_QUANTITIES[index]!

      if (changed[quantity] && !this.changing[quantity]) events.push(`${quantity}start`)
    }

    events.push('move')
    for (let index = 0; index < VIEW_QUANTITIES.length; index++) {
      const quantity = VIEW_QUANTITIES[index]!

      if (changed[quantity]) events.push(quantity)
    }
  }

  /** The first still, settled frame: `load` the first time, then `idle`. */
  protected pushIdleEvents(): void {
    this.idle = true
    if (!this.loaded) {
      this.loaded = true
      this.events.push('load')
    }

    this.events.push('idle')
  }

  protected readonly changed: Record<ViewQuantity, boolean> = { zoom: false, rotate: false, pitch: false }

  /** Which quantities changed since the last sample (none when the camera did not move). Keeps the sample. */
  protected compareView(view: ViewSample | undefined, cameraMoved: boolean): Readonly<Record<ViewQuantity, boolean>> {
    const changed = this.changed
    const last = this.lastView

    changed.zoom = changed.rotate = changed.pitch = false
    if (view === undefined) return changed

    if (last !== null && cameraMoved) {
      changed.zoom = Math.abs(Math.log2(view.groundMetersPerPixel / last.groundMetersPerPixel)) > ZOOM_CHANGE_THRESHOLD
      const heading = wrapLongitudeDegrees(view.headingDegrees - last.headingDegrees)

      changed.rotate = Math.abs(heading) > ANGLE_CHANGE_THRESHOLD_DEGREES
      changed.pitch = Math.abs(view.pitchDegrees - last.pitchDegrees) > ANGLE_CHANGE_THRESHOLD_DEGREES
    }

    if (last === null) this.lastView = { ...view }
    else Object.assign(last, view)

    return changed
  }

  /** True until a first view sample is given: `update` wants one even on a frame the camera holds still. */
  get needsViewSample(): boolean {
    return this.lastView === null
  }
}

/** Matrix changes below this share of an element's size are rounding, not motion (6 µm at the Earth's radius). */
const MATRIX_NOISE_RELATIVE = 1e-12

/**
 * Tells whether a camera moved between calls: its world matrix, field of view or the viewport changed.
 * Near and far planes are left out, since the controls refit them every frame.
 *
 * @example
 * ```ts
 * import { CameraMotionDetector } from '@earthkit/globe'
 * import { PerspectiveCamera } from 'three'
 *
 * const camera = new PerspectiveCamera()
 * const detector = new CameraMotionDetector()
 * console.log(detector.update(camera, 800, 600))
 * ```
 */
export class CameraMotionDetector {
  protected readonly lastMatrix = new Float64Array(16)
  protected lastCamera: Camera | null = null
  protected lastFieldOfView = 0
  protected lastZoom = 1
  protected lastWidthPixels = 0
  protected lastHeightPixels = 0

  /**
   * True when the camera differs from the last call. The first call only records it.
   *
   * @hot
   */
  update(camera: Camera, viewportWidthPixels: number, viewportHeightPixels: number): boolean {
    const elements = camera.matrixWorld.elements
    const first = this.lastCamera !== camera
    let moved = this.readFieldOfView(camera) || viewportWidthPixels !== this.lastWidthPixels || viewportHeightPixels !== this.lastHeightPixels

    for (let index = 0; index < 16; index++) {
      const value = elements[index]!

      // A few units in the last place is float noise, not motion: a controller can re-derive the same pose
      // every frame with the last bits flipping, which would hold `idle` back forever.
      if (first || Math.abs(value - this.lastMatrix[index]!) > MATRIX_NOISE_RELATIVE * Math.max(1, Math.abs(value))) {
        moved = true
        // Kept only on a real change, so a slow creep still adds up to one.
        this.lastMatrix[index] = value
      }
    }

    this.lastCamera = camera
    this.lastWidthPixels = viewportWidthPixels
    this.lastHeightPixels = viewportHeightPixels

    return moved && !first
  }

  /**
   * Keeps the camera's field of view and zoom, true when either changed. A perspective camera's are read as fields:
   * a call returning a fraction (`getEffectiveFOV`) boxes it on every frame where the call is not inlined.
   */
  protected readFieldOfView(camera: Camera): boolean {
    const perspective = camera as Camera & { isPerspectiveCamera?: boolean; fov?: number; zoom?: number; getEffectiveFOV?: () => number }
    const usesFields = perspective.isPerspectiveCamera === true
    const fieldOfView = usesFields ? perspective.fov! : (perspective.getEffectiveFOV?.() ?? 0)
    const zoom = usesFields ? perspective.zoom! : 1
    const changed = fieldOfView !== this.lastFieldOfView || zoom !== this.lastZoom

    this.lastFieldOfView = fieldOfView
    this.lastZoom = zoom

    return changed
  }
}
