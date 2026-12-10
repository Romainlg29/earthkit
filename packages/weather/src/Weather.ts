import {
  AEROSOL_TYPES,
  AtmosphereParameters,
  HAZE_PARAMETERS,
  type AerosolType,
  type AtmosphereParametersOverrides,
  type HeightFogOptions,
} from '@earthkit/globe/atmosphere'

import type { LensDropletsSettings } from './lensDroplets.js'
import type { LightningSettings } from './lightning.js'
import { precipitationDensity, type PrecipitationKind, type PrecipitationSettings } from './precipitation.js'

/** A ready-made weather: the starting point that the other settings override. */
export type WeatherPreset = 'clear' | 'fair' | 'hazy' | 'overcast' | 'storm' | 'rain' | 'snow' | 'foggy'

/** What falls from the clouds, if anything. */
export type WeatherPrecipitation = 'none' | PrecipitationKind

/** The rate each kind of precipitation takes when a preset that has none is given one, mm/h: moderate. */
export const PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR: Readonly<Record<PrecipitationKind, number>> = { rain: 4, snow: 1.5 }

/** What the weather takes: a preset and any setting to override it; every setting left out takes the preset's value. */
export interface WeatherSettings {
  /** The starting point: `'clear'`, `'fair'`, `'hazy'`, `'overcast'`, `'storm'`, `'rain'`, `'snow'` or `'foggy'`. Default: `'fair'`. */
  preset?: WeatherPreset
  /**
   * The share of the sky under cloud, 0 (clear) to 1 (overcast): the clouds' coverage, and how thick and grey they are
   * (`cloudDensityScale`). Default: the preset's.
   */
  cloudCover?: number
  /**
   * Wind speed 10 m above the ground or the sea, m/s, 0 to 60: the sea's waves, gloss and whitecaps, and the clouds'
   * drift (`CLOUD_WIND_FACTOR` times faster at their height). Default: the preset's.
   */
  windSpeedMetersPerSecond?: number
  /** The direction the wind blows from, degrees clockwise from north: the waves run the other way. Default: 270 (westerly). */
  windDirectionDegrees?: number
  /**
   * How far one sees at the ground (the meteorological optical range), metres, 1000 to 300 000: the atmosphere's haze.
   * 10 km is a hazy day, 50 km a clear one. Read when the atmosphere is made (`createAtmosphereParameters`). Default: the
   * preset's.
   */
  visibilityMeters?: number
  /**
   * The kind of haze (`AEROSOL_TYPES`): `'continentalClean'`, `'continentalAverage'`, `'urban'` (grey-brown, absorbing),
   * `'maritimeClean'` (bright, nearly white) or `'desert'` (yellowish dust). Read when the atmosphere is made. Default: the
   * preset's.
   */
  aerosol?: AerosolType
  /** The clouds' base above the ellipsoid, metres, 100 to 20 000: low for stratus and storms, higher for fair weather. Default: the preset's. */
  cloudAltitudeMeters?: number
  /** How far the densest clouds rise above their base, metres, 0 to 10 000: thousands for a thunderstorm. Default: the preset's. */
  cloudThicknessMeters?: number
  /** Scales the clouds' optical depth: thicker, greyer clouds over 1. Default: `cloudDensityScaleForCover(cloudCover)`. */
  cloudDensityScale?: number
  /** What falls: `'none'`, `'rain'` or `'snow'`, drawn by the `Precipitation` effect (`@earthkit/weather/effects`). Default: the preset's. */
  precipitation?: WeatherPrecipitation
  /**
   * How hard it falls, millimetres of water per hour, 0 to 100: 1 light, 4 moderate, 10 or more heavy. Default: the
   * preset's, or `PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR` for a kind the preset does not bring.
   */
  precipitationMillimetersPerHour?: number
  /**
   * Visibility in the ground fog, metres, 10 or more (the atmosphere's height fog, `HeightFogOptions.visibilityMeters`):
   * under 1000 is fog, a few kilometres mist. Infinity turns it off. Default: the preset's.
   */
  fogVisibilityMeters?: number
  /** Altitude above the ellipsoid where the fog has that visibility: a valley floor, the sea. Default: the preset's. */
  fogAltitudeMeters?: number
  /** Altitude over which the fog thins by a factor e, metres: 50 to 200 for a fog that pools in valleys. Default: the preset's. */
  fogScaleHeightMeters?: number
  /** Flashes of lightning per minute, 0 to 60, drawn by the `Lightning` effect: a few in a thunderstorm. Default: the preset's. */
  lightningFlashesPerMinute?: number
}

/** The weather with every setting resolved: the preset's values where the settings left them out. */
export interface WeatherState {
  readonly preset: WeatherPreset
  readonly cloudCover: number
  readonly windSpeedMetersPerSecond: number
  readonly windDirectionDegrees: number
  readonly visibilityMeters: number
  readonly aerosol: AerosolType
  readonly cloudAltitudeMeters: number
  readonly cloudThicknessMeters: number
  readonly cloudDensityScale: number
  readonly precipitation: WeatherPrecipitation
  /** 0 when nothing falls. */
  readonly precipitationMillimetersPerHour: number
  readonly fogVisibilityMeters: number
  readonly fogAltitudeMeters: number
  readonly fogScaleHeightMeters: number
  readonly lightningFlashesPerMinute: number
}

/** What a preset sets. */
export type WeatherPresetValues = Omit<WeatherState, 'preset' | 'cloudDensityScale'>

/** No ground fog: the fields a preset without fog sets. */
const NO_FOG = { fogVisibilityMeters: Infinity, fogAltitudeMeters: 0, fogScaleHeightMeters: 100 } as const

/**
 * The presets. The cloud heights follow the cloud types each weather brings (WMO cloud atlas): small fair-weather cumulus
 * about 1.5 km up, a stratocumulus deck about 1 km up, cumulonimbus from under 1 km up to the tropopause (shortened here
 * to 6 km). The haze's visibilities are typical days. Rain and snow follow the usual rates (moderate rain 2.5 to 7.6 mm/h).
 * The fog in `foggy` sits at the ellipsoid: set `fogAltitudeMeters` to the ground where it should lie.
 */
export const WEATHER_PRESETS: Readonly<Record<WeatherPreset, Readonly<WeatherPresetValues>>> = {
  /** Clean air after a front: a few small clouds, a light breeze, the horizon sharp at 80 km. */
  clear: {
    cloudCover: 0.05,
    windSpeedMetersPerSecond: 3,
    windDirectionDegrees: 270,
    visibilityMeters: 80_000,
    aerosol: 'continentalClean',
    cloudAltitudeMeters: 2000,
    cloudThicknessMeters: 800,
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A fine day: scattered cumulus, a gentle breeze, 40 km visibility. The default. */
  fair: {
    cloudCover: 0.35,
    windSpeedMetersPerSecond: 5,
    windDirectionDegrees: 270,
    visibilityMeters: 40_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 1500,
    cloudThicknessMeters: 1500,
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A still summer day under high pressure: little cloud, little wind, the distance lost in haze at 10 km. */
  hazy: {
    cloudCover: 0.1,
    windSpeedMetersPerSecond: 2,
    windDirectionDegrees: 270,
    visibilityMeters: 10_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 2500,
    cloudThicknessMeters: 600,
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A grey day: a low, nearly unbroken deck of cloud and a fresh wind. */
  overcast: {
    cloudCover: 0.9,
    windSpeedMetersPerSecond: 8,
    windDirectionDegrees: 270,
    visibilityMeters: 20_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 1000,
    cloudThicknessMeters: 1000,
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A gale: towering, dark clouds, spray-laden air, breaking seas. */
  storm: {
    cloudCover: 0.95,
    windSpeedMetersPerSecond: 20,
    windDirectionDegrees: 270,
    visibilityMeters: 6000,
    aerosol: 'maritimeClean',
    cloudAltitudeMeters: 800,
    cloudThicknessMeters: 6000,
    precipitation: 'rain',
    precipitationMillimetersPerHour: 12,
    lightningFlashesPerMinute: 6,
    ...NO_FOG,
  },
  /** Steady rain from a low grey deck: a fresh wind, the distance greyed at 8 km. */
  rain: {
    cloudCover: 0.9,
    windSpeedMetersPerSecond: 7,
    windDirectionDegrees: 270,
    visibilityMeters: 8000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 700,
    cloudThicknessMeters: 2500,
    precipitation: 'rain',
    precipitationMillimetersPerHour: 4,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** Snow falling from a low deck in light wind, the distance whitened at 4 km. */
  snow: {
    cloudCover: 0.9,
    windSpeedMetersPerSecond: 4,
    windDirectionDegrees: 270,
    visibilityMeters: 4000,
    aerosol: 'continentalClean',
    cloudAltitudeMeters: 600,
    cloudThicknessMeters: 2000,
    precipitation: 'snow',
    precipitationMillimetersPerHour: 1.5,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A still morning: fog of 300 m lying in the low ground, a clear sky above it. */
  foggy: {
    cloudCover: 0.2,
    windSpeedMetersPerSecond: 1,
    windDirectionDegrees: 270,
    visibilityMeters: 15_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 1500,
    cloudThicknessMeters: 500,
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    fogVisibilityMeters: 300,
    fogAltitudeMeters: 0,
    fogScaleHeightMeters: 100,
    lightningFlashesPerMinute: 0,
  },
}

/**
 * The wind at the clouds' height as a multiple of the wind 10 m up: the wind strengthens through the boundary layer (the
 * 1/7 power law gives about 1.9 at 1 km), and the clouds ride the wind at their height.
 */
export const CLOUD_WIND_FACTOR = 2

/**
 * How thick and grey clouds are for a cloud cover: scattered fair-weather cumulus are thin (0.7 at no cover), an overcast
 * deck or a storm's clouds hold several times more water (1.7 at full cover). 1, the clouds' default, at 0.3.
 *
 * @example
 * import { cloudDensityScaleForCover } from '@earthkit/weather'
 *
 * const densityScale = cloudDensityScaleForCover(0.9)
 */
export const cloudDensityScaleForCover = (cloudCover: number): number => {
  return 0.7 + cloudCover
}

/** The weather's settings for `@earthkit/clouds` (a `CloudSettings` subset). */
export interface WeatherCloudSettings {
  coverage: number
  densityScale: number
  windMetersPerSecond: number
  altitudeMeters: number
  thicknessMeters: number
}

/** The weather's settings for `@earthkit/water` (a `WaterSettings` subset). */
export interface WeatherWaterSettings {
  windSpeedMetersPerSecond: number
  windDirectionDegrees: number
  cloudCover: number
}

/** Options of `Weather.driveWater` and `waterSettingsForWeather`. */
export interface WeatherWaterOptions {
  /**
   * Whether a cloud layer shades the sea (`@earthkit/clouds` with `shadows`, its default): then the sea's own `cloudCover`
   * stays 0, or it would dim the sun a second time everywhere. False passes the weather's cloud cover to the sea, for a
   * sea with no cloud layer above it. Default: true.
   */
  cloudShadows?: boolean
}

/** A settings holder, as `Clouds` and `Water` are: its settings, and a way to replace them. */
export interface WeatherTarget<Settings extends object> {
  readonly settings: Readonly<Settings>
  setSettings(settings: Settings): void
}

const inRange = (value: number, minimum: number, maximum: number): boolean => Number.isFinite(value) && value >= minimum && value <= maximum

/**
 * Resolves settings against their preset, throwing an error that states the fix on a value out of range.
 *
 * @example
 * import { resolveWeatherState } from '@earthkit/weather'
 *
 * const state = resolveWeatherState({ preset: 'storm', windSpeedMetersPerSecond: 25 })
 * console.log(state.cloudCover, state.precipitation)
 */
export const resolveWeatherState = (settings: WeatherSettings = {}): WeatherState => {
  const preset = settings.preset ?? 'fair'

  if (!Object.hasOwn(WEATHER_PRESETS, preset)) {
    throw new Error(`Weather: unknown preset '${String(preset)}'; use one of ${Object.keys(WEATHER_PRESETS).join(', ')}.`)
  }

  const values = WEATHER_PRESETS[preset]
  const cloudCover = settings.cloudCover ?? values.cloudCover
  const precipitation = settings.precipitation ?? values.precipitation

  if (!PRECIPITATIONS.has(precipitation)) throw new Error(`Weather: unknown precipitation '${String(precipitation)}'; use 'none', 'rain' or 'snow'.`)

  const state: WeatherState = {
    preset,
    cloudCover,
    windSpeedMetersPerSecond: settings.windSpeedMetersPerSecond ?? values.windSpeedMetersPerSecond,
    windDirectionDegrees: settings.windDirectionDegrees ?? values.windDirectionDegrees,
    visibilityMeters: settings.visibilityMeters ?? values.visibilityMeters,
    aerosol: settings.aerosol ?? values.aerosol,
    cloudAltitudeMeters: settings.cloudAltitudeMeters ?? values.cloudAltitudeMeters,
    cloudThicknessMeters: settings.cloudThicknessMeters ?? values.cloudThicknessMeters,
    cloudDensityScale: settings.cloudDensityScale ?? cloudDensityScaleForCover(cloudCover),
    precipitation,
    precipitationMillimetersPerHour: precipitationRate(precipitation, settings.precipitationMillimetersPerHour, values),
    fogVisibilityMeters: settings.fogVisibilityMeters ?? values.fogVisibilityMeters,
    fogAltitudeMeters: settings.fogAltitudeMeters ?? values.fogAltitudeMeters,
    fogScaleHeightMeters: settings.fogScaleHeightMeters ?? values.fogScaleHeightMeters,
    lightningFlashesPerMinute: settings.lightningFlashesPerMinute ?? values.lightningFlashesPerMinute,
  }

  if (!inRange(state.cloudCover, 0, 1)) throw new Error(`Weather: cloudCover must be between 0 (clear) and 1 (overcast), got ${String(state.cloudCover)}.`)

  if (!inRange(state.windSpeedMetersPerSecond, 0, 60)) {
    throw new Error(`Weather: windSpeedMetersPerSecond must be between 0 and 60, got ${String(state.windSpeedMetersPerSecond)}.`)
  }

  if (!Number.isFinite(state.windDirectionDegrees)) {
    throw new Error(`Weather: windDirectionDegrees must be a finite number (270: from the west), got ${String(state.windDirectionDegrees)}.`)
  }

  if (!inRange(state.visibilityMeters, 1000, 300_000)) {
    throw new Error(`Weather: visibilityMeters must be between 1000 and 300000 (10000 is a hazy day), got ${String(state.visibilityMeters)}.`)
  }

  if (!Object.hasOwn(AEROSOL_TYPES, state.aerosol)) {
    throw new Error(`Weather: unknown aerosol '${String(state.aerosol)}'; use one of ${Object.keys(AEROSOL_TYPES).join(', ')}.`)
  }

  if (!inRange(state.cloudAltitudeMeters, 100, 20_000)) {
    throw new Error(`Weather: cloudAltitudeMeters must be between 100 and 20000, got ${String(state.cloudAltitudeMeters)}.`)
  }

  if (!inRange(state.cloudThicknessMeters, 0, 10_000)) {
    throw new Error(`Weather: cloudThicknessMeters must be between 0 (a flat sheet) and 10000, got ${String(state.cloudThicknessMeters)}.`)
  }

  if (!(Number.isFinite(state.cloudDensityScale) && state.cloudDensityScale >= 0)) {
    throw new Error(`Weather: cloudDensityScale must be 0 or more (1 is the clouds' default), got ${String(state.cloudDensityScale)}.`)
  }

  if (!inRange(state.precipitationMillimetersPerHour, 0, 100)) {
    throw new Error(
      `Weather: precipitationMillimetersPerHour must be between 0 and 100 (4 is moderate rain), got ${String(state.precipitationMillimetersPerHour)}.`,
    )
  }

  if (!inRange(state.lightningFlashesPerMinute, 0, 60)) {
    throw new Error(`Weather: lightningFlashesPerMinute must be between 0 (none) and 60, got ${String(state.lightningFlashesPerMinute)}.`)
  }

  if (!(state.fogVisibilityMeters >= 10)) {
    throw new Error(`Weather: fogVisibilityMeters must be 10 or more (Infinity for no fog), got ${String(state.fogVisibilityMeters)}.`)
  }

  if (!inRange(state.fogAltitudeMeters, -1000, 10_000)) {
    throw new Error(`Weather: fogAltitudeMeters must be between -1000 and 10000, got ${String(state.fogAltitudeMeters)}.`)
  }

  if (!inRange(state.fogScaleHeightMeters, 1, 10_000)) {
    throw new Error(`Weather: fogScaleHeightMeters must be between 1 and 10000 (100 pools in valleys), got ${String(state.fogScaleHeightMeters)}.`)
  }

  return state
}

const PRECIPITATIONS: ReadonlySet<WeatherPrecipitation> = new Set<WeatherPrecipitation>(['none', 'rain', 'snow'])

/** The rate for a kind: none falls at 0; a kind the preset brings at its rate, another at its default rate. */
const precipitationRate = (precipitation: WeatherPrecipitation, rate: number | undefined, preset: Readonly<WeatherPresetValues>): number => {
  if (rate !== undefined && !inRange(rate, 0, 100)) {
    throw new Error(`Weather: precipitationMillimetersPerHour must be between 0 and 100 (4 is moderate rain), got ${String(rate)}.`)
  }

  if (precipitation === 'none') {
    if (rate !== undefined && rate > 0) {
      throw new Error(`Weather: precipitationMillimetersPerHour is ${String(rate)} but nothing falls in this weather; set precipitation: 'rain' or 'snow' too.`)
    }

    return 0
  }

  if (rate !== undefined) return rate

  return preset.precipitation === precipitation ? preset.precipitationMillimetersPerHour : PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR[precipitation]
}

/**
 * The clouds' settings for a weather: its cover, density and heights, and its wind at their height. The clouds drift east
 * or west only, so the wind's eastward part carries them (none in a north or south wind).
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 * import { cloudSettingsForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const clouds = new Clouds()
 * clouds.setSettings({ ...clouds.settings, ...cloudSettingsForWeather(resolveWeatherState({ preset: 'overcast' })) })
 */
export const cloudSettingsForWeather = (state: WeatherState): WeatherCloudSettings => {
  // The wind blows from windDirectionDegrees: from the west (270) it carries the clouds east.
  const eastward = -Math.sin((state.windDirectionDegrees * Math.PI) / 180) * state.windSpeedMetersPerSecond * CLOUD_WIND_FACTOR

  return {
    coverage: state.cloudCover,
    densityScale: state.cloudDensityScale,
    // Rounded so that a wind from due north is 0, not a float residue.
    windMetersPerSecond: Math.round(eastward * 1000) / 1000 + 0,
    altitudeMeters: state.cloudAltitudeMeters,
    thicknessMeters: state.cloudThicknessMeters,
  }
}

/**
 * The share of the sky the weather's clouds cover, for `Atmosphere.sunOcclusion`: under it the sky, the haze and the
 * skylight take an overcast's diffuse light, and storms darken. Only for a scene with no cloud layer (or one that does not
 * set it): `@earthkit/clouds` drives `sunOcclusion` itself while installed, from the clouds over the camera, unless
 * given `overcast: false`.
 *
 * @example
 * import { resolveWeatherState, sunOcclusionForWeather } from '@earthkit/weather'
 *
 * const occlusion = sunOcclusionForWeather(resolveWeatherState({ preset: 'overcast' }))
 */
export const sunOcclusionForWeather = (state: WeatherState): number => {
  return state.cloudCover
}

/** An atmosphere whose sun occlusion the weather sets, as `Atmosphere` is. */
export interface WeatherAtmosphereTarget {
  sunOcclusion: number
}

/**
 * The sea's settings for a weather: its wind (waves, gloss, whitecaps and foam), and its cloud cover unless clouds shade it.
 *
 * @example
 * import { resolveWeatherState, waterSettingsForWeather } from '@earthkit/weather'
 *
 * const settings = waterSettingsForWeather(resolveWeatherState({ preset: 'storm' }), { cloudShadows: false })
 */
export const waterSettingsForWeather = (state: WeatherState, { cloudShadows = true }: WeatherWaterOptions = {}): WeatherWaterSettings => {
  return {
    windSpeedMetersPerSecond: state.windSpeedMetersPerSecond,
    windDirectionDegrees: state.windDirectionDegrees,
    cloudCover: cloudShadows ? 0 : state.cloudCover,
  }
}

/**
 * The atmosphere's parameters for a weather: its kind of haze at its visibility (`AtmosphereParameters.fromAerosol`).
 * A new haze applies live to an existing atmosphere (`atmosphere.setParameters`, `Weather.driveHaze`, or `<WeatherProvider>`
 * in React): its lookup textures load aside while the old sky stays, then swap in; no shader compiles.
 *
 * @param overrides Other fields, as for `fromAerosol`.
 *
 * @example
 * import { Atmosphere } from '@earthkit/globe'
 * import { atmosphereParametersForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const atmosphere = new Atmosphere({ parameters: atmosphereParametersForWeather(resolveWeatherState({ preset: 'hazy' })) })
 */
export const atmosphereParametersForWeather = (state: WeatherState, overrides?: AtmosphereParametersOverrides): AtmosphereParameters => {
  return AtmosphereParameters.fromAerosol(state.aerosol, state.visibilityMeters, overrides)
}

/** The weather's settings for the `Precipitation` effect: what falls and how hard, the wind, and the clouds' base as its ceiling. */
export type WeatherPrecipitationSettings = Required<Omit<PrecipitationSettings, 'intensity'>>

/**
 * The `Precipitation` effect's settings for a weather (a rate of 0 when nothing falls, which stands its pass by).
 *
 * @example
 * import { Precipitation } from '@earthkit/weather/effects'
 * import { precipitationSettingsForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const precipitation = new Precipitation(precipitationSettingsForWeather(resolveWeatherState({ preset: 'rain' })))
 */
export const precipitationSettingsForWeather = (state: WeatherState): WeatherPrecipitationSettings => {
  return {
    kind: state.precipitation === 'none' ? 'rain' : state.precipitation,
    millimetersPerHour: state.precipitationMillimetersPerHour,
    windSpeedMetersPerSecond: state.windSpeedMetersPerSecond,
    windDirectionDegrees: state.windDirectionDegrees,
    ceilingMeters: state.cloudAltitudeMeters,
  }
}

/** The weather's settings for the `Lightning` effect. */
export type WeatherLightningSettings = Required<Pick<LightningSettings, 'flashesPerMinute'>>

/**
 * The `Lightning` effect's settings for a weather (0 flashes when it has none, which stands its pass by).
 *
 * @example
 * import { Lightning } from '@earthkit/weather/effects'
 * import { lightningSettingsForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const lightning = new Lightning(lightningSettingsForWeather(resolveWeatherState({ preset: 'storm' })))
 */
export const lightningSettingsForWeather = (state: WeatherState): WeatherLightningSettings => {
  return { flashesPerMinute: state.lightningFlashesPerMinute }
}

/** The weather's settings for the `LensDroplets` effect. */
export type WeatherLensDropletsSettings = Required<Pick<LensDropletsSettings, 'amount' | 'ceilingMeters'>>

/** The share of the lens that rain wets at its densest: drops on a lens run off before they cover it. */
export const LENS_WETNESS_IN_DOWNPOUR = 0.6

/**
 * The `LensDroplets` effect's settings for a weather: wetter as it rains harder (`precipitationDensity` times
 * `LENS_WETNESS_IN_DOWNPOUR`), dry in snow and dry weather, under the clouds' base.
 *
 * @example
 * import { LensDroplets } from '@earthkit/weather/effects'
 * import { lensDropletsSettingsForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const lens = new LensDroplets(lensDropletsSettingsForWeather(resolveWeatherState({ preset: 'rain' })))
 */
export const lensDropletsSettingsForWeather = (state: WeatherState): WeatherLensDropletsSettings => {
  const amount = state.precipitation === 'rain' ? precipitationDensity('rain', state.precipitationMillimetersPerHour) * LENS_WETNESS_IN_DOWNPOUR : 0

  return { amount, ceilingMeters: state.cloudAltitudeMeters }
}

/**
 * The atmosphere's height fog for a weather (`Atmosphere.heightFog.set`, or `<AtmosphereHeightFog>`): off at an infinite visibility.
 *
 * @example
 * import { Atmosphere } from '@earthkit/globe'
 * import { heightFogForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const atmosphere = new Atmosphere()
 * atmosphere.heightFog.set(heightFogForWeather(resolveWeatherState({ preset: 'foggy' })))
 */
export const heightFogForWeather = (state: WeatherState): Required<HeightFogOptions> => {
  return { visibilityMeters: state.fogVisibilityMeters, altitudeMeters: state.fogAltitudeMeters, scaleHeightMeters: state.fogScaleHeightMeters }
}

/** An atmosphere whose haze the weather sets, as `Atmosphere` is. */
export interface WeatherHazeTarget {
  readonly parameters: AtmosphereParameters
  setParameters(parameters: AtmosphereParameters): void
}

/** An atmosphere whose height fog the weather sets, as `Atmosphere` is. */
export interface WeatherHeightFogTarget {
  readonly heightFog: { set(options: HeightFogOptions): void }
}

/**
 * Changes exactly when the weather's haze does. The haze applies live (`Weather.driveHaze`, `<WeatherProvider>`):
 * no `key` is needed for it.
 *
 * @example
 * import { atmosphereKeyForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const key = atmosphereKeyForWeather(resolveWeatherState({ preset: 'hazy' }))
 */
export const atmosphereKeyForWeather = (state: WeatherState): string => {
  return `${state.aerosol}:${state.visibilityMeters}`
}

/**
 * One weather for the clouds, the sea, the atmosphere and what falls: a cloud cover, a wind, a haze, a ground fog and rain
 * or snow, from a preset, applied to each of them so that they agree. Holds no GPU resource and installs nothing: it
 * drives the `Clouds`, `Water` and `Precipitation` plugins given to `driveClouds`, `driveWater` and `drivePrecipitation`
 * and an atmosphere's fog (`driveHeightFog`) and haze (`driveHaze`: its lookup textures load again, no shader compiles),
 * live, and makes the atmosphere's parameters (`createAtmosphereParameters`), which a new `Atmosphere` takes.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 * import { Atmosphere } from '@earthkit/globe'
 * import { Water } from '@earthkit/water'
 * import { Weather } from '@earthkit/weather'
 *
 * const weather = new Weather({ preset: 'overcast' })
 * const atmosphere = new Atmosphere({ parameters: weather.createAtmosphereParameters() })
 * const clouds = new Clouds()
 * const water = new Water({ preset: 'open-ocean' })
 * earth.addPlugin(clouds)
 * earth.addPlugin(water)
 * weather.driveClouds(clouds)
 * weather.driveWater(water)
 * weather.driveHeightFog(atmosphere)
 * weather.driveHaze(atmosphere)
 * weather.setSettings({ ...weather.settings, windSpeedMetersPerSecond: 14 }) // the clouds and the sea follow
 */
export class Weather {
  protected settingsValue: WeatherSettings
  protected stateValue: WeatherState
  protected readonly clouds = new Set<WeatherTarget<Partial<WeatherCloudSettings>>>()
  protected readonly waters = new Map<WeatherTarget<Partial<WeatherWaterSettings>>, WeatherWaterOptions>()
  protected readonly atmospheres = new Set<WeatherAtmosphereTarget>()
  protected readonly precipitations = new Set<WeatherTarget<Partial<WeatherPrecipitationSettings>>>()
  protected readonly fogs = new Set<WeatherHeightFogTarget>()
  protected readonly hazes = new Set<WeatherHazeTarget>()
  protected readonly lightnings = new Set<WeatherTarget<Partial<WeatherLightningSettings>>>()
  protected readonly lenses = new Set<WeatherTarget<Partial<WeatherLensDropletsSettings>>>()

  constructor(settings: WeatherSettings = {}) {
    this.stateValue = resolveWeatherState(settings)
    this.settingsValue = { ...settings }
  }

  /** The settings as given, as passed to the constructor or `setSettings`. */
  get settings(): Readonly<WeatherSettings> {
    return this.settingsValue
  }

  /** The settings resolved against their preset. */
  get state(): WeatherState {
    return this.stateValue
  }

  /** The settings the clouds take for this weather. */
  getCloudSettings(): WeatherCloudSettings {
    return cloudSettingsForWeather(this.stateValue)
  }

  /** The settings the sea takes for this weather. */
  getWaterSettings(options?: WeatherWaterOptions): WeatherWaterSettings {
    return waterSettingsForWeather(this.stateValue, options)
  }

  /** New atmosphere parameters for this weather's haze, for a new `Atmosphere` (see `atmosphereParametersForWeather`). */
  createAtmosphereParameters(overrides?: AtmosphereParametersOverrides): AtmosphereParameters {
    return atmosphereParametersForWeather(this.stateValue, overrides)
  }

  /** Changes exactly when the haze does (`driveHaze` applies it live). */
  get atmosphereKey(): string {
    return atmosphereKeyForWeather(this.stateValue)
  }

  /**
   * Replaces the settings: those left out take the preset's. To change one, spread the current ones:
   * `weather.setSettings({ ...weather.settings, cloudCover: 0.8 })`. Applies the new weather to the clouds, seas and
   * atmospheres it drives. Throws, stating the fix, on a value out of range (nothing changes then). A new haze reloads the lookup
   * textures of the atmospheres given to `driveHaze` (no shader compiles): change it on a slider's release, not every step.
   */
  setSettings(settings: WeatherSettings): void {
    this.stateValue = resolveWeatherState(settings)
    this.settingsValue = { ...settings }
    for (const clouds of this.clouds) this.applyToClouds(clouds)

    for (const [water, options] of this.waters) this.applyToWater(water, options)

    for (const atmosphere of this.atmospheres) atmosphere.sunOcclusion = sunOcclusionForWeather(this.stateValue)

    for (const precipitation of this.precipitations) this.applyToPrecipitation(precipitation)

    for (const atmosphere of this.fogs) atmosphere.heightFog.set(this.getHeightFog())

    for (const atmosphere of this.hazes) this.applyHaze(atmosphere)

    for (const lightning of this.lightnings) mergeSettings(lightning, lightningSettingsForWeather(this.stateValue))

    for (const lens of this.lenses) mergeSettings(lens, lensDropletsSettingsForWeather(this.stateValue))
  }

  /**
   * Applies the weather to a `Clouds` plugin now and on every `setSettings`, over its other settings (seed, sizes,
   * shadows). Returns a function that stops; the clouds keep the last weather.
   */
  driveClouds(clouds: WeatherTarget<Partial<WeatherCloudSettings>>): () => void {
    this.clouds.add(clouds)
    this.applyToClouds(clouds)

    return () => {
      this.clouds.delete(clouds)
    }
  }

  /**
   * Applies the weather to a `Water` plugin now and on every `setSettings`, over its other settings (preset, water,
   * swell). Returns a function that stops; the sea keeps the last weather.
   */
  driveWater(water: WeatherTarget<Partial<WeatherWaterSettings>>, options: WeatherWaterOptions = {}): () => void {
    this.waters.set(water, { ...options })
    this.applyToWater(water, options)

    return () => {
      this.waters.delete(water)
    }
  }

  /**
   * Sets an `Atmosphere`'s `sunOcclusion` to the weather's cloud cover now and on every `setSettings`, so the sky, the haze
   * and the skylight dim under an overcast. Only with no cloud layer that sets it (`@earthkit/clouds` does, unless given `overcast: false`).
   * Returns a function that stops; the atmosphere keeps the last value (set `sunOcclusion = 0` to clear it).
   */
  driveAtmosphere(atmosphere: WeatherAtmosphereTarget): () => void {
    this.atmospheres.add(atmosphere)
    atmosphere.sunOcclusion = sunOcclusionForWeather(this.stateValue)

    return () => {
      this.atmospheres.delete(atmosphere)
    }
  }

  /**
   * Applies the weather to a `Precipitation` effect (`@earthkit/weather/effects`) now and on every `setSettings`: what
   * falls, how hard, the wind and the clouds' base. A dry weather sets a rate of 0, which stands the effect's pass by. Returns a
   * function that stops; the effect keeps the last weather.
   */
  drivePrecipitation(precipitation: WeatherTarget<Partial<WeatherPrecipitationSettings>>): () => void {
    this.precipitations.add(precipitation)
    this.applyToPrecipitation(precipitation)

    return () => {
      this.precipitations.delete(precipitation)
    }
  }

  /**
   * Sets an `Atmosphere`'s haze to the weather's now and on every `setSettings` that changes it (`setParameters`): the
   * kind of aerosol and the visibility, worked out over the atmosphere's own other parameters (another planet's air
   * keeps its molecules). Its lookup textures load aside, from the cache when it holds them, while the old sky stays; no shader compiles
   * and nothing is remade. Returns a function that stops; the atmosphere keeps the last haze.
   */
  driveHaze(atmosphere: WeatherHazeTarget): () => void {
    this.hazes.add(atmosphere)
    this.applyHaze(atmosphere)

    return () => {
      this.hazes.delete(atmosphere)
    }
  }

  protected applyHaze(atmosphere: WeatherHazeTarget): void {
    const haze: readonly string[] = HAZE_PARAMETERS
    const overrides = Object.fromEntries(Object.entries(atmosphere.parameters).filter(([key]) => !haze.includes(key))) as AtmosphereParametersOverrides

    // Unchanged haze: `setParameters` compares the values and does nothing.
    atmosphere.setParameters(atmosphereParametersForWeather(this.stateValue, overrides))
  }

  /**
   * Sets an `Atmosphere`'s height fog to the weather's now and on every `setSettings` (uniforms only, nothing is remade).
   * Returns a function that stops; the atmosphere keeps the last fog (`heightFog.set({})` clears it).
   */
  driveHeightFog(atmosphere: WeatherHeightFogTarget): () => void {
    this.fogs.add(atmosphere)
    atmosphere.heightFog.set(this.getHeightFog())

    return () => {
      this.fogs.delete(atmosphere)
    }
  }

  /**
   * Applies the weather's lightning to a `Lightning` effect (`@earthkit/weather/effects`) now and on every `setSettings`.
   * A weather with none sets 0 flashes, which stands the effect's pass by. Returns a function that stops.
   */
  driveLightning(lightning: WeatherTarget<Partial<WeatherLightningSettings>>): () => void {
    return this.drive(this.lightnings, lightning, () => lightningSettingsForWeather(this.stateValue))
  }

  /**
   * Wets a `LensDroplets` effect (`@earthkit/weather/effects`) with the weather's rain now and on every `setSettings`. Dry
   * weather and snow set an amount of 0, which stands the effect's pass by. Returns a function that stops.
   */
  driveLensDroplets(lens: WeatherTarget<Partial<WeatherLensDropletsSettings>>): () => void {
    return this.drive(this.lenses, lens, () => lensDropletsSettingsForWeather(this.stateValue))
  }

  protected drive<Settings extends object>(
    targets: Set<WeatherTarget<Partial<Settings>>>,
    target: WeatherTarget<Partial<Settings>>,
    settings: () => Settings,
  ): () => void {
    targets.add(target)
    mergeSettings(target, settings())

    return () => {
      targets.delete(target)
    }
  }

  /** The settings the `Precipitation` effect takes for this weather. */
  getPrecipitationSettings(): WeatherPrecipitationSettings {
    return precipitationSettingsForWeather(this.stateValue)
  }

  /** The atmosphere's height fog for this weather. */
  getHeightFog(): Required<HeightFogOptions> {
    return heightFogForWeather(this.stateValue)
  }

  protected applyToPrecipitation(precipitation: WeatherTarget<Partial<WeatherPrecipitationSettings>>): void {
    mergeSettings(precipitation, this.getPrecipitationSettings())
  }

  protected applyToClouds(clouds: WeatherTarget<Partial<WeatherCloudSettings>>): void {
    mergeSettings(clouds, this.getCloudSettings())
  }

  protected applyToWater(water: WeatherTarget<Partial<WeatherWaterSettings>>, options: WeatherWaterOptions): void {
    mergeSettings(water, this.getWaterSettings(options))
  }
}

/** Sets a target's settings over its others: the weather's own win, what it does not set stays. */
const mergeSettings = <Settings extends object>(target: WeatherTarget<Partial<Settings>>, settings: Settings): void => {
  target.setSettings({ ...target.settings, ...settings })
}
