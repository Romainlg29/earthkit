import { use, useLayoutEffect } from 'react'

import { DEFAULT_COOPERATIVE_GESTURES_LOCALE, type CooperativeGesturesOptions } from '../core/CooperativeGestures.js'
import { DEFAULT_KEYBOARD_OPTIONS, type KeyboardControlsOptions } from '../core/KeyboardControls.js'
import type { CameraController } from '../core/CameraController.js'
import type { EarthViewControls } from '../core/EarthViewControls.js'
import { EarthControlsContext } from './context.js'

const useEarthViewControls = (part: string): EarthViewControls<CameraController, CameraController> => {
  const controls = use(EarthControlsContext)
  if (controls === null) throw new Error(`<${part}> must sit inside <EarthControls>.`)
  return controls
}

/**
 * Moves the camera with the keyboard while the map has focus: arrows pan, `+` / `-` zoom, `Shift` + arrows turn and tilt.
 * On while mounted. The props change the steps; each is read on its own, so an inline object costs nothing.
 * @example
 * <EarthControls><EarthControlsKeyboard panStepPixels={60} zoomStep={0.5} /></EarthControls>
 */
export const EarthControlsKeyboard = (options: KeyboardControlsOptions) => {
  const controls = useEarthViewControls('EarthControlsKeyboard')
  const { panStepPixels, zoomStep, rotateStepDegrees, pitchStepDegrees, durationSeconds } = { ...DEFAULT_KEYBOARD_OPTIONS, ...options }
  useLayoutEffect(() => {
    const { keyboard } = controls
    keyboard.setOptions({ panStepPixels, zoomStep, rotateStepDegrees, pitchStepDegrees, durationSeconds })
    keyboard.enabled = true
    return () => {
      keyboard.enabled = false
    }
  }, [controls, panStepPixels, zoomStep, rotateStepDegrees, pitchStepDegrees, durationSeconds])
  return null
}

/**
 * `Shift` + drag zooms to the box drawn (rotate with the right button). On while mounted.
 * @example
 * <EarthControls><EarthControlsBoxZoom /></EarthControls>
 */
export const EarthControlsBoxZoom = () => {
  const controls = useEarthViewControls('EarthControlsBoxZoom')
  useLayoutEffect(() => {
    controls.boxZoom.enabled = true
    return () => {
      controls.boxZoom.enabled = false
    }
  }, [controls])
  return null
}

/**
 * Double-click or double-tap zooms in on that point. On while mounted.
 * @example
 * <EarthControls><EarthControlsDoubleClickZoom /></EarthControls>
 */
export const EarthControlsDoubleClickZoom = () => {
  const controls = useEarthViewControls('EarthControlsDoubleClickZoom')
  useLayoutEffect(() => {
    controls.doubleClickZoom = true
    return () => {
      controls.doubleClickZoom = false
    }
  }, [controls])
  return null
}

/**
 * For a map inside a scrolling page, as MapLibre's: the wheel zooms only with `Ctrl` (`⌘` on Apple systems), and one
 * finger scrolls the page while two move the map, with a hint over the map. On while mounted; `locale` changes the hints.
 * @example
 * <EarthControls>
 *   <EarthControlsDefaults />
 *   <EarthControlsCooperativeGestures locale={{ touch: 'Deux doigts pour déplacer la carte' }} />
 * </EarthControls>
 */
export const EarthControlsCooperativeGestures = ({ locale, hintDurationSeconds = 1.5 }: CooperativeGesturesOptions) => {
  const controls = useEarthViewControls('EarthControlsCooperativeGestures')
  const { wheel, wheelApple, touch } = { ...DEFAULT_COOPERATIVE_GESTURES_LOCALE, ...locale }
  useLayoutEffect(() => {
    const { cooperativeGestures } = controls
    cooperativeGestures.setLocale({ wheel, wheelApple, touch })
    cooperativeGestures.hintDurationSeconds = hintDurationSeconds
    cooperativeGestures.enabled = true
    return () => {
      cooperativeGestures.enabled = false
    }
  }, [controls, wheel, wheelApple, touch, hintDurationSeconds])
  return null
}

/**
 * The features a map has by default: `EarthControlsKeyboard`, `EarthControlsBoxZoom` and `EarthControlsDoubleClickZoom`.
 * `<EarthControls>` mounts it when it has no children; mount it yourself next to the parts you add.
 * @example
 * <EarthControls><EarthControlsDefaults /><EarthControlsCooperativeGestures /></EarthControls>
 */
export const EarthControlsDefaults = () => (
  <>
    <EarthControlsKeyboard />
    <EarthControlsBoxZoom />
    <EarthControlsDoubleClickZoom />
  </>
)
