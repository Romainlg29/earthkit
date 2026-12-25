import { useStormCloudsInstance } from '@earthkit/clouds/react'
import { useInstallPlugin, useInstance } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { Storm as StormImpl, type StormOptions } from '../storms/Storm.js'
import type { LightningDischarge, LightningThunder } from '../thunder.js'
import { useLightningEvents } from './useLightningEvents.js'

/** The props of `<Storm>`: the `StormOptions`, its lightning's events and a `ref` to the plugin. */
export interface StormProps extends StormOptions {
  /** The `Storm` plugin, for `storm.inspect()` or `storm.ageSeconds`. */
  ref?: Ref<StormImpl>
  /** Called as it flashes. */
  onFlash?: (discharge: LightningDischarge) => void
  /** Called as the thunder of a flash reaches the camera, seconds later. */
  onThunder?: (thunder: LightningThunder) => void
}

/**
 * A thunderstorm that grows, rains, flashes and dies on its own, inside `<StormClouds>`: a `Storm` plugin while mounted. Its
 * props change it as it lives; a new `ageSeconds` sets its age and a new `position` puts it there (with a `date`, as they were then). `name` is read once.
 *
 * @example
 * import { CloudShadows, StormClouds } from '@earthkit/clouds/react'
 * import { Storm } from '@earthkit/weather/react'
 *
 * const Storms = () => (
 *   <StormClouds>
 *     <CloudShadows />
 *     <Storm position={[-97.5, 35.4]} ageSeconds={1800} windDirectionDegrees={240} />
 *   </StormClouds>
 * )
 */
export const Storm = ({ ref, name, onFlash, onThunder, ...settings }: StormProps): null => {
  const stormClouds = useStormCloudsInstance()
  const storm = useInstance(() => new StormImpl(stormClouds, { ...(name === undefined ? {} : { name }), ...settings }), [stormClouds])
  const key = JSON.stringify(settings)

  useInstallPlugin(storm)
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the settings' value
  useLayoutEffect(() => storm.setSettings(settings), [storm, key])
  useImperativeHandle(ref, () => storm, [storm])
  useLightningEvents(storm, onFlash, onThunder)

  return null
}
