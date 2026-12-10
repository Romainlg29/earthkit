import { useFrame, useThree } from '@react-three/fiber/extension'
import { useLayoutEffect, type ReactNode } from 'react'

import type { CameraController } from '../core/CameraController.js'
import { EarthViewControls } from '../core/EarthViewControls.js'
import { EarthControlsContext, useEarth, usePointerElement } from './context.js'
import { EarthControlsDefaults } from './EarthControlsParts.js'
import { useInstance } from './useInstance.js'

/**
 * The props of `<EarthControls>`: the map's accessible name and the control parts it holds.
 */
export interface EarthControlsProps {
  /** Smooth the camera's motion after the pointer lets go. Default: true. */
  enableDamping?: boolean
  /** On the flat map, the steepest tilt away from looking straight down, in degrees. Default: 0. */
  maximumFlatMapTiltDegrees?: number
  /** What screen readers call the map (its `aria-label`, with `role="region"`). Default: "Map". */
  label?: string
  /**
   * Moves the camera on the globe instead of the default `GlobeController`. Read once, on mount: remount (a new `key`)
   * to change it. Disposed with the controls.
   */
  globe?: CameraController
  /** Moves the camera on the flat map instead of the default `FlatMapController`. Read once, on mount, like `globe`. */
  flatMap?: CameraController
  /**
   * The features to have on, as `EarthControls*` parts (`EarthControlsKeyboard`, `EarthControlsBoxZoom`,
   * `EarthControlsDoubleClickZoom`, `EarthControlsCooperativeGestures`): each is on while mounted. Default:
   * `<EarthControlsDefaults />`, which is the keyboard, box zoom and double-click zoom; any children at all replace it, so list `<EarthControlsDefaults />` next to the parts you add. Pointer drag, wheel and two-finger touch are always on.
   */
  children?: ReactNode
}

/**
 * Orbit, pan and zoom around the globe with mouse and touch; pan, zoom and rotate on the flat map
 * (`<EarthProvider view="2d">`). Input is ignored while the view morphs. The map's element joins the tab order as a
 * labelled region, so keyboard and screen reader users reach it. Keyboard, box zoom, double-click zoom and cooperative
 * gestures are parts inside it, each on while mounted; with no children it mounts `EarthControlsDefaults`. Read what is on, from
 * anywhere under `<EarthProvider>`, with `useEarthControls`.
 * @example
 * ```tsx
 * import { EarthControls, EarthControlsCooperativeGestures, EarthControlsDefaults } from '@earthkit/globe/react'
 *
 * export const Controls = () => (
 *   <>
 *     <EarthControls label="Paris" />
 *     <EarthControls>
 *       <EarthControlsDefaults />
 *       <EarthControlsCooperativeGestures />
 *     </EarthControls>
 *   </>
 * )
 * ```
 * <EarthControls globe={fly}><EarthControlsBoxZoom /></EarthControls>
 */
export const EarthControls = ({ enableDamping = true, maximumFlatMapTiltDegrees = 0, label = 'Map', globe, flatMap, children }: EarthControlsProps) => {
  const earth = useEarth()
  const camera = useThree(state => state.camera)
  const domElement = usePointerElement()
  const controls = useInstance(() => {
    const created = new EarthViewControls<CameraController, CameraController>(earth, { globe, flatMap })
    // Every feature starts off: the parts below turn theirs on while mounted.
    created.keyboard.enabled = false
    created.boxZoom.enabled = false
    created.doubleClickZoom = false
    return created
  }, [earth])

  useLayoutEffect(() => {
    controls.setCamera(camera)
    controls.attach(domElement)
    return () => controls.detach()
  }, [controls, camera, domElement])

  // Apart from attaching, so a new label or damping never cuts a drag short or takes focus from the map
  useLayoutEffect(() => {
    controls.label = label
  }, [controls, label])

  useLayoutEffect(() => {
    controls.enableDamping = enableDamping
  }, [controls, enableDamping])

  useLayoutEffect(() => {
    if ('maximumTiltRadians' in controls.flatMap) controls.flatMap.maximumTiltRadians = (maximumFlatMapTiltDegrees * Math.PI) / 180
  }, [controls, maximumFlatMapTiltDegrees])

  // Before the Earth updates tiles, so tiles are chosen for this frame's camera.
  useFrame(({ delta }) => controls.update(delta), { id: 'earth:controls', phase: 'update', before: 'earth:update' })

  return <EarthControlsContext value={controls}>{children ?? <EarthControlsDefaults />}</EarthControlsContext>
}
