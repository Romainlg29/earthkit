import { useScreenEffect } from '@earthkit/postprocessing/react'
import { useEffect, type Ref } from 'react'

import { precipitationSettingsForWeather, lightningSettingsForWeather, lensDropletsSettingsForWeather } from '../Weather.js'
import { definedProps, useOptionalWeather } from '../react/context.js'
import { LENS_DROPLETS_DEFAULTS } from '../lensDroplets.js'
import { LIGHTNING_DEFAULTS } from '../lightning.js'
import { PRECIPITATION_DEFAULTS } from '../precipitation.js'
import type { LightningDischarge, LightningThunder } from '../thunder.js'
import { LensDroplets as LensDropletsImpl, type LensDropletsOptions } from './LensDroplets.js'
import { Lightning as LightningImpl, type LightningOptions } from './Lightning.js'
import { Precipitation as PrecipitationImpl, type PrecipitationOptions } from './Precipitation.js'

/** The props of `<Precipitation>`: the `PrecipitationOptions` and a `ref` to the effect. */
export interface PrecipitationProps extends PrecipitationOptions {
  ref?: Ref<PrecipitationImpl>
}

/**
 * Rain or snow around the camera, inside `<RenderPipeline>`: a `Precipitation` effect while mounted. The settings follow the props
 * (uniforms only); `name` and `order` are read once. Inside a `<WeatherProvider>` it follows the weather (rate, kind, wind, ceiling); a prop of its own wins.
 *
 * @example
 * import { Atmosphere, Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { Precipitation } from '@earthkit/weather/effects/react'
 * import { WeatherProvider } from '@earthkit/weather/react'
 *
 * const View = () => (
 *   <Earth>
 *     <WeatherProvider preset="rain">
 *       <RenderPipeline>
 *         <Atmosphere />
 *         <Precipitation />
 *       </RenderPipeline>
 *     </WeatherProvider>
 *   </Earth>
 * )
 */
export const Precipitation = ({ ref, name, order, ...settings }: PrecipitationProps) => {
  const weather = useOptionalWeather()
  const followed = weather === null ? settings : { ...precipitationSettingsForWeather(weather.state), ...definedProps(settings) }

  useScreenEffect(() => new PrecipitationImpl({ name, order, ...followed }), PRECIPITATION_DEFAULTS, followed, ref)

  return null
}

/** The props of `<Lightning>`: the `LightningOptions` and a `ref` to the effect. */
export interface LightningProps extends LightningOptions {
  /** A flash lights up: where it is, to the ground or within the clouds. */
  onFlash?: (discharge: LightningDischarge) => void
  /** A flash's thunder reaches the camera, seconds after it: play a sound this loud, this long. */
  onThunder?: (thunder: LightningThunder) => void
  ref?: Ref<LightningImpl>
}

/**
 * Flashes of lightning in the clouds, inside `<RenderPipeline>`: a `Lightning` effect while mounted. Inside a
 * `<WeatherProvider>` it follows the weather; a prop of its own wins; `name` and `order` are read once.
 *
 * @example
 * import { Atmosphere, Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { Lightning } from '@earthkit/weather/effects/react'
 * import { WeatherProvider } from '@earthkit/weather/react'
 *
 * const View = () => (
 *   <Earth>
 *     <WeatherProvider preset="storm">
 *       <RenderPipeline>
 *         <Atmosphere />
 *         <Lightning flashesPerMinute={8} />
 *       </RenderPipeline>
 *     </WeatherProvider>
 *   </Earth>
 * )
 */
export const Lightning = ({ ref, name, order, onFlash, onThunder, ...settings }: LightningProps) => {
  const weather = useOptionalWeather()
  const followed = weather === null ? settings : { ...lightningSettingsForWeather(weather.state), ...definedProps(settings) }

  const lightning = useScreenEffect(() => new LightningImpl({ name, order, ...followed }), LIGHTNING_DEFAULTS, followed, ref)

  useEffect(() => {
    if (onFlash === undefined) return

    const listener = ({ discharge }: { discharge: LightningDischarge }): void => onFlash(discharge)

    lightning.addEventListener('flash', listener)

    return () => lightning.removeEventListener('flash', listener)
  }, [lightning, onFlash])
  useEffect(() => {
    if (onThunder === undefined) return

    const listener = ({ thunder }: { thunder: LightningThunder }): void => onThunder(thunder)

    lightning.addEventListener('thunder', listener)

    return () => lightning.removeEventListener('thunder', listener)
  }, [lightning, onThunder])

  return null
}

/** The props of `<LensDroplets>`: the `LensDropletsOptions` and a `ref` to the effect. */
export interface LensDropletsProps extends LensDropletsOptions {
  ref?: Ref<LensDropletsImpl>
}

/**
 * Raindrops on the camera's lens, inside `<RenderPipeline>`: a `LensDroplets` effect while mounted. Inside a
 * `<WeatherProvider>` it follows the weather; a prop of its own wins; `name` and `order` are read once.
 *
 * @example
 * import { Atmosphere, Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { LensDroplets } from '@earthkit/weather/effects/react'
 * import { WeatherProvider } from '@earthkit/weather/react'
 *
 * const View = () => (
 *   <Earth>
 *     <WeatherProvider preset="rain">
 *       <RenderPipeline>
 *         <Atmosphere />
 *         <LensDroplets />
 *       </RenderPipeline>
 *     </WeatherProvider>
 *   </Earth>
 * )
 */
export const LensDroplets = ({ ref, name, order, ...settings }: LensDropletsProps) => {
  const weather = useOptionalWeather()
  const followed = weather === null ? settings : { ...lensDropletsSettingsForWeather(weather.state), ...definedProps(settings) }

  useScreenEffect(() => new LensDropletsImpl({ name, order, ...followed }), LENS_DROPLETS_DEFAULTS, followed, ref)

  return null
}
