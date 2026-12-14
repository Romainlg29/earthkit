import type { Camera } from 'three'

import type { TwoFingerFrame } from './TouchGestures.js'

/**
 * What moves the camera from pointer input in one view: `EarthViewControls` drives one on the globe and one on the flat
 * map, on for the view shown and off while it morphs. `GlobeController` and `FlatMapController` are the defaults; pass
 * your own for first-person, drone or game cameras. Two-finger touch, the keyboard, box zoom and accessibility stay with
 * `EarthViewControls`. Optional members can be left out: without `applyTwoFingerGesture` the controller gets every touch
 * (with it, the second finger is hidden: a `pointerup` when it lands, a `pointerdown` when one finger is left), and
 * without `panning` a drag never ends a camera follow. See the map-controls skill.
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
