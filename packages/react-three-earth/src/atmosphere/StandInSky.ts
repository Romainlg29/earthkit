import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, NoColorSpace, RGBAFormat, Vector3 } from 'three'
import { acos, asin, clamp, exp, float, max, min, select, smoothstep, sqrt, texture, uniform, vec2, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { getMieDensity, getOzoneDensity, getRayleighDensity } from './air.js'
import type { AerialPerspectiveNodes } from './AtmosphereContext.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import type { AtmosphereParameters } from './AtmosphereParameters.js'

/** How long the stand-in takes to fade into the real sky once the lookup textures are ready. */
export const STAND_IN_SKY_FADE_MILLISECONDS = 600
/**
 * Textures ready within this time of the stand-in's first frame (the cache, precomputed textures) replace it at once:
 * a fade would only show its darker sky for longer.
 */
const NO_FADE_WITHIN_MILLISECONDS = 250

/** Texels of the sky texture: azimuth from the sun (0 to π) by zenith angle (denser near the horizon). */
const AZIMUTH_TEXELS = 24
const ZENITH_TEXELS = 48
/** Samples along each view ray of the sky texture. */
const VIEW_SAMPLES = 32
/** The air's densities, tabulated every `DENSITY_STEP_METERS` from the ground to the top of the atmosphere. */
const DENSITY_STEP_METERS = 100
/** Texels of the CPU transmittance table: radius by sun zenith cosine (from the horizon up, denser near it). */
const TRANSMITTANCE_RADIUS_TEXELS = 32
const TRANSMITTANCE_COSINE_TEXELS = 64
/** Trapezoid steps of each transmittance texel. */
const TRANSMITTANCE_STEPS = 32
/** A refill waits at least this long after the last, while the camera or the sun keeps changing. */
const REFILL_INTERVAL_MILLISECONDS = 100
/** Changes that call for a refill: of the camera's altitude (relative, or a floor in metres) and of the sun's zenith cosine. */
const REFILL_ALTITUDE_SHARE = 0.05
const REFILL_ALTITUDE_METERS = 50
const REFILL_SUN_COSINE = 0.005

const upScratch = /*#__PURE__*/ new Vector3()

const createTexture = (texels: Uint16Array, name: string): DataTexture => {
  const texture = new DataTexture(texels, AZIMUTH_TEXELS, ZENITH_TEXELS, RGBAFormat, HalfFloatType)

  texture.name = name
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.wrapS = ClampToEdgeWrapping
  texture.wrapT = ClampToEdgeWrapping
  texture.colorSpace = NoColorSpace
  texture.generateMipmaps = false

  return texture
}

const smoothstepNumber = (edge0: number, edge1: number, value: number): number => {
  const t = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1)

  return t * t * (3 - 2 * t)
}

/** The stand-in sky along one view ray (`StandInSky.sample`), as shader nodes. */
export interface StandInSkyRay {
  /** The air's light along the ray, the model's units (times `skyLuminanceFactor`). */
  radiance: Node<'vec3'>
  /** The sunlit ground behind the air where the ray meets it (0 above the horizon), the model's units. */
  ground: Node<'vec3'>
  /** The green transmittance of the whole ray. */
  transmittance: Node<'float'>
}

/**
 * An approximate sky drawn while the lookup textures load (`AtmosphereOptions.standInSky`), then faded into the real one.
 *
 * On the CPU, a single-scattering integral (molecules, haze and ozone, from the same parameters) fills a small sky
 * texture as seen from the camera's altitude with the sun at its elevation: 24 by 48 texels, in a few milliseconds,
 * refilled while the camera climbs or the sun moves. The aerial perspective reads it for the background, with the sun's
 * disc, and hazes geometry with an exponential air of the same profiles. It leaves out the light scattered more than
 * once: the sky is a little darker, twilight much darker, than the real one it fades into.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, StandInSky } from '@earthkit/globe/atmosphere'
 * import { Vector3 } from 'three'
 *
 * const standInSky = new StandInSky(AtmosphereParameters.create())
 * const cameraMeters = new Vector3(0, 0, 6_356_752 + 100)
 * // Each frame, until the real textures are ready: refills the sky when the camera or the sun moved enough.
 * const sunZenithCosine = 0.5
 * standInSky.update(cameraMeters, sunZenithCosine, false)
 * standInSky.dispose()
 * ```
 */
export class StandInSky {
  readonly parameters: AtmosphereParameters
  /**
   * The air's light along each ray (the model's units: times `skyLuminanceFactor`) in rgb, the green transmittance of
   * the whole ray in a.
   */
  readonly texture: DataTexture
  /** The sunlit ground where a ray meets it, seen through the air (the model's units), in rgb; 0 above the horizon. */
  readonly groundTexture: DataTexture
  /** How much of the stand-in shows: 1 until the lookup textures are ready, then down to 0 over the fade. */
  readonly share: UniformNode<'float', number> = uniform(1)
  /** The camera's radius the texture was filled for, kilometres in the model's frame. */
  readonly radiusKilometers: UniformNode<'float', number> = uniform(0)
  /** Transmittance from the camera to the sun, for its disc. */
  readonly sunTransmittance: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** The haze's extinction per kilometre and scale height in kilometres, for the geometry's haze (`updateHaze`). */
  protected readonly hazeExtinctionPerKilometer: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly hazeScaleHeightKilometers: UniformNode<'float', number> = uniform(1)

  protected readonly texels = new Uint16Array(AZIMUTH_TEXELS * ZENITH_TEXELS * 4)
  protected readonly groundTexels = new Uint16Array(AZIMUTH_TEXELS * ZENITH_TEXELS * 4)
  /** Rayleigh, Mie and ozone densities per altitude step, interleaved. */
  protected densities: Float32Array | null = null
  /** Transmittance to the top of the atmosphere, rgb per texel, radius-major. */
  protected transmittances: Float32Array | null = null
  protected filledRadiusMeters = -1
  protected filledSunCosine = 2
  protected lastFillMilliseconds = -Infinity
  protected readyAtMilliseconds: number | null = null
  /** When the stand-in was first drawn, or null before. */
  protected shownAtMilliseconds: number | null = null
  /** Whether a change of the camera or the sun waits for the refill interval: another frame is needed for it. */
  protected refillPending = false

  constructor(parameters: AtmosphereParameters) {
    this.parameters = parameters
    this.texture = createTexture(this.texels, 'StandInSky')
    this.groundTexture = createTexture(this.groundTexels, 'StandInSkyGround')
    this.updateHaze()
  }

  /**
   * Reads the haze's fields of the parameters again (`HAZE_PARAMETERS`, see `Atmosphere.setParameters`): its uniforms,
   * and its CPU tables, refilled with the texture on the next `update` that shows it. Compiles nothing.
   */
  updateHaze(): void {
    this.hazeExtinctionPerKilometer.value.copy(this.parameters.mieExtinctionPerMeter).multiplyScalar(LENGTH_UNIT_METERS)
    this.hazeScaleHeightKilometers.value = this.parameters.mieScaleHeightMeters / LENGTH_UNIT_METERS
    this.densities = null
    this.transmittances = null
    this.filledRadiusMeters = -1
  }

  /** Whether the stand-in still shows (until its fade has finished). */
  get active(): boolean {
    return this.share.value > 0
  }

  protected isEnabled = true

  /**
   * Whether the stand-in shows while the lookup textures load. A uniform, so changing it compiles nothing: turned off,
   * the scene shows as without a stand-in (`share` 0); turned back on, it shows again until the textures are ready.
   */
  get enabled(): boolean {
    return this.isEnabled
  }

  set enabled(value: boolean) {
    if (value === this.isEnabled) return

    this.isEnabled = value
    this.restart()
  }

  /**
   * Starts over without releasing the textures, for lookup textures that load again (`Atmosphere.reload`): shown again
   * (when enabled) until they are ready, refilled for the camera on the next `update`.
   */
  restart(): void {
    this.share.value = this.isEnabled ? 1 : 0
    this.shownAtMilliseconds = null
    this.refillPending = false
    this.readyAtMilliseconds = null
    this.filledRadiusMeters = -1
    this.filledSunCosine = 2
    this.lastFillMilliseconds = -Infinity
  }

  /**
   * Refills the texture for the camera and the sun while the stand-in shows, and advances the fade once the lookup
   * textures are ready. Returns true while fading, when another frame is needed.
   *
   * @param cameraPositionModelMeters The camera in the model's frame (`correctPositionForEllipsoid`), metres.
   * @param sunZenithCosine The sun's zenith cosine at the camera (against the ellipsoid's normal).
   * @param ready Whether the lookup textures are ready.
   */
  update(cameraPositionModelMeters: Vector3, sunZenithCosine: number, ready: boolean, now = performance.now()): boolean {
    if (this.share.value <= 0) return false

    if (ready) {
      // Ready before the stand-in was drawn, or soon after (the cache): straight to the real sky.
      if (this.readyAtMilliseconds === null && (this.shownAtMilliseconds === null || now - this.shownAtMilliseconds < NO_FADE_WITHIN_MILLISECONDS)) {
        this.share.value = 0

        return false
      }

      this.readyAtMilliseconds ??= now
      this.share.value = Math.max(1 - (now - this.readyAtMilliseconds) / STAND_IN_SKY_FADE_MILLISECONDS, 0)

      return this.share.value > 0
    }

    this.shownAtMilliseconds ??= now
    const radius = cameraPositionModelMeters.length()
    const altitude = Math.max(radius - this.parameters.bottomRadiusMeters, 0)
    const filledAltitude = this.filledRadiusMeters - this.parameters.bottomRadiusMeters
    const altitudeChanged = Math.abs(altitude - filledAltitude) > Math.max(REFILL_ALTITUDE_METERS, filledAltitude * REFILL_ALTITUDE_SHARE)
    const sunChanged = Math.abs(sunZenithCosine - this.filledSunCosine) > REFILL_SUN_COSINE
    const first = this.filledRadiusMeters < 0

    if (first || ((altitudeChanged || sunChanged) && now - this.lastFillMilliseconds >= REFILL_INTERVAL_MILLISECONDS)) {
      this.fill(radius, sunZenithCosine)
      this.lastFillMilliseconds = now
      this.refillPending = false
    } else this.refillPending = altitudeChanged || sunChanged

    // A refill held back by the interval needs a frame of its own once the interval has passed (on-demand rendering).
    return this.refillPending
  }

  /** The sun's zenith cosine at an ECEF position, against the ellipsoid's normal (`update`'s argument). */
  static sunZenithCosine(cameraPositionMeters: Vector3, ellipsoidRadiiMeters: Vector3, sunDirection: Vector3): number {
    const radii = ellipsoidRadiiMeters
    const up = upScratch.set(cameraPositionMeters.x / radii.x ** 2, cameraPositionMeters.y / radii.y ** 2, cameraPositionMeters.z / radii.z ** 2).normalize()

    return Math.min(Math.max(up.dot(sunDirection), -1), 1)
  }

  /** Per view sample of the row being filled: what depends on the ray alone, not on the azimuth. */
  protected readonly rowSamples = {
    distance: new Float32Array(VIEW_SAMPLES),
    radius: new Float32Array(VIEW_SAMPLES),
    /** Transmittance from the camera times scattering times step, molecules then haze, rgb. */
    rayleigh: new Float32Array(VIEW_SAMPLES * 3),
    mie: new Float32Array(VIEW_SAMPLES * 3),
    /** For the transmittance lookup at the sample's radius: the horizon's cosine, `1 / (1 - horizon)`, the sun disc's
     * half width in cosine, the table's row offset (lower row) and the weight of the upper row. */
    horizon: new Float32Array(VIEW_SAMPLES),
    inverseRange: new Float32Array(VIEW_SAMPLES),
    halfWidth: new Float32Array(VIEW_SAMPLES),
    rowOffset: new Int32Array(VIEW_SAMPLES),
    rowWeight: new Float32Array(VIEW_SAMPLES),
  }

  /** Fills the sky texture as seen from `radiusMeters` with the sun at `sunZenithCosine`. */
  protected fill(radiusMeters: number, sunZenithCosine: number): void {
    const parameters = this.parameters
    const densities = (this.densities ??= this.tabulateDensities())
    const transmittances = (this.transmittances ??= this.tabulateTransmittances(densities))
    const bottom = parameters.bottomRadiusMeters
    const top = parameters.topRadiusMeters
    const radius = Math.max(radiusMeters, bottom + 1)

    this.filledRadiusMeters = radius
    this.filledSunCosine = sunZenithCosine
    this.radiusKilometers.value = radius / LENGTH_UNIT_METERS
    const sunTransmittance = this.sunTransmittanceScratch

    this.lookUpTransmittanceToSun(transmittances, Math.min(radius, top), sunZenithCosine, sunTransmittance)
    this.sunTransmittance.value.fromArray(sunTransmittance)

    const { x: rayleighR, y: rayleighG, z: rayleighB } = parameters.rayleighScatteringPerMeter
    const { x: mieR, y: mieG, z: mieB } = parameters.mieScatteringPerMeter
    const { x: mieExtinctionR, y: mieExtinctionG, z: mieExtinctionB } = parameters.mieExtinctionPerMeter
    const { x: ozoneR, y: ozoneG, z: ozoneB } = parameters.ozoneAbsorptionPerMeter
    const solar = parameters.solarIrradianceWattsPerSquareMeterNanometer
    const albedo = parameters.groundAlbedo
    const g = parameters.miePhaseAsymmetry
    const mieK = ((3 / (8 * Math.PI)) * (1 - g * g)) / (2 + g * g)
    const sunSine = Math.sqrt(Math.max(1 - sunZenithCosine * sunZenithCosine, 0))
    const horizonZenith = Math.PI - Math.asin(Math.min(bottom / radius, 1))
    const texels = this.texels
    const groundTexels = this.groundTexels
    const samples = this.rowSamples

    for (let row = 0; row < ZENITH_TEXELS; row++) {
      // The inverse of the shader's zenith mapping (`sample`), at texel centres.
      const v = row / (ZENITH_TEXELS - 1)
      const zenith = v < 0.5 ? horizonZenith * (1 - (1 - 2 * v) ** 2) : horizonZenith + (Math.PI - horizonZenith) * (2 * v - 1) ** 2
      const viewCosine = Math.cos(zenith)
      const viewSine = Math.sin(zenith)
      // Where the ray enters and leaves the atmosphere, and whether it meets the ground.
      const b = radius * viewCosine
      const topDiscriminant = b * b - radius * radius + top * top
      const groundDiscriminant = b * b - radius * radius + bottom * bottom
      const hitsGround = viewCosine < 0 && groundDiscriminant >= 0
      const start = radius > top ? Math.max(-b - Math.sqrt(Math.max(topDiscriminant, 0)), 0) : 0
      const end = topDiscriminant < 0 ? 0 : hitsGround ? -b - Math.sqrt(groundDiscriminant) : -b + Math.sqrt(topDiscriminant)
      const step = Math.max(end - start, 0) / VIEW_SAMPLES

      // Along the ray: the air's scattering seen through the air before it (midpoint rule).
      let depthR = 0
      let depthG = 0
      let depthB = 0

      for (let index = 0; index < VIEW_SAMPLES; index++) {
        const distance = start + (index + 0.5) * step
        const sampleRadius = Math.sqrt(distance * distance + 2 * b * distance + radius * radius)
        const offset = this.densityOffset(sampleRadius - bottom)
        const rayleigh = densities[offset]!
        const mie = densities[offset + 1]!
        const ozone = densities[offset + 2]!
        const halfStep = step * 0.5

        depthR += (rayleighR * rayleigh + mieExtinctionR * mie + ozoneR * ozone) * halfStep
        depthG += (rayleighG * rayleigh + mieExtinctionG * mie + ozoneG * ozone) * halfStep
        depthB += (rayleighB * rayleigh + mieExtinctionB * mie + ozoneB * ozone) * halfStep
        const transmittanceR = Math.exp(-depthR) * step
        const transmittanceG = Math.exp(-depthG) * step
        const transmittanceB = Math.exp(-depthB) * step

        samples.distance[index] = distance
        samples.radius[index] = sampleRadius
        const lookupRadius = Math.min(Math.max(sampleRadius, bottom + 1), top)
        const horizon = this.horizonCosine(lookupRadius)

        samples.horizon[index] = horizon
        samples.inverseRange[index] = 1 / (1 - horizon)
        samples.halfWidth[index] = (bottom / lookupRadius) * parameters.sunAngularRadiusRadians
        const radiusTexel = Math.sqrt((lookupRadius - bottom) / (top - bottom)) * (TRANSMITTANCE_RADIUS_TEXELS - 1)
        const tableRow = Math.min(Math.floor(radiusTexel), TRANSMITTANCE_RADIUS_TEXELS - 2)

        samples.rowOffset[index] = tableRow * TRANSMITTANCE_COSINE_TEXELS * 3
        samples.rowWeight[index] = radiusTexel - tableRow
        samples.rayleigh[index * 3] = transmittanceR * rayleighR * rayleigh
        samples.rayleigh[index * 3 + 1] = transmittanceG * rayleighG * rayleigh
        samples.rayleigh[index * 3 + 2] = transmittanceB * rayleighB * rayleigh
        samples.mie[index * 3] = transmittanceR * mieR * mie
        samples.mie[index * 3 + 1] = transmittanceG * mieG * mie
        samples.mie[index * 3 + 2] = transmittanceB * mieB * mie
        depthR += (rayleighR * rayleigh + mieExtinctionR * mie + ozoneR * ozone) * halfStep
        depthG += (rayleighG * rayleigh + mieExtinctionG * mie + ozoneG * ozone) * halfStep
        depthB += (rayleighB * rayleigh + mieExtinctionB * mie + ozoneB * ozone) * halfStep
      }

      const groundR = Math.exp(-depthR)
      const groundG = Math.exp(-depthG)
      const groundB = Math.exp(-depthB)

      for (let column = 0; column < AZIMUTH_TEXELS; column++) {
        const azimuth = (column / (AZIMUTH_TEXELS - 1)) * Math.PI
        // The cosine between the view and the sun.
        const viewSunCosine = viewCosine * sunZenithCosine + viewSine * sunSine * Math.cos(azimuth)
        const rayleighPhase = (3 / (16 * Math.PI)) * (1 + viewSunCosine * viewSunCosine)
        const mieDenominator = 1 + g * g - 2 * g * viewSunCosine
        const miePhase = (mieK * (1 + viewSunCosine * viewSunCosine)) / (mieDenominator * Math.sqrt(mieDenominator))
        const scattered = this.scatterAlongRow(transmittances, radius * sunZenithCosine, viewSunCosine, rayleighPhase, miePhase)
        const radianceR = scattered[0]! * solar.x
        const radianceG = scattered[1]! * solar.y
        const radianceB = scattered[2]! * solar.z
        const offset = (row * AZIMUTH_TEXELS + column) * 4
        // The ground where tiles have not loaded yet, apart from the air (geometry stands in front of it): lit by the
        // sun after the air above it, seen through the air.
        let groundLightR = 0
        let groundLightG = 0
        let groundLightB = 0

        if (hitsGround) {
          const groundSunCosine = (radius * sunZenithCosine + end * viewSunCosine) / bottom

          this.lookUpTransmittanceToSun(transmittances, bottom, groundSunCosine, sunTransmittance)
          const lit = Math.max(groundSunCosine, 0) / Math.PI

          groundLightR = albedo.x * lit * solar.x * sunTransmittance[0]! * groundR
          groundLightG = albedo.y * lit * solar.y * sunTransmittance[1]! * groundG
          groundLightB = albedo.z * lit * solar.z * sunTransmittance[2]! * groundB
        }

        groundTexels[offset] = DataUtils.toHalfFloat(groundLightR)
        groundTexels[offset + 1] = DataUtils.toHalfFloat(groundLightG)
        groundTexels[offset + 2] = DataUtils.toHalfFloat(groundLightB)
        texels[offset] = DataUtils.toHalfFloat(radianceR)
        texels[offset + 1] = DataUtils.toHalfFloat(radianceG)
        texels[offset + 2] = DataUtils.toHalfFloat(radianceB)
        texels[offset + 3] = DataUtils.toHalfFloat(groundG)
      }
    }

    this.texture.needsUpdate = true
    this.groundTexture.needsUpdate = true
  }

  protected readonly sunTransmittanceScratch = new Float32Array(3)

  /**
   * The single scattering along the row's ray (`rowSamples`) for one view-sun angle, without the sun's irradiance: a
   * function of its own, called per texel, so the engine optimises it within the first fill.
   *
   * @param radialSun The camera's radius times the sun's zenith cosine.
   */
  protected scatterAlongRow(transmittances: Float32Array, radialSun: number, viewSunCosine: number, rayleighPhase: number, miePhase: number): Float32Array {
    const { distance, radius, horizon, halfWidth: halfWidths, inverseRange, rowOffset, rowWeight, rayleigh, mie } = this.rowSamples
    let radianceR = 0
    let radianceG = 0
    let radianceB = 0

    for (let index = 0; index < VIEW_SAMPLES; index++) {
      // `lookUpTransmittanceToSun`, inlined, with the radius's share computed per row.
      const sampleSunCosine = (radialSun + distance[index]! * viewSunCosine) / radius[index]!
      const aboveHorizon = sampleSunCosine - horizon[index]!
      const halfWidth = halfWidths[index]!

      if (aboveHorizon <= -halfWidth) continue

      const visibleUnit = Math.min((aboveHorizon + halfWidth) / (2 * halfWidth), 1)
      const visible = visibleUnit * visibleUnit * (3 - 2 * visibleUnit)
      const cosineTexel = Math.sqrt(Math.min(Math.max(aboveHorizon * inverseRange[index]!, 0), 1)) * (TRANSMITTANCE_COSINE_TEXELS - 1)
      const tableColumn = Math.min(Math.floor(cosineTexel), TRANSMITTANCE_COSINE_TEXELS - 2)
      const fx = cosineTexel - tableColumn
      const fy = rowWeight[index]!
      const a = rowOffset[index]! + tableColumn * 3
      const c = a + TRANSMITTANCE_COSINE_TEXELS * 3
      const w00 = (1 - fx) * (1 - fy) * visible
      const w10 = fx * (1 - fy) * visible
      const w01 = (1 - fx) * fy * visible
      const w11 = fx * fy * visible
      const i = index * 3

      radianceR +=
        (rayleigh[i]! * rayleighPhase + mie[i]! * miePhase) *
        (transmittances[a]! * w00 + transmittances[a + 3]! * w10 + transmittances[c]! * w01 + transmittances[c + 3]! * w11)
      radianceG +=
        (rayleigh[i + 1]! * rayleighPhase + mie[i + 1]! * miePhase) *
        (transmittances[a + 1]! * w00 + transmittances[a + 4]! * w10 + transmittances[c + 1]! * w01 + transmittances[c + 4]! * w11)
      radianceB +=
        (rayleigh[i + 2]! * rayleighPhase + mie[i + 2]! * miePhase) *
        (transmittances[a + 2]! * w00 + transmittances[a + 5]! * w10 + transmittances[c + 2]! * w01 + transmittances[c + 5]! * w11)
    }

    const result = this.scatteredScratch

    result[0] = radianceR
    result[1] = radianceG
    result[2] = radianceB

    return result
  }

  protected readonly scatteredScratch = new Float32Array(3)

  protected densityOffset(altitudeMeters: number): number {
    const last = this.densities!.length / 3 - 1

    return Math.min(Math.max(Math.round(altitudeMeters / DENSITY_STEP_METERS), 0), last) * 3
  }

  protected tabulateDensities(): Float32Array {
    const parameters = this.parameters
    const count = Math.ceil((parameters.topRadiusMeters - parameters.bottomRadiusMeters) / DENSITY_STEP_METERS) + 1
    const densities = new Float32Array(count * 3)

    for (let index = 0; index < count; index++) {
      const altitude = index * DENSITY_STEP_METERS

      densities[index * 3] = getRayleighDensity(parameters, altitude)
      densities[index * 3 + 1] = getMieDensity(parameters, altitude)
      densities[index * 3 + 2] = getOzoneDensity(parameters, altitude)
    }

    return densities
  }

  /** The cosine of the horizon's zenith angle at a radius. */
  protected horizonCosine(radiusMeters: number): number {
    const sine = Math.min(this.parameters.bottomRadiusMeters / radiusMeters, 1)

    return -Math.sqrt(1 - sine * sine)
  }

  protected tabulateTransmittances(densities: Float32Array): Float32Array {
    const parameters = this.parameters
    const bottom = parameters.bottomRadiusMeters
    const top = parameters.topRadiusMeters
    const table = new Float32Array(TRANSMITTANCE_RADIUS_TEXELS * TRANSMITTANCE_COSINE_TEXELS * 3)

    for (let row = 0; row < TRANSMITTANCE_RADIUS_TEXELS; row++) {
      const radius = bottom + (top - bottom) * (row / (TRANSMITTANCE_RADIUS_TEXELS - 1)) ** 2
      const horizon = this.horizonCosine(radius)

      for (let column = 0; column < TRANSMITTANCE_COSINE_TEXELS; column++) {
        const cosine = horizon + (1 - horizon) * (column / (TRANSMITTANCE_COSINE_TEXELS - 1)) ** 2
        const b = radius * cosine
        const distance = Math.max(-b + Math.sqrt(Math.max(b * b - radius * radius + top * top, 0)), 0)
        const step = distance / TRANSMITTANCE_STEPS
        let rayleigh = 0
        let mie = 0
        let ozone = 0

        for (let index = 0; index <= TRANSMITTANCE_STEPS; index++) {
          const along = index * step
          const offset = this.densityOffset(Math.sqrt(along * along + 2 * b * along + radius * radius) - bottom)
          const weight = index === 0 || index === TRANSMITTANCE_STEPS ? 0.5 : 1

          rayleigh += densities[offset]! * weight
          mie += densities[offset + 1]! * weight
          ozone += densities[offset + 2]! * weight
        }

        const offset = (row * TRANSMITTANCE_COSINE_TEXELS + column) * 3

        for (let channel = 0; channel < 3; channel++) {
          const component = channel === 0 ? 'x' : channel === 1 ? 'y' : 'z'
          const depth =
            (parameters.rayleighScatteringPerMeter[component] * rayleigh +
              parameters.mieExtinctionPerMeter[component] * mie +
              parameters.ozoneAbsorptionPerMeter[component] * ozone) *
            step

          table[offset + channel] = Math.exp(-depth)
        }
      }
    }

    return table
  }

  /**
   * Transmittance from a radius to the sun at a zenith cosine, faded by the share of the sun's disc above the horizon
   * (as `AtmosphereIlluminance.getTransmittanceToSun`), bilinear in the table.
   */
  protected lookUpTransmittanceToSun(table: Float32Array, radiusMeters: number, sunZenithCosine: number, target: Float32Array): void {
    const parameters = this.parameters
    const bottom = parameters.bottomRadiusMeters
    const top = parameters.topRadiusMeters
    const radius = Math.min(Math.max(radiusMeters, bottom), top)
    const horizon = this.horizonCosine(Math.max(radius, bottom + 1))
    const halfWidth = (bottom / Math.max(radius, bottom + 1)) * parameters.sunAngularRadiusRadians
    const visible = smoothstepNumber(-halfWidth, halfWidth, sunZenithCosine - horizon)
    let r = 0
    let g = 0
    let b = 0

    if (visible > 0) {
      const radiusTexel = Math.sqrt((radius - bottom) / (top - bottom)) * (TRANSMITTANCE_RADIUS_TEXELS - 1)
      const cosineUnit = Math.min(Math.max((sunZenithCosine - horizon) / (1 - horizon), 0), 1)
      const cosineTexel = Math.sqrt(cosineUnit) * (TRANSMITTANCE_COSINE_TEXELS - 1)
      const row = Math.min(Math.floor(radiusTexel), TRANSMITTANCE_RADIUS_TEXELS - 2)
      const column = Math.min(Math.floor(cosineTexel), TRANSMITTANCE_COSINE_TEXELS - 2)
      const fy = radiusTexel - row
      const fx = cosineTexel - column
      const a = (row * TRANSMITTANCE_COSINE_TEXELS + column) * 3
      const c = a + TRANSMITTANCE_COSINE_TEXELS * 3
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy

      r = (table[a]! * w00 + table[a + 3]! * w10 + table[c]! * w01 + table[c + 3]! * w11) * visible
      g = (table[a + 1]! * w00 + table[a + 4]! * w10 + table[c + 1]! * w01 + table[c + 4]! * w11) * visible
      b = (table[a + 2]! * w00 + table[a + 5]! * w10 + table[c + 2]! * w01 + table[c + 5]! * w11) * visible
    }

    target[0] = r
    target[1] = g
    target[2] = b
  }

  /**
   * The stand-in sky along a view ray from the camera, in the model's frame: the air's light (the model's units, without
   * the sun's disc), the sunlit ground behind it where the ray meets the ground (for empty background pixels only), and
   * the green transmittance of the whole ray.
   *
   * @param cameraPosition The camera in the model's frame, kilometres.
   */
  sample(cameraPosition: Node<'vec3'>, viewDirection: Node<'vec3'>, sunDirection: Node<'vec3'>): StandInSkyRay {
    const up = cameraPosition.normalize().toConst()
    const viewCosine = clamp(viewDirection.dot(up), -1, 1).toConst()
    const zenith = acos(viewCosine)
    const bottom = this.parameters.bottomRadiusMeters / LENGTH_UNIT_METERS
    const horizonZenith = float(Math.PI)
      .sub(asin(min(float(bottom).div(this.radiusKilometers), 1)))
      .toConst()
    // Above the horizon: half the texture, denser towards the horizon; below: the other half, denser towards it too.
    const above = float(0.5).mul(float(1).sub(sqrt(max(float(1).sub(zenith.div(horizonZenith)), 0))))
    const below = float(0.5).add(sqrt(max(zenith.sub(horizonZenith).div(max(float(Math.PI).sub(horizonZenith), 1e-4)), 0)).mul(0.5))
    const v = select(zenith.lessThan(horizonZenith), above, below)
    const viewHorizontal = viewDirection.sub(up.mul(viewCosine))
    const sunHorizontal = sunDirection.sub(up.mul(sunDirection.dot(up)))
    const azimuthCosine = viewHorizontal.dot(sunHorizontal).div(max(viewHorizontal.length().mul(sunHorizontal.length()), 1e-6))
    const u = acos(clamp(azimuthCosine, -1, 1)).div(Math.PI)
    // Texel centres at the ends, as the fill.
    const coordinates = vec2(
      u.mul((AZIMUTH_TEXELS - 1) / AZIMUTH_TEXELS).add(0.5 / AZIMUTH_TEXELS),
      v.mul((ZENITH_TEXELS - 1) / ZENITH_TEXELS).add(0.5 / ZENITH_TEXELS),
    )
    const texel = texture(this.texture, coordinates).toConst()

    return { radiance: texel.rgb, ground: texture(this.groundTexture, coordinates).rgb, transmittance: texel.a }
  }

  /**
   * The air between the camera and a point at a distance along a view ray, in the model's frame: the transmittance of an
   * exponential air with the parameters' profiles, and the stand-in sky's radiance along the ray in the share of it the
   * air up to the point holds (the model's units).
   *
   * @param ray `sample` along the same ray.
   */
  getAerialPerspective(
    cameraPosition: Node<'vec3'>,
    viewDirection: Node<'vec3'>,
    distanceKilometers: Node<'float'>,
    ray: StandInSkyRay,
  ): AerialPerspectiveNodes {
    const parameters = this.parameters
    const bottom = parameters.bottomRadiusMeters / LENGTH_UNIT_METERS
    const top = parameters.topRadiusMeters / LENGTH_UNIT_METERS
    // Where the ray enters the atmosphere, for a camera above it.
    const b = cameraPosition.dot(viewDirection).toConst()
    const c = cameraPosition.dot(cameraPosition).sub(top * top)
    const entry = max(b.negate().sub(sqrt(max(b.mul(b).sub(c), 0))), 0)
    const start = min(select(c.greaterThan(0), entry, float(0)), distanceKilometers).toConst()
    const length = distanceKilometers.sub(start).toConst()
    const altitudeAt = (distance: Node<'float'>) => max(cameraPosition.add(viewDirection.mul(distance)).length().sub(bottom), 0)
    const startAltitude = altitudeAt(start).toConst()
    const endAltitude = altitudeAt(distanceKilometers).toConst()
    // The mean of exp(-altitude / scale height) between the two ends, exact for an altitude linear along the way.
    const meanDensity = (scaleHeightKilometers: Node<'float'> | number) => {
      const a = startAltitude.div(scaleHeightKilometers).toConst()
      const z = endAltitude.div(scaleHeightKilometers).toConst()

      return select(z.sub(a).abs().lessThan(1e-3), exp(a.add(z).mul(-0.5)), exp(a.negate()).sub(exp(z.negate())).div(z.sub(a)))
    }
    const rayleigh = meanDensity(parameters.rayleighScaleHeightMeters / LENGTH_UNIT_METERS)
    const mie = meanDensity(this.hazeScaleHeightKilometers)
    const perKilometer = (value: Vector3) => vec3(value.x, value.y, value.z).mul(LENGTH_UNIT_METERS)
    const depth = perKilometer(parameters.rayleighScatteringPerMeter).mul(rayleigh).add(this.hazeExtinctionPerKilometer.mul(mie)).mul(length)
    const transmittance = exp(depth.negate()).toConst()
    // The whole ray's light, in the share of its extinction up to the point.
    const share = clamp(
      float(1)
        .sub(transmittance.y)
        .div(max(float(1).sub(ray.transmittance), 1e-4)),
      0,
      1,
    )

    return { transmittance, radiance: ray.radiance.mul(share).mul(smoothstep(0, 1e-3, length)) }
  }

  /** Releases the texture and starts over: shown again until the lookup textures are ready (they were released). */
  dispose(): void {
    this.texture.dispose()
    this.groundTexture.dispose()
    this.restart()
  }
}
