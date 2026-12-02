import { useScreenEffect } from '@earthkit/postprocessing/react'
import type { Ref } from 'react'

import { PRECIPITATION_DEFAULTS } from '../precipitation.js'
import { Precipitation as PrecipitationImpl, type PrecipitationOptions } from './Precipitation.js'

export interface PrecipitationProps extends PrecipitationOptions {
  ref?: Ref<PrecipitationImpl>
}

/**
 * Rain or snow around the camera, inside `<Earth>`: a `Precipitation` effect while mounted. The settings follow the props
 * (uniforms only); `name` and `order` are read once. Spread `useWeather(...).precipitation` on it to follow a weather.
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
export function Precipitation({ ref, name, order, ...settings }: PrecipitationProps) {
  useScreenEffect(() => new PrecipitationImpl({ name, order, ...settings }), PRECIPITATION_DEFAULTS, settings, ref)
  return null
}
