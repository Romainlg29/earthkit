import { useInstallPlugin, useInstance, useStableValue } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type ReactNode, type Ref } from 'react'

import { Grass as GrassImpl, type GrassOptions } from '../grass/Grass.js'
import { DensityMapContext } from './context.js'

/** The props of `<Grass>`: the `GrassSettings`, its `name`, and the plugin's `ref`. */
export interface GrassProps extends Omit<GrassOptions, 'densityMap'> {
  /** The `Grass` plugin, for `grass.inspect()` or `setSettings` outside React. */
  ref?: Ref<GrassImpl>
  /** A `<ScatterDensitySource>` or `<ScatterFeatureSource>`, to grow grass only where the app's data says. */
  children?: ReactNode
}

/**
 * Grass on the terrain inside `<Earth>`: blades around the camera, bending in the wind, and past them a meadow shaded on the
 * ground to the horizon. Every prop is a setting with a default and changes live; a new `name` makes a new plugin. It grows
 * wherever the slope, the elevation and the water allow: a `<ScatterFeatureSource>` or `<ScatterDensitySource>` child keeps
 * it to the meadows and parks of a map.
 * @example
 * import { Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
 * import { Grass } from '@earthkit/scatter/react'
 *
 * export const Meadow = () => (
 *   <Earth>
 *     <Terrain>
 *       <QuantizedMeshSource url="https://example.com/terrain/{z}/{x}/{y}.terrain" />
 *     </Terrain>
 *     <Grass bladeHeightMeters={0.5} windSpeedMetersPerSecond={7} dryness={0.4} />
 *   </Earth>
 * )
 */
export const Grass = ({ ref, children, name, ...settings }: GrassProps): ReactNode => {
  const grass = useInstance(() => new GrassImpl({ name, ...settings }), [name])
  const stable = useStableValue(settings)

  useInstallPlugin(grass)
  useLayoutEffect(() => grass.setSettings(stable), [grass, stable])
  useImperativeHandle(ref, () => grass, [grass])

  return <DensityMapContext value={grass}>{children}</DensityMapContext>
}
