import { useLayoutEffect, useRef, type DependencyList, type RefObject } from 'react'

import type { SourceList } from './context.js'

interface BuiltLayer<S, L> {
  layer: L
  sources: readonly S[]
  dependencies: DependencyList
  release: () => void
}

/**
 * Builds a layer (`Terrain`, `Imagery`) from the sources inside it, in the commit that mounts them: children's layout effects
 * run before their parent's, so the registry already holds every source and no extra render is needed. It builds again, and
 * releases the old layer, when the sources or `dependencies` change. `sourcesState` (the registry's `onChange` state) only
 * triggers the check; the sources come from the registry.
 */
export function useSourcedLayer<S, L>(
  registry: SourceList<S>,
  sourcesState: readonly S[],
  dependencies: DependencyList,
  build: (sources: readonly S[]) => { layer: L; release: () => void },
): RefObject<BuiltLayer<S, L> | null> {
  const built = useRef<BuiltLayer<S, L> | null>(null)
  useLayoutEffect(() => {
    const sources = registry.current()
    const previous = built.current
    // Already built in this commit, from the sources the state is catching up with.
    if (previous !== null && previous.sources === sources && previous.dependencies.every((value, index) => Object.is(value, dependencies[index]))) return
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
