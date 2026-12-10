import { useEffect, useRef } from 'react'

declare const process: { env: { NODE_ENV?: string } }

// Bundlers replace `process.env.NODE_ENV`; without one the check is skipped and the warning stays on.
const production = (() => {
  try {
    return process.env.NODE_ENV === 'production'
  } catch {
    return false
  }
})()

const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    // Circular or too big to compare (a cache, a texture): another object is another value.
    return false
  }
}

/**
 * For a prop that only applies when the component mounts (named `initial…`): in development, warns once if it changes
 * afterwards, and says to remount the component with a key. Compared by value, so an inline object is fine. Costs nothing in
 * production.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 *
 * function Earth({ initialView }: { initialView?: MapViewChange }) {
 *   useWarnWhenInitialPropChanges('Earth', 'initialView', initialView)
 *   return null
 * }
 * ```
 */
export const useWarnWhenInitialPropChanges = (componentName: string, propName: string, value: unknown): void => {
  const mounted = useRef(value)
  const warned = useRef(false)
  useEffect(() => {
    if (production || warned.current || sameValue(mounted.current, value)) return
    warned.current = true
    console.warn(
      `<${componentName}>: \`${propName}\` only applies when the component mounts, so this change is ignored. ` +
        `To start from a new value, remount it with a key that changes with the value: <${componentName} key={…} ${propName}={…} />.`,
    )
  })
}
