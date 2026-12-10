import { Vector3 } from 'three'

import type { AtmosphereParameters } from './AtmosphereParameters.js'
import { getStandardAir, type StandardAir } from './standardAtmosphere.js'

/** Reused by `getRayleighDensity`, which the CPU transmittance integral calls 501 times a lookup. */
const standardAirScratch: Partial<StandardAir> = {}

// The optics of the air, shared with flight effects. @aeronautic/core describes haze by the day's
// visibility (Koschmieder), with Ångström's spectral law, a single scattering albedo and a Henyey-Greenstein
// asymmetry; these are the same constants, so a scene built with `AtmosphereParameters.fromVisibility` and
// an effect built from the same visibility see one haze.

/** Koschmieder's constant: -ln(0.02), the eye's contrast threshold. Visibility = constant / extinction. */
export const KOSCHMIEDER_CONSTANT = 3.912
/** Wavelength at which visibility is defined, the eye's peak sensitivity. */
export const VISIBILITY_WAVELENGTH_NANOMETERS = 550
/** Ångström exponent of continental haze: aerosol extinction goes as wavelength^-exponent. */
export const ANGSTROM_EXPONENT = 1.3
/** Share of the light continental haze scatters rather than absorbs, at 550 nm. */
export const AEROSOL_SINGLE_SCATTERING_ALBEDO = 0.9
/** Asymmetry of haze's phase function: light is scattered mostly forwards. */
export const AEROSOL_PHASE_ASYMMETRY = 0.7

/**
 * Relative density of air molecules at an altitude (CPU mirror of `AtmosphereModel.rayleighDensity`).
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, getRayleighDensity } from '@earthkit/globe/atmosphere'
 *
 * const parameters = AtmosphereParameters.create()
 * const densityAtTenKilometers = getRayleighDensity(parameters, 10_000) // about 0.34
 * ```
 */
export const getRayleighDensity = (parameters: AtmosphereParameters, altitudeMeters: number): number => {
  if (parameters.rayleighDensityProfile === 'exponential') {
    return Math.min(Math.max(Math.exp(-altitudeMeters / parameters.rayleighScaleHeightMeters), 0), 1)
  }

  return getStandardAir(altitudeMeters, parameters.temperatureOffsetKelvin, standardAirScratch).densityRatio
}

/**
 * Relative aerosol density at an altitude (CPU mirror of `AtmosphereModel.mieDensity`).
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, getMieDensity } from '@earthkit/globe/atmosphere'
 *
 * const parameters = AtmosphereParameters.create()
 * const densityAtOneKilometer = getMieDensity(parameters, 1000)
 * ```
 */
export const getMieDensity = (parameters: AtmosphereParameters, altitudeMeters: number): number => {
  return Math.min(Math.max(Math.exp(-altitudeMeters / parameters.mieScaleHeightMeters), 0), 1)
}

/**
 * Relative ozone density at an altitude (CPU mirror of `AtmosphereModel.ozoneDensity`).
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, getOzoneDensity } from '@earthkit/globe/atmosphere'
 *
 * const parameters = AtmosphereParameters.create()
 * const densityInTheOzoneLayer = getOzoneDensity(parameters, parameters.ozoneCenterAltitudeMeters) // 1
 * ```
 */
export const getOzoneDensity = (parameters: AtmosphereParameters, altitudeMeters: number): number => {
  return Math.max(1 - Math.abs(altitudeMeters - parameters.ozoneCenterAltitudeMeters) / parameters.ozoneHalfWidthMeters, 0)
}

/**
 * Extinction of the air at one altitude, per metre, at the three wavelengths (red, green, blue).
 * Shaped like @aeronautic/core's `Extinction` (`rayleigh`, `aerosol`), so its `transmission` and the lights
 * and flares that take one can be handed the sky's own air.
 */
export interface AirExtinction {
  /** By air molecules, which scatter and do not absorb. */
  rayleigh: [number, number, number]
  /** By aerosols (haze), scattered and absorbed. */
  aerosol: [number, number, number]
  /** By ozone, which absorbs only. Not part of @aeronautic's shape; negligible near the ground. */
  ozone: [number, number, number]
}

/**
 * The extinction of the air at an altitude, from the atmosphere's own profiles.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, getAirExtinction, type AirExtinction } from '@earthkit/globe/atmosphere'
 *
 * const parameters = AtmosphereParameters.create()
 * const reused: AirExtinction = { rayleigh: [0, 0, 0], aerosol: [0, 0, 0], ozone: [0, 0, 0] }
 * const { rayleigh, aerosol } = getAirExtinction(parameters, 2000, reused)
 * ```
 */
export const getAirExtinction = (parameters: AtmosphereParameters, altitudeMeters: number, target?: AirExtinction): AirExtinction => {
  const result = target ?? { rayleigh: [0, 0, 0], aerosol: [0, 0, 0], ozone: [0, 0, 0] }
  const rayleighDensity = getRayleighDensity(parameters, altitudeMeters)
  const mieDensity = getMieDensity(parameters, altitudeMeters)
  const ozoneDensity = getOzoneDensity(parameters, altitudeMeters)
  const { rayleighScatteringPerMeter: rayleigh, mieExtinctionPerMeter: mie, ozoneAbsorptionPerMeter: ozone } = parameters

  result.rayleigh[0] = rayleigh.x * rayleighDensity
  result.rayleigh[1] = rayleigh.y * rayleighDensity
  result.rayleigh[2] = rayleigh.z * rayleighDensity
  result.aerosol[0] = mie.x * mieDensity
  result.aerosol[1] = mie.y * mieDensity
  result.aerosol[2] = mie.z * mieDensity
  result.ozone[0] = ozone.x * ozoneDensity
  result.ozone[1] = ozone.y * ozoneDensity
  result.ozone[2] = ozone.z * ozoneDensity

  return result
}

/**
 * Horizontal visibility (meteorological optical range) at an altitude: Koschmieder's constant over the
 * extinction in the green channel, whose wavelength is the visibility's 550 nm by default.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, getVisibilityMeters } from '@earthkit/globe/atmosphere'
 *
 * const parameters = AtmosphereParameters.create()
 * const clear = getVisibilityMeters(parameters)
 * const hazy = getVisibilityMeters(AtmosphereParameters.fromVisibility(20_000)) // about 20,000
 * ```
 */
export const getVisibilityMeters = (parameters: AtmosphereParameters, altitudeMeters = 0): number => {
  const air = getAirExtinction(parameters, altitudeMeters)

  return KOSCHMIEDER_CONSTANT / Math.max(air.rayleigh[1] + air.aerosol[1] + air.ozone[1], 1e-12)
}

/** What `getHazeForVisibility` takes. */
export interface HazeOptions {
  /** Ångström exponent. Default: `ANGSTROM_EXPONENT` (continental haze). */
  angstromExponent?: number
  /** Single scattering albedo. Default: `AEROSOL_SINGLE_SCATTERING_ALBEDO`. */
  singleScatteringAlbedo?: number
}

/** Mie coefficients at the ground, per metre at the three wavelengths. */
export interface Haze {
  mieExtinctionPerMeter: Vector3
  mieScatteringPerMeter: Vector3
}

/**
 * The aerosol coefficients at the ground that give a visibility there, as @aeronautic/core's `extinction`
 * works them out: the total extinction at 550 nm is Koschmieder's constant over the visibility, the air
 * molecules take their share and the haze the rest, spread over the wavelengths by Ångström's law (relative to 550 nm). A
 * visibility longer than clean air allows (about 290 km on a standard day) leaves no haze.
 *
 * @param visibilityMeters Meteorological optical range at the ground.
 * @param parameters For the wavelengths and the air molecules' scattering at the ground.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, getHazeForVisibility } from '@earthkit/globe/atmosphere'
 *
 * const parameters = AtmosphereParameters.create()
 * const haze = getHazeForVisibility(20_000, parameters, { angstromExponent: 1.3 })
 * parameters.mieExtinctionPerMeter = haze.mieExtinctionPerMeter
 * parameters.mieScatteringPerMeter = haze.mieScatteringPerMeter
 * ```
 */
export const getHazeForVisibility = (visibilityMeters: number, parameters: AtmosphereParameters, options: HazeOptions = {}): Haze => {
  const { angstromExponent = ANGSTROM_EXPONENT, singleScatteringAlbedo = AEROSOL_SINGLE_SCATTERING_ALBEDO } = options
  const wavelengths = parameters.wavelengthsNanometers
  // The green channel stands for the visibility's wavelength (550 nm by default), as in @aeronautic/core.
  const molecules = parameters.rayleighScatteringPerMeter.y * getRayleighDensity(parameters, 0)
  const total = KOSCHMIEDER_CONSTANT / Math.max(visibilityMeters, 1)
  const haze = Math.max(total - molecules, 0)
  const atWavelength = (nanometers: number): number => haze * (nanometers / VISIBILITY_WAVELENGTH_NANOMETERS) ** -angstromExponent
  const mieExtinctionPerMeter = new Vector3(atWavelength(wavelengths.x), atWavelength(wavelengths.y), atWavelength(wavelengths.z))

  return { mieExtinctionPerMeter, mieScatteringPerMeter: mieExtinctionPerMeter.clone().multiplyScalar(singleScatteringAlbedo) }
}

/** A measured kind of haze, for `AtmosphereParameters.fromAerosol`. */
export type AerosolType = 'continentalClean' | 'continentalAverage' | 'urban' | 'maritimeClean' | 'desert'

/** The optics and typical amount of a kind of haze. */
export interface AerosolProperties {
  /** Share of the light the haze scatters rather than absorbs, at 550 nm. */
  singleScatteringAlbedo: number
  /**
   * Mean cosine of the scattering angle (the asymmetry parameter as climatologies tabulate it), at 550 nm.
   * `fromAerosol` converts it to the Cornette-Shanks parameter with `getCornetteShanksAsymmetry`.
   */
  meanScatteringCosine: number
  /** Ångström exponent: how much more it dims blue than red. Small for large particles (sea salt, dust). */
  angstromExponent: number
  /** A typical visibility at the ground on a day with this haze. */
  typicalVisibilityMeters: number
  /** Altitude over which the haze thins by a factor e, for the model's single exponential profile. */
  scaleHeightMeters: number
}

/**
 * Kinds of haze after the OPAC aerosol climatology (Hess, Koepke and Schult 1998, 80% relative humidity): the
 * single scattering albedo and mean scattering cosine at 550 nm as tabulated there, and the Ångström exponent as
 * the mean of OPAC's two bands (350 to 500 nm and 500 to 800 nm), which the model's 440 to 680 nm channels span.
 * The typical visibilities and the scale heights are tuned values, not OPAC's: OPAC layers its profiles (a mixing
 * layer, then a free troposphere), which the model's single exponential cannot follow.
 *
 * Soot makes urban haze absorb (grey-brown, darker skies near the horizon); sea salt makes maritime haze bright,
 * forward scattering and nearly grey (whitish horizons); mineral dust makes desert haze grey-yellow.
 */
export const AEROSOL_TYPES: Readonly<Record<AerosolType, Readonly<AerosolProperties>>> = {
  continentalClean: {
    singleScatteringAlbedo: 0.97,
    meanScatteringCosine: 0.71,
    angstromExponent: 1.26,
    typicalVisibilityMeters: 80_000,
    scaleHeightMeters: 2000,
  },
  continentalAverage: {
    singleScatteringAlbedo: 0.925,
    meanScatteringCosine: 0.7,
    angstromExponent: 1.27,
    typicalVisibilityMeters: 35_000,
    scaleHeightMeters: 1500,
  },
  urban: { singleScatteringAlbedo: 0.82, meanScatteringCosine: 0.69, angstromExponent: 1.29, typicalVisibilityMeters: 12_000, scaleHeightMeters: 1200 },
  maritimeClean: { singleScatteringAlbedo: 0.997, meanScatteringCosine: 0.77, angstromExponent: 0.1, typicalVisibilityMeters: 35_000, scaleHeightMeters: 1000 },
  desert: { singleScatteringAlbedo: 0.89, meanScatteringCosine: 0.73, angstromExponent: 0.19, typicalVisibilityMeters: 20_000, scaleHeightMeters: 2000 },
}

/**
 * Mean scattering cosine of the Cornette-Shanks phase function with parameter g: 3g(4 + g²) / (5(2 + g²)).
 *
 * @example
 * ```ts
 * import { getCornetteShanksMeanCosine } from '@earthkit/globe/atmosphere'
 *
 * const meanCosine = getCornetteShanksMeanCosine(0.65) // about 0.71
 * ```
 */
export const getCornetteShanksMeanCosine = (asymmetry: number): number => {
  const squared = asymmetry * asymmetry

  return (3 * asymmetry * (4 + squared)) / (5 * (2 + squared))
}

/**
 * The Cornette-Shanks parameter g (`miePhaseAsymmetry`) whose phase function has the given mean scattering cosine.
 * Cornette-Shanks scatters more forwards than Henyey-Greenstein with the same g, so a measured asymmetry of 0.71
 * needs g of about 0.65. Mean cosines outside [0, 1) are clamped.
 *
 * @example
 * ```ts
 * import { getCornetteShanksAsymmetry } from '@earthkit/globe/atmosphere'
 *
 * // A measured mean scattering cosine of 0.71 needs a Cornette-Shanks parameter of about 0.65.
 * const miePhaseAsymmetry = getCornetteShanksAsymmetry(0.71)
 * ```
 */
export const getCornetteShanksAsymmetry = (meanScatteringCosine: number): number => {
  const target = Math.min(Math.max(meanScatteringCosine, 0), 0.999)
  let asymmetry = target

  // Newton's method on a smooth increasing function: four steps reach double precision from g = mean cosine.
  for (let step = 0; step < 6; step += 1) {
    const squared = asymmetry * asymmetry
    const derivative = ((3 / 5) * ((4 + 3 * squared) * (2 + squared) - 2 * squared * (4 + squared))) / ((2 + squared) * (2 + squared))

    asymmetry -= (getCornetteShanksMeanCosine(asymmetry) - target) / derivative
  }

  return asymmetry
}
