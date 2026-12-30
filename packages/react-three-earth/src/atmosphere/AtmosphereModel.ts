// Ported to TSL from Eric Bruneton's "Precomputed Atmospheric Scattering: a New Implementation" (2017), functions.glsl,
// https://github.com/ebruneton/precomputed_atmospheric_scattering. Copyright (c) 2017 Eric Bruneton. All rights reserved.
// BSD 3-Clause: the full notice is in THIRD_PARTY_NOTICES.md. TSL structure after takram three-geospatial (MIT).

// Names follow Bruneton's, spelled out: r is `radius`, mu `viewZenithCosine`, mu_s `sunZenithCosine`, nu `viewSunCosine`.
// Lengths are in kilometres (`LENGTH_UNIT_METERS`) so that float32 keeps sub-metre resolution at planetary radii.

import { Vector3, type Data3DTexture, type Texture } from 'three'
import { abs, clamp, exp, float, floor, If, Loop, max, min, select, smoothstep, sqrt, texture3D, uniform, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import type { AtmosphereParameters } from './AtmosphereParameters.js'
import {
  irradianceRadiusAndSunCosine,
  irradianceTextureUv,
  sampleTextureBilinear,
  scatteringCoordinatesFromFragment,
  scatteringCoordinatesFromUvwz,
  scatteringTextureUvwz,
  transmittanceRadiusAndCosine,
  transmittanceTextureUv,
  type ScatteringMapping,
} from './atmosphereTextureMapping.js'
import { standardAtmosphereDensityNode } from './densityProfiles.js'
import { skyRadiance, skyRadianceToPoint, type SkyRadianceSteps, type SkyRadianceToPoint, type SkyRay, type ViewRay } from './skyRadiance.js'

/** Metres per shader length unit. */
export const LENGTH_UNIT_METERS = 1000

type FloatNode = Node<'float'>
type BoolNode = Node<'bool'>
type Vec2Node = Node<'vec2'>
type Vec3Node = Node<'vec3'>
type Vec4Node = Node<'vec4'>

/** The four parameters of the scattering lookup. */
export interface ScatteringCoordinates {
  radius: FloatNode
  viewZenithCosine: FloatNode
  sunZenithCosine: FloatNode
  viewSunCosine: FloatNode
  rayIntersectsGround: BoolNode
}

/** In-scattered radiance towards the camera, and the transmittance along the same ray. */
export interface RadianceAndTransmittance {
  radiance: Vec3Node
  transmittance: Vec3Node
}

/** A ray from a point (radius, view zenith cosine) over a distance, for `AtmosphereModel.getTransmittance`. */
export interface TransmittanceRay {
  radius: FloatNode
  viewZenithCosine: FloatNode
  distance: FloatNode
  rayIntersectsGround: BoolNode
}

/** A surface lit by the sun and the sky, for `AtmosphereModel.getSunAndSkyIrradiance` (model frame, kilometres). */
export interface IrradianceSurface {
  pointPosition: Vec3Node
  normal: Vec3Node
  sunDirection: Vec3Node
  /** The local vertical; by default the point's direction from the model's centre. */
  up?: Vec3Node
}

/** Direct sun and diffuse sky irradiance on a surface. */
export interface SunAndSkyIrradiance {
  sun: Vec3Node
  sky: Vec3Node
}

const PI = Math.PI

/**
 * The least transmittance to the top of the atmosphere that `getTransmittance` divides by. Under it the texture's texels
 * differ too much to mix (and reach 0 near 1e-38): the segment is integrated instead, closer to the truth.
 */
const LEAST_DIVIDED_TRANSMITTANCE = 1e-6
/** Steps of that integral. Four do up close; along the limb, over hundreds of kilometres, eight are about three times closer. */
const SEGMENT_STEPS = 8

const toVec3 = (vector: { x: number; y: number; z: number }, scale = 1): Vec3Node => {
  return vec3(vector.x * scale, vector.y * scale, vector.z * scale)
}

/**
 * The haze's fields of `AtmosphereParameters` (`AtmosphereParameters.fromVisibility` and `fromAerosol` set them): the
 * shaders read them from uniforms, so a new haze (`Atmosphere.setParameters`) compiles nothing.
 */
export const HAZE_PARAMETERS = ['mieScatteringPerMeter', 'mieExtinctionPerMeter', 'mieScaleHeightMeters', 'miePhaseAsymmetry'] as const

/**
 * TSL building blocks of the Bruneton 2017 model, specialised for one set of parameters: compiled in as constants,
 * except the haze's (`HAZE_PARAMETERS`), read from uniforms (`updateHaze`). Used both to generate the lookup textures
 * and to read them at runtime.
 *
 * @example
 * ```ts
 * import { AtmosphereModel, AtmosphereParameters } from '@earthkit/globe/atmosphere'
 * import { float } from 'three/tsl'
 *
 * const model = new AtmosphereModel(AtmosphereParameters.create())
 * // A TSL node: the relative density of air molecules 8 km up.
 * const density = model.rayleighDensity(float(8))
 * ```
 */
export class AtmosphereModel {
  readonly parameters: AtmosphereParameters

  // Lengths in shader units, coefficients per shader unit.
  readonly bottomRadiusKilometers: number
  readonly topRadiusKilometers: number
  protected readonly rayleighScaleHeightKilometers: number
  readonly mieScaleHeightKilometers: UniformNode<'float', number> = uniform(0)
  /** `miePhaseAsymmetry`, the Cornette-Shanks g. */
  protected readonly miePhaseAsymmetry: UniformNode<'float', number> = uniform(0)
  /** Goes up each time the haze's uniforms are read again (`updateHaze`). */
  hazeRevision = 0
  /** The Mie scattering coefficients over the red one, times Rayleigh's red over its colours (0 without haze). */
  protected readonly mieExtrapolationRatio: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly ozoneCenterAltitudeKilometers: number
  protected readonly ozoneHalfWidthKilometers: number
  readonly rayleighScatteringPerKilometer: Vec3Node
  readonly mieScatteringPerKilometer: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  readonly mieExtinctionPerKilometer: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly ozoneAbsorptionPerKilometer: Vec3Node
  readonly solarIrradianceWattsPerSquareMeterNanometer: Vec3Node
  readonly groundAlbedo: Vec3Node
  protected readonly minimumSunZenithCosine: number

  /** Compiles `parameters` into shader constants (lengths in kilometres), the haze's into uniforms. */
  constructor(parameters: AtmosphereParameters) {
    this.parameters = parameters
    const perUnit = LENGTH_UNIT_METERS

    this.bottomRadiusKilometers = parameters.bottomRadiusMeters / perUnit
    this.topRadiusKilometers = parameters.topRadiusMeters / perUnit
    this.rayleighScaleHeightKilometers = parameters.rayleighScaleHeightMeters / perUnit
    this.ozoneCenterAltitudeKilometers = parameters.ozoneCenterAltitudeMeters / perUnit
    this.ozoneHalfWidthKilometers = parameters.ozoneHalfWidthMeters / perUnit
    this.rayleighScatteringPerKilometer = toVec3(parameters.rayleighScatteringPerMeter, perUnit)
    this.ozoneAbsorptionPerKilometer = toVec3(parameters.ozoneAbsorptionPerMeter, perUnit)
    this.solarIrradianceWattsPerSquareMeterNanometer = toVec3(parameters.solarIrradianceWattsPerSquareMeterNanometer)
    this.groundAlbedo = toVec3(parameters.groundAlbedo)
    this.minimumSunZenithCosine = Math.cos(parameters.maximumSunZenithAngleRadians)
    this.updateHaze()
  }

  /** Reads the haze's fields of `parameters` (`HAZE_PARAMETERS`) into their uniforms again. Compiles nothing. */
  updateHaze(): void {
    const parameters = this.parameters
    const perUnit = LENGTH_UNIT_METERS

    this.mieScaleHeightKilometers.value = parameters.mieScaleHeightMeters / perUnit
    this.miePhaseAsymmetry.value = parameters.miePhaseAsymmetry
    this.hazeRevision++
    this.mieScatteringPerKilometer.value.copy(parameters.mieScatteringPerMeter).multiplyScalar(perUnit)
    this.mieExtinctionPerKilometer.value.copy(parameters.mieExtinctionPerMeter).multiplyScalar(perUnit)
    const mie = parameters.mieScatteringPerMeter
    const rayleigh = parameters.rayleighScatteringPerMeter

    // With no haze (visibility past about 288 km) the Mie coefficients are zero and the ratio is 0 / 0: skip it.
    if (mie.x > 0) {
      const scale = rayleigh.x / mie.x

      this.mieExtrapolationRatio.value.set((mie.x / rayleigh.x) * scale, (mie.y / rayleigh.y) * scale, (mie.z / rayleigh.z) * scale)
    } else this.mieExtrapolationRatio.value.set(0, 0, 0)
  }

  /** Distance from the bottom to the top boundary along a horizontal ray at the ground. */
  protected get horizonDistance(): number {
    return Math.sqrt(this.topRadiusKilometers ** 2 - this.bottomRadiusKilometers ** 2)
  }

  // Clamping and geometry

  /** Clamps a cosine to [-1, 1]. */
  clampCosine(cosine: FloatNode): FloatNode {
    return clamp(cosine, -1, 1)
  }

  /** Clamps a distance to be non-negative. */
  clampDistance(distance: FloatNode): FloatNode {
    return max(distance, 0)
  }

  /** Clamps a radius to the atmosphere shell, [bottom, top]. */
  clampRadius(radius: FloatNode): FloatNode {
    return clamp(radius, this.bottomRadiusKilometers, this.topRadiusKilometers)
  }

  /** Square root of max(value, 0). */
  safeSqrt(value: FloatNode): FloatNode {
    return sqrt(max(value, 0))
  }

  /** Distance along a ray from (radius, view zenith cosine) to the top of the atmosphere. */
  distanceToTopAtmosphereBoundary(radius: FloatNode, viewZenithCosine: FloatNode): FloatNode {
    const discriminant = radius
      .mul(radius)
      .mul(viewZenithCosine.mul(viewZenithCosine).sub(1))
      .add(this.topRadiusKilometers ** 2)

    return this.clampDistance(radius.negate().mul(viewZenithCosine).add(this.safeSqrt(discriminant)))
  }

  /** Distance along a ray from (radius, view zenith cosine) to the ground (meaningful only if it hits it). */
  distanceToBottomAtmosphereBoundary(radius: FloatNode, viewZenithCosine: FloatNode): FloatNode {
    const discriminant = radius
      .mul(radius)
      .mul(viewZenithCosine.mul(viewZenithCosine).sub(1))
      .add(this.bottomRadiusKilometers ** 2)

    return this.clampDistance(radius.negate().mul(viewZenithCosine).sub(this.safeSqrt(discriminant)))
  }

  /** Whether a ray from (radius, view zenith cosine) hits the ground. */
  rayIntersectsGround(radius: FloatNode, viewZenithCosine: FloatNode): BoolNode {
    const discriminant = radius
      .mul(radius)
      .mul(viewZenithCosine.mul(viewZenithCosine).sub(1))
      .add(this.bottomRadiusKilometers ** 2)

    return viewZenithCosine.lessThan(0).and(discriminant.greaterThanEqual(0))
  }

  /** Distance to the ground if the ray hits it, otherwise to the top of the atmosphere. */
  distanceToNearestAtmosphereBoundary(radius: FloatNode, viewZenithCosine: FloatNode, rayIntersectsGround: BoolNode): FloatNode {
    return select(
      rayIntersectsGround,
      this.distanceToBottomAtmosphereBoundary(radius, viewZenithCosine),
      this.distanceToTopAtmosphereBoundary(radius, viewZenithCosine),
    )
  }

  /** Radius at distance `distance` along a ray. */
  radiusAlongRay(radius: FloatNode, viewZenithCosine: FloatNode, distance: FloatNode): FloatNode {
    return this.clampRadius(sqrt(distance.mul(distance).add(radius.mul(viewZenithCosine).mul(distance).mul(2)).add(radius.mul(radius))))
  }

  // Density profiles: relative densities in [0, 1] at an altitude above the ground.

  /** Relative air density (Rayleigh) at an altitude in kilometres. CPU mirror: `getRayleighDensity`. */
  rayleighDensity(altitude: FloatNode): FloatNode {
    if (this.parameters.rayleighDensityProfile === 'exponential') {
      return clamp(exp(altitude.div(-this.rayleighScaleHeightKilometers)), 0, 1)
    }

    return this.standardAtmosphereDensity(altitude)
  }

  /**
   * The International Standard Atmosphere's density as a share of sea level's, with the day's temperature
   * offset (see `getStandardAir`). Branch-free: the altitude's layer constants are selected, then one power
   * and one exponential give the pressure (the power for layers with a lapse rate, the exponential for
   * isothermal ones; the other evaluates to 1).
   */
  protected standardAtmosphereDensity(altitude: FloatNode): FloatNode {
    return standardAtmosphereDensityNode(this.parameters, altitude.mul(LENGTH_UNIT_METERS))
  }

  /** Relative aerosol density (Mie) at an altitude in kilometres. */
  mieDensity(altitude: FloatNode): FloatNode {
    return clamp(exp(altitude.negate().div(this.mieScaleHeightKilometers)), 0, 1)
  }

  /** Relative ozone density at an altitude in kilometres. */
  ozoneDensity(altitude: FloatNode): FloatNode {
    return max(float(1).sub(abs(altitude.sub(this.ozoneCenterAltitudeKilometers)).div(this.ozoneHalfWidthKilometers)), 0)
  }

  // Texture coordinate mapping, keeping samples at texel centres

  /** Maps [0, 1] to texture coordinates between the first and last texel centres. */
  textureCoordinateFromUnitRange(value: FloatNode, size: number): FloatNode {
    return value.mul(1 - 1 / size).add(0.5 / size)
  }

  /** Inverse of `textureCoordinateFromUnitRange`. */
  unitRangeFromTextureCoordinate(coordinate: FloatNode, size: number): FloatNode {
    return coordinate.sub(0.5 / size).div(1 - 1 / size)
  }

  // Transmittance

  /** The light taken out per kilometre at an altitude (scattered or absorbed), by the air, the aerosols and the ozone. */
  getExtinctionCoefficient(altitude: FloatNode): Vec3Node {
    return this.rayleighScatteringPerKilometer
      .mul(this.rayleighDensity(altitude))
      .add(this.mieExtinctionPerKilometer.mul(this.mieDensity(altitude)))
      .add(this.ozoneAbsorptionPerKilometer.mul(this.ozoneDensity(altitude)))
  }

  /** Optical lengths (Rayleigh, Mie, ozone) from a point to the top of the atmosphere, by the trapezoidal rule. */
  computeOpticalLengthsToTopAtmosphereBoundary(radius: FloatNode, viewZenithCosine: FloatNode): Vec3Node {
    const sampleCount = 500
    const stepLength = this.distanceToTopAtmosphereBoundary(radius, viewZenithCosine).div(sampleCount).toConst()
    const opticalLengths = vec3(0).toVar()

    Loop({ start: 0, end: sampleCount, type: 'int', condition: '<=' }, ({ i }) => {
      const distance = float(i).mul(stepLength)
      const sampleRadius = sqrt(distance.mul(distance).add(radius.mul(viewZenithCosine).mul(distance).mul(2)).add(radius.mul(radius)))
      const altitude = sampleRadius.sub(this.bottomRadiusKilometers).toConst()
      const weight = select(i.equal(0).or(i.equal(sampleCount)), float(0.5), float(1))
      const densities = vec3(this.rayleighDensity(altitude), this.mieDensity(altitude), this.ozoneDensity(altitude))

      opticalLengths.addAssign(densities.mul(weight).mul(stepLength))
    })

    return opticalLengths
  }

  /** Transmittance to the top of the atmosphere, integrated (precomputation only). */
  computeTransmittanceToTopAtmosphereBoundary(radius: FloatNode, viewZenithCosine: FloatNode): Vec3Node {
    const opticalLengths = this.computeOpticalLengthsToTopAtmosphereBoundary(radius, viewZenithCosine).toConst()
    const opticalDepth = this.rayleighScatteringPerKilometer
      .mul(opticalLengths.x)
      .add(this.mieExtinctionPerKilometer.mul(opticalLengths.y))
      .add(this.ozoneAbsorptionPerKilometer.mul(opticalLengths.z))

    return exp(opticalDepth.negate())
  }

  /** Transmittance texture coordinates of (radius, view zenith cosine). */
  transmittanceTextureUvFromRadiusAndCosine(radius: FloatNode, viewZenithCosine: FloatNode): Vec2Node {
    return transmittanceTextureUv(this, this.horizonDistance, radius, viewZenithCosine)
  }

  /** Inverse of `transmittanceTextureUvFromRadiusAndCosine`. */
  radiusAndCosineFromTransmittanceTextureUv(uv: Vec2Node): { radius: FloatNode; viewZenithCosine: FloatNode } {
    return transmittanceRadiusAndCosine(this, this.horizonDistance, uv)
  }

  /**
   * Whether 32-bit float textures are filtered by the GPU (`float32-filterable`). Set by
   * `AtmosphereContext.prepare` before any shader using the model is built.
   */
  hardwareFiltering = false

  /**
   * Bilinear sample of a 32-bit float 2D texture (transmittance and irradiance must be 32-bit: in half
   * floats, transmittances of grazing rays flush to zero and their ratios become 0 / 0). One filtered fetch
   * where the GPU can filter 32-bit floats; otherwise four texel loads, mixed by hand (most phones).
   */
  sampleBilinear(source: Texture, uv: Vec2Node, size: { x: number; y: number }): Vec4Node {
    return sampleTextureBilinear(source, uv, size, this.hardwareFiltering)
  }

  /** Transmittance from a point (radius, view zenith cosine) to the top of the atmosphere, from the lookup texture. */
  getTransmittanceToTopAtmosphereBoundary(transmittanceTexture: Texture, radius: FloatNode, viewZenithCosine: FloatNode): Vec3Node {
    const uv = this.transmittanceTextureUvFromRadiusAndCosine(radius, viewZenithCosine)

    return this.sampleBilinear(transmittanceTexture, uv, this.parameters.textureSizesTexels.transmittance).rgb
  }

  /** Transmittance between a point and the point `distance` further along the ray. */
  getTransmittance(transmittanceTexture: Texture, ray: TransmittanceRay): Vec3Node {
    const { rayIntersectsGround } = ray
    // Held here: read inside `integrateTransmittance`'s loop, a caller's expression of its own loop index would take this one's.
    const radius = ray.radius.toConst()
    const viewZenithCosine = ray.viewZenithCosine.toConst()
    const distance = ray.distance.toConst()
    const endRadius = this.radiusAlongRay(radius, viewZenithCosine, distance).toConst()
    const endViewZenithCosine = this.clampCosine(radius.mul(viewZenithCosine).add(distance).div(endRadius)).toConst()
    const farther = vec3(0).toVar()
    const nearer = vec3(0).toVar()
    const transmittance = vec3(0).toVar()

    If(rayIntersectsGround, () => {
      farther.assign(this.getTransmittanceToTopAtmosphereBoundary(transmittanceTexture, endRadius, endViewZenithCosine.negate()))
      nearer.assign(this.getTransmittanceToTopAtmosphereBoundary(transmittanceTexture, radius, viewZenithCosine.negate()))
    }).Else(() => {
      farther.assign(this.getTransmittanceToTopAtmosphereBoundary(transmittanceTexture, radius, viewZenithCosine))
      nearer.assign(this.getTransmittanceToTopAtmosphereBoundary(transmittanceTexture, endRadius, endViewZenithCosine))
    })

    // Level rays in thick haze: both lookups underflow, and their ratio drew black and coloured patches on what is close.
    If(min(nearer.r, min(nearer.g, nearer.b)).lessThan(LEAST_DIVIDED_TRANSMITTANCE), () => {
      transmittance.assign(this.integrateTransmittance(radius, viewZenithCosine, distance))
    }).Else(() => {
      transmittance.assign(farther.div(nearer))
    })

    return min(transmittance, vec3(1))
  }

  /** Transmittance over a segment without the lookup texture, by the trapezoidal rule. */
  protected integrateTransmittance(radius: FloatNode, viewZenithCosine: FloatNode, distance: FloatNode): Vec3Node {
    const stepLength = distance.div(SEGMENT_STEPS).toConst()
    const opticalDepth = vec3(0).toVar()

    Loop({ start: 0, end: SEGMENT_STEPS, type: 'int', condition: '<=' }, ({ i }) => {
      const altitude = this.radiusAlongRay(radius, viewZenithCosine, float(i).mul(stepLength)).sub(this.bottomRadiusKilometers).toConst()
      const weight = select(i.equal(0).or(i.equal(SEGMENT_STEPS)), float(0.5), float(1))

      opticalDepth.addAssign(this.getExtinctionCoefficient(altitude).mul(weight).mul(stepLength))
    })

    return exp(opticalDepth.negate())
  }

  /** Transmittance to the sun, faded by the fraction of the sun disk above the horizon. */
  getTransmittanceToSun(transmittanceTexture: Texture, radius: FloatNode, sunZenithCosine: FloatNode): Vec3Node {
    const sinHorizon = float(this.bottomRadiusKilometers).div(radius).toConst()
    const cosHorizon = this.safeSqrt(float(1).sub(sinHorizon.mul(sinHorizon))).negate()
    const halfWidth = sinHorizon.mul(this.parameters.sunAngularRadiusRadians)
    const visibleFraction = smoothstep(halfWidth.negate(), halfWidth, sunZenithCosine.sub(cosHorizon))

    return this.getTransmittanceToTopAtmosphereBoundary(transmittanceTexture, radius, sunZenithCosine).mul(visibleFraction)
  }

  // Phase functions

  /** Rayleigh phase function, per steradian. */
  rayleighPhaseFunction(viewSunCosine: FloatNode): FloatNode {
    return viewSunCosine
      .mul(viewSunCosine)
      .add(1)
      .mul(3 / (16 * PI))
  }

  /** Cornette-Shanks Mie phase function, per steradian. */
  miePhaseFunction(viewSunCosine: FloatNode): FloatNode {
    const asymmetry = this.miePhaseAsymmetry
    const asymmetrySquared = asymmetry.mul(asymmetry)
    const normalization = float(1)
      .sub(asymmetrySquared)
      .mul(3 / (8 * PI))
      .div(asymmetrySquared.add(2))
    const denominator = asymmetrySquared.add(1).sub(viewSunCosine.mul(asymmetry.mul(2)))

    return viewSunCosine
      .mul(viewSunCosine)
      .add(1)
      .mul(normalization)
      .div(denominator.mul(sqrt(denominator)))
  }

  // Scattering texture mapping (4D packed in 3D)

  /** 4D scattering texture coordinates (view-sun, sun zenith, view zenith, altitude) of a view ray. */
  scatteringTextureUvwzFromCoordinates(coordinates: ScatteringCoordinates): Vec4Node {
    return scatteringTextureUvwz(this, this.scatteringMapping, coordinates)
  }

  /** Non-linear sun zenith mapping that spends texels where the sky changes fastest. */
  protected sunZenithCoordinate(sunZenithCosine: FloatNode): FloatNode {
    const { bottomRadiusKilometers, topRadiusKilometers } = this
    const minimumDistance = topRadiusKilometers - bottomRadiusKilometers
    const distance = this.distanceToTopAtmosphereBoundary(float(bottomRadiusKilometers), sunZenithCosine)
    const distanceUnit = distance
      .sub(minimumDistance)
      .div(this.horizonDistance - minimumDistance)
      .toConst()
    const limitUnit = this.sunZenithLimitUnit
    const unit = max(float(1).sub(distanceUnit.div(limitUnit)), 0).div(distanceUnit.add(1))

    return this.textureCoordinateFromUnitRange(unit, this.parameters.textureSizesTexels.scatteringSunZenith)
  }

  /** The unit distance to the top of the lowest sun the scattering texture holds (`maximumSunZenithAngleRadians`). */
  protected get sunZenithLimitUnit(): number {
    const minimumDistance = this.topRadiusKilometers - this.bottomRadiusKilometers

    return (this.distanceToTopAtmosphere(this.bottomRadiusKilometers, this.minimumSunZenithCosine) - minimumDistance) / (this.horizonDistance - minimumDistance)
  }

  /** What the scattering texture's mapping reads from this model, its sun zenith mapping dispatched through it. */
  protected get scatteringMapping(): ScatteringMapping {
    return {
      horizon: this.horizonDistance,
      sunZenithLimitUnit: this.sunZenithLimitUnit,
      sunZenithCoordinate: sunZenithCosine => this.sunZenithCoordinate(sunZenithCosine),
    }
  }

  /** CPU version of `distanceToTopAtmosphereBoundary`, for constants. */
  protected distanceToTopAtmosphere(radius: number, viewZenithCosine: number): number {
    const discriminant = radius * radius * (viewZenithCosine * viewZenithCosine - 1) + this.topRadiusKilometers ** 2

    return Math.max(-radius * viewZenithCosine + Math.sqrt(Math.max(discriminant, 0)), 0)
  }

  /** Inverse of `scatteringTextureUvwzFromCoordinates`. */
  coordinatesFromScatteringTextureUvwz(uvwz: Vec4Node): ScatteringCoordinates {
    return scatteringCoordinatesFromUvwz(this, this.scatteringMapping, uvwz)
  }

  /** Coordinates of the texel being rendered, from its fragment coordinate (x, y in pixels, z the slice + 0.5). */
  coordinatesFromScatteringFragmentCoordinate(fragmentCoordinate: Vec3Node): ScatteringCoordinates {
    return scatteringCoordinatesFromFragment(this, fragmentCoordinate)
  }

  /** Reads a 4D scattering texture, interpolating by hand along the packed view-sun axis. */
  getScattering(scatteringTexture: Data3DTexture | Texture, coordinates: ScatteringCoordinates): Vec4Node {
    const uvwz = this.scatteringTextureUvwzFromCoordinates(coordinates).toConst()
    const viewSunSize = this.parameters.textureSizesTexels.scatteringViewSunAngle
    const x = uvwz.x.mul(viewSunSize - 1).toConst()
    const index = floor(x).toConst()
    const fraction = x.sub(index).toConst()
    const uvw0 = vec3(index.add(uvwz.y).div(viewSunSize), uvwz.z, uvwz.w)
    const uvw1 = vec3(index.add(1).add(uvwz.y).div(viewSunSize), uvwz.z, uvwz.w)
    const sample0 = texture3D(scatteringTexture, uvw0).level(float(0))
    const sample1 = texture3D(scatteringTexture, uvw1).level(float(0))

    return sample0.mul(float(1).sub(fraction)).add(sample1.mul(fraction))
  }

  // Irradiance texture mapping

  /** Irradiance texture coordinates of (radius, sun zenith cosine). */
  irradianceTextureUvFromRadiusAndSunCosine(radius: FloatNode, sunZenithCosine: FloatNode): Vec2Node {
    return irradianceTextureUv(this, radius, sunZenithCosine)
  }

  /** Inverse of `irradianceTextureUvFromRadiusAndSunCosine`. */
  radiusAndSunCosineFromIrradianceTextureUv(uv: Vec2Node): { radius: FloatNode; sunZenithCosine: FloatNode } {
    return irradianceRadiusAndSunCosine(this, uv)
  }

  /** Ground irradiance (indirect, or direct for the precomputation's first order) from the lookup texture. */
  getIrradiance(irradianceTexture: Texture, radius: FloatNode, sunZenithCosine: FloatNode): Vec3Node {
    const uv = this.irradianceTextureUvFromRadiusAndSunCosine(radius, sunZenithCosine)

    return this.sampleBilinear(irradianceTexture, uv, this.parameters.textureSizesTexels.irradiance).rgb
  }

  // Runtime

  /** Single Mie scattering recovered from the red channel stored in the alpha of the combined texture. */
  protected extrapolatedSingleMieScattering(scattering: Vec4Node): Vec3Node {
    const mie = scattering.rgb.mul(scattering.a).div(max(scattering.r, 1e-9)).mul(this.mieExtrapolationRatio)

    return select(scattering.r.lessThanEqual(0), vec3(0), mie)
  }

  /** Rayleigh plus multiple scattering, and single Mie scattering, from the combined scattering texture. */
  protected getCombinedScattering(scatteringTexture: Texture, coordinates: ScatteringCoordinates): { rayleigh: Vec3Node; mie: Vec3Node; combined: Vec4Node } {
    const combined = this.getScattering(scatteringTexture, coordinates).toConst()

    return { rayleigh: combined.rgb, mie: this.extrapolatedSingleMieScattering(combined), combined }
  }

  protected applyPhaseFunctions(rayleigh: Vec3Node, mie: Vec3Node, viewSunCosine: FloatNode): Vec3Node {
    return rayleigh.mul(this.rayleighPhaseFunction(viewSunCosine)).add(mie.mul(this.miePhaseFunction(viewSunCosine)))
  }

  /** Keeps a point at or above the ground, so lookups stay defined for terrain below the reference sphere. */
  protected clampToGround(position: Vec3Node): Vec3Node {
    const radius = position.length()

    return position.mul(max(radius, this.bottomRadiusKilometers + 1e-4).div(radius))
  }

  /**
   * Radiance of the sky along a view ray to infinity, from `camera` (relative to the planet centre, in
   * shader units), and the transmittance along it (zero for rays that hit the ground, except as `viewCamera` says).
   *
   * @param ray The camera (relative to the planet's centre, kilometres), the view direction and the sun's.
   * @param viewCamera The rendered camera's own sky (the background). A camera under the model's ground (below the
   *   ellipsoid: a basin under sea level) is clamped onto it, where every ray below the horizontal meets it, but the real
   *   ground's horizon is lower, so the background pixels in between see sky: they read the sky at the horizontal, with
   *   its transmittance, rather than the ground, which drew a black line along the horizon. Leave it false for a lookup
   *   from a surface point (a mirror): one at sea level sits on the model's ground within float precision (half a metre
   *   at 6378 km) and would flip between the two from fragment to fragment.
   */
  getSkyRadiance(textures: AtmosphereTextureSet, ray: SkyRay, viewCamera = false): RadianceAndTransmittance {
    return skyRadiance(this.skyRadianceSteps, textures, ray, viewCamera)
  }

  /** The scattering coordinates of a view ray from a camera inside the atmosphere. */
  protected viewCoordinates({ camera, radius, radiusTimesCosine, viewDirection }: ViewRay, sunDirection: Vec3Node): ScatteringCoordinates {
    const viewZenithCosine = radiusTimesCosine.div(radius).toConst()

    return {
      radius,
      viewZenithCosine,
      sunZenithCosine: camera.dot(sunDirection).div(radius).toConst(),
      viewSunCosine: viewDirection.dot(sunDirection).toConst(),
      rayIntersectsGround: this.rayIntersectsGround(radius, viewZenithCosine),
    }
  }

  /** The runtime steps the sky lookups (`skyRadiance.ts`) take, dispatched through this model. */
  protected get skyRadianceSteps(): SkyRadianceSteps {
    return {
      model: this,
      clampToGround: position => this.clampToGround(position),
      viewCoordinates: (ray, sunDirection) => this.viewCoordinates(ray, sunDirection),
      getCombinedScattering: (scatteringTexture, coordinates) => this.getCombinedScattering(scatteringTexture, coordinates),
      applyPhaseFunctions: (rayleigh, mie, viewSunCosine) => this.applyPhaseFunctions(rayleigh, mie, viewSunCosine),
      extrapolatedSingleMieScattering: scattering => this.extrapolatedSingleMieScattering(scattering),
    }
  }

  /** Radiance scattered towards the camera between it and a point, and the transmittance between them. */
  getSkyRadianceToPoint(textures: AtmosphereTextureSet, cameraPosition: Vec3Node, pointPosition: Vec3Node, sunDirection: Vec3Node): SkyRadianceToPoint {
    return skyRadianceToPoint(this.skyRadianceSteps, textures, pointPosition, { cameraPosition, sunDirection })
  }

  /**
   * Sun irradiance (attenuated; multiply by the cosine to the sun) and sky irradiance on a surface. The surface's `up`
   * is the local vertical to measure the sun and the surface against; by default the point's direction from the
   * model's centre. Pass the true (ellipsoid) vertical when directions are in the world frame.
   */
  getSunAndSkyIrradiance(textures: AtmosphereTextureSet, surface: IrradianceSurface): SunAndSkyIrradiance {
    const { pointPosition, normal, sunDirection, up } = surface
    const point = this.clampToGround(pointPosition).toConst()
    const radius = point.length().toConst()
    const vertical = (up ?? point.div(radius)).toConst()
    const sunZenithCosine = vertical.dot(sunDirection).toConst()
    const skyFactor = normal.dot(vertical).add(1).mul(0.5)

    return {
      sun: this.solarIrradianceWattsPerSquareMeterNanometer.mul(this.getTransmittanceToSun(textures.transmittance, radius, sunZenithCosine)),
      sky: this.getIrradiance(textures.irradiance, radius, sunZenithCosine).mul(skyFactor),
    }
  }

  /** Radiance of the sun disk at the top of the atmosphere. */
  get solarRadiance(): Vec3Node {
    const solidAngle = PI * this.parameters.sunAngularRadiusRadians ** 2

    return this.solarIrradianceWattsPerSquareMeterNanometer.div(solidAngle)
  }
}

/** The lookup textures read at runtime. */
export interface AtmosphereTextureSet {
  transmittance: Texture
  /** Rayleigh plus multiple scattering in RGB, single Mie red channel in alpha. */
  scattering: Texture
  /** Indirect (sky) irradiance on the ground. */
  irradiance: Texture
}
