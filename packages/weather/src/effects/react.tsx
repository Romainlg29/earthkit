import { useScreenEffect } from '@earthkit/postprocessing/react'
import type { Ref } from 'react'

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
 * (uniforms only); `name` and `order` are read once. Spread `useWeather(...).precipitation` on it to follow a weather.
 *
 * ```tsx
 * const weather = useWeather({ preset: 'rain' })
 * <Earth>
 *   <RenderPipeline>
 *     <Atmosphere>
 *       <AtmosphereHeightFog {...weather.heightFog} />
 *     </Atmosphere>
 *     <Precipitation {...weather.precipitation} />
 *   </RenderPipeline>
 *   <Clouds {...weather.clouds} />
 * </Earth>
 * ```
 */
export const Precipitation = ({ ref, name, order, ...settings }: PrecipitationProps) => {
  useScreenEffect(() => new PrecipitationImpl({ name, order, ...settings }), PRECIPITATION_DEFAULTS, settings, ref)
  return null
}

export interface LightningProps extends LightningOptions {
  ref?: Ref<LightningImpl>
}

/**
 * Flashes of lightning in the clouds, inside `<RenderPipeline>`: a `Lightning` effect while mounted. Spread
 * `useWeather(...).lightning` on it to follow a weather; `name` and `order` are read once.
 */
export const Lightning = ({ ref, name, order, ...settings }: LightningProps) => {
  useScreenEffect(() => new LightningImpl({ name, order, ...settings }), LIGHTNING_DEFAULTS, settings, ref)
  return null
}

export interface LensDropletsProps extends LensDropletsOptions {
  ref?: Ref<LensDropletsImpl>
}

/**
 * Raindrops on the camera's lens, inside `<RenderPipeline>`: a `LensDroplets` effect while mounted. Spread
 * `useWeather(...).lensDroplets` on it to follow a weather; `name` and `order` are read once.
 */
export const LensDroplets = ({ ref, name, order, ...settings }: LensDropletsProps) => {
  useScreenEffect(() => new LensDropletsImpl({ name, order, ...settings }), LENS_DROPLETS_DEFAULTS, settings, ref)
  return null
}
