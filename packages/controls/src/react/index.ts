import type { CameraController, Earth } from '@earthkit/globe'
import { useEarth } from '@earthkit/globe/react'
import { useState } from 'react'

/**
 * Makes a camera controller once for this `<Earth>` (it keeps the same one across renders), to pass to
 * `<EarthControls globe={controller}>`. `EarthControls` disposes it with itself. Change its settings on the instance;
 * remount `<EarthControls>` with a new `key` for a different controller.
 *
 * @example
 * ```tsx
 * import { useCameraController } from '@earthkit/controls/react'
 * import { FlyController } from '@earthkit/controls'
 * import { EarthControls, EarthControlsBoxZoom } from '@earthkit/globe/react'
 * const Controls = () => {
 *   const fly = useCameraController(earth => new FlyController(earth))
 *   return <EarthControls globe={fly}><EarthControlsBoxZoom /></EarthControls>
 * }
 * ```
 */
export const useCameraController = <Controller extends CameraController>(create: (earth: Earth) => Controller): Controller => {
  const earth = useEarth()
  const [controller] = useState(() => create(earth))

  return controller
}
