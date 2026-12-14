import { useThree } from '@react-three/fiber/extension'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { TerrainSource } from '../core/sources.js'
import { Terrain as TerrainImpl, type TerrainOptions } from '../core/Terrain.js'
import type { TerrainEditSet } from '../core/terrainEdits.js'
import { TerrainSourceContext, useEarth, useSourceRegistry } from './context.js'

const NO_EDITS: readonly TerrainEditSet[] = []

export interface TerrainProps extends Omit<TerrainOptions, 'sources' | 'createMaterial'> {
  /**
   * Builds each tile's material. Default: an untextured `MeshStandardNodeMaterial`. A new function rebuilds the whole terrain
   * and reloads every tile, so keep it stable: define it outside the component, or wrap it in `useCallback` or `useMemo`
   * (an inline arrow function rebuilds the tiles on every render of the parent).
   */
  createMaterial?: TerrainOptions['createMaterial']
  /**
   * Ground flattened, raised or lowered (see `Terrain.setTerrainEdits`), applied without a reload: only the loaded tiles
   * they touch move. Keep the array stable between renders (state or `useMemo`): a new array re-applies the edits.
   */
  edits?: readonly TerrainEditSet[]
  /** One terrain source component, for example `<QuantizedMeshSource url="…" />`. */
  children?: ReactNode
}

/**
 * The ground. Put one terrain source component inside it. `exaggeration` and `edits` changes apply without a reload; a change to any
 * other prop (`errorTargetPixels`, `memoryBudgetBytes`, `fade`, `createMaterial`, `imageryCompositionBudgetMilliseconds`)
 * rebuilds the terrain and reloads its tiles, so keep `createMaterial` stable (outside the component, or in `useCallback`).
 */
export function Terrain({ children, errorTargetPixels, memoryBudgetBytes, fade, createMaterial, imageryCompositionBudgetMilliseconds, exaggeration = 1, edits = NO_EDITS }: TerrainProps) {
  const earth = useEarth()
  const [sources, setSources] = useState<TerrainSource[]>([])
  const registry = useSourceRegistry(setSources)
  const [terrain, setTerrain] = useState<TerrainImpl | null>(null)
  const invalidate = useThree(state => state.invalidate)
  // Read when the terrain is built, so a new exaggeration never rebuilds it (applied below instead).
  const exaggerationRef = useRef(exaggeration)
  useLayoutEffect(() => {
    exaggerationRef.current = exaggeration
  }, [exaggeration])
  // Read through a ref, so a new invalidate function never rebuilds the terrain
  const invalidateRef = useRef(invalidate)
  useLayoutEffect(() => {
    invalidateRef.current = invalidate
  }, [invalidate])

  useLayoutEffect(() => {
    if (sources.length === 0) return
    const terrain = new TerrainImpl({ sources, errorTargetPixels, memoryBudgetBytes, fade, createMaterial, imageryCompositionBudgetMilliseconds, exaggeration: exaggerationRef.current })
    earth.setTerrain(terrain)
    setTerrain(terrain)
    // With frameloop="demand", tile loads and queued imagery compositions still get their frames.
    const removeFrameRequestListener = terrain.addFrameRequestListener(() => invalidateRef.current())
    return () => {
      removeFrameRequestListener()
      earth.setTerrain(null)
      setTerrain(null)
      terrain.dispose()
    }
  }, [earth, sources, errorTargetPixels, memoryBudgetBytes, fade, createMaterial, imageryCompositionBudgetMilliseconds])

  useLayoutEffect(() => {
    if (terrain === null) return
    terrain.exaggeration = exaggeration
    invalidateRef.current()
  }, [terrain, exaggeration])

  useLayoutEffect(() => {
    if (terrain === null) return
    if (edits === NO_EDITS && terrain.terrainEdits.length === 0) return
    terrain.setTerrainEdits(edits)
    invalidateRef.current()
  }, [terrain, edits])

  return <TerrainSourceContext value={registry}>{children}</TerrainSourceContext>
}
