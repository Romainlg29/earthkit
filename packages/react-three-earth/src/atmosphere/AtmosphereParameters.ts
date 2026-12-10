import { Vector2, Vector3 } from 'three'

import {
  AEROSOL_PHASE_ASYMMETRY,
  AEROSOL_TYPES,
  getAirExtinction,
  getCornetteShanksAsymmetry,
  getHazeForVisibility,
  getVisibilityMeters,
  type AerosolType,
  type AirExtinction,
  type HazeOptions,
} from './air.js'

/** Rec. 709 relative luminance of linear RGB. */
const LUMINANCE_COEFFICIENTS = /*#__PURE__*/ new Vector3(0.2126, 0.7152, 0.0722)

/** Sizes of the precomputed lookup textures, in texels. Larger is smoother and slower to generate. */
export interface AtmosphereTextureSizes {
  /** Transmittance: (view zenith cosine, altitude). */
  transmittance: Vector2
  /** Ground irradiance: (sun zenith cosine, altitude). */
  irradiance: Vector2
  /** Scattering, 4D packed into 3D: altitude samples (texture depth). */
  scatteringAltitude: number
  /** Scattering: view zenith cosine samples (texture height). Half for rays that hit the ground. */
  scatteringViewZenith: number
  /** Scattering: sun zenith cosine samples (part of the texture width). */
  scatteringSunZenith: number
  /** Scattering: view-sun angle cosine samples (the other part of the texture width). */
  scatteringViewSunAngle: number
}

/** The writable data fields of `AtmosphereParameters`, all optional: what `AtmosphereParameters.create` takes. */
export type AtmosphereParametersOverrides = Partial<{
  [Key in keyof AtmosphereParameters as AtmosphereParameters[Key] extends Function ? never : Key]: AtmosphereParameters[Key]
}>

/**
 * How the light scattered more than once is precomputed: `'iterated'`, Bruneton's orders one by one, or `'approximated'`,
 * Hillaire's table of all the orders at once (see `AtmosphereParameters.multipleScattering`).
 */
export type MultipleScatteringMethod = 'iterated' | 'approximated'

/** How the density of air molecules falls with altitude. */
export type RayleighDensityProfile = 'standardAtmosphere' | 'exponential'

/**
 * The physical description of a planet's atmosphere, in SI units, for the Bruneton 2017 precomputed
 * scattering model. Spectral quantities are given at three wavelengths (red, green, blue; see
 * `wavelengthsNanometers`). The defaults describe Earth, following Bruneton's reference implementation,
 * except that air molecules follow the International Standard Atmosphere (as @aeronautic/core's air does).
 *
 * Density profiles: the International Standard Atmosphere (or an exponential) for air molecules (Rayleigh),
 * exponential for aerosols (Mie), and a tent centred on `ozoneCenterAltitudeMeters` for ozone, which
 * absorbs and does not scatter. `AtmosphereParameters.fromVisibility` sets the haze from a visibility,
 * `AtmosphereParameters.fromAerosol` from a measured kind of haze (urban, maritime, desert...).
 *
 * Create with `new AtmosphereParameters()` and assign fields, or `AtmosphereParameters.create({ ... })`.
 * Parameters are compiled into the shaders, except the haze (`HAZE_PARAMETERS`), which `Atmosphere.setParameters` changes
 * live. An `Atmosphere` keeps its own copy: changing these fields afterwards does nothing.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters } from '@earthkit/globe/atmosphere'
 *
 * const earth = AtmosphereParameters.create()
 * // A hazy day: 20 km visibility at the ground.
 * const hazy = AtmosphereParameters.fromVisibility(20_000)
 * // Urban haze absorbs light and greys the horizon.
 * const city = AtmosphereParameters.fromAerosol('urban')
 * ```
 */
export class AtmosphereParameters {
  /** A new instance (of the subclass it is called on) with the given fields replaced. */
  static create<Instance extends AtmosphereParameters>(this: new () => Instance, overrides: AtmosphereParametersOverrides = {}): Instance {
    return Object.assign(new this(), overrides)
  }

  /**
   * Earth's atmosphere with the haze of a day's visibility (meteorological optical range) at sea level, as
   * @aeronautic/core works it out: Koschmieder's law at 550 nm, Ångström's spectral law, a single scattering
   * albedo of 0.9 and a phase asymmetry of 0.7 (see `getHazeForVisibility`). 20 km is a hazy day, 50 km a
   * clear one; the default parameters correspond to about 210 km. The haze thins with altitude over
   * `mieScaleHeightMeters`.
   *
   * @param overrides Other fields, applied before the haze is worked out (the molecules' scattering and
   *   `temperatureOffsetKelvin` change the haze's share of the extinction). The haze's own
   *   `mieExtinctionPerMeter` and `mieScatteringPerMeter` come from the visibility and replace any given.
   */
  static fromVisibility<Instance extends AtmosphereParameters>(
    this: new () => Instance,
    visibilityMeters: number,
    overrides: AtmosphereParametersOverrides = {},
    hazeOptions: HazeOptions = {},
  ): Instance {
    const parameters = Object.assign(new this(), { miePhaseAsymmetry: AEROSOL_PHASE_ASYMMETRY }, overrides)
    const haze = getHazeForVisibility(visibilityMeters, parameters, hazeOptions)

    parameters.mieExtinctionPerMeter = haze.mieExtinctionPerMeter
    parameters.mieScatteringPerMeter = haze.mieScatteringPerMeter

    return parameters
  }

  /**
   * Earth's atmosphere with a measured kind of haze (see `AEROSOL_TYPES`): its single scattering albedo, phase
   * asymmetry (converted to the Cornette-Shanks parameter), Ångström exponent and scale height, at its typical visibility or the one given. Urban haze absorbs
   * and greys the horizon, maritime haze is bright and nearly white, desert dust is yellowish.
   *
   * @param visibilityMeters Visibility at the ground. Default: the type's `typicalVisibilityMeters`.
   * @param overrides Other fields, as for `fromVisibility`; they win over the type's asymmetry and scale height.
   */
  static fromAerosol<Instance extends AtmosphereParameters>(
    this: new () => Instance,
    type: AerosolType,
    visibilityMeters?: number,
    overrides: AtmosphereParametersOverrides = {},
  ): Instance {
    if (!Object.hasOwn(AEROSOL_TYPES, type)) {
      throw new TypeError(`AtmosphereParameters.fromAerosol: unknown aerosol type '${String(type)}'; use one of ${Object.keys(AEROSOL_TYPES).join(', ')}.`)
    }

    const aerosol = AEROSOL_TYPES[type]

    return (this as unknown as typeof AtmosphereParameters).fromVisibility(
      visibilityMeters ?? aerosol.typicalVisibilityMeters,
      { miePhaseAsymmetry: getCornetteShanksAsymmetry(aerosol.meanScatteringCosine), mieScaleHeightMeters: aerosol.scaleHeightMeters, ...overrides },
      { angstromExponent: aerosol.angstromExponent, singleScatteringAlbedo: aerosol.singleScatteringAlbedo },
    ) as Instance
  }

  /** Takes no arguments: use `AtmosphereParameters.create(overrides)` (or assign fields after construction). */
  constructor(...unexpected: never[]) {
    if (unexpected.length > 0) {
      throw new TypeError('AtmosphereParameters: the constructor takes no overrides; use AtmosphereParameters.create({ ... }).')
    }
  }

  /** Distance from the planet centre to the ground, where the atmosphere starts. */
  bottomRadiusMeters = 6_360_000
  /** Distance from the planet centre to the top of the atmosphere. */
  topRadiusMeters = 6_420_000
  /**
   * Semi-axes of the planet's actual shape (WGS84 by default). The model's planet is a sphere; positions
   * are moved radially so that their height above this ellipsoid is their altitude in the model.
   */
  ellipsoidRadiiMeters = new Vector3(6_378_137, 6_378_137, 6_356_752.314245)

  /** Wavelengths that the three colour channels sample. Informational: the coefficients below are given at these. */
  wavelengthsNanometers = new Vector3(680, 550, 440)
  /** Solar spectral irradiance at the top of the atmosphere. */
  solarIrradianceWattsPerSquareMeterNanometer = new Vector3(1.474, 1.8504, 1.91198)
  /** Apparent angular radius of the sun disk. */
  sunAngularRadiusRadians = 0.004675

  /** Rayleigh scattering coefficient at the ground. */
  rayleighScatteringPerMeter = new Vector3(5.802e-6, 13.558e-6, 33.1e-6)
  /**
   * How air density falls with altitude: `'standardAtmosphere'` follows the International Standard
   * Atmosphere's layers (the same air as @aeronautic/core's `standard_atmosphere`), `'exponential'` falls
   * by a factor e every `rayleighScaleHeightMeters` (Bruneton's reference).
   */
  rayleighDensityProfile: RayleighDensityProfile = 'standardAtmosphere'
  /** Altitude over which air density falls by a factor e, for the `'exponential'` profile. */
  rayleighScaleHeightMeters = 8000
  /**
   * How much warmer the day is than the standard one, at every altitude, for the `'standardAtmosphere'`
   * profile: warmer air at the same pressure is thinner, so the sky is a little less blue. Give flight
   * effects the same offset (@aeronautic's `temperatureOffsetK`).
   */
  temperatureOffsetKelvin = 0

  /** Mie (aerosol) scattering coefficient at the ground. */
  mieScatteringPerMeter = new Vector3(3.996e-6, 3.996e-6, 3.996e-6)
  /** Mie extinction (scattering plus absorption) coefficient at the ground. */
  mieExtinctionPerMeter = new Vector3(4.44e-6, 4.44e-6, 4.44e-6)
  /** Altitude over which aerosol density falls by a factor e. */
  mieScaleHeightMeters = 1200
  /** Asymmetry factor g of the Cornette-Shanks Mie phase function: 0 is isotropic, near 1 strongly forward. */
  miePhaseAsymmetry = 0.8

  /** Ozone absorption coefficient where ozone is densest. */
  ozoneAbsorptionPerMeter = new Vector3(0.65e-6, 1.881e-6, 0.085e-6)
  /** Altitude of the densest ozone. */
  ozoneCenterAltitudeMeters = 25_000
  /** Ozone density falls linearly to zero this far above and below the centre. */
  ozoneHalfWidthMeters = 15_000

  /** Average diffuse reflectance of the ground (dimensionless), lighting the atmosphere from below. */
  groundAlbedo = new Vector3(0.1, 0.1, 0.1)
  /** Largest sun zenith angle precomputed. Past it (sun well below the horizon) the sky is treated as dark. */
  maximumSunZenithAngleRadians = (120 * Math.PI) / 180

  /** Converts sun radiance at the three wavelengths to luminance, for the default spectrum. */
  sunRadianceToLuminanceLumensPerWatt = new Vector3(98242.786222, 69954.398112, 66475.012354)
  /** Converts sky radiance at the three wavelengths to luminance, for the default spectrum. */
  skyRadianceToLuminanceLumensPerWatt = new Vector3(114974.91644, 71305.954816, 65310.548555)

  /** Number of scattering orders precomputed: 1 is single scattering only. Four is visually converged. */
  scatteringOrders = 4

  /**
   * How the light scattered more than once is precomputed. `'approximated'` (the default): Hillaire's (2020) table of
   * all the orders at once, built in a small pass and folded into the single-scattering pass, as Unreal's sky and takram's
   * WebGPU atmosphere do. `'iterated'`: Bruneton's orders one by one, up to `scatteringOrders`, the reference sky, which
   * makes the first generation three to six times slower (on a desktop GPU 8 to 9 s against 2 to 3 s at the default
   * budget; the IndexedDB cache makes later loads fast either way). Measured against the
   * iterated sky: luminance +0.5% at noon and +0.7% at sunset on average (1.6% and 3.2% at the 95th percentile), and about
   * a fifth brighter in deep twilight (sun 5° below the horizon), where the sky is some fifty times dimmer. The skylight on the
   * ground is slightly bluer: its blue +5 to 7% by day (luminance +1 to 4%), which tints distant haze by a few levels. `scatteringOrders` and the angular samples are only used by `'iterated'`.
   */
  multipleScattering: MultipleScatteringMethod = 'approximated'

  /**
   * Zenith directions sampled when integrating the light scattered at each point for order 2, and for the higher
   * orders unless `higherOrderScatteringDensityAngularSamples` is set (twice as many azimuths). Bruneton uses 16 (512 directions); 8 (128 directions) is four times
   * cheaper to precompute and indistinguishable on screen, since multiply scattered light is smooth.
   */
  scatteringDensityAngularSamples = 8

  /**
   * The same for orders 3 and up, whose light (scattered twice already) is smoother still: fewer directions there speed
   * up the first generation when its time matters more than the last fraction of a percent. Measured against 8 (on
   * SwiftShader, generation alone): 6 is 13% faster with the scattering 0.4% off on average (2.5% at most); 4 is 18% faster,
   * 1.1% off (6.9% at most). Default: undefined, which samples as many as `scatteringDensityAngularSamples`.
   */
  higherOrderScatteringDensityAngularSamples?: number

  /**
   * Lookup texture sizes. The defaults are Bruneton's. The 3D scattering texture is 256 × 128 × 32
   * texels: 8 MB in half floats (used on most phones) or 16 MB in 32-bit floats. Generation needs three
   * more textures of that size for a moment (+24 MB or +48 MB at peak), freed when it finishes.
   */
  textureSizesTexels: AtmosphereTextureSizes = {
    transmittance: new Vector2(256, 64),
    irradiance: new Vector2(64, 16),
    scatteringAltitude: 32,
    scatteringViewZenith: 128,
    scatteringSunZenith: 32,
    scatteringViewSunAngle: 8,
  }

  /** Extinction of the air at an altitude, per metre (shaped like @aeronautic/core's `Extinction`). */
  getAirExtinction(altitudeMeters: number, target?: AirExtinction): AirExtinction {
    return getAirExtinction(this, altitudeMeters, target)
  }

  /** Horizontal visibility (meteorological optical range) at an altitude, from the haze and the air. */
  getVisibilityMeters(altitudeMeters = 0): number {
    return getVisibilityMeters(this, altitudeMeters)
  }

  /** Width, height and depth of the 3D scattering texture, in texels. */
  getScatteringTextureSizeTexels(target = new Vector3()): Vector3 {
    const sizes = this.textureSizesTexels

    return target.set(sizes.scatteringViewSunAngle * sizes.scatteringSunZenith, sizes.scatteringViewZenith, sizes.scatteringAltitude)
  }

  /**
   * Scale applied to all luminances so that values stay in a comfortable range for half floats and
   * exposure: the luminance of a unit spectral radiance at the sun's colour is 1.
   */
  getLuminanceScale(): number {
    return 1 / this.sunRadianceToLuminanceLumensPerWatt.dot(LUMINANCE_COEFFICIENTS)
  }
}
