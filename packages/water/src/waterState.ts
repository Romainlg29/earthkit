import { Color, type ColorRepresentation } from 'three'

import { computeWaterOptics, surfaceRoughness, whitecapCoverage } from './optics.js'
import { peakPeriodSeconds, significantWaveHeight, type SeaStateOptions, type SwellOptions } from './waves/spectrum.js'
import { SURF_BEACH_SLOPE, SURF_HEIGHT_SHARE, SURF_MAXIMUM_PERIOD_SECONDS, SURF_MINIMUM_PERIOD_SECONDS } from './waves/surf.js'
import { WATER_PRESETS, type WaterPresetValues } from './presets.js'

import type { WaterSettings, WaterState, WaterSwell } from './waterSettings.js'
import { DEFAULT_SWELL_PERIOD_SECONDS } from './waterSettings.js'

/** @internal */
export const DEFAULT_FLAT_MAP_COLOR = '#a0c8f0'
/** @internal */
export const DEFAULT_SEAFLOOR_COLOR = '#c2b280'

/** Throws, stating the fix, on a colour string three does not know (it would draw white, or keep the last colour). */
const checkColor = (setting: string, value: ColorRepresentation | null | undefined): void => {
  if (typeof value === 'string' && !isKnownColor(value)) {
    throw new Error(`Water: ${setting} must be a CSS colour ('#1b4f8a', 'rgb(27, 79, 138)', 'steelblue'), got "${value}".`)
  }
}

const isKnownColor = (value: string): boolean => {
  // Two different starting colours: an unknown string leaves each as it was.
  const first = new Color(1, 0, 0)
  const second = new Color(0, 0, 1)
  const warn = console.warn

  console.warn = () => {}
  try {
    first.setStyle(value)
    second.setStyle(value)
  } finally {
    console.warn = warn
  }

  return first.equals(second)
}

/**

 * The wind and water a sea state needs, from the resolved settings.

 *

 * @internal

 */
export const seaStateOf = (state: WaterState): SeaStateOptions => {
  return {
    windSpeedMetersPerSecond: state.windSpeedMetersPerSecond,
    windDirectionDegrees: state.windDirectionDegrees,
    fetchKilometers: state.fetchKilometers,
    temperatureCelsius: state.temperatureCelsius,
    salinityPartsPerThousand: state.salinityPartsPerThousand,
    swell: state.swell,
  }
}

const inRange = (value: number, minimum: number, maximum: number): boolean => {
  return Number.isFinite(value) && value >= minimum && value <= maximum
}

/** A swell setting with its defaults filled in, null for none (or no height). Throws, stating the fix, out of range. */
const resolveSwell = (swell: WaterSwell | null, windDirectionDegrees: number): SwellOptions | null => {
  if (swell === null) return null

  const periodSeconds = swell.periodSeconds ?? DEFAULT_SWELL_PERIOD_SECONDS
  const directionDegrees = swell.directionDegrees ?? windDirectionDegrees

  if (!inRange(swell.heightMeters, 0, 15)) throw new Error(`Water: swell.heightMeters must be between 0 and 15 (null for no swell), got ${swell.heightMeters}.`)

  // The longest cascade (800 m) samples long waves coarsely (its longest are 22.6 s, then about 19 s and 16 s): past
  // 20 s a swell would hardly be drawn at its own period.
  if (!inRange(periodSeconds, 4, 20)) throw new Error(`Water: swell.periodSeconds must be between 4 and 20, got ${periodSeconds}.`)

  if (!Number.isFinite(directionDegrees)) {
    throw new Error(`Water: swell.directionDegrees must be a finite number (270: from the west), got ${directionDegrees}.`)
  }

  if (swell.heightMeters === 0) return null

  return { heightMeters: swell.heightMeters, periodSeconds, directionDegrees }
}

/**
 * The settings resolved over their preset. Throws, stating the fix, on a value out of range.
 *
 * @example
 * ```ts
 * import { resolveWaterState } from '@earthkit/water'
 *
 * const state = resolveWaterState({ preset: 'storm', windSpeedMetersPerSecond: 25 })
 * ```
 */
export const resolveState = (settings: WaterSettings): WaterState => {
  const presetName = settings.preset ?? 'breeze'

  if (!Object.hasOwn(WATER_PRESETS, presetName)) {
    throw new Error(
      `Water: unknown preset "${presetName}". Use one of ${Object.keys(WATER_PRESETS)
        .map(name => `'${name}'`)
        .join(', ')}.`,
    )
  }

  const preset = WATER_PRESETS[presetName]
  const sea = resolveSea(settings, preset)
  const style = resolveStyle(settings, preset)

  checkSea(sea)
  checkStyle(style, sea)
  const swell = resolveSwell(style.swellSetting, sea.windDirectionDegrees)

  checkColor('color', style.fixedColor)
  checkColor('flatMapColor', settings.flatMapColor)
  checkColor('seafloorColor', settings.seafloorColor)
  checkSurf(settings)
  const seafloorSlope = settings.seafloorSlope ?? SURF_BEACH_SLOPE
  const caustics = settings.caustics ?? 1

  checkShore(settings, seafloorSlope, caustics)
  const optics = computeWaterOptics({
    chlorophyllMilligramsPerCubicMeter: sea.chlorophyllMilligramsPerCubicMeter,
    salinityPartsPerThousand: sea.salinityPartsPerThousand,
  })
  const albedo = style.fixedColor === null ? optics.deepAlbedo : (new Color(style.fixedColor).toArray() as [number, number, number])
  // A fixed style has no foam: it draws the sea as given.
  const whitecaps = style.fixedColor === null ? whitecapCoverage(sea.windSpeedMetersPerSecond) : 0
  const windRoughness = surfaceRoughness(sea.windSpeedMetersPerSecond)
  const waves = settings.waves ?? preset.waves
  const flags = resolveFlags(settings)

  return {
    preset: presetName,
    windSpeedMetersPerSecond: sea.windSpeedMetersPerSecond,
    chlorophyllMilligramsPerCubicMeter: sea.chlorophyllMilligramsPerCubicMeter,
    salinityPartsPerThousand: sea.salinityPartsPerThousand,
    waves,
    windDirectionDegrees: sea.windDirectionDegrees,
    fetchKilometers: sea.fetchKilometers,
    swell,
    temperatureCelsius: sea.temperatureCelsius,
    significantWaveHeightMeters: significantWaveHeight({ ...windSeaOf(sea), swell }),
    albedo,
    // Foam is matte: whitecaps roughen the sea in proportion.
    roughness: style.fixedRoughness ?? windRoughness + (1 - windRoughness) * whitecaps,
    whitecapCoverage: whitecaps,
    cloudCover: style.cloudCover,
    diffuseAttenuationPerMeter: optics.diffuseAttenuationPerMeter,
    crestTransmittance: style.fixedColor === null ? optics.crestTransmittance : [0, 0, 0],
    imageryOpacity: style.imageryOpacity,
    depthFromElevation: flags.depthFromElevation,
    seafloorFromShore: flags.seafloorFromShore,
    seafloorSlope,
    caustics,
    bathymetryUrl: flags.bathymetryUrl,
    waveSeed: style.waveSeed,
    waveMesh: flags.waveMesh,
    ...resolveSurf(settings, sea, swell, waves),
  }
}

const resolveFlags = (settings: WaterSettings): Pick<WaterState, 'depthFromElevation' | 'seafloorFromShore' | 'bathymetryUrl' | 'waveMesh'> => ({
  depthFromElevation: settings.depthFromElevation ?? false,
  seafloorFromShore: settings.seafloorFromShore ?? true,
  bathymetryUrl: settings.bathymetry?.url ?? settings.bathymetry?.tileJsonUrl ?? null,
  waveMesh: settings.waveMesh ?? true,
})

interface ResolvedSea {
  windSpeedMetersPerSecond: number
  chlorophyllMilligramsPerCubicMeter: number
  salinityPartsPerThousand: number
  windDirectionDegrees: number
  fetchKilometers: number
  temperatureCelsius: number
}

interface ResolvedStyle {
  imageryOpacity: number
  fixedRoughness: number | null
  fixedColor: ColorRepresentation | null
  waveSeed: number
  cloudCover: number
  swellSetting: WaterSwell | null
}

const resolveSea = (settings: WaterSettings, preset: WaterPresetValues): ResolvedSea => ({
  windSpeedMetersPerSecond: settings.windSpeedMetersPerSecond ?? preset.windSpeedMetersPerSecond,
  chlorophyllMilligramsPerCubicMeter: settings.chlorophyllMilligramsPerCubicMeter ?? preset.chlorophyllMilligramsPerCubicMeter,
  salinityPartsPerThousand: settings.salinityPartsPerThousand ?? preset.salinityPartsPerThousand,
  windDirectionDegrees: settings.windDirectionDegrees ?? 270,
  fetchKilometers: settings.fetchKilometers ?? preset.fetchKilometers,
  temperatureCelsius: settings.temperatureCelsius ?? preset.temperatureCelsius,
})

const resolveStyle = (settings: WaterSettings, preset: WaterPresetValues): ResolvedStyle => ({
  imageryOpacity: settings.imageryOpacity ?? 0,
  fixedRoughness: settings.roughness === undefined ? preset.roughness : settings.roughness,
  fixedColor: settings.color === undefined ? preset.color : settings.color,
  waveSeed: settings.waveSeed ?? 1,
  cloudCover: settings.cloudCover ?? preset.cloudCover,
  swellSetting: settings.swell === undefined ? preset.swell : settings.swell,
})

const windSeaOf = (sea: ResolvedSea): SeaStateOptions => ({
  windSpeedMetersPerSecond: sea.windSpeedMetersPerSecond,
  windDirectionDegrees: sea.windDirectionDegrees,
  fetchKilometers: sea.fetchKilometers,
  temperatureCelsius: sea.temperatureCelsius,
  salinityPartsPerThousand: sea.salinityPartsPerThousand,
})

/** Throws, stating the fix, on a wind or water setting out of range. */
const checkSea = (sea: ResolvedSea): void => {
  const { windSpeedMetersPerSecond, chlorophyllMilligramsPerCubicMeter, salinityPartsPerThousand } = sea

  if (!inRange(windSpeedMetersPerSecond, 0, 60)) throw new Error(`Water: windSpeedMetersPerSecond must be between 0 and 60, got ${windSpeedMetersPerSecond}.`)

  if (!inRange(chlorophyllMilligramsPerCubicMeter, 0, 100)) {
    throw new Error(`Water: chlorophyllMilligramsPerCubicMeter must be between 0 and 100 (0.1 for open ocean), got ${chlorophyllMilligramsPerCubicMeter}.`)
  }

  if (!inRange(salinityPartsPerThousand, 0, 45)) {
    throw new Error(`Water: salinityPartsPerThousand must be between 0 (fresh) and 45, got ${salinityPartsPerThousand}.`)
  }
}

/** Throws, stating the fix, on a look, wind direction, fetch, temperature, cloud or seed setting out of range. */
const checkStyle = (style: ResolvedStyle, sea: ResolvedSea): void => {
  const { imageryOpacity, fixedRoughness, cloudCover, waveSeed } = style
  const { windDirectionDegrees, fetchKilometers, temperatureCelsius } = sea

  if (!inRange(imageryOpacity, 0, 1)) throw new Error(`Water: imageryOpacity must be between 0 and 1, got ${imageryOpacity}.`)

  if (fixedRoughness !== null && !inRange(fixedRoughness, 0, 1)) {
    throw new Error(`Water: roughness must be between 0 and 1, or null for the wind's, got ${fixedRoughness}.`)
  }

  if (!Number.isFinite(windDirectionDegrees)) {
    throw new Error(`Water: windDirectionDegrees must be a finite number (270: from the west), got ${windDirectionDegrees}.`)
  }

  if (!inRange(fetchKilometers, 0.1, 5000)) throw new Error(`Water: fetchKilometers must be between 0.1 and 5000, got ${fetchKilometers}.`)

  if (!inRange(temperatureCelsius, -2, 40)) throw new Error(`Water: temperatureCelsius must be between -2 and 40 (liquid seawater), got ${temperatureCelsius}.`)

  if (!inRange(cloudCover, 0, 1)) throw new Error(`Water: cloudCover must be between 0 (clear) and 1 (overcast), got ${cloudCover}.`)

  if (!Number.isSafeInteger(waveSeed)) throw new Error(`Water: waveSeed must be an integer (the same seed draws the same sea), got ${waveSeed}.`)
}

/** Throws, stating the fix, on a surf setting out of range. */
const checkSurf = (settings: WaterSettings): void => {
  if (settings.surfHeightMeters !== undefined && !inRange(settings.surfHeightMeters, 0, 30)) {
    throw new Error(`Water: surfHeightMeters must be between 0 (no surf) and 30, got ${settings.surfHeightMeters}.`)
  }

  if (settings.surfDirectionDegrees !== undefined && !Number.isFinite(settings.surfDirectionDegrees)) {
    throw new Error(`Water: surfDirectionDegrees must be a finite number (270: from the west), got ${settings.surfDirectionDegrees}.`)
  }

  if (settings.surfPeriodSeconds !== undefined && !inRange(settings.surfPeriodSeconds, 2, 30)) {
    throw new Error(`Water: surfPeriodSeconds must be between 2 and 30, got ${settings.surfPeriodSeconds}.`)
  }
}

/** Throws, stating the fix, on a caustics, seafloor slope or sea level setting out of range. */
const checkShore = (settings: WaterSettings, seafloorSlope: number, caustics: number): void => {
  if (!inRange(caustics, 0, 4)) throw new Error(`Water: caustics must be between 0 (none) and 4 (1 is physical), got ${caustics}.`)

  if (!inRange(seafloorSlope, 0.002, 0.5)) throw new Error(`Water: seafloorSlope must be between 0.002 and 0.5 (0.03, a sandy beach), got ${seafloorSlope}.`)

  if (settings.seaLevelMeters !== undefined && !Number.isFinite(settings.seaLevelMeters)) {
    throw new Error(`Water: seaLevelMeters must be a finite number, got ${settings.seaLevelMeters}.`)
  }
}

/** The surf's height, period and direction, from the settings or the wind's sea and the swell off the coast. */
const resolveSurf = (
  settings: WaterSettings,
  sea: ResolvedSea,
  swell: SwellOptions | null,
  waves: boolean,
): Pick<WaterState, 'surfHeightMeters' | 'surfPeriodSeconds' | 'surfDirectionDegrees'> => {
  // The surf comes from the wind's sea and the swell together, at the period of whichever is taller off the coast.
  const windSurfHeight = significantWaveHeight(windSeaOf(sea)) * SURF_HEIGHT_SHARE
  const swellHeight = swell?.heightMeters ?? 0
  const swellLeads = swell !== null && swellHeight >= windSurfHeight
  const peakPeriod = swellLeads ? swell.periodSeconds : peakPeriodSeconds(sea.windSpeedMetersPerSecond, sea.fetchKilometers * 1000)

  return {
    surfHeightMeters: waves ? (settings.surfHeightMeters ?? Math.hypot(windSurfHeight, swellHeight)) : 0,
    surfPeriodSeconds: settings.surfPeriodSeconds ?? Math.min(Math.max(peakPeriod, SURF_MINIMUM_PERIOD_SECONDS), SURF_MAXIMUM_PERIOD_SECONDS),
    surfDirectionDegrees: settings.surfDirectionDegrees ?? (swellLeads ? swell.directionDegrees : sea.windDirectionDegrees),
  }
}
