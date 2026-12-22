import { useThree } from '@react-three/fiber/extension'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import type { Material } from 'three'

import type { TerrainSource } from '../core/sources.js'
import { Terrain as TerrainImpl, type TerrainOptions } from '../core/Terrain.js'
import type { TerrainEditSet } from '../core/terrainEdits.js'
import { TerrainSourceContext, useEarth, useSourceRegistry } from './context.js'
import { useSourcedLayer } from './useSourcedLayer.js'
import { useStableCallback } from './useStableCallback.js'

const NO_EDITS: readonly TerrainEditSet[] = []

/**
 * The props of `<Terrain>`: the options of the vanilla `Terrain` except its sources, which are its children.
 */
export interface TerrainProps extends Omit<TerrainOptions, 'sources' | 'material'> {
  /**
   * Builds each tile's material. Default: an untextured `MeshStandardNodeMaterial`. The latest function is called for each
   * tile that loads, so an inline arrow function is free: a new one never rebuilds the terrain or reloads a tile, and
   * tiles already loaded keep the material they have. To restyle everything, give `<Terrain>` a new `key`.
   */
  material?: TerrainOptions['material']
  /**
   * Ground flattened, raised or lowered (see `Terrain.setTerrainEdits`), applied without a reload. Keep the array stable
   * between renders (state or `useMemo`): a new array re-applies the edits.
   */
  edits?: readonly TerrainEditSet[]
  /** One terrain source component, for example `<QuantizedMeshSource url="…" />`. */
  children?: ReactNode
}

/**
 * The ground. Put one terrain source component inside it. `exaggeration` and `edits` changes apply without a reload; a change to any
 * other prop (`errorTargetPixels`, `memoryBudgetBytes`, `fade`, `imageryCompositionBudgetMilliseconds`) rebuilds the
 * terrain and reloads its tiles. `material` is read for each tile that loads: a new function reloads nothing.
 *
 * @example
 * ```tsx
 * import { Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
 *
 * export const Ground = () => (
 *   <Earth>
 *     <Terrain exaggeration={1.5}>
 *       <QuantizedMeshSource url="https://example.com/terrain/" />
 *     </Terrain>
 *   </Earth>
 * )
 * ```
 */
export const Terrain = ({
  children,
  errorTargetPixels,
  memoryBudgetBytes,
  fade,
  material,
  imageryCompositionBudgetMilliseconds,
  exaggeration = 1,
  edits = NO_EDITS,
}: TerrainProps) => {
  const earth = useEarth()
  const [sources, setSources] = useState<TerrainSource[]>([])
  const registry = useSourceRegistry(setSources)
  const invalidate = useThree(state => state.invalidate)
  // Stable callbacks, so a new invalidate function or material factory never rebuilds the terrain
  const invalidateLatest = useStableCallback(() => invalidate())
  const materialLatest = useStableCallback((): Material => material!())
  const hasMaterial = material !== undefined

  const built = useSourcedLayer(
    registry,
    sources,
    [earth, errorTargetPixels, memoryBudgetBytes, fade, hasMaterial, imageryCompositionBudgetMilliseconds],
    sources => {
      const terrain = new TerrainImpl({
        sources: [...sources],
        errorTargetPixels,
        memoryBudgetBytes,
        fade,
        material: hasMaterial ? materialLatest : undefined,
        imageryCompositionBudgetMilliseconds,
        exaggeration,
      })

      earth.setTerrain(terrain)
      // With frameloop="demand", tile loads and queued imagery compositions still get their frames.
      const removeFrameRequestListener = terrain.addFrameRequestListener(() => invalidateLatest())

      return {
        layer: terrain,
        release() {
          removeFrameRequestListener()
          earth.setTerrain(null)
          terrain.dispose()
        },
      }
    },
  )

  useLayoutEffect(() => {
    if (built.current === null) return

    built.current.layer.exaggeration = exaggeration
    invalidateLatest()
  }, [built, exaggeration, invalidateLatest])

  // After every build too (the dependencies the terrain is built from): a rebuilt terrain takes the edits again.
  useLayoutEffect(() => {
    if (built.current === null || built.current.layer.terrainEdits === edits) return

    built.current.layer.setTerrainEdits(edits)
    invalidateLatest()
  })

  return <TerrainSourceContext value={registry}>{children}</TerrainSourceContext>
}
