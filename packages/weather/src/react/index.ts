import type { AtmosphereParameters, AtmosphereParametersOverrides } from '@earthkit/globe'
import { useMemo } from 'react'

import {
  atmosphereKeyForWeather,
  atmosphereParametersForWeather,
  cloudSettingsForWeather,
  resolveWeatherState,
  waterSettingsForWeather,
  type WeatherCloudSettings,
  type WeatherSettings,
  type WeatherState,
  type WeatherWaterOptions,
  type WeatherWaterSettings,
} from '../Weather.js'

export interface UseWeatherOptions extends WeatherWaterOptions {
  /** Other atmosphere fields, as for `AtmosphereParameters.fromAerosol`. Read with the haze: a change remakes the parameters. */
  atmosphereOverrides?: AtmosphereParametersOverrides
}

export interface WeatherProps {
  /** The settings resolved against their preset. */
  state: WeatherState
  /** Props for `<Clouds>`: coverage, density, heights and wind. */
  clouds: WeatherCloudSettings
  /** Props for `<Water>`: wind and cloud cover. */
  water: WeatherWaterSettings
  /** The `parameters` for `<Atmosphere>`: the same object until the haze changes. */
  atmosphereParameters: AtmosphereParameters
  /** The `key` for `<Atmosphere>`: changes with the haze, which the atmosphere reads only when it mounts. */
  atmosphereKey: string
}

/**
 * One weather for the clouds, the sea and the atmosphere: spread its parts on each component, so they agree. Cloud cover
 * and wind change live (uniforms only); the haze (`visibilityMeters`, `aerosol`) remounts the atmosphere through its key,
 * which generates its lookup textures again unless they are cached, so change it on a slider's release, not on every step.
 * Throws, stating the fix, on a setting out of range.
 *
 * ```tsx
 * const weather = useWeather({ preset: 'storm' })
 * <Earth>
 *   <Atmosphere key={weather.atmosphereKey} parameters={weather.atmosphereParameters} />
 *   <Clouds {...weather.clouds} />
 *   <Water preset="open-ocean" {...weather.water} />
 * </Earth>
 * ```
 */
export function useWeather(settings: WeatherSettings = {}, { cloudShadows = true, atmosphereOverrides }: UseWeatherOptions = {}): WeatherProps {
  const settingsKey = JSON.stringify(settings)
  // Keyed on the settings' content, not their identity
  const state = useMemo(() => resolveWeatherState(settings), [settingsKey])
  const clouds = useMemo(() => cloudSettingsForWeather(state), [state])
  const water = useMemo(() => waterSettingsForWeather(state, { cloudShadows }), [state, cloudShadows])
  const overridesKey = JSON.stringify(atmosphereOverrides ?? null)
  const hazeKey = atmosphereKeyForWeather(state)
  // Remade only when the haze or the overrides change
  const atmosphereParameters = useMemo(() => atmosphereParametersForWeather(state, atmosphereOverrides), [hazeKey, overridesKey])
  const atmosphereKey = atmosphereOverrides === undefined ? hazeKey : `${hazeKey}:${overridesKey}`
  return { state, clouds, water, atmosphereParameters, atmosphereKey }
}
