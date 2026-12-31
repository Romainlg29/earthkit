import { MathUtils, type Camera } from 'three'

import { BoxZoom } from './BoxZoom.js'
import type { CameraController } from './CameraController.js'
import { CooperativeGestures } from './CooperativeGestures.js'
import type { Earth } from './Earth.js'
import { FlatMapController, fitClippingPlanes } from './FlatMapController.js'
import { GlobeController } from './GlobeController.js'
import { KeyboardControls } from './KeyboardControls.js'
import { TouchGestures } from './TouchGestures.js'

/** A press that moves less than this is a tap or a click (the controllers may enter their drag state on the press itself). */
const DRAG_TOLERANCE_PIXELS = 3

/** The controllers `EarthViewControls` drives; either left out is the default one. */
export interface EarthViewControlsOptions<Globe extends CameraController = GlobeController, FlatMap extends CameraController = FlatMapController> {
  /** Moves the camera on the globe. Default: a `GlobeController`. */
  globe?: Globe
  /** Moves the camera on the flat map. Default: a `FlatMapController`. */
  flatMap?: FlatMap
}

/**
 * Hands the camera between a controller on the globe and one on the flat map, following `earth.view`: input goes to the
 * controller of the view shown, is ignored while the view morphs, and stops a running camera animation. Two-finger touch,
 * the keyboard, box zoom and cooperative gestures work over any controller. `<EarthControls>` uses it; vanilla apps call
 * `update` once per frame, before `earth.update`. The controllers default to `GlobeController` and `FlatMapController`;
 * `dispose` disposes both, so give each controller to one `EarthViewControls`, which also sets their `onStart`.
 *
 * @example
 * ```ts
 * import { EarthViewControls, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const canvas: HTMLCanvasElement
 *
 * const controls = new EarthViewControls(earth)
 * controls.attach(canvas)
 * // Once per frame, before `earth.update`
 * controls.update(1 / 60)
 * ```
 */
export class EarthViewControls<Globe extends CameraController = GlobeController, FlatMap extends CameraController = FlatMapController> {
  /** Moves the camera on the globe. */
  readonly globe: Globe
  /** Moves the camera on the flat map. */
  readonly flatMap: FlatMap
  /** Two-finger touch gestures (pan, pinch, twist and tilt together), like Apple Maps. */
  readonly touchGestures = new TouchGestures()
  /** Arrows, `+` / `-` and `Shift` + arrows while the map has focus, like MapLibre. */
  readonly keyboard: KeyboardControls
  /** `Shift` + drag zooms to the box drawn, like MapLibre. */
  readonly boxZoom: BoxZoom
  /** For a map inside a scrolling page: `Ctrl` + wheel and two fingers move the map. Off by default. */
  readonly cooperativeGestures = new CooperativeGestures()
  protected camera: Camera | null = null
  protected mapLabel = 'Map'
  protected doubleClickZoomEnabled = true
  protected domElement: HTMLElement | null = null
  /** Where the last press on the map started, in client pixels: a drag farther than a tap from it ends a follow. */
  protected pressPosition: { xPixels: number; yPixels: number } | null = null
  /** Whether a pointer is down on the map, so moves anywhere on the window ask for frames. */
  protected pointerPressed = false
  /** The element's accessibility attributes before `attach`, put back by `detach`. */
  protected savedAttributes = new Map<string, string | null>()

  constructor(
    protected readonly earth: Earth,
    options: EarthViewControlsOptions<Globe, FlatMap> = {},
  ) {
    this.globe = options.globe ?? (new GlobeController(earth) as CameraController as Globe)
    this.flatMap = options.flatMap ?? (new FlatMapController(earth) as CameraController as FlatMap)
    this.keyboard = new KeyboardControls(earth)
    this.boxZoom = new BoxZoom(earth)
    // User input takes over from a running camera animation (`earth.camera.flyTo` and the rest) and an orbit; a
    // follow keeps going until a drag pans the map (`handlePointerMove`).
    const stopAnimation = () => earth.camera.handleUserInput()

    this.globe.onStart = stopAnimation
    this.flatMap.onStart = stopAnimation
    this.touchGestures.onStart = () => {
      stopAnimation()
      // A second finger makes the press a pinch, which belongs to the map. The gestures hide that finger from
      // later window listeners, so they end a plugin's press here, before the first finger's lift reaches it.
      earth.interactions.cancelTouch()
    }
    // A key press replaces the fling of the last drag (the press starts its own animation).
    this.keyboard.onEnabledChange = this.boxZoom.onEnabledChange = this.cooperativeGestures.onEnabledChange = this.syncStore
    this.keyboard.onStart = () => {
      this.globe.stopMotion?.()
      this.flatMap.stopMotion?.()
    }
  }

  setCamera(camera: Camera): void {
    this.camera = camera
    this.globe.setCamera(camera)
    this.flatMap.setCamera(camera)
  }

  /**
   * Listens to the element's mouse, touch and keyboard input, and makes it the map for assistive technology:
   * in the tab order (`tabindex="0"`), `role="region"`, named by `label`.
   */
  attach(domElement: HTMLElement): void {
    if (this.domElement !== null) this.detach()

    this.domElement = domElement
    this.describe(domElement)
    domElement.addEventListener('pointerdown', this.handlePointerDown, { capture: true })
    // On the window, as the controllers follow a drag that leaves the element.
    window.addEventListener('pointermove', this.handlePointerMove)
    // In the capture phase, so a control or an overlay that stops the release cannot leave the press held.
    window.addEventListener('pointerup', this.handlePointerUp, { capture: true })
    window.addEventListener('pointercancel', this.handlePointerUp, { capture: true })
    // Input moves the camera in the next frame, which `frameloop="demand"` draws only when asked for.
    domElement.addEventListener('pointermove', this.handleHover, { passive: true })
    domElement.addEventListener('wheel', this.handleInput, { capture: true, passive: true })
    domElement.addEventListener('keydown', this.handleInput, { capture: true })
    domElement.addEventListener('touchmove', this.handleInput, { capture: true, passive: true })
    // First, so the gestures see each touch before the controllers do.
    this.touchGestures.attach(domElement)
    this.globe.attach(domElement)
    this.flatMap.attach(domElement)
    this.keyboard.attach(domElement)
    // Their capture listeners on the element run before the controllers' own, whatever the order. Cooperative
    // gestures come last, to set `touch-action` over the controllers' 'none'.
    this.boxZoom.attach(domElement)
    this.cooperativeGestures.attach(domElement)
    this.syncStore()
  }

  detach(): void {
    if (this.domElement !== null) {
      this.domElement.removeEventListener('pointerdown', this.handlePointerDown, { capture: true })
      window.removeEventListener('pointermove', this.handlePointerMove)
      window.removeEventListener('pointerup', this.handlePointerUp, { capture: true })
      this.domElement.removeEventListener('pointermove', this.handleHover)
      window.removeEventListener('pointercancel', this.handlePointerUp, { capture: true })
      this.domElement.removeEventListener('wheel', this.handleInput, { capture: true })
      this.domElement.removeEventListener('keydown', this.handleInput, { capture: true })
      this.domElement.removeEventListener('touchmove', this.handleInput, { capture: true })
    }

    this.pressPosition = null
    this.releasePointer()
    this.earth.camera.pressHeld = false
    this.touchGestures.detach()
    // In the reverse order of `attach`, so the element's own `touch-action` is the one put back last.
    this.flatMap.detach()
    this.globe.detach()
    this.keyboard.detach()
    this.boxZoom.detach()
    this.cooperativeGestures.detach()
    const domElement = this.domElement

    this.domElement = null
    this.syncStore()
    if (domElement === null) return

    for (const [name, value] of this.savedAttributes) {
      if (value === null) domElement.removeAttribute(name)
      else domElement.setAttribute(name, value)
    }

    this.savedAttributes.clear()
  }

  protected readonly handlePointerDown = (event: { clientX: number; clientY: number }): void => {
    this.pressPosition = { xPixels: event.clientX, yPixels: event.clientY }
    this.pointerPressed = true
    this.earth.requestFrame()
  }

  /** Asks for a frame on input over the map, so the controllers move the camera with `frameloop="demand"` too. */
  protected readonly handleInput = (): void => {
    this.earth.requestFrame()
  }

  /** A move with a button held asks for a frame; a hover does not, so a still map under the pointer draws nothing. */
  protected readonly handleHover = (event: { buttons: number }): void => {
    if (event.buttons !== 0) this.earth.requestFrame()
  }

  /** A mouse or one-finger drag that pans the map ends a follow; a tap, a double tap, a zoom or a turn does not. */
  protected readonly handlePointerMove = (event: { clientX: number; clientY: number; buttons: number }): void => {
    const press = this.pressPosition

    // A drag that left the element still moves the camera; a release outside it (no pointerup here) ends the press.
    if (event.buttons === 0) this.releasePointer()
    else if (this.pointerPressed) this.earth.requestFrame()

    if (press === null || this.earth.camera.trackingMode !== 'follow') return

    if (this.globe.panning !== true && this.flatMap.panning !== true) return

    if (Math.hypot(event.clientX - press.xPixels, event.clientY - press.yPixels) <= DRAG_TOLERANCE_PIXELS) return

    this.pressPosition = null
    this.earth.camera.handleUserInput('pan')
  }

  protected readonly handlePointerUp = (): void => {
    this.releasePointer()
    this.pressPosition = null
  }

  /** Ends the press, with a frame that tells whether the camera stopped (`moveend`). */
  protected releasePointer(): void {
    if (this.pointerPressed) this.earth.requestFrame()

    this.pointerPressed = false
  }

  /**
   * What screen readers call the map: the `aria-label` of the element the controls attach to (with
   * `role="region"`). Default: "Map". Changing it while attached renames the map without detaching, so focus and
   * gestures in progress are kept.
   */
  get label(): string {
    return this.mapLabel
  }

  set label(value: string) {
    this.mapLabel = value
    this.domElement?.setAttribute('aria-label', value)
  }

  /**
   * Mirrors the features into `earth.controlsStore` while attached, and clears them on `detach` (only when this
   * instance is the one shown, so a new controls attached first is not wiped by the old one's detach).
   */
  protected readonly syncStore = (): void => {
    const { controlsStore } = this.earth
    const attached = this.domElement !== null

    if (!attached && controlsStore.getState().instance !== this) return

    controlsStore.setState(
      attached
        ? {
            instance: this,
            keyboard: this.keyboard.enabled,
            boxZoom: this.boxZoom.enabled,
            doubleClickZoom: this.doubleClickZoomEnabled,
            cooperativeGestures: this.cooperativeGestures.enabled,
          }
        : { instance: null, keyboard: false, boxZoom: false, doubleClickZoom: false, cooperativeGestures: false },
    )
  }

  /** Sets the map's accessibility attributes, keeping the element's own values to put back on `detach`. */
  protected describe(domElement: HTMLElement): void {
    const attributes: Record<string, string> = { tabindex: '0', role: 'region', 'aria-label': this.mapLabel }

    for (const [name, value] of Object.entries(attributes)) {
      // An app's own `tabindex` (for example -1, to keep the map out of the tab order) wins
      if (name === 'tabindex' && domElement.hasAttribute('tabindex')) continue

      this.savedAttributes.set(name, domElement.getAttribute(name))
      domElement.setAttribute(name, value)
    }
  }

  /** Smooths the camera's motion after the pointer lets go, on both controllers (their `damping`). */
  get enableDamping(): boolean {
    return this.globe.damping === true
  }

  set enableDamping(value: boolean) {
    this.globe.damping = value
    this.flatMap.damping = value
  }

  /**
   * Double-click or double-tap zooms in on that point. Default: true. Off anyway while a tool holds it
   * (`earth.interactions.holdDoubleClickZoom`).
   */
  set doubleClickZoom(value: boolean) {
    this.doubleClickZoomEnabled = value
    this.syncStore()
    const allowed = value && this.earth.interactions.doubleClickZoomAllowed

    this.globe.doubleClickZoom = allowed
    this.flatMap.doubleClickZoom = allowed
  }

  get doubleClickZoom(): boolean {
    return this.doubleClickZoomEnabled
  }

  update(deltaSeconds?: number): void {
    const { earth, globe, flatMap } = this
    const view = earth.view
    const onGlobe = view.mode === '3d' && !view.transitioning
    const onFlatMap = view.mode === '2d' && !view.transitioning

    globe.enabled = onGlobe
    flatMap.enabled = onFlatMap
    // A pinch counts: the gestures end the first finger's press when the second lands.
    earth.camera.pressHeld = this.pointerPressed || this.touchGestures.active
    const doubleClickZoom = this.doubleClickZoomEnabled && earth.interactions.doubleClickZoomAllowed

    globe.doubleClickZoom = doubleClickZoom
    flatMap.doubleClickZoom = doubleClickZoom
    this.updateGestureLimits(onGlobe, onFlatMap)
    // Taken every frame, so finger travel during a view transition is dropped rather than applied after it.
    const gesture = this.touchGestures.takeFrame()

    if (onGlobe || onFlatMap) {
      const controller = onGlobe ? globe : flatMap

      if (gesture !== null) controller.applyTwoFingerGesture?.(gesture)

      controller.update(deltaSeconds)

      return
    }

    // Mid-morph, keep the whole map and globe between the clipping planes.
    const camera = this.camera as (Camera & { near: number; far: number }) | null

    if (camera !== null && 'near' in camera) fitClippingPlanes(camera, camera.position.distanceTo(view.anchorPosition))
  }

  /** Two-finger tilt and gestures for the controller shown, and the keyboard's tilt within the camera's limits. */
  protected updateGestureLimits(onGlobe: boolean, onFlatMap: boolean): void {
    const { earth, globe, flatMap } = this

    this.touchGestures.tiltEnabled = onGlobe || (flatMap.maximumTiltRadians ?? 0) > 0
    // A controller without two-finger gestures gets every touch as it is, its own pinch included.
    const shown = earth.view.mode === '3d' ? globe : flatMap

    this.touchGestures.enabled = shown.applyTwoFingerGesture !== undefined
    // The camera's tilt limit, when tighter, stops a key press or a two-finger tilt there too.
    const { minimumTiltDegrees = 0, maximumTiltDegrees = 90 } = earth.camera.getLimits()
    const ownTiltRadians = (onFlatMap ? flatMap.maximumTiltRadians : globe.maximumTiltRadians) ?? Math.PI / 2

    this.keyboard.maximumTiltDegrees = Math.max(minimumTiltDegrees, Math.min(maximumTiltDegrees, MathUtils.radToDeg(ownTiltRadians)))
  }

  dispose(): void {
    this.detach()
    this.globe.dispose()
    this.flatMap.dispose()
  }
}
