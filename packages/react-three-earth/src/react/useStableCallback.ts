import { useEffectEvent, useState } from 'react'

/**
 * A function with one identity for the component's whole life that calls the latest `callback`: for vanilla code that
 * calls back later (a frame loop, a worker factory, a request hook), where `useEffectEvent`'s own function cannot be
 * passed on. Calling it during render throws, as an effect event does.
 *
 * @example
 * const onInvalidate = useStableCallback(() => invalidate())
 * useLayoutEffect(() => terrain.addFrameRequestListener(onInvalidate), [terrain])
 */
export const useStableCallback = <Arguments extends unknown[], Result>(callback: (...callbackArguments: Arguments) => Result): (...callbackArguments: Arguments) => Result => {
  const event = useEffectEvent(callback)
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- every effect event of one component calls the latest callback; this one is only a stable handle on it
  const [stable] = useState(() => (...callbackArguments: Arguments) => event(...callbackArguments))
  return stable
}
