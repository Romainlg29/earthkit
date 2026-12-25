import { useInstance } from '@earthkit/globe/react'
import { use, useLayoutEffect, type ReactNode, type Ref } from 'react'

import { CloudsContext } from './context.js'
import { useCloudLayer } from './useCloudLayer.js'
import { CloudCoverageMap, type CloudCoverageMapOptions } from '../CloudCoverageMap.js'
import { Clouds as CloudsImpl } from '../Clouds.js'
import { type CloudOptions } from '../cloudSettings.js'

/** The props of `<Clouds>`: the `CloudOptions` (the settings, `name`, `quality`, `highestQuality`, `createNoiseWorker`) and a `ref` to the plugin. */
export interface CloudsProps extends Omit<CloudOptions, 'shadows'> {
  /** The `Clouds` plugin, for `clouds.state` or `setSettings` outside React. */
  ref?: Ref<CloudsImpl>
  /** A `<CloudCoverageSource>` for real cloud cover; without one the weather is procedural. */
  children?: ReactNode
}

/**
 * A global cloud layer inside `<Earth>`, drawn by the `<RenderPipeline>` (without one no cloud pass runs): installs a `Clouds` plugin while mounted and applies its props as they change
 * (uniforms only, no rebuild). `name`, `quality`, `highestQuality` and `createNoiseWorker` are read once. With no props it draws procedural clouds; a
 * `<CloudCoverageSource>` child draws real cover instead, and `<CloudShadows>` makes the clouds shade the ground.
 *
 * @example
 * import { Atmosphere, Earth, QuantizedMeshSource, RenderPipeline, Terrain } from '@earthkit/globe/react'
 * import { Clouds } from '@earthkit/clouds/react'
 *
 * const View = ({ url }: { url: string }) => (
 *   <Earth>
 *     <Terrain><QuantizedMeshSource url={url} /></Terrain>
 *     <RenderPipeline>
 *       <Atmosphere />
 *     </RenderPipeline>
 *     <Clouds coverage={0.6} windMetersPerSecond={15} />
 *   </Earth>
 * )
 */
export const Clouds = ({ ref, name, quality, highestQuality, createNoiseWorker, children, ...settings }: CloudsProps) => {
  const clouds = useInstance(() => new CloudsImpl({ name, quality, highestQuality, createNoiseWorker, shadows: false, ...settings }), [])

  useCloudLayer(clouds, settings, ref)

  return <CloudsContext value={clouds}>{children}</CloudsContext>
}

/** The props of `<CloudCoverageSource>`: the options of a `CloudCoverageMap`. */
export type CloudCoverageSourceProps = CloudCoverageMapOptions

/**
 * Real cloud cover for the `<Clouds>` it sits in, from one global plate carrée image (`url`) or tiles at one zoom level
 * (`tiles`): a `CloudCoverageMap`, loaded once and remade when its props change. Until it loads, and when it is removed,
 * the weather is procedural.
 *
 * @example
 * import { CloudCoverageSource, Clouds } from '@earthkit/clouds/react'
 *
 * const View = () => (
 *   <Clouds>
 *     <CloudCoverageSource url="https://example.com/cloud-cover.png" />
 *   </Clouds>
 * )
 */
export const CloudCoverageSource = (props: CloudCoverageSourceProps) => {
  const clouds = use(CloudsContext)

  if (clouds === null) throw new Error('<CloudCoverageSource> must sit inside <Clouds>.')

  const key = JSON.stringify(props)

  useLayoutEffect(() => {
    const map = new CloudCoverageMap(props)

    clouds.setCoverageMap(map)

    return () => {
      if (clouds.coverageMap === map) clouds.setCoverageMap(null)

      map.dispose()
    }
  }, [clouds, key])

  return null
}

export { CloudBand, type CloudBandProps } from './CloudBand.js'
export { CloudShadows } from './CloudShadows.js'
export { StormClouds, useStormCloudsInstance, type StormCloudsProps } from './StormClouds.js'

/**
 * The `Clouds` plugin of the nearest `<Clouds>`: for a component that drives it (`<WeatherClouds>` of `@earthkit/weather`).
 * Reading it never renders; throws, stating the fix, outside `<Clouds>`.
 * @example
 * import { useFrame } from '@react-three/fiber'
 * import { useCloudsInstance } from '@earthkit/clouds/react'
 *
 * const CoverageLogger = () => {
 *   const clouds = useCloudsInstance()
 *   useFrame(() => console.log(clouds.state.coverage))
 *   return null
 * }
 */
export const useCloudsInstance = (): CloudsImpl => {
  const clouds = use(CloudsContext)

  if (clouds === null) throw new Error('useCloudsInstance: call it inside <Clouds>.')

  return clouds
}
