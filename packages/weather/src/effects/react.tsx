import { useScreenEffect } from '@earthkit/postprocessing/react'
import type { Ref } from 'react'

import { precipitationSettingsForWeather, lightningSettingsForWeather, lensDropletsSettingsForWeather } from '../Weather.js'
import { definedProps, useOptionalWeather } from '../react/context.js'
import { LENS_DROPLETS_DEFAULTS } from '../lensDroplets.js'
import { LIGHTNING_DEFAULTS } from '../lightning.js'
import { PRECIPITATION_DEFAULTS } from '../precipitation.js'
import { LensDroplets as LensDropletsImpl, type LensDropletsOptions } from './LensDroplets.js'
import { Lightning as LightningImpl, type LightningOptions } from './Lightning.js'
import { Precipitation as PrecipitationImpl, type PrecipitationOptions } from './Precipitation.js'

export interface PrecipitationProps extends PrecipitationOptions {
  ref?: Ref<PrecipitationImpl>
}

/**
 * Rain or snow around the camera, inside `<RenderPipeline>`: a `Precipitation` effect while mounted. The settings follow the props
 * (uniforms only); `name` and `order` are read once. Inside a `<WeatherProvider>` it follows the weather (rate, kind, wind, ceiling); a prop of its own wins.
 *
 * ```tsx
 * <Earth>
 *   <WeatherProvider preset="rain">
 *     <RenderPipeline>
 *       <Atmosphere />
 *       <Precipitation />
 *     </RenderPipeline>
 *   </WeatherProvider>
 * </Earth>
 * ```
 */
export const Precipitation = ({ ref, name, order, ...settings }: PrecipitationProps) => {
  const weather = useOptionalWeather()
  const followed = weather === null ? settings : { ...precipitationSettingsForWeather(weather.state), ...definedProps(settings) }
  useScreenEffect(() => new PrecipitationImpl({ name, order, ...followed }), PRECIPITATION_DEFAULTS, followed, ref)
  return null
}

export interface LightningProps extends LightningOptions {
  ref?: Ref<LightningImpl>
}

/**
 * Flashes of lightning in the clouds, inside `<RenderPipeline>`: a `Lightning` effect while mounted. Inside a
 * `<WeatherProvider>` it follows the weather; a prop of its own wins; `name` and `order` are read once.
 */
export const Lightning = ({ ref, name, order, ...settings }: LightningProps) => {
  const weather = useOptionalWeather()
  const followed = weather === null ? settings : { ...lightningSettingsForWeather(weather.state), ...definedProps(settings) }
  useScreenEffect(() => new LightningImpl({ name, order, ...followed }), LIGHTNING_DEFAULTS, followed, ref)
  return null
}

export interface LensDropletsProps extends LensDropletsOptions {
  ref?: Ref<LensDropletsImpl>
}

/**
 * Raindrops on the camera's lens, inside `<RenderPipeline>`: a `LensDroplets` effect while mounted. Inside a
 * `<WeatherProvider>` it follows the weather; a prop of its own wins; `name` and `order` are read once.
 */
export const LensDroplets = ({ ref, name, order, ...settings }: LensDropletsProps) => {
  const weather = useOptionalWeather()
  const followed = weather === null ? settings : { ...lensDropletsSettingsForWeather(weather.state), ...definedProps(settings) }
  useScreenEffect(() => new LensDropletsImpl({ name, order, ...followed }), LENS_DROPLETS_DEFAULTS, followed, ref)
  return null
}
