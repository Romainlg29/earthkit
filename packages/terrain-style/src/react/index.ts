import type { MaterialFactory } from '@earthkit/globe/tiles'
import { useMemo } from 'react'

import { TerrainStyle, type TerrainStyleOptions } from '../TerrainStyle.js'

/**
 * The `material` for `<Terrain>` from a terrain style: the same function while the style is the same (compared by
 * value, so an inline object is fine). `<Terrain>` reads its latest material as each tile loads and never reloads for a
 * new function; to restyle the terrain on screen, remount it with a `key`.
 *
 * @example
 * import { RasterDemSource, Terrain } from '@earthkit/globe/react'
 * import { useTerrainStyle } from '@earthkit/terrain-style/react'
 *
 * const View = () => {
 *   const material = useTerrainStyle({ color: 'alpine' })
 *   return (
 *     <Terrain material={material}>
 *       <RasterDemSource url="https://example.com/terrarium/{z}/{x}/{y}.png" encoding="terrarium" />
 *     </Terrain>
 *   )
 * }
 */
export const useTerrainStyle = (options: TerrainStyleOptions): MaterialFactory => {
  const key = JSON.stringify(options)

  return useMemo(() => new TerrainStyle(options).material, [key])
}
