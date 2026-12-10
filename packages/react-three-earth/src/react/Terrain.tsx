import { useThree } from '@react-three/fiber/extension'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { TerrainSource } from '../core/sources.js'
import { Terrain as TerrainImpl, type TerrainOptions } from '../core/Terrain.js'
import { TerrainSourceContext, useEarth, useSourceRegistry } from './context.js'
import { useSourcedLayer } from './useSourcedLayer.js'

export interface TerrainProps extends Omit<TerrainOptions, 'sources' | 'createMaterial'> {
  /**
   * Builds each tile's material. Default: an untextured `MeshStandardNodeMaterial`. A new function rebuilds the whole terrain
   * and reloads every tile, so keep it stable: define it outside the component, or wrap it in `useCallback` or `useMemo`
   * (an inline arrow function rebuilds the tiles on every render of the parent).
   */
  createMaterial?: TerrainOptions['createMaterial']
  /** One terrain source component, for example `<QuantizedMeshSource url="…" />`. */
  children?: ReactNode
}

/**
 * The ground. Put one terrain source component inside it. `exaggeration` changes apply without a reload; a change to any
 * other prop (`errorTargetPixels`, `memoryBudgetBytes`, `fade`, `createMaterial`, `imageryCompositionBudgetMilliseconds`)
 * rebuilds the terrain and reloads its tiles, so keep `createMaterial` stable (outside the component, or in `useCallback`).
 */
export function Terrain({ children, errorTargetPixels, memoryBudgetBytes, fade, createMaterial, imageryCompositionBudgetMilliseconds, exaggeration = 1 }: TerrainProps) {
  const earth = useEarth()
  const [sources, setSources] = useState<TerrainSource[]>([])
  const registry = useSourceRegistry(setSources)
  const invalidate = useThree(state => state.invalidate)
  // Read through a ref, so a new invalidate function never rebuilds the terrain
  const invalidateRef = useRef(invalidate)
  useLayoutEffect(() => {
    invalidateRef.current = invalidate
  }, [invalidate])

  const built = useSourcedLayer(registry, sources, [earth, errorTargetPixels, memoryBudgetBytes, fade, createMaterial, imageryCompositionBudgetMilliseconds], sources => {
    const terrain = new TerrainImpl({ sources: [...sources], errorTargetPixels, memoryBudgetBytes, fade, createMaterial, imageryCompositionBudgetMilliseconds, exaggeration })
    earth.setTerrain(terrain)
    // With frameloop="demand", tile loads and queued imagery compositions still get their frames.
    const removeFrameRequestListener = terrain.addFrameRequestListener(() => invalidateRef.current())
    return {
      layer: terrain,
      release() {
        removeFrameRequestListener()
        earth.setTerrain(null)
        terrain.dispose()
      },
    }
  })

  useLayoutEffect(() => {
    if (built.current === null) return
    built.current.layer.exaggeration = exaggeration
    invalidateRef.current()
  }, [built, exaggeration])

  return <TerrainSourceContext value={registry}>{children}</TerrainSourceContext>
}
