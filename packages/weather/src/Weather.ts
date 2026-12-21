import { AtmosphereParameters, HAZE_PARAMETERS, type AerosolType, type AtmosphereParametersOverrides, type HeightFogOptions } from '@earthkit/globe/atmosphere'

import type { CloudType } from '@earthkit/clouds'

import { precipitationRate, PRECIPITATIONS, validateWeatherState } from './weatherValidation.js'
import { WEATHER_PRESETS } from './weatherPresets.js'
import type { LensDropletsSettings } from './lensDroplets.js'
import { LIGHTNING_DEFAULTS, NEAREST_BOLT_METERS, type LightningSettings } from './lightning.js'
import { precipitationDensity, type PrecipitationKind, type PrecipitationSettings } from './precipitation.js'

/** A ready-made weather: the starting point that the other settings override. */
export type WeatherPreset = 'clear' | 'fair' | 'hazy' | 'overcast' | 'storm' | 'rain' | 'snow' | 'foggy'

/** What falls from the clouds, if anything. */
export type WeatherPrecipitation = 'none' | PrecipitationKind

export { PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR } from './weatherValidation.js'

/**
 * A cloud layer over the weather's low clouds: altocumulus or altostratus in the middle of the sky, cirrus high up.
 *
 * @example
 * import type { WeatherCloudLayer } from '@earthkit/weather'
 *
 * const cirrus: WeatherCloudLayer = { cloudType: 'cirrus', cloudCover: 0.3, altitudeMeters: 9000, thicknessMeters: 0 }
 */
export interface WeatherCloudLayer {
  /** The kind of cloud (`CLOUD_TYPES` of `@earthkit/clouds`): `'stratocumulus'` for altocumulus puffs, `'stratus'` for an altostratus sheet, `'cirrus'`. */
  readonly cloudType: CloudType
  /** The share of the sky the layer covers, 0 to 1. */
  readonly cloudCover: number
  /** Its base above the ellipsoid, metres, 100 to 20 000. */
  readonly altitudeMeters: number
  /** How far its densest clouds rise above its base, metres, 0 (a flat sheet) to 10 000. */
  readonly thicknessMeters: number
}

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
  /**
   * The kind of the low clouds (`CLOUD_TYPES` of `@earthkit/clouds`, or `'varied'`): cumulus on a fair day, a stratocumulus
   * deck when overcast, stratus under rain or snow. Default: the preset's.
   */
  cloudType?: CloudType | 'varied'
  /** The layers over the low clouds, lowest first (`WeatherCloudLayer`), each drawn by its own `Clouds`. Default: the preset's. */
  cloudLayersAbove?: readonly WeatherCloudLayer[]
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
  readonly cloudType: CloudType | 'varied'
  readonly cloudLayersAbove: readonly WeatherCloudLayer[]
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

export { WEATHER_PRESETS } from './weatherPresets.js'

/** What a layer the weather does not have takes: no cover, as high as cirrus. */
const MISSING_LAYER: WeatherCloudLayer = { cloudType: 'cirrus', cloudCover: 0, altitudeMeters: 9000, thicknessMeters: 0 }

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
  cloudType: CloudType | 'varied'
  /** How far one sees through the rain or snow under the low clouds' cores, metres (`Infinity` with none, and above them). */
  showerVisibilityMeters: number
}

/** Options of `Weather.driveClouds`. */
export interface WeatherCloudOptions {
  /**
   * Which of the weather's cloud layers the clouds draw: 0 the low clouds, 1 the first of `cloudLayersAbove`, and so on. A
   * layer the weather does not have (fewer layers above in its preset) gets no cover. Default: 0.
   */
  layer?: number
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
    ...windAndHazeOf(settings, values),
    ...cloudHeightsOf(settings, values),
    cloudDensityScale: settings.cloudDensityScale ?? cloudDensityScaleForCover(cloudCover),
    precipitation,
    precipitationMillimetersPerHour: precipitationRate(precipitation, settings.precipitationMillimetersPerHour, values),
    ...fogOf(settings, values),
    lightningFlashesPerMinute: settings.lightningFlashesPerMinute ?? values.lightningFlashesPerMinute,
  }

  validateWeatherState(state)

  return state
}

/** The wind and the haze: each the setting if given, else the preset's value. */
const windAndHazeOf = (settings: WeatherSettings, values: WeatherPresetValues) => ({
  windSpeedMetersPerSecond: settings.windSpeedMetersPerSecond ?? values.windSpeedMetersPerSecond,
  windDirectionDegrees: settings.windDirectionDegrees ?? values.windDirectionDegrees,
  visibilityMeters: settings.visibilityMeters ?? values.visibilityMeters,
  aerosol: settings.aerosol ?? values.aerosol,
})

/** The clouds' altitude, thickness, type and layers above: each the setting if given, else the preset's value. */
const cloudHeightsOf = (settings: WeatherSettings, values: WeatherPresetValues) => ({
  cloudAltitudeMeters: settings.cloudAltitudeMeters ?? values.cloudAltitudeMeters,
  cloudThicknessMeters: settings.cloudThicknessMeters ?? values.cloudThicknessMeters,
  cloudType: settings.cloudType ?? values.cloudType,
  cloudLayersAbove: settings.cloudLayersAbove ?? values.cloudLayersAbove,
})

/** The height fog: each the setting if given, else the preset's value. */
const fogOf = (settings: WeatherSettings, values: WeatherPresetValues) => ({
  fogVisibilityMeters: settings.fogVisibilityMeters ?? values.fogVisibilityMeters,
  fogAltitudeMeters: settings.fogAltitudeMeters ?? values.fogAltitudeMeters,
  fogScaleHeightMeters: settings.fogScaleHeightMeters ?? values.fogScaleHeightMeters,
})

/**
 * The clouds' settings for one of a weather's cloud layers (`layer` 0, the default, the low clouds; 1 the first of
 * `cloudLayersAbove`): its cover, density, type and heights, and the wind at its height. The clouds drift east or west
 * only, so the wind's eastward part carries them (none in a north or south wind). A layer the weather does not have gets
 * no cover, so its clouds draw nothing until a weather with that layer comes.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 * import { cloudSettingsForWeather, resolveWeatherState } from '@earthkit/weather'
 *
 * const state = resolveWeatherState({ preset: 'fair' })
 * const cumulus = new Clouds()
 * const cirrus = new Clouds()
 * cumulus.setSettings({ ...cumulus.settings, ...cloudSettingsForWeather(state) })
 * cirrus.setSettings({ ...cirrus.settings, ...cloudSettingsForWeather(state, 1) })
 */
export const cloudSettingsForWeather = (state: WeatherState, layer = 0): WeatherCloudSettings => {
  if (!(Number.isInteger(layer) && layer >= 0)) {
    throw new Error(`Weather: a cloud layer is 0 (the low clouds) or 1, 2… (the cloudLayersAbove), got ${String(layer)}.`)
  }

  // A layer the weather lacks stays high with no cover, so its pass keeps its place over the low clouds.
  const above = layer > 0 ? (state.cloudLayersAbove[layer - 1] ?? MISSING_LAYER) : undefined
  const altitudeMeters = above?.altitudeMeters ?? state.cloudAltitudeMeters
  // Higher layers ride a stronger wind: the 1/7 power law over the low clouds' height.
  const windFactor = CLOUD_WIND_FACTOR * (altitudeMeters / state.cloudAltitudeMeters) ** (1 / 7)
  // The wind blows from windDirectionDegrees: from the west (270) it carries the clouds east.
  const eastward = -Math.sin((state.windDirectionDegrees * Math.PI) / 180) * state.windSpeedMetersPerSecond * windFactor
  const coverage = above?.cloudCover ?? state.cloudCover

  return {
    coverage,
    densityScale: above === undefined ? state.cloudDensityScale : cloudDensityScaleForCover(coverage),
    // Rounded so that a wind from due north is 0, not a float residue.
    windMetersPerSecond: Math.round(eastward * 1000) / 1000 + 0,
    altitudeMeters,
    thicknessMeters: above?.thicknessMeters ?? state.cloudThicknessMeters,
    cloudType: above?.cloudType ?? state.cloudType,
    showerVisibilityMeters: showerVisibilityMeters(state, layer),
  }
}

/**
 * How far one sees through the weather's rain or snow, metres, from its rate: rain's extinction 0.25 R^0.63 per km
 * (R in mm/h), snow's about 1.3 S^0.7 (S as melted water); `Infinity` when dry, and for the layers above the low clouds.
 */
const showerVisibilityMeters = ({ precipitation, precipitationMillimetersPerHour: rate }: WeatherState, layer: number): number => {
  if (layer > 0 || precipitation === 'none' || rate <= 0) return Infinity

  const extinctionPerKilometer = precipitation === 'snow' ? 1.3 * rate ** 0.7 : 0.25 * rate ** 0.63

  return Math.max((1000 * Math.log(50)) / extinctionPerKilometer, 10)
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

/** The share of the visibility bolts strike within. */
const LIGHTNING_VISIBILITY_SHARE = 0.8

/** The weather's settings for the `Lightning` effect. */
export type WeatherLightningSettings = Required<Pick<LightningSettings, 'flashesPerMinute' | 'cloudBaseMeters' | 'farthestBoltMeters'>>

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
  // Within the haze's visibility, where a bolt still shows through it.
  const farthestBoltMeters = Math.min(Math.max(LIGHTNING_VISIBILITY_SHARE * state.visibilityMeters, NEAREST_BOLT_METERS), LIGHTNING_DEFAULTS.farthestBoltMeters)

  return { flashesPerMinute: state.lightningFlashesPerMinute, cloudBaseMeters: state.cloudAltitudeMeters, farthestBoltMeters }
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
  protected readonly clouds = new Map<WeatherTarget<Partial<WeatherCloudSettings>>, number>()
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

  /** The settings the clouds of one of its layers take for this weather (0, the default, the low clouds; see `cloudSettingsForWeather`). */
  getCloudSettings(layer = 0): WeatherCloudSettings {
    return cloudSettingsForWeather(this.stateValue, layer)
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
    for (const [clouds, layer] of this.clouds) this.applyToClouds(clouds, layer)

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
   * shadows): its low clouds, or with `layer` one of its `cloudLayersAbove`. Returns a function that stops; the clouds keep
   * the last weather.
   */
  driveClouds(clouds: WeatherTarget<Partial<WeatherCloudSettings>>, options: WeatherCloudOptions = {}): () => void {
    const layer = options.layer ?? 0

    this.applyToClouds(clouds, layer)
    this.clouds.set(clouds, layer)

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

  protected applyToClouds(clouds: WeatherTarget<Partial<WeatherCloudSettings>>, layer: number): void {
    mergeSettings(clouds, this.getCloudSettings(layer))
  }

  protected applyToWater(water: WeatherTarget<Partial<WeatherWaterSettings>>, options: WeatherWaterOptions): void {
    mergeSettings(water, this.getWaterSettings(options))
  }
}

/** Sets a target's settings over its others: the weather's own win, what it does not set stays. */
const mergeSettings = <Settings extends object>(target: WeatherTarget<Partial<Settings>>, settings: Settings): void => {
  target.setSettings({ ...target.settings, ...settings })
}
