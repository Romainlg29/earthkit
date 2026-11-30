import { usePlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, useState, type Ref } from 'react'

import { Clouds as CloudsImpl, type CloudOptions } from '../Clouds.js'

export interface CloudsProps extends CloudOptions {
  /** The `Clouds` plugin, for `clouds.state` or `setSettings` outside React. */
  ref?: Ref<CloudsImpl>
}

/**
 * A global cloud layer inside `<Earth>`: installs a `Clouds` plugin while mounted and applies its props as they change
 * (uniforms only, no rebuild). `name` and `quality` are read once. With no props it draws procedural clouds.
 *
 * ```tsx
 * <Earth>
 *   <Terrain><QuantizedMeshSource url={url} /></Terrain>
 *   <Atmosphere />
 *   <Clouds coverage={0.6} windMetersPerSecond={15} />
 * </Earth>
 * ```
 */
export function Clouds({ ref, name, quality, ...settings }: CloudsProps) {
  const [clouds] = useState(() => new CloudsImpl({ name, quality, ...settings }))
  usePlugin(clouds)
  const key = JSON.stringify(settings)
  useLayoutEffect(() => {
    clouds.setSettings(settings)
  }, [clouds, key])
  useImperativeHandle(ref, () => clouds, [clouds])
  return null
}
