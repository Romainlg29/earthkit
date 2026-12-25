import { useInstance } from '@earthkit/globe/react'
import { use, type ReactNode, type Ref } from 'react'

import { StormClouds as StormCloudsImpl, type StormCloudOptions } from '../storms/StormClouds.js'
import { CloudsContext } from './context.js'
import { useCloudLayer } from './useCloudLayer.js'

/** The props of `<StormClouds>`: the `StormCloudOptions` and a `ref` to the plugin. */
export interface StormCloudsProps extends Omit<StormCloudOptions, 'shadows'> {
  /** The `StormClouds` plugin, for `createStorm()` outside React. */
  ref?: Ref<StormCloudsImpl>
  /** `<CloudShadows>`, for storms that shade the ground, and the components that place storms. */
  children?: ReactNode
}

/**
 * A layer of storms that you place, inside `<Earth>` beside `<Clouds>`: installs a `StormClouds` plugin while mounted and
 * applies its props as they change (`name`, `quality`, `highestQuality` and `createNoiseWorker` are read once). Make its
 * storms with `createStorm()` on its `ref`, or in a child with `useStormCloudsInstance`.
 *
 * @example
 * import { CloudShadows, StormClouds, useStormCloudsInstance } from '@earthkit/clouds/react'
 * import { useEffect } from 'react'
 * import type { Vector3 } from 'three'
 *
 * const PlacedStorm = ({ position }: { position: Vector3 }) => {
 *   const stormClouds = useStormCloudsInstance()
 *
 *   useEffect(() => {
 *     const storm = stormClouds.createStorm()
 *
 *     storm.position.copy(position)
 *     storm.anvilRadiusMeters = 25_000
 *
 *     return () => storm.dispose()
 *   }, [stormClouds, position])
 *
 *   return null
 * }
 *
 * const Storms = ({ position }: { position: Vector3 }) => (
 *   <StormClouds>
 *     <CloudShadows />
 *     <PlacedStorm position={position} />
 *   </StormClouds>
 * )
 */
export const StormClouds = ({ ref, name, quality, highestQuality, createNoiseWorker, children, ...settings }: StormCloudsProps) => {
  const clouds = useInstance(() => new StormCloudsImpl({ name, quality, highestQuality, createNoiseWorker, shadows: false, ...settings }), [])

  useCloudLayer(clouds, settings, ref)

  return <CloudsContext value={clouds}>{children}</CloudsContext>
}

/**
 * The `StormClouds` plugin of the nearest `<StormClouds>`, for a component that places storms. Throws, stating the fix, outside one.
 *
 * @example
 * import { useStormCloudsInstance } from '@earthkit/clouds/react'
 *
 * const StormLogger = () => {
 *   console.log(useStormCloudsInstance().state.altitudeMeters)
 *   return null
 * }
 */
export const useStormCloudsInstance = (): StormCloudsImpl => {
  const clouds = use(CloudsContext)

  if (!(clouds instanceof StormCloudsImpl)) throw new Error('useStormCloudsInstance: call it inside <StormClouds>.')

  return clouds
}
