import { useCloudsInstance } from '@earthkit/clouds/react'
import { useInstallPlugin, useInstance } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { FrontClouds as FrontCloudsImpl, type FrontCloudsOptions } from '../fronts/FrontClouds.js'
import { squallLine, type SquallLineSettings } from '../fronts/squallLine.js'
import type { LightningDischarge, LightningThunder } from '../thunder.js'
import { Storm } from './Storm.js'

/** The props of `<FrontClouds>`: the `FrontCloudsOptions` and a `ref` to the plugin. */
export interface FrontCloudsProps extends FrontCloudsOptions {
  /** The `FrontClouds` plugin, for `front.inspect()` or `front.restart()`. */
  ref?: Ref<FrontCloudsImpl>
}

/**
 * The clouds of a cold or a warm front in the enclosing `<Clouds>`, by that layer's height, moving over the ground with the
 * earth's date: a `FrontClouds` plugin while mounted. Put one, with the same props and `date`, in each layer. `name` is read once.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds/react'
 * import { FrontClouds } from '@earthkit/weather/react'
 *
 * // It is at `position` at this date, and moves on with <EarthProvider date={…}>.
 * const front = { kind: 'warm', date: new Date('2026-10-18T06:00:00Z'), headingDegrees: 70 } as const
 *
 * const WarmFront = ({ position }: { position: [number, number] }) => (
 *   <>
 *     <Clouds altitudeMeters={900} cloudType="stratus" coverage={0.2}>
 *       <FrontClouds {...front} position={position} />
 *     </Clouds>
 *     <Clouds name="cirrus" altitudeMeters={9000} cloudType="cirrus" coverage={0.1}>
 *       <FrontClouds {...front} position={position} />
 *     </Clouds>
 *   </>
 * )
 */
export const FrontClouds = ({ ref, name, ...settings }: FrontCloudsProps): null => {
  const clouds = useCloudsInstance()
  const front = useInstance(() => new FrontCloudsImpl(clouds, { ...(name === undefined ? {} : { name }), ...settings }), [clouds])
  const key = JSON.stringify(settings)

  useInstallPlugin(front)
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the settings' value
  useLayoutEffect(() => front.setSettings(settings), [front, key])
  useImperativeHandle(ref, () => front, [front])

  return null
}

/** The props of `<SquallLine>`: the `SquallLineSettings` and its storms' lightning events. */
export interface SquallLineProps extends SquallLineSettings {
  /** Called as one of its storms flashes. */
  onFlash?: (discharge: LightningDischarge) => void
  /** Called as the thunder of a flash reaches the camera, seconds later. */
  onThunder?: (thunder: LightningThunder) => void
}

/**
 * The line of storms along a cold front, inside `<StormClouds>`: up to 8 `<Storm>`s that move with it (`squallLine`).
 *
 * @example
 * import { CloudShadows, StormClouds } from '@earthkit/clouds/react'
 * import { SquallLine } from '@earthkit/weather/react'
 *
 * const Squalls = () => (
 *   <StormClouds>
 *     <CloudShadows />
 *     <SquallLine position={[2.35, 48.85]} headingDegrees={110} />
 *   </StormClouds>
 * )
 */
export const SquallLine = ({ onFlash, onThunder, ...settings }: SquallLineProps) =>
  squallLine(settings).map(storm => <Storm key={storm.seed} {...storm} onFlash={onFlash} onThunder={onThunder} />)
