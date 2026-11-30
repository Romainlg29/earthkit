import { usePlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, useMemo, type Ref } from 'react'

import { Scatter as ScatterImpl, type ScatterOptions } from '../Scatter.js'

export interface ScatterProps extends ScatterOptions {
  /** The `Scatter` plugin, for `scatter.inspect()` or `setSettings` outside React. */
  ref?: Ref<ScatterImpl>
}

/**
 * Objects scattered on the terrain inside `<Earth>`: installs a `Scatter` plugin while mounted and applies its settings
 * as they change. `name`, `preset`, `geometry`, `material`, `maximumInstancesPerTile` and `createWorker`
 * make a new plugin when they change. `geometry` is required (the package ships no objects); the placement rules default
 * to the `forest` preset. Give each scatter its own `name` when you use several, and create geometries and materials
 * once (outside render or with `useMemo`), or each render makes a new plugin.
 *
 * ```tsx
 * <Earth>
 *   <Terrain><QuantizedMeshSource url={url} /></Terrain>
 *   <Atmosphere />
 *   <Scatter name="trees" geometry={treeGeometry} material={treeMaterial} preset="forest" />
 *   <Scatter name="rocks" geometry={rockGeometry} preset="boulders" />
 * </Earth>
 * ```
 */
export function Scatter({ ref, name, preset, geometry, material, maximumInstancesPerTile, createWorker, ...settings }: ScatterProps) {
  const scatter = useMemo(
    () => new ScatterImpl({ name, preset, geometry, material, maximumInstancesPerTile, createWorker, ...settings }),
    // Settings apply below without a new plugin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, preset, geometry, material, maximumInstancesPerTile, createWorker],
  )
  usePlugin(scatter)
  const key = JSON.stringify(settings)
  useLayoutEffect(() => {
    scatter.setSettings(settings)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scatter, key])
  useImperativeHandle(ref, () => scatter, [scatter])
  return null
}
