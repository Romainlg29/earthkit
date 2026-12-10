import { useLayoutEffect, useReducer, useRef, type DependencyList } from 'react'

interface InstanceSlot<T> {
  instance: T
  dependencies: DependencyList
  dispose: (instance: T) => void
  /** Set by the effect's cleanup, cleared when React sets the effect up again (StrictMode's simulated remount). */
  disposeRequested: boolean
  disposed: boolean
}

const sameDependencies = (a: DependencyList, b: DependencyList): boolean => a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

const disposeIfPossible = (instance: unknown): void => {
  const disposable = instance as { dispose?: () => void } | null

  if (typeof disposable?.dispose === 'function') disposable.dispose()
}

/**
 * Makes a vanilla instance once per mount, available from the first render, and disposes it when the component unmounts
 * or `dependencies` change (then a new one is made). Safe under React's StrictMode: its simulated unmount and remount keep
 * the same instance, and a real unmount disposes it exactly once, in a microtask after the commit, so the cleanups of
 * the children React unmounts in the same commit still find it alive. When React hides the subtree (`<Suspense>`
 * showing its fallback, `<Activity mode="hidden">`) and shows it again after the disposal, a new instance is made.
 *
 * `create` runs during render and must have no side effect beyond building the object (StrictMode runs it twice and keeps
 * one result): connect it to the world in an effect. `dispose` defaults to the instance's own `dispose()` when it has one.
 *
 * @example
 * ```tsx
 * import { useLayoutEffect } from 'react'
 * import { Atmosphere } from '@earthkit/globe'
 * import { useEarth, useInstance } from '@earthkit/globe/react'
 *
 * export const Sky = ({ cache }: { cache: boolean }) => {
 *   const earth = useEarth()
 *   // Rebuilt, and the old one disposed, when `cache` changes
 *   const atmosphere = useInstance(() => new Atmosphere({ cache }), [cache])
 *   // Connect it to the world in an effect, never in `create`
 *   useLayoutEffect(() => {
 *     earth.setAtmosphere(atmosphere)
 *     return () => earth.setAtmosphere(null)
 *   }, [earth, atmosphere])
 *   return null
 * }
 * ```
 */
export const useInstance = <T>(create: () => T, dependencies: DependencyList, dispose: (instance: T) => void = disposeIfPossible): T => {
  const slotRef = useRef<InstanceSlot<T> | null>(null)
  const [, revive] = useReducer((count: number) => count + 1, 0)

  if (slotRef.current === null || !sameDependencies(slotRef.current.dependencies, dependencies)) {
    slotRef.current = { instance: create(), dependencies, dispose, disposeRequested: false, disposed: false }
  }

  const slot = slotRef.current

  useLayoutEffect(() => {
    if (slot.disposed) {
      // The subtree came back from being hidden after the instance was disposed: make a new one and render again.
      slotRef.current = null
      revive()

      return
    }

    slot.disposeRequested = false

    return () => {
      slot.disposeRequested = true
      queueMicrotask(() => {
        if (!slot.disposeRequested || slot.disposed) return

        slot.disposed = true
        slot.dispose(slot.instance)
      })
    }
  }, [slot])

  return slot.instance
}
