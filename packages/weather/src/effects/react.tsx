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
 * Rain or snow around the camera, inside `<Earth>`: a `Precipitation` effect while mounted. The settings follow the props
 * (uniforms only); `name`, `order` and `standby` are read once. Spread `useWeather(...).precipitation` on it to follow a weather.
 *
 * ```tsx
 * const weather = useWeather({ preset: 'rain' })
 * <Earth>
 *   <Atmosphere key={weather.atmosphereKey} parameters={weather.atmosphereParameters} heightFog={weather.heightFog} />
 *   <Clouds {...weather.clouds} />
 *   <Precipitation {...weather.precipitation} />
 * </Earth>
 * ```
 */
export function Precipitation({ ref, name, order, standby, ...settings }: PrecipitationProps) {
  useScreenEffect(() => new PrecipitationImpl({ name, order, standby, ...settings }), PRECIPITATION_DEFAULTS, settings, ref)
  return null
}

export interface LightningProps extends LightningOptions {
  ref?: Ref<LightningImpl>
}

/**
 * Flashes of lightning in the clouds, inside `<Earth>`: a `Lightning` effect while mounted. Spread
 * `useWeather(...).lightning` on it to follow a weather; `name`, `order` and `standby` are read once.
 */
export function Lightning({ ref, name, order, standby, ...settings }: LightningProps) {
  useScreenEffect(() => new LightningImpl({ name, order, standby, ...settings }), LIGHTNING_DEFAULTS, settings, ref)
  return null
}

export interface LensDropletsProps extends LensDropletsOptions {
  ref?: Ref<LensDropletsImpl>
}

/**
 * Raindrops on the camera's lens, inside `<Earth>`: a `LensDroplets` effect while mounted. Spread
 * `useWeather(...).lensDroplets` on it to follow a weather; `name`, `order` and `standby` are read once.
 */
export function LensDroplets({ ref, name, order, standby, ...settings }: LensDropletsProps) {
  useScreenEffect(() => new LensDropletsImpl({ name, order, standby, ...settings }), LENS_DROPLETS_DEFAULTS, settings, ref)
  return null
}
