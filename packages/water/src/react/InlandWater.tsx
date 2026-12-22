import { useInstallPlugin, useInstance, useStableValue } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { InlandWater as InlandWaterImpl, type InlandWaterOptions } from '../inland/InlandWater.js'

/**
 * The props of `<InlandWater>`: the `InlandWaterSettings`, its water (`data` or `source`), how lines are read, its `name`
 * and the plugin's `ref`.
 */
export interface InlandWaterProps extends InlandWaterOptions {
  /** The `InlandWater` plugin, for `flowAt` or `reload`. */
  ref?: Ref<InlandWaterImpl>
}

/**
 * Rivers that flow and lakes on the terrain, inside `<Earth>`: from the app's GeoJSON (`data`) or a map style's source
 * (`source`), read around the camera. Settings change live; `data`, `source` and functions are compared by identity, so
 * keep them out of the render. A new `name` makes a new plugin.
 *
 * @example
 * ```tsx
 * import { Earth, Terrain, QuantizedMeshSource } from '@earthkit/globe/react'
 * import { InlandWater } from '@earthkit/water/react'
 *
 * const river = { type: 'LineString' as const, coordinates: [[7.65, 46.02], [7.66, 46.03], [7.66, 46.05]] }
 *
 * export const Valley = ({ url }: { url: string }) => (
 *   <Earth>
 *     <Terrain>
 *       <QuantizedMeshSource url={url} />
 *     </Terrain>
 *     <InlandWater data={river} lineWidthMeters={18} speedMetersPerSecond={2} silt={0.3} />
 *   </Earth>
 * )
 * ```
 */
export const InlandWater = ({ ref, name, data = null, source = null, lineWidthMeters, speedMetersPerSecond, ...settings }: InlandWaterProps) => {
  const water = useInstance(() => new InlandWaterImpl(name === undefined ? {} : { name }), [name])
  const stableSettings = useStableValue(settings)
  const stableSource = useStableValue(source)

  useLayoutEffect(() => {
    water.setSettings(stableSettings)
  }, [water, stableSettings])

  useLayoutEffect(() => {
    water.setWater({ data, source: stableSource, lineWidthMeters, speedMetersPerSecond })
  }, [water, data, stableSource, lineWidthMeters, speedMetersPerSecond])

  useImperativeHandle(ref, () => water, [water])
  useInstallPlugin(water)

  return null
}
