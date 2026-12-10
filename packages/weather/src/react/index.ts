import type { AtmosphereParameters, AtmosphereParametersOverrides, HeightFogOptions } from '@earthkit/globe/atmosphere'
import { useAtmosphere } from '@earthkit/globe/react'
import { useLayoutEffect, useMemo } from 'react'

import {
  atmosphereKeyForWeather,
  atmosphereParametersForWeather,
  cloudSettingsForWeather,
  heightFogForWeather,
  lensDropletsSettingsForWeather,
  lightningSettingsForWeather,
  precipitationSettingsForWeather,
  resolveWeatherState,
  sunOcclusionForWeather,
  waterSettingsForWeather,
  type WeatherCloudSettings,
  type WeatherLensDropletsSettings,
  type WeatherLightningSettings,
  type WeatherPrecipitationSettings,
  type WeatherSettings,
  type WeatherState,
  type WeatherWaterOptions,
  type WeatherWaterSettings,
} from '../Weather.js'

export interface UseWeatherOptions extends WeatherWaterOptions {
  /**
   * Whether `@earthkit/clouds` draws the clouds: it then sets the atmosphere's `sunOcclusion` itself, and `sunOcclusion`
   * here is undefined. False gives the weather's cloud cover, for a scene with no cloud layer. Default: true.
   */
  cloudLayer?: boolean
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
  /** The haze's `AtmosphereParameters`: the same object until the haze changes. `<WeatherHaze>` applies it live; `<Atmosphere initialParameters>` takes the first. */
  atmosphereParameters: AtmosphereParameters
  /**
   * The `sunOcclusion` for `<Atmosphere>` (the cloud cover: storms and overcasts darken the sky and the haze), or undefined
   * while a cloud layer sets it (`cloudLayer`, the default).
   */
  sunOcclusion: number | undefined
  /**
   * The `key` for `<Atmosphere>`: changes only with `atmosphereOverrides`, which may change what the atmosphere compiles
   * in (give it `initialParameters={weather.atmosphereParameters}` too). The haze needs none: `<WeatherHaze>` applies it live.
   */
  atmosphereKey: string
  /** Props for `<AtmosphereHeightFog>`: the ground fog, live (off at an infinite visibility). */
  heightFog: Required<HeightFogOptions>
  /** Props for `<Precipitation>` (`@earthkit/weather/effects/react`): what falls and how hard (0 when dry), wind and ceiling. */
  precipitation: WeatherPrecipitationSettings
  /** Props for `<Lightning>` (`@earthkit/weather/effects/react`): flashes per minute (0 when there are none). */
  lightning: WeatherLightningSettings
  /** Props for `<LensDroplets>` (`@earthkit/weather/effects/react`): how wet the lens is (0 when dry or snowing), and the ceiling. */
  lensDroplets: WeatherLensDropletsSettings
}

/**
 * One weather for the clouds, the sea, the atmosphere and the rain or snow: spread its parts on each component, so they agree. Cloud cover
 * and wind change live (uniforms only); the haze (`visibilityMeters`, `aerosol`) applies live through `atmosphereParameters`:
 * the atmosphere loads its lookup textures aside and swaps them in (no shader compiles, the old sky stays meanwhile), so change it on a slider's release, not on
 * every step.
 * With no cloud layer, pass `{ cloudLayer: false, cloudShadows: false }` and `sunOcclusion={weather.sunOcclusion}` on
 * `<Atmosphere>`, so an overcast darkens the sky. Throws, stating the fix, on a setting out of range.
 *
 * ```tsx
 * const weather = useWeather({ preset: 'storm' })
 * <Earth>
 *   <Atmosphere>
 *     <AtmosphereHeightFog {...weather.heightFog} />
 *   </Atmosphere>
 *   <WeatherHaze weather={weather} />
 *   <Clouds {...weather.clouds} />
 *   <Water preset="open-ocean" {...weather.water} />
 *   <Precipitation {...weather.precipitation} />
 *   <Lightning {...weather.lightning} />
 *   <LensDroplets {...weather.lensDroplets} />
 * </Earth>
 * ```
 */
export const useWeather = (settings: WeatherSettings = {}, { cloudShadows = true, cloudLayer = true, atmosphereOverrides }: UseWeatherOptions = {}): WeatherProps => {
  const settingsKey = JSON.stringify(settings)
  // Keyed on the settings' content, not their identity
  const state = useMemo(() => resolveWeatherState(settings), [settingsKey])
  const clouds = useMemo(() => cloudSettingsForWeather(state), [state])
  const water = useMemo(() => waterSettingsForWeather(state, { cloudShadows }), [state, cloudShadows])
  const overridesKey = JSON.stringify(atmosphereOverrides ?? null)
  const hazeKey = atmosphereKeyForWeather(state)
  // Remade only when the haze or the overrides change
  const atmosphereParameters = useMemo(() => atmosphereParametersForWeather(state, atmosphereOverrides), [hazeKey, overridesKey])
  const atmosphereKey = atmosphereOverrides === undefined ? 'weather' : `weather:${overridesKey}`
  const sunOcclusion = cloudLayer ? undefined : sunOcclusionForWeather(state)
  const heightFog = useMemo(() => heightFogForWeather(state), [state])
  const precipitation = useMemo(() => precipitationSettingsForWeather(state), [state])
  const lightning = useMemo(() => lightningSettingsForWeather(state), [state])
  const lensDroplets = useMemo(() => lensDropletsSettingsForWeather(state), [state])
  return { state, clouds, water, sunOcclusion, atmosphereParameters, atmosphereKey, heightFog, precipitation, lightning, lensDroplets }
}

export interface WeatherHazeProps {
  /** What `useWeather` returned: its `atmosphereParameters` are the haze. */
  weather: Pick<WeatherProps, 'atmosphereParameters'>
}

/**
 * Gives the atmosphere the weather's haze, live: `useAtmosphere(state => state.setHaze)` loads the lookup textures for it aside while
 * the sky on screen stays, then swaps them in, and no shader compiles, so change it on a slider's release, not on every
 * step. Put it anywhere under `<EarthProvider>`, inside or outside the canvas; a haze set before `<Atmosphere>` mounts is the
 * one it starts with.
 * @example
 * const weather = useWeather({ preset: 'hazy' })
 * <WeatherHaze weather={weather} />
 */
export const WeatherHaze = ({ weather }: WeatherHazeProps) => {
  const setHaze = useAtmosphere(atmosphere => atmosphere.setHaze)
  useLayoutEffect(() => setHaze(weather.atmosphereParameters), [setHaze, weather.atmosphereParameters])
  return null
}
