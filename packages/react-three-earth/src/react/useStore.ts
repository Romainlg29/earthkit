import { useCallback, useRef, useSyncExternalStore } from 'react'

import { shallowEqual, type Store } from '../core/store.js'

/**
 * What `useStore` needs of a store: reading and watching, so a read-only view of a plugin's state works too.
 * @example
 * ```ts
 * import { createStore } from '@earthkit/globe'
 * import type { ReadableStore } from '@earthkit/globe/react'
 *
 * const view: ReadableStore<{ count: number }> = createStore({ count: 0 })
 * ```
 */
export type ReadableStore<State extends object> = Pick<Store<State>, 'getState' | 'subscribe'>

interface Selection<State, Selected> {
  state: State
  selector: (state: State) => Selected
  selected: Selected
}

/**
 * Reads part of a `Store` and renders again only when that part changed, compared one level deep: an inline tuple
 * such as `s => [s.mode, s.setMode]` never loops and renders only when one of its items changed.
 * Pass `equality` to compare differently; keep it the same function between renders (a module-level one), because a
 * snapshot is reused only for the same selector and state, and a new `equality` is not part of that key.
 * @example
 * ```tsx
 * import { createStore } from '@earthkit/globe'
 * import { useStore } from '@earthkit/globe/react'
 *
 * const store = createStore({ count: 0, label: 'a' })
 *
 * export function Count() {
 *   const count = useStore(store, (state) => state.count) // not rendered again when `label` changes
 *   return <span>{count}</span>
 * }
 * ```
 */
export const useStore = <State extends object, Selected>(
  store: ReadableStore<State>,
  selector: (state: State) => Selected,
  equality: (left: Selected, right: Selected) => boolean = shallowEqual,
): Selected => {
  const last = useRef<Selection<State, Selected> | null>(null)
  const getSnapshot = (): Selected => {
    const state = store.getState()
    const previous = last.current

    // The same state and selector give the same answer; a new inline selector on the same state reuses the old
    // answer when it is equal, so React sees a stable snapshot.
    if (previous?.state === state && previous.selector === selector) return previous.selected

    const selected = selector(state)

    if (previous !== null && equality(previous.selected, selected)) {
      last.current = { state, selector, selected: previous.selected }

      return previous.selected
    }

    last.current = { state, selector, selected }

    return selected
  }
  // Bound here so a class-based store keeps its `this`, and stable per store so React does not resubscribe each render
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
