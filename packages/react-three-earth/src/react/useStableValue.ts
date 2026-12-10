import { useRef } from 'react'

import { itemsEqual } from '../core/store.js'

/**
 * Whether two values hold the same data: the same value, or arrays and plain objects with equal items, compared deeply.
 * Anything else (a function, a class instance, a `Color`) is equal only to itself.
 * @example
 * ```ts
 * import { valuesEqual } from '@earthkit/globe/react'
 *
 * valuesEqual({ swell: { heightMeters: 1 } }, { swell: { heightMeters: 1 } }) // true
 * ```
 */
export const valuesEqual = (left: unknown, right: unknown): boolean => itemsEqual(left, right, valuesEqual)

/**
 * Returns the first object that held these data, so an option object or an array built inline in render keeps one identity
 * while its contents stay the same: use it in an effect's dependencies instead of a `JSON.stringify` key.
 * @example
 * ```tsx
 * import { useLayoutEffect } from 'react'
 * import { useEarth, useStableValue } from '@earthkit/globe/react'
 *
 * export const Limits = ({ limits }: { limits: { minimumZoom: number; maximumZoom: number } }) => {
 *   const earth = useEarth()
 *   // An inline object with the same contents keeps one identity
 *   const stableLimits = useStableValue(limits)
 *   useLayoutEffect(() => earth.camera.setLimits(stableLimits), [earth, stableLimits])
 *   return null
 * }
 * ```
 */
export const useStableValue = <Value>(value: Value): Value => {
  const stable = useRef(value)

  if (!valuesEqual(stable.current, value)) stable.current = value

  return stable.current
}
