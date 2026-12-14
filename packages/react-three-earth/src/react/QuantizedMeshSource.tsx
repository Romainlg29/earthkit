import { use, useLayoutEffect, type ReactNode } from 'react'

import { QuantizedMeshSource as QuantizedMeshSourceImpl, type QuantizedMeshSourceOptions } from '../core/sources.js'
import { QuantizedMeshSourceContext, TerrainSourceContext, useRegisterSource } from './context.js'
import { useAttribution } from './sources.js'
import { useInstance } from './useInstance.js'

/**
 * The props of `<QuantizedMeshSource>`: the options of the vanilla source, and `<QuantizedMeshWaterMask>` as a child.
 */
export type QuantizedMeshSourceProps = Omit<QuantizedMeshSourceOptions, 'waterMask'> & { children?: ReactNode }

/**
 * Quantized-mesh terrain (Re:Earth Terrain, Cesium World Terrain). Goes inside `<Terrain>`. Its water mask stays unread
 * until a `<QuantizedMeshWaterMask>` child asks for it.
 * @example
 * ```tsx
 * import { QuantizedMeshSource, QuantizedMeshWaterMask, Terrain } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Terrain>
 *     <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/">
 *       <QuantizedMeshWaterMask />
 *     </QuantizedMeshSource>
 *   </Terrain>
 * )
 * ```
 */
export const QuantizedMeshSource = ({ url, skirtLengthMeters, smoothSkirtNormals, attribution, children }: QuantizedMeshSourceProps) => {
  const source = useInstance(
    // attribution changes are applied below, without reloading tiles
    () => new QuantizedMeshSourceImpl({ url, skirtLengthMeters, smoothSkirtNormals, waterMask: false, attribution }),
    [url, skirtLengthMeters, smoothSkirtNormals],
  )

  useAttribution(source, attribution)
  useRegisterSource(use(TerrainSourceContext), source, 'QuantizedMeshSource', 'Terrain')

  return <QuantizedMeshSourceContext value={source}>{children}</QuantizedMeshSourceContext>
}

/**
 * Reads the tiles' water mask (the quantized-mesh `watermask` extension) into `terrainWaterMask`, which `<Water>` shades
 * where it says water. On while mounted, off when unmounted. Mount it with its source: mounted later it applies to tiles
 * loaded from then on, so give the source a `key` to reload them all.
 * @example
 * ```tsx
 * import { QuantizedMeshSource, QuantizedMeshWaterMask } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <QuantizedMeshSource url="https://example.com/terrain/">
 *     <QuantizedMeshWaterMask />
 *   </QuantizedMeshSource>
 * )
 * ```
 */
export const QuantizedMeshWaterMask = () => {
  const source = use(QuantizedMeshSourceContext)

  if (source === null) throw new Error('<QuantizedMeshWaterMask> must sit inside <QuantizedMeshSource>.')

  useLayoutEffect(() => {
    source.setWaterMask(true)

    return () => source.setWaterMask(false)
  }, [source])

  return null
}
