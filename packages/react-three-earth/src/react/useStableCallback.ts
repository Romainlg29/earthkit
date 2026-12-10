import { useEffectEvent, useState } from 'react'

/**
 * A function with one identity for the component's whole life that calls the latest `callback`: for vanilla code that
 * calls back later (a frame loop, a worker factory, a request hook), where `useEffectEvent`'s own function cannot be
 * passed on. Calling it during render throws, as an effect event does.
 *
 * @example
 * ```tsx
 * import { useLayoutEffect } from 'react'
 * import { useEarth, useStableCallback } from '@earthkit/globe/react'
 *
 * export const Subscription = () => {
 *   const earth = useEarth()
 *   const onMove = useStableCallback(() => console.log(earth.camera.getView().zoom))
 *   // One identity, so the listener is added once and always calls the latest callback
 *   useLayoutEffect(() => {
 *     earth.addEventListener('move', onMove)
 *     return () => earth.removeEventListener('move', onMove)
 *   }, [earth, onMove])
 *   return null
 * }
 * ```
 */
export const useStableCallback = <Arguments extends unknown[], Result>(
  callback: (...callbackArguments: Arguments) => Result,
): ((...callbackArguments: Arguments) => Result) => {
  const event = useEffectEvent(callback)
  const [stable] = useState(
    () =>
      (...callbackArguments: Arguments) =>
        // oxlint-disable-next-line react-hooks/rules-of-hooks -- every effect event of one component calls the latest callback; this one is only a stable handle on it
        event(...callbackArguments),
  )

  return stable
}
