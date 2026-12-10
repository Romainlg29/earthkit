/**
 * The sea state as a wave spectrum: how much of the surface's height variance each wavelength and direction holds, from
 * the wind (speed, direction, fetch) and the water (temperature and salinity, through gravity-capillary dispersion).
 */

/** Standard gravity, m/s². */
export const GRAVITY_METERS_PER_SECOND_SQUARED = 9.81

/** The sea state: the wind, the water and an optional swell. A new value reshapes the spectrum. */
export interface SeaStateOptions {
  /** Wind speed 10 m above the sea, m/s. */
  windSpeedMetersPerSecond: number
  /** The direction the wind blows from, degrees clockwise from north (270: a westerly, waves running east). */
  windDirectionDegrees: number
  /** The distance the wind has blown over open water, km: short fetch, short steep waves. */
  fetchKilometers: number
  /** Water temperature, degrees Celsius. */
  temperatureCelsius: number
  /** Salinity, parts per thousand (35 for the open ocean). */
  salinityPartsPerThousand: number
  /** A swell from a distant storm, on top of the wind's sea; none when left out. */
  swell?: SwellOptions | null
}

/** A swell: long, regular, long-crested waves raised by a distant storm, running on whatever the local wind does. */
export interface SwellOptions {
  /** Its significant wave height, metres. */
  heightMeters: number
  /** Its peak period, seconds: 8 for a young swell, 12 to 16 for one that crossed an ocean. */
  periodSeconds: number
  /** The direction it comes from, degrees clockwise from north, as a wind's. */
  directionDegrees: number
}

/**
 * Seawater density, kg/m³: UNESCO's equation of state reduced to its leading terms (within 0.1 % from 0 to 30 °C).
 * @example
 * import { seawaterDensity } from '@earthkit/water/physics'
 *
 * // Typical open ocean: 15 degrees Celsius, 35 parts per thousand of salt.
 * const density = seawaterDensity(15, 35)
 */
export const seawaterDensity = (temperatureCelsius: number, salinityPartsPerThousand: number): number => {
  const temperature = temperatureCelsius
  const fresh = 999.842594 + 6.793952e-2 * temperature - 9.09529e-3 * temperature ** 2 + 1.001685e-4 * temperature ** 3

  return fresh + (0.824493 - 4.0899e-3 * temperature) * salinityPartsPerThousand
}

/**
 * Surface tension of seawater, N/m: pure water's (Vargaftik 1983, linearised) plus salt's small rise (Sharqawy 2010).
 * @example
 * import { seawaterSurfaceTension } from '@earthkit/water/physics'
 *
 * const tension = seawaterSurfaceTension(15, 35)
 */
export const seawaterSurfaceTension = (temperatureCelsius: number, salinityPartsPerThousand: number): number => {
  return 0.0757 - 1.53e-4 * temperatureCelsius + 2.1e-5 * salinityPartsPerThousand
}

/**
 * Angular frequency of a deep-water wave of wavenumber `k` (rad/m), rad/s: gravity waves plus the capillary term that
 * takes over below about 2 cm, `ω² = g k + (σ/ρ) k³`.
 * @example
 * import { angularFrequency, seawaterDensity, seawaterSurfaceTension } from '@earthkit/water/physics'
 *
 * const surfaceTensionOverDensity = seawaterSurfaceTension(15, 35) / seawaterDensity(15, 35)
 * // A wave 63 m long (wavenumber 0.1 rad/m).
 * const frequency = angularFrequency(0.1, surfaceTensionOverDensity)
 */
export const angularFrequency = (wavenumber: number, surfaceTensionOverDensity: number): number => {
  return Math.sqrt(GRAVITY_METERS_PER_SECOND_SQUARED * wavenumber + surfaceTensionOverDensity * wavenumber ** 3)
}

/**
 * Internal. `dω/dk` of `angularFrequency`.
 * @example
 * // no-check
 * // const speed = groupVelocity(wavenumber, surfaceTensionOverDensity) // metres per second
 */
export const groupVelocity = (wavenumber: number, surfaceTensionOverDensity: number): number => {
  const frequency = angularFrequency(wavenumber, surfaceTensionOverDensity)

  return frequency === 0 ? 0 : (GRAVITY_METERS_PER_SECOND_SQUARED + 3 * surfaceTensionOverDensity * wavenumber ** 2) / (2 * frequency)
}

/**
 * The JONSWAP frequency spectrum (Hasselmann et al. 1973), m²·s: a sea growing under a steady wind over a fetch.
 * Peak frequency and Phillips constant from the fetch (`ωp = 22 (g²/(U F))^(1/3)`, `α = 0.076 (U²/(F g))^0.22`), peak
 * enhancement 3.3. Zero in still air.
 * @example
 * import { jonswapSpectrum } from '@earthkit/water/physics'
 *
 * // The energy at 0.4 rad/s in a 10 m/s wind that has blown over 100 km.
 * const energy = jonswapSpectrum(0.4, 10, 100_000)
 */
export const jonswapSpectrum = (frequency: number, windSpeedMetersPerSecond: number, fetchMeters: number): number => {
  if (frequency <= 0 || windSpeedMetersPerSecond <= 0) return 0

  return jonswapSpectrumWith(frequency, jonswapConstants(windSpeedMetersPerSecond, fetchMeters))
}

/** What `jonswapSpectrum` takes from the wind and the fetch alone: computed once for a whole grid. */
export interface JonswapConstants {
  /** The spectrum's peak angular frequency, rad/s. */
  peakFrequency: number
  /** The Phillips constant, from the fetch. */
  phillips: number
}

/**
 * Internal. `jonswapSpectrum`'s peak frequency and Phillips constant for a wind speed and a fetch.
 * @example
 * // no-check
 * // const constants = jonswapConstants(windSpeedMetersPerSecond, fetchMeters) // computed once for a whole grid
 */
export const jonswapConstants = (windSpeedMetersPerSecond: number, fetchMeters: number): JonswapConstants => {
  const gravity = GRAVITY_METERS_PER_SECOND_SQUARED

  return {
    peakFrequency: 22 * (gravity ** 2 / (windSpeedMetersPerSecond * fetchMeters)) ** (1 / 3),
    phillips: 0.076 * (windSpeedMetersPerSecond ** 2 / (fetchMeters * gravity)) ** 0.22,
  }
}

/** `jonswapSpectrum` with its constants given, for a wind over 0 and `frequency` over 0. */
const jonswapSpectrumWith = (frequency: number, { peakFrequency, phillips }: JonswapConstants): number => {
  const gravity = GRAVITY_METERS_PER_SECOND_SQUARED
  const width = frequency <= peakFrequency ? 0.07 : 0.09
  const peakEnhancement = 3.3 ** Math.exp(-((frequency - peakFrequency) ** 2) / (2 * width ** 2 * peakFrequency ** 2))

  return phillips * gravity ** 2 * frequency ** -5 * Math.exp(-1.25 * (peakFrequency / frequency) ** 4) * peakEnhancement
}

/**
 * The period of the waves carrying the most energy in a JONSWAP sea, seconds: `2π / ωp`, `ωp = 22 (g²/(U F))^(1/3)`.
 * Zero in still air.
 * @example
 * import { peakPeriodSeconds } from '@earthkit/water/physics'
 *
 * // A 10 m/s wind over 100 km of open water.
 * const period = peakPeriodSeconds(10, 100_000)
 */
export const peakPeriodSeconds = (windSpeedMetersPerSecond: number, fetchMeters: number): number => {
  if (windSpeedMetersPerSecond <= 0) return 0

  const gravity = GRAVITY_METERS_PER_SECOND_SQUARED

  return (2 * Math.PI) / (22 * (gravity ** 2 / (windSpeedMetersPerSecond * fetchMeters)) ** (1 / 3))
}

/** Spreading exponent of `directionalSpreading`: most energy within about 40° of downwind. */
const SPREADING_EXPONENT = 8

/** Spreading exponent of a swell: long-crested, most energy within about 15° of its direction. */
export const SWELL_SPREADING_EXPONENT = 40
const spreadingNormalisations = new Map<number, number>()

/** `1 / ∫ cos^(2s)(θ/2) dθ` over a turn, by the midpoint rule, so the spreading integrates to 1. */
const spreadingNormalisation = (exponent: number): number => {
  let normalisation = spreadingNormalisations.get(exponent)

  if (normalisation === undefined) {
    const steps = 4096
    let sum = 0

    for (let step = 0; step < steps; step++) {
      const angle = -Math.PI + ((step + 0.5) / steps) * 2 * Math.PI

      sum += Math.cos(angle / 2) ** (2 * exponent)
    }

    normalisation = 1 / (sum * ((2 * Math.PI) / steps))
    spreadingNormalisations.set(exponent, normalisation)
  }

  return normalisation
}

/**
 * How the energy spreads around a direction (Longuet-Higgins et al. 1963, `cos^2s(Δθ/2)`), per radian, integrating to 1
 * over a turn. `angleFromDownwind` in radians; `exponent` is s (8 by default, a wind sea's average).
 * @example
 * import { directionalSpreading } from '@earthkit/water/physics'
 *
 * // The share of energy per radian 20 degrees off downwind.
 * const share = directionalSpreading((20 * Math.PI) / 180)
 */
export const directionalSpreading = (angleFromDownwind: number, exponent = SPREADING_EXPONENT): number => {
  return spreadingNormalisation(exponent) * Math.abs(Math.cos(angleFromDownwind / 2)) ** (2 * exponent)
}

/**
 * How a wind sea's energy spreads around the wind at one frequency (Donelan, Hamilton & Hui 1985, with Banner's 1990
 * tail, as Horvath 2015 recommends for graphics): `β / (2 tanh(βπ)) sech²(βΔθ)`, per radian, integrating to 1 over a
 * turn. Narrowest at the peak (most energy within some 25° of downwind) and wider for shorter waves, so the long waves
 * run in long crests while the ripples cross them.
 * @example
 * import { donelanBannerSpreading } from '@earthkit/water/physics'
 *
 * // Waves at twice the peak frequency spread wider than the peak's.
 * const share = donelanBannerSpreading(0.3, 1.6, 0.8)
 */
export const donelanBannerSpreading = (angleFromDownwind: number, frequency: number, peakFrequency: number): number => {
  const beta = donelanBannerBeta(frequency / peakFrequency)

  return donelanBannerScale(beta) * sechSquared(beta * wrapAngle(angleFromDownwind))
}

/**
 * Internal. `donelanBannerSpreading`'s β for a frequency over the peak's: how narrow the spreading is at that frequency.
 * @example
 * // no-check
 * // const beta = donelanBannerBeta(frequency / peakFrequency)
 */
export const donelanBannerBeta = (ratio: number): number => {
  if (ratio < 0.95) return 2.61 * Math.max(ratio, 0.56) ** 1.3

  if (ratio < 1.6) return 2.28 * ratio ** -1.3

  return 10 ** (-0.4 + 0.8393 * Math.exp(-0.567 * Math.log(ratio * ratio)))
}

/**
 * Internal. `donelanBannerSpreading`'s normalisation for its β, `β / (2 tanh(βπ))`: the spreading is this times `sech²(βΔθ)`.
 * @example
 * // no-check
 * // const scale = donelanBannerScale(donelanBannerBeta(ratio))
 */
export const donelanBannerScale = (beta: number): number => {
  return beta / (2 * Math.tanh(beta * Math.PI))
}

/**
 * Internal. `sech²(x)`.
 * @example
 * // no-check
 * // const value = sechSquared(0.5)
 */
export const sechSquared = (x: number): number => {
  const sech = 1 / Math.cosh(x)

  return sech * sech
}

/**
 * Internal. An angle wrapped to a half turn either way, radians: sech² is not periodic.
 * @example
 * // no-check
 * // const angle = wrapAngle(3 * Math.PI) // -π
 */
export const wrapAngle = (angle: number): number => {
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI))
}

/** Peak enhancement of a swell's spectrum: far narrower than a growing sea's 3.3, as a swell is sorted by distance. */
const SWELL_PEAK_ENHANCEMENT = 7

/** The shape of a swell's frequency spectrum, unscaled: JONSWAP's at the swell's peak, sharpened. */
const swellShape = (frequency: number, peakFrequency: number): number => {
  if (frequency <= 0) return 0

  const width = frequency <= peakFrequency ? 0.07 : 0.09
  const peakEnhancement = SWELL_PEAK_ENHANCEMENT ** Math.exp(-((frequency - peakFrequency) ** 2) / (2 * width ** 2 * peakFrequency ** 2))

  return frequency ** -5 * Math.exp(-1.25 * (peakFrequency / frequency) ** 4) * peakEnhancement
}

const swellShapeIntegrals = new Map<number, number>()

/** `∫ swellShape dω`, by the midpoint rule from a fifth to five times the peak (where all but a trace of it lies). */
const swellShapeIntegral = (peakFrequency: number): number => {
  let integral = swellShapeIntegrals.get(peakFrequency)

  if (integral === undefined) {
    const steps = 2000
    const from = peakFrequency * 0.2
    const step = (peakFrequency * 5 - from) / steps

    integral = 0
    for (let index = 0; index < steps; index++) integral += swellShape(from + (index + 0.5) * step, peakFrequency) * step

    if (swellShapeIntegrals.size > 64) swellShapeIntegrals.clear()

    swellShapeIntegrals.set(peakFrequency, integral)
  }

  return integral
}

/**
 * A swell's frequency spectrum, m²·s, scaled so its height variance is `(heightMeters / 4)²`. Zero for no swell.
 * @example
 * import { swellFrequencySpectrum } from '@earthkit/water/physics'
 *
 * const energy = swellFrequencySpectrum(0.5, { heightMeters: 2, periodSeconds: 12, directionDegrees: 250 })
 */
export const swellFrequencySpectrum = (frequency: number, swell: SwellOptions): number => {
  if (!(swell.heightMeters > 0) || !(swell.periodSeconds > 0)) return 0

  const peakFrequency = (2 * Math.PI) / swell.periodSeconds

  return ((swell.heightMeters / 4) ** 2 * swellShape(frequency, peakFrequency)) / swellShapeIntegral(peakFrequency)
}

/** What the wavenumber spectra take from the sea state alone, computed once for a whole grid. */
export interface SeaStateConstants {
  /** Surface tension over density, m³/s². */
  surfaceTensionOverDensity: number
  /** The fetch, metres. */
  fetchMeters: number
  /** The direction the waves run to, radians counter-clockwise from east (the wavenumber plane's x axis). */
  downwindRadians: number
  /** The wind sea's peak angular frequency, rad/s (0 in still air). */
  peakFrequency: number
  /** The direction the swell runs to, as `downwindRadians`. */
  swellRadians: number
}

/**
 * Internal. What the wavenumber spectra take from a sea state alone (surface tension over density, fetch, the directions
 * the wind sea and the swell run to, the peak frequency), computed once for a whole grid.
 * @example
 * // no-check
 * // const constants = seaStateConstants(options)
 */
export const seaStateConstants = (options: SeaStateOptions): SeaStateConstants => {
  const density = seawaterDensity(options.temperatureCelsius, options.salinityPartsPerThousand)
  const tension = seawaterSurfaceTension(options.temperatureCelsius, options.salinityPartsPerThousand)
  // From the compass (clockwise from north, where the wind comes from) to the plane (counter-clockwise from east, where it goes).
  const towards = (fromDegrees: number) => Math.PI / 2 - ((fromDegrees + 180) * Math.PI) / 180
  const fetchMeters = options.fetchKilometers * 1000
  const peakPeriod = peakPeriodSeconds(options.windSpeedMetersPerSecond, fetchMeters)

  return {
    surfaceTensionOverDensity: tension / density,
    fetchMeters,
    downwindRadians: towards(options.windDirectionDegrees),
    peakFrequency: peakPeriod > 0 ? (2 * Math.PI) / peakPeriod : 0,
    swellRadians: towards(options.swell?.directionDegrees ?? options.windDirectionDegrees),
  }
}

/**
 * The wind sea's wavenumber spectrum per unit area of the plane, m⁴: height variance per `dkx dky` at `(kx, ky)` (rad/m,
 * x east, y north). From the frequency spectrum through the dispersion relation, spread around the wind
 * (`donelanBannerSpreading`).
 * @example
 * import { windWavenumberSpectrum, type SeaStateOptions } from '@earthkit/water/physics'
 *
 * const seaState: SeaStateOptions = {
 *   windSpeedMetersPerSecond: 10,
 *   windDirectionDegrees: 270,
 *   fetchKilometers: 100,
 *   temperatureCelsius: 15,
 *   salinityPartsPerThousand: 35,
 * }
 * // The wind sea's variance density at a wave running east, 0.1 rad/m.
 * const density = windWavenumberSpectrum(0.1, 0, seaState)
 */
export const windWavenumberSpectrum = (kx: number, ky: number, options: SeaStateOptions, constants = seaStateConstants(options)): number => {
  const wavenumber = Math.hypot(kx, ky)

  if (wavenumber === 0 || constants.peakFrequency === 0) return 0

  const frequency = angularFrequency(wavenumber, constants.surfaceTensionOverDensity)
  const perFrequency = jonswapSpectrum(frequency, options.windSpeedMetersPerSecond, constants.fetchMeters)
  const perWavenumber = perFrequency * groupVelocity(wavenumber, constants.surfaceTensionOverDensity)
  const angle = Math.atan2(ky, kx) - constants.downwindRadians

  // Polar to Cartesian: dkx dky = k dk dθ.
  return (perWavenumber * donelanBannerSpreading(angle, frequency, constants.peakFrequency)) / wavenumber
}

/**
 * The swell's wavenumber spectrum per unit area of the plane, m⁴, as `windWavenumberSpectrum`; 0 without a swell.
 * @example
 * import { swellWavenumberSpectrum, type SeaStateOptions } from '@earthkit/water/physics'
 *
 * const seaState: SeaStateOptions = {
 *   windSpeedMetersPerSecond: 6,
 *   windDirectionDegrees: 270,
 *   fetchKilometers: 100,
 *   temperatureCelsius: 15,
 *   salinityPartsPerThousand: 35,
 *   swell: { heightMeters: 2, periodSeconds: 12, directionDegrees: 270 },
 * }
 * const density = swellWavenumberSpectrum(0.04, 0, seaState)
 */
export const swellWavenumberSpectrum = (kx: number, ky: number, options: SeaStateOptions, constants = seaStateConstants(options)): number => {
  const swell = options.swell
  const wavenumber = Math.hypot(kx, ky)

  if (swell === undefined || swell === null || wavenumber === 0) return 0

  const frequency = angularFrequency(wavenumber, constants.surfaceTensionOverDensity)
  const perWavenumber = swellFrequencySpectrum(frequency, swell) * groupVelocity(wavenumber, constants.surfaceTensionOverDensity)
  const angle = Math.atan2(ky, kx) - constants.swellRadians

  return (perWavenumber * directionalSpreading(angle, SWELL_SPREADING_EXPONENT)) / wavenumber
}

/**
 * The whole sea's wavenumber spectrum per unit area of the plane, m⁴: the wind's sea and the swell.
 * @example
 * import { wavenumberSpectrum, type SeaStateOptions } from '@earthkit/water/physics'
 *
 * const seaState: SeaStateOptions = {
 *   windSpeedMetersPerSecond: 10,
 *   windDirectionDegrees: 270,
 *   fetchKilometers: 100,
 *   temperatureCelsius: 15,
 *   salinityPartsPerThousand: 35,
 * }
 * const density = wavenumberSpectrum(0.1, 0, seaState)
 */
export const wavenumberSpectrum = (kx: number, ky: number, options: SeaStateOptions, constants = seaStateConstants(options)): number => {
  return windWavenumberSpectrum(kx, ky, options, constants) + swellWavenumberSpectrum(kx, ky, options, constants)
}

/**
 * Significant wave height, m: four times the root of the height variance over the given wavenumbers, the wind's sea and
 * the swell together.
 * @example
 * import { significantWaveHeight } from '@earthkit/water/physics'
 *
 * const heightMeters = significantWaveHeight({
 *   windSpeedMetersPerSecond: 10,
 *   windDirectionDegrees: 270,
 *   fetchKilometers: 100,
 *   temperatureCelsius: 15,
 *   salinityPartsPerThousand: 35,
 *   swell: { heightMeters: 1.5, periodSeconds: 12, directionDegrees: 250 },
 * })
 */
export const significantWaveHeight = (options: SeaStateOptions, maximumWavenumber = 50): number => {
  const constants = seaStateConstants(options)
  const steps = 4000
  let variance = 0

  for (let step = 0; step < steps; step++) {
    const wavenumber = ((step + 0.5) / steps) * maximumWavenumber
    const frequency = angularFrequency(wavenumber, constants.surfaceTensionOverDensity)

    variance +=
      jonswapSpectrum(frequency, options.windSpeedMetersPerSecond, constants.fetchMeters) *
      groupVelocity(wavenumber, constants.surfaceTensionOverDensity) *
      (maximumWavenumber / steps)
  }

  const swellHeight = options.swell?.heightMeters ?? 0

  return 4 * Math.sqrt(variance + (swellHeight / 4) ** 2)
}
