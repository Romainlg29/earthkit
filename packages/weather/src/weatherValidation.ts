import type { CloudType } from '@earthkit/clouds'
import { AEROSOL_TYPES } from '@earthkit/globe/atmosphere'

import type { PrecipitationKind } from './precipitation.js'
import type { WeatherCloudLayer, WeatherPrecipitation, WeatherPresetValues, WeatherState } from './Weather.js'

/**
 * Whether `value` is a finite number within the range, ends included.
 * @internal
 */
const inRange = (value: number, minimum: number, maximum: number): boolean => Number.isFinite(value) && value >= minimum && value <= maximum

/**
 * Throws, stating the fix, when a resolved weather state has a value out of range.
 * @internal
 */
export const validateWeatherState = (state: WeatherState): void => {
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

  validateClouds(state)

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
}

/** Throws, stating the fix, when the clouds' heights, type, density or layers above are out of range. */
const validateClouds = (state: WeatherState): void => {
  if (!inRange(state.cloudAltitudeMeters, 100, 20_000)) {
    throw new Error(`Weather: cloudAltitudeMeters must be between 100 and 20000, got ${String(state.cloudAltitudeMeters)}.`)
  }

  if (!inRange(state.cloudThicknessMeters, 0, 10_000)) {
    throw new Error(`Weather: cloudThicknessMeters must be between 0 (a flat sheet) and 10000, got ${String(state.cloudThicknessMeters)}.`)
  }

  if (state.cloudType !== 'varied' && !isCloudType(state.cloudType)) {
    throw new Error(`Weather: cloudType must be 'varied' or one of ${CLOUD_TYPE_LIST}, got ${String(state.cloudType)}.`)
  }

  if (!Array.isArray(state.cloudLayersAbove)) {
    throw new Error(`Weather: cloudLayersAbove must be an array of layers, lowest first ([] for none), got ${String(state.cloudLayersAbove)}.`)
  }

  state.cloudLayersAbove.forEach(validateCloudLayer)

  if (!(Number.isFinite(state.cloudDensityScale) && state.cloudDensityScale >= 0)) {
    throw new Error(`Weather: cloudDensityScale must be 0 or more (1 is the clouds' default), got ${String(state.cloudDensityScale)}.`)
  }
}

/** `@earthkit/clouds`' cloud types, without importing its runtime (a `Record` so a new type fails to compile here). */
const CLOUD_TYPE_NAMES: Readonly<Record<CloudType, true>> = { cirrus: true, stratus: true, stratocumulus: true, cumulus: true }

/** The cloud types, listed for an error. */
const CLOUD_TYPE_LIST = Object.keys(CLOUD_TYPE_NAMES).join(', ')

/** Whether a value names one of `@earthkit/clouds`' cloud types. */
const isCloudType = (value: unknown): boolean => typeof value === 'string' && Object.hasOwn(CLOUD_TYPE_NAMES, value)

/** Throws, stating the fix, when a layer of `cloudLayersAbove` has a value out of range. */
const validateCloudLayer = (layer: WeatherCloudLayer, index: number): void => {
  const name = `cloudLayersAbove[${String(index)}]`

  if (typeof layer !== 'object' || layer === null) {
    throw new Error(`Weather: ${name} must be a layer ({ cloudType, cloudCover, altitudeMeters, thicknessMeters }), got ${String(layer)}.`)
  }

  if (!isCloudType(layer.cloudType)) throw new Error(`Weather: ${name}.cloudType must be one of ${CLOUD_TYPE_LIST}, got ${String(layer.cloudType)}.`)

  if (!inRange(layer.cloudCover, 0, 1)) throw new Error(`Weather: ${name}.cloudCover must be between 0 and 1, got ${String(layer.cloudCover)}.`)

  if (!inRange(layer.altitudeMeters, 100, 20_000)) {
    throw new Error(`Weather: ${name}.altitudeMeters must be between 100 and 20000 (cirrus sit at 8000 to 12000), got ${String(layer.altitudeMeters)}.`)
  }

  if (!inRange(layer.thicknessMeters, 0, 10_000)) {
    throw new Error(`Weather: ${name}.thicknessMeters must be between 0 (a flat sheet) and 10000, got ${String(layer.thicknessMeters)}.`)
  }
}

/** Every kind of precipitation. */
export const PRECIPITATIONS: ReadonlySet<WeatherPrecipitation> = new Set<WeatherPrecipitation>(['none', 'rain', 'snow'])

/**
 * The rate each kind of precipitation takes when a preset that has none is given one, mm/h: moderate.
 *
 * @example
 * import { PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR } from '@earthkit/weather'
 *
 * console.log(PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR.rain) // 4
 */
export const PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR: Readonly<Record<PrecipitationKind, number>> = { rain: 4, snow: 1.5 }

/**
 * The rate for a kind: none falls at 0; a kind the preset brings at its rate, another at its default rate.
 * @internal
 */
export const precipitationRate = (precipitation: WeatherPrecipitation, rate: number | undefined, preset: Readonly<WeatherPresetValues>): number => {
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
