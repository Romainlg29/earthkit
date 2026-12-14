import { ClampToEdgeWrapping, DataTexture, HalfFloatType, LinearFilter, NoColorSpace, RGBAFormat, Vector3 } from 'three'
import { acos, asin, clamp, exp, float, max, min, select, smoothstep, sqrt, texture, uniform, vec2, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import type { AerialPerspectiveNodes } from './AtmosphereContext.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import type { AtmosphereParameters } from './AtmosphereParameters.js'
import { AZIMUTH_TEXELS, type StandInSkyFill, StandInSkyTables, type StandInSkyTexels, ZENITH_TEXELS } from './standInSkyTables.js'

/** How long the stand-in takes to fade into the real sky once the lookup textures are ready. */
export const STAND_IN_SKY_FADE_MILLISECONDS = 600
/**
 * Textures ready within this time of the stand-in's first frame (the cache, precomputed textures) replace it at once:
 * a fade would only show its darker sky for longer.
 */
const NO_FADE_WITHIN_MILLISECONDS = 250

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
  /** The CPU tables and the single-scattering integral of a fill. */
  protected readonly tables: StandInSkyTables
  /** The camera, the sun and the row of the fill in progress, reused from fill to fill. */
  protected readonly fillState: StandInSkyFill = {
    radius: 0,
    sunZenithCosine: 0,
    sunSine: 0,
    horizonZenith: 0,
    viewCosine: 0,
    viewSine: 0,
    radialView: 0,
    start: 0,
    end: 0,
    step: 0,
    hitsGround: false,
    groundR: 0,
    groundG: 0,
    groundB: 0,
  }

  protected readonly fillTexels: StandInSkyTexels = { texels: this.texels, groundTexels: this.groundTexels }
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
    this.tables = this.createTables(parameters)
    this.texture = createTexture(this.texels, 'StandInSky')
    this.groundTexture = createTexture(this.groundTexels, 'StandInSkyGround')
    this.updateHaze()
  }

  /**
   * Makes the CPU tables of the fills, from the constructor: override it to return a `StandInSkyTables` subclass. It runs
   * before the subclass's own fields are set, so it must not read them.
   */
  protected createTables(parameters: AtmosphereParameters): StandInSkyTables {
    return new StandInSkyTables(parameters)
  }

  /**
   * Reads the haze's fields of the parameters again (`HAZE_PARAMETERS`, see `Atmosphere.setParameters`): its uniforms,
   * and its CPU tables, refilled with the texture on the next `update` that shows it. Compiles nothing.
   */
  updateHaze(): void {
    this.hazeExtinctionPerKilometer.value.copy(this.parameters.mieExtinctionPerMeter).multiplyScalar(LENGTH_UNIT_METERS)
    this.hazeScaleHeightKilometers.value = this.parameters.mieScaleHeightMeters / LENGTH_UNIT_METERS
    this.tables.reset()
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
   * @hot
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

  /**
   * The sun's zenith cosine at an ECEF position, against the ellipsoid's normal (`update`'s argument).
   *
   * @hot
   */
  static sunZenithCosine(cameraPositionMeters: Vector3, ellipsoidRadiiMeters: Vector3, sunDirection: Vector3): number {
    const radii = ellipsoidRadiiMeters
    const up = upScratch.set(cameraPositionMeters.x / radii.x ** 2, cameraPositionMeters.y / radii.y ** 2, cameraPositionMeters.z / radii.z ** 2).normalize()

    return Math.min(Math.max(up.dot(sunDirection), -1), 1)
  }

  /**
   * Fills the sky texture as seen from `radiusMeters` with the sun at `sunZenithCosine`.
   *
   * @hot
   */
  protected fill(radiusMeters: number, sunZenithCosine: number): void {
    const parameters = this.parameters
    const tables = this.tables
    const state = this.fillState
    const radius = Math.max(radiusMeters, parameters.bottomRadiusMeters + 1)
    const transmittances = tables.ensureTables()

    this.filledRadiusMeters = radius
    this.filledSunCosine = sunZenithCosine
    this.radiusKilometers.value = radius / LENGTH_UNIT_METERS
    tables.lookUpTransmittanceToSun(transmittances, Math.min(radius, parameters.topRadiusMeters), sunZenithCosine, tables.sunTransmittance)
    this.sunTransmittance.value.fromArray(tables.sunTransmittance)
    state.radius = radius
    state.sunZenithCosine = sunZenithCosine
    state.sunSine = Math.sqrt(Math.max(1 - sunZenithCosine * sunZenithCosine, 0))
    state.horizonZenith = Math.PI - Math.asin(Math.min(parameters.bottomRadiusMeters / radius, 1))
    for (let row = 0; row < ZENITH_TEXELS; row++) {
      tables.traceRow(state, row)
      tables.sampleRow(state)
      tables.shadeRow(state, row, transmittances, this.fillTexels)
    }

    this.texture.needsUpdate = true
    this.groundTexture.needsUpdate = true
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
    const zenithUnit = select(zenith.lessThan(horizonZenith), above, below)
    const viewHorizontal = viewDirection.sub(up.mul(viewCosine))
    const sunHorizontal = sunDirection.sub(up.mul(sunDirection.dot(up)))
    const azimuthCosine = viewHorizontal.dot(sunHorizontal).div(max(viewHorizontal.length().mul(sunHorizontal.length()), 1e-6))
    const azimuthUnit = acos(clamp(azimuthCosine, -1, 1)).div(Math.PI)
    // Texel centres at the ends, as the fill.
    const coordinates = vec2(
      azimuthUnit.mul((AZIMUTH_TEXELS - 1) / AZIMUTH_TEXELS).add(0.5 / AZIMUTH_TEXELS),
      zenithUnit.mul((ZENITH_TEXELS - 1) / ZENITH_TEXELS).add(0.5 / ZENITH_TEXELS),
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
    const radialView = cameraPosition.dot(viewDirection).toConst()
    const aboveTop = cameraPosition.dot(cameraPosition).sub(top * top)
    const entry = max(radialView.negate().sub(sqrt(max(radialView.mul(radialView).sub(aboveTop), 0))), 0)
    const start = min(select(aboveTop.greaterThan(0), entry, float(0)), distanceKilometers).toConst()
    const length = distanceKilometers.sub(start).toConst()
    const altitudeAt = (distance: Node<'float'>) => max(cameraPosition.add(viewDirection.mul(distance)).length().sub(bottom), 0)
    const startAltitude = altitudeAt(start).toConst()
    const endAltitude = altitudeAt(distanceKilometers).toConst()
    // The mean of exp(-altitude / scale height) between the two ends, exact for an altitude linear along the way.
    const meanDensity = (scaleHeightKilometers: Node<'float'> | number) => {
      const startScaled = startAltitude.div(scaleHeightKilometers).toConst()
      const endScaled = endAltitude.div(scaleHeightKilometers).toConst()

      return select(
        endScaled.sub(startScaled).abs().lessThan(1e-3),
        exp(startScaled.add(endScaled).mul(-0.5)),
        exp(startScaled.negate()).sub(exp(endScaled.negate())).div(endScaled.sub(startScaled)),
      )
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
