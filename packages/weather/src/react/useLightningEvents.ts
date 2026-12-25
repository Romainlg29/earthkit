import { useEffect } from 'react'

import type { LightningDischarge, LightningEventMap, LightningListener, LightningThunder } from '../thunder.js'

/** What flashes and thunders: the `Lightning` effect, or a `Storm`. @internal */
export interface LightningSource {
  addEventListener<Type extends keyof LightningEventMap>(type: Type, listener: LightningListener<Type>): void
  removeEventListener<Type extends keyof LightningEventMap>(type: Type, listener: LightningListener<Type>): void
}

/**
 * Calls the props of a component that flashes: `onFlash` as it does, `onThunder` as the sound reaches the camera.
 *
 * @internal
 */
export const useLightningEvents = (
  source: LightningSource,
  onFlash: ((discharge: LightningDischarge) => void) | undefined,
  onThunder: ((thunder: LightningThunder) => void) | undefined,
): void => {
  useEffect(() => {
    if (onFlash === undefined) return

    const listener = ({ discharge }: { discharge: LightningDischarge }): void => onFlash(discharge)

    source.addEventListener('flash', listener)

    return () => source.removeEventListener('flash', listener)
  }, [source, onFlash])
  useEffect(() => {
    if (onThunder === undefined) return

    const listener = ({ thunder }: { thunder: LightningThunder }): void => onThunder(thunder)

    source.addEventListener('thunder', listener)

    return () => source.removeEventListener('thunder', listener)
  }, [source, onThunder])
}
