import { useLayoutEffect, useRef, type DependencyList, type RefObject } from 'react'

import type { SourceList } from './context.js'

interface BuiltLayer<Source, Layer> {
  layer: Layer
  sources: readonly Source[]
  dependencies: DependencyList
  release: () => void
}

/**
 * Builds a layer (`Terrain`, `Imagery`) from the sources inside it, in the commit that mounts them: children's layout effects
 * run before their parent's, so the registry already holds every source and no extra render is needed. It builds again, and
 * releases the old layer, when the sources or `dependencies` change. `sourcesState` (the registry's `onChange` state) only
 * triggers the check; the sources come from the registry.
 */
export const useSourcedLayer = <Source, Layer>(
  registry: SourceList<Source>,
  sourcesState: readonly Source[],
  dependencies: DependencyList,
  build: (sources: readonly Source[]) => { layer: Layer; release: () => void },
): RefObject<BuiltLayer<Source, Layer> | null> => {
  const built = useRef<BuiltLayer<Source, Layer> | null>(null)

  useLayoutEffect(() => {
    const sources = registry.current()
    const previous = built.current

    // Already built in this commit, from the sources the state is catching up with.
    if (previous?.sources === sources && previous?.dependencies.every((value, index) => Object.is(value, dependencies[index]))) return

    previous?.release()
    built.current = sources.length === 0 ? null : { ...build(sources), sources, dependencies }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry, sourcesState, ...dependencies])
  // Apart from the build, so StrictMode's simulated unmount releases the layer and the set-up builds it again.
  useLayoutEffect(
    () => () => {
      built.current?.release()
      built.current = null
    },
    [],
  )

  return built
}
