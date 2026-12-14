/** A listener of a `Store`: called after the state changed. */
export type StoreListener<State> = (state: State, previousState: State) => void

/** A small observable state container: read with `getState`, change with `setState`, watch with `subscribe`. */
export interface Store<State extends object> {
  /** The current state. The object is replaced, never mutated, so keeping it is safe. */
  getState(): State
  /**
   * Merges `partial` into the state, or applies a function of the state. Does nothing, and tells no listener,
   * when every field it sets already has that value (`Object.is`).
   */
  setState(partial: Partial<State> | ((state: State) => Partial<State>)): void
  /** Calls `listener` after every change; returns the function that stops it. */
  subscribe(listener: StoreListener<State>): () => void
  /** How many listeners are subscribed, so a writer can skip work nobody would read. */
  readonly listenerCount: number
}

/**
 * Makes a `Store` holding `initialState`. It has no dependency and no React: read it in React with `useStore`.
 * Plugins keep their state in one, so apps read it the same way as the Earth's.
 * @example
 * ```ts
 * import { createStore } from '@earthkit/globe'
 *
 * const store = createStore({ mode: 'point', setMode: (mode: string) => store.setState({ mode }) })
 * store.subscribe(state => console.log(state.mode))
 * store.getState().setMode('line')
 * ```
 */
export const createStore = <State extends object>(initialState: State): Store<State> => {
  let state = initialState
  const listeners = new Set<StoreListener<State>>()

  return {
    getState: () => state,
    setState(partial) {
      const changes = typeof partial === 'function' ? partial(state) : partial
      let changed = false

      for (const key in changes) {
        if (!Object.is(changes[key], state[key])) {
          changed = true
          break
        }
      }

      if (!changed) return

      const previousState = state

      state = { ...state, ...changes }
      // A Set visits what is added during the walk and skips what is deleted, so a listener may (un)subscribe.
      for (const listener of listeners) listener(state, previousState)
    },
    get listenerCount() {
      return listeners.size
    },
    subscribe(listener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Whether two selected values are equal one level deep: the same value, or arrays with the same items, or plain
 * objects with the same fields. It is what `useStore` compares with, so `s => [s.mode, s.setMode]` renders only
 * when `mode` or `setMode` changed.
 * @example
 * ```ts
 * import { shallowEqual } from '@earthkit/globe'
 *
 * shallowEqual([1, 'a'], [1, 'a']) // true
 * ```
 */
export const shallowEqual = <Value>(left: Value, right: Value): boolean => itemsEqual(left, right, Object.is)

/**
 * Whether two values are the same, or arrays with equal items, or plain objects with equal fields, where `equal` decides
 * whether two items or fields are. `shallowEqual` and `valuesEqual` differ only in that.
 *
 * @internal
 */
export const itemsEqual = (left: unknown, right: unknown, equal: (leftItem: unknown, rightItem: unknown) => boolean): boolean => {
  if (Object.is(left, right)) return true

  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false

  if (Array.isArray(left) || Array.isArray(right)) return arrayItemsEqual(left, right, equal)

  return plainFieldsEqual(left, right, equal)
}

const arrayItemsEqual = (left: object, right: object, equal: (leftItem: unknown, rightItem: unknown) => boolean): boolean => {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false

  for (let index = 0; index < left.length; index++) if (!equal(left[index], right[index])) return false

  return true
}

const plainFieldsEqual = (left: object, right: object, equal: (leftItem: unknown, rightItem: unknown) => boolean): boolean => {
  const leftPrototype: unknown = Object.getPrototypeOf(left)

  if (leftPrototype !== Object.prototype && leftPrototype !== null) return false

  if (Object.getPrototypeOf(right) !== leftPrototype) return false

  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  let count = 0

  for (const key in leftRecord) {
    if (!Object.hasOwn(rightRecord, key) || !equal(leftRecord[key], rightRecord[key])) return false

    count++
  }

  for (const _key in rightRecord) count--

  return count === 0
}
