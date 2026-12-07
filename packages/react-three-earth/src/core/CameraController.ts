import type { Camera } from 'three'

import type { TwoFingerFrame } from './TouchGestures.js'

/**
 * What moves the camera from pointer input in one view: `EarthViewControls` drives one on the globe and one on the flat
 * map, turning it on for the view shown and off while the view morphs. `GlobeController` and `FlatMapController` are
 * the defaults; an app passes its own (`new EarthViewControls(earth, { globe: controller })`) for first-person, drone or
 * game cameras.
 *
 * Touch with two fingers, the keyboard, box zoom, cooperative gestures and the map's accessibility stay with
 * `EarthViewControls`, which also ends camera animations and follows on user input. A controller implements the
 * required members and leaves out the optional ones it has no use for: a controller without `applyTwoFingerGesture`
 * gets every touch as it is (no second finger is hidden from it), and one without `panning` never ends a camera follow
 * by dragging. Turn the keyboard off (`controls.keyboard.enabled = false`) when it should not move the camera.
 *
 * With `applyTwoFingerGesture`, the touch gestures hide the second finger from the controller: when it lands, the
 * controller receives a `pointerup` for the first finger, and when one finger is left, a `pointerdown` where it is.
 */
export interface CameraController {
  /**
   * True while the controller may move the camera. `EarthViewControls` sets it every frame: on for the view shown, off
   * for the other one and while the view morphs. Input that arrives while off is ignored.
   */
  enabled: boolean
  /**
   * Called by the controller when user input begins (a press, a wheel step): `EarthViewControls` sets it, to end a
   * running camera animation. Null until then.
   */
  onStart: (() => void) | null
  /** The camera to move. Called before `attach`, and again when the app's camera changes. */
  setCamera(camera: Camera): void
  /** Starts listening to the element's pointer input (and to the window's, for drags that leave it). */
  attach(domElement: HTMLElement): void
  /** Stops listening. `attach` may follow again. */
  detach(): void
  /** Moves the camera for this frame. Called once per frame, before `earth.update`, while the view it belongs to shows. */
  update(deltaSeconds?: number): void
  /** Releases what the controller holds (listeners, GPU resources). It is not used afterwards. */
  dispose(): void

  /** True while a drag pans the map: a drag farther than a tap ends a camera follow (`earth.camera.follow`). */
  readonly panning?: boolean
  /** Drops any motion left from earlier input (a fling, a spin): a key press or a two-finger gesture takes over. */
  stopMotion?(): void
  /** Double-click or double-tap zooms in on that point. Set by `EarthViewControls`, off while a tool holds it. */
  doubleClickZoom?: boolean
  /** Smooths the camera's motion after the pointer lets go. Set by `EarthViewControls.enableDamping`. */
  damping?: boolean
  /** Steepest tilt away from looking straight down, in radians: the keyboard's and the two-finger tilt stop here too. */
  maximumTiltRadians?: number
  /** Applies this frame's two-finger touch gesture (pan, pinch, twist and tilt together). Called before `update`. */
  applyTwoFingerGesture?(gesture: TwoFingerFrame): void
}
