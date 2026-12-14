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

const claims = new WeakMap<object, Map<string, number>>()

/**
 * Turns a feature on while at least one part claims it, so two parts for one feature (`EarthControlsDefaults` and an
 * `EarthControlsKeyboard` with options) never switch it off when one of them unmounts or changes.
 */
const useFeatureClaim = (controls: object, feature: string, turn: (on: boolean) => void, dependencies: readonly unknown[]) => {
  useLayoutEffect(() => {
    const counts = claims.get(controls) ?? new Map<string, number>()

    claims.set(controls, counts)
    const count = (counts.get(feature) ?? 0) + 1

    counts.set(feature, count)
    turn(true)

    return () => {
      const remaining = (counts.get(feature) ?? 1) - 1

      counts.set(feature, remaining)
      if (remaining === 0) turn(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `turn` is rebuilt each render; the caller lists what it reads
  }, [controls, feature, ...dependencies])
}

/**
 * Moves the camera with the keyboard while the map has focus: arrows pan, `+` / `-` zoom, `Shift` + arrows turn and tilt.
 * On while mounted; two parts for the same feature keep it on until both unmount. The props change the steps; each is read on its own, so an inline object costs nothing.
 * @example
 * ```tsx
 * import { EarthControls, EarthControlsKeyboard } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <EarthControls><EarthControlsKeyboard panStepPixels={60} zoomStep={0.5} /></EarthControls>
 * )
 * ```
 */
export const EarthControlsKeyboard = (options: KeyboardControlsOptions) => {
  const controls = useEarthViewControls('EarthControlsKeyboard')
  const { panStepPixels, zoomStep, rotateStepDegrees, pitchStepDegrees, durationSeconds } = { ...DEFAULT_KEYBOARD_OPTIONS, ...options }

  useFeatureClaim(
    controls,
    'keyboard',
    on => {
      if (on) controls.keyboard.setOptions({ panStepPixels, zoomStep, rotateStepDegrees, pitchStepDegrees, durationSeconds })

      controls.keyboard.enabled = on
    },
    [panStepPixels, zoomStep, rotateStepDegrees, pitchStepDegrees, durationSeconds],
  )

  return null
}

/**
 * `Shift` + drag zooms to the box drawn (rotate with the right button). On while mounted.
 * @example
 * ```tsx
 * import { EarthControls, EarthControlsBoxZoom } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <EarthControls><EarthControlsBoxZoom /></EarthControls>
 * )
 * ```
 */
export const EarthControlsBoxZoom = () => {
  const controls = useEarthViewControls('EarthControlsBoxZoom')

  useFeatureClaim(controls, 'boxZoom', on => (controls.boxZoom.enabled = on), [])

  return null
}

/**
 * Double-click or double-tap zooms in on that point. On while mounted.
 * @example
 * ```tsx
 * import { EarthControls, EarthControlsDoubleClickZoom } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <EarthControls><EarthControlsDoubleClickZoom /></EarthControls>
 * )
 * ```
 */
export const EarthControlsDoubleClickZoom = () => {
  const controls = useEarthViewControls('EarthControlsDoubleClickZoom')

  useFeatureClaim(controls, 'doubleClickZoom', on => (controls.doubleClickZoom = on), [])

  return null
}

/**
 * For a map inside a scrolling page, as MapLibre's: the wheel zooms only with `Ctrl` (`⌘` on Apple systems), and one
 * finger scrolls the page while two move the map, with a hint over the map. On while mounted; `locale` changes the hints.
 * @example
 * ```tsx
 * import { EarthControls, EarthControlsCooperativeGestures, EarthControlsDefaults } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <EarthControls>
 *     <EarthControlsDefaults />
 *     <EarthControlsCooperativeGestures locale={{ touch: 'Deux doigts pour déplacer la carte' }} />
 *   </EarthControls>
 * )
 * ```
 */
export const EarthControlsCooperativeGestures = ({ locale, hintDurationSeconds = 1.5 }: CooperativeGesturesOptions) => {
  const controls = useEarthViewControls('EarthControlsCooperativeGestures')
  const { wheel, wheelApple, touch } = { ...DEFAULT_COOPERATIVE_GESTURES_LOCALE, ...locale }

  useFeatureClaim(
    controls,
    'cooperativeGestures',
    on => {
      const { cooperativeGestures } = controls

      if (on) {
        cooperativeGestures.setLocale({ wheel, wheelApple, touch })
        cooperativeGestures.hintDurationSeconds = hintDurationSeconds
      }

      cooperativeGestures.enabled = on
    },
    [wheel, wheelApple, touch, hintDurationSeconds],
  )

  return null
}

/**
 * The features a map has by default: `EarthControlsKeyboard`, `EarthControlsBoxZoom` and `EarthControlsDoubleClickZoom`.
 * `<EarthControls>` mounts it when it has no children; mount it yourself next to the parts you add.
 * @example
 * ```tsx
 * import { EarthControls, EarthControlsCooperativeGestures, EarthControlsDefaults } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <EarthControls><EarthControlsDefaults /><EarthControlsCooperativeGestures /></EarthControls>
 * )
 * ```
 */
export const EarthControlsDefaults = () => (
  <>
    <EarthControlsKeyboard />
    <EarthControlsBoxZoom />
    <EarthControlsDoubleClickZoom />
  </>
)
