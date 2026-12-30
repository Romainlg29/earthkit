import { Matrix3, Matrix4, Quaternion, Vector3, type Camera } from 'three'
import { float, Fn, If, inverseSqrt, max, mix, select, smoothstep, uniform, varying, vec3, vec4 } from 'three/tsl'
import type { Node, NodeFrame, Renderer, UniformNode } from 'three/webgpu'

import { AerialPerspectiveVolume } from './AerialPerspectiveVolume.js'
import { AtmosphereModel, LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import type { AtmosphereParameters } from './AtmosphereParameters.js'
import { AtmosphereTextures } from './AtmosphereTextures.js'
import { DrawnValues } from './DrawnValues.js'
import { HeightFog } from './HeightFog.js'
import { MOONLIGHT_MINIMUM_SHARE, NightSky } from './NightSky.js'
import { SkyLayerMap } from './SkyLayerMap.js'
import { ObjectShadowMap } from './ObjectShadowMap.js'
import { SunShadowMap } from './SunShadowMap.js'
import type { StandInSky } from './StandInSky.js'

/**
 * Moves an Earth-centred position radially so that its distance from the centre minus `bottomRadiusMeters` equals its
 * height above the ellipsoid (the Bruneton model's planet is a sphere): exact on the ground, within 27 m up to 20 000 km.
 * Rotate directions to match with `getEllipsoidToAtmosphereRotation`. CPU version, in double precision; the shaders use
 * `AtmosphereContext.toAtmosphereFrame`. Error figures: docs/spike/SPIKE.md, "Ellipsoid mapping".
 *
 * @param positionMeters ECEF position.
 * @param ellipsoidRadiiMeters Semi-axes of the ellipsoid (x, y, z).
 * @param bottomRadiusMeters Radius of the model's ground sphere.
 * @returns The position in the model's frame, in metres.
 *
 * @example
 * ```ts
 * import { correctPositionForEllipsoid } from '@earthkit/globe/atmosphere'
 * import { Vector3 } from 'three'
 *
 * const ellipsoidRadiiMeters = new Vector3(6_378_137, 6_378_137, 6_356_752.314245)
 * const cameraEcef = new Vector3(0, 0, 6_356_752.314245 + 1000)
 * // The same point in the model's spherical planet, whose ground radius is 6,360 km.
 * const inModel = correctPositionForEllipsoid(cameraEcef, ellipsoidRadiiMeters, 6_360_000)
 * ```
 */
export const correctPositionForEllipsoid = (
  positionMeters: Vector3,
  ellipsoidRadiiMeters: Vector3,
  bottomRadiusMeters: number,
  target = new Vector3(),
): Vector3 => {
  const radius = positionMeters.length()

  if (radius === 0) return target.set(0, 0, bottomRadiusMeters)

  const x = positionMeters.x / radius
  const y = positionMeters.y / radius
  const z = positionMeters.z / radius
  const radii = ellipsoidRadiiMeters
  const ellipsoidRadius = 1 / Math.sqrt((x * x) / radii.x ** 2 + (y * y) / radii.y ** 2 + (z * z) / radii.z ** 2)

  return target.set(x, y, z).multiplyScalar(radius - ellipsoidRadius + bottomRadiusMeters)
}

const normalScratch = /*#__PURE__*/ new Vector3()
const radialScratch = /*#__PURE__*/ new Vector3()

/**
 * The rotation taking the ellipsoid's normal at a position to the position's radial direction: applied to
 * world directions (view rays, the sun), it makes them consistent with `correctPositionForEllipsoid` there,
 * so the model's horizon and sun elevation match the ellipsoid's as seen from that position.
 *
 * @example
 * ```ts
 * import { getEllipsoidToAtmosphereRotation } from '@earthkit/globe/atmosphere'
 * import { Vector3 } from 'three'
 *
 * const ellipsoidRadiiMeters = new Vector3(6_378_137, 6_378_137, 6_356_752.314245)
 * const rotation = getEllipsoidToAtmosphereRotation(new Vector3(4_500_000, 0, 4_500_000), ellipsoidRadiiMeters)
 * const sunInModel = new Vector3(0, 0, 1).applyQuaternion(rotation)
 * ```
 */
export const getEllipsoidToAtmosphereRotation = (positionMeters: Vector3, ellipsoidRadiiMeters: Vector3, target = new Quaternion()): Quaternion => {
  if (positionMeters.lengthSq() === 0) return target.identity()

  const radii = ellipsoidRadiiMeters

  normalScratch.set(positionMeters.x / radii.x ** 2, positionMeters.y / radii.y ** 2, positionMeters.z / radii.z ** 2).normalize()
  radialScratch.copy(positionMeters).normalize()

  return target.setFromUnitVectors(normalScratch, radialScratch)
}

/** Uniforms describing a camera in the model's frame, updated before each render. */
export interface AtmosphereCameraNodes {
  /** ECEF position in kilometres (float32: add camera-relative offsets, then map with `toAtmosphereFrame`). */
  positionKilometers: Node<'vec3'>
  /** Position in the model's frame, in kilometres, mapped on the CPU in double precision. */
  atmospherePosition: Node<'vec3'>
  /** Rotation of world directions into the model's frame at the camera (`getEllipsoidToAtmosphereRotation`). */
  directionRotation: Node<'mat3'>
  /**
   * The cloud deck's light over the camera (`getOvercastRadiance`), looked up once per vertex: the same for every pixel.
   * Leave it out of nodes for a point of your own.
   */
  overcastRadiance?: Node<'vec3'>
}

/** Sunlight and skylight illuminance at a point, as shader nodes (scaled luminance units). */
export interface SunAndSkyIlluminanceNodes {
  /** Sunlight on a surface facing the sun, after the air above the point. */
  sun: Node<'vec3'>
  /** Skylight on a surface with the given normal (by default facing up), without the sun or the Moon; moonlit sky included. */
  sky: Node<'vec3'>
  /** Moonlight on a surface facing the Moon, after the air above the point (`NightSky.moonDirection`); 0 by day. */
  moon: Node<'vec3'>
}

/** What `AtmosphereContext.getIlluminanceFacingUp` gives: the light at a point that does not depend on a surface's normal. */
export interface IlluminanceFacingUpNodes {
  /** Sunlight on a surface facing the sun, after the air above the point (`SunAndSkyIlluminanceNodes.sun`). */
  sun: Node<'vec3'>
  /** Moonlight on a surface facing the Moon (`SunAndSkyIlluminanceNodes.moon`). */
  moon: Node<'vec3'>
  /** Skylight on a surface facing up, moonlit sky included, once the lookup textures are ready (no fallback). */
  skyFacingUp: Node<'vec3'>
  /** The ellipsoid's normal at the point (world axes). */
  up: Node<'vec3'>
}

/**
 * Options of `AtmosphereContext.getSunAndSkyIlluminance`.
 *
 * @example
 * ```ts
 * import type { AtmosphereContext } from '@earthkit/globe/atmosphere'
 * import { vec3 } from 'three/tsl'
 *
 * declare const context: AtmosphereContext
 *
 * // Above the clouds, the overcast does not dim the light.
 * const light = context.getSunAndSkyIlluminance(vec3(0, 0, 6360), undefined, { overcast: false })
 * ```
 */
export interface SunAndSkyIlluminanceOptions {
  /**
   * Whether an overcast (`AtmosphereContext.sunOcclusion`) dims the skylight and the moonlight. Default: true. Pass false
   * for what lies above the clouds, such as the clouds' own tops.
   */
  overcast?: boolean
}

/** What the air between the camera and a point does to the light from it, as shader nodes. */
export interface AerialPerspectiveNodes {
  /** Share of the point's light that reaches the camera. */
  transmittance: Node<'vec3'>
  /** Light scattered towards the camera in between, in scaled luminance units. */
  radiance: Node<'vec3'>
}

/**
 * Share of the light above a thick, unbroken cloud deck that reaches the ground as diffuse light (about 0.1 under a storm,
 * 0.3 to 0.5 under a thin overcast): what `AtmosphereContext.sunOcclusion` at 1 leaves of the sky's light.
 */
export const OVERCAST_DIFFUSE_TRANSMITTANCE = 0.25

/**
 * The skylight on a surface under an overcast covering `sunOcclusion` of the sky (CPU and GPU agree): the clear sky's
 * light where the sky is open, and where it is covered, the deck's diffuse light, `OVERCAST_DIFFUSE_TRANSMITTANCE` of the
 * sun and sky above it, spread evenly over the deck.
 *
 * @param sky Skylight on the surface under a clear sky.
 * @param sunOnHorizontal Sunlight on a horizontal surface (the sun's illuminance times the cosine of its zenith angle).
 * @param skyFactor Share of the sky the surface sees: 1 facing up, (1 + normal·up) / 2 in general.
 *
 * @example
 * ```ts
 * import { getOvercastSkyIlluminance } from '@earthkit/globe/atmosphere'
 *
 * // A surface facing up under a complete overcast: skylight is the deck's diffuse light.
 * const underOvercast = getOvercastSkyIlluminance(20_000, 60_000, 1, 1)
 * ```
 */
export const getOvercastSkyIlluminance = (sky: number, sunOnHorizontal: number, skyFactor: number, sunOcclusion: number): number => {
  const overcast = (sky + sunOnHorizontal * skyFactor) * OVERCAST_DIFFUSE_TRANSMITTANCE

  return sky + (overcast - sky) * sunOcclusion
}

/** Sines of the elevations up to which an overcast's haze covers the sky fully, and from which not at all: higher, gaps are clear. */
const HORIZON_HAZE_FULL_SINE = 0.1
const HORIZON_HAZE_END_SINE = 0.3

/** Default top of the cloud deck `sunOcclusion` describes, metres: a camera above it sees the clear sky (`overcastTopMeters`). */
export const DEFAULT_OVERCAST_TOP_METERS = 8000

/** Share of the unattenuated sunlight used as skylight while the lookup textures are not ready. */
export const FALLBACK_SKY_SHARE = 0.15

const cameraPositionScratch = /*#__PURE__*/ new Vector3()
const rotationScratch = /*#__PURE__*/ new Quaternion()
const matrixScratch = /*#__PURE__*/ new Matrix4()

/**
 * Everything the atmosphere's shaders share: the model (parameters compiled into TSL), its lookup
 * textures, the sun direction, and the mapping from the ECEF world to the model's spherical planet.
 *
 * Positions reach the shaders as camera-relative offsets (exact under `renderer.highPrecision`) added to
 * the camera's ECEF position in kilometres, computed in double precision on the CPU. At Earth's radius a
 * float32 kilometre value resolves 0.5 m, which is plenty for atmospheric lookups.
 *
 * @example
 * ```ts
 * import { AtmosphereContext, AtmosphereParameters } from '@earthkit/globe/atmosphere'
 * import { vec3 } from 'three/tsl'
 *
 * const context = new AtmosphereContext(AtmosphereParameters.create())
 * // Sunlight and skylight at a point (kilometres from the planet's centre, ECEF), as shader nodes.
 * const { sun, sky } = context.getSunAndSkyIlluminance(vec3(0, 0, 6360))
 * context.dispose()
 * ```
 */
export class AtmosphereContext {
  readonly model: AtmosphereModel
  readonly textures: AtmosphereTextures

  /** Unit vector towards the sun, ECEF (which is also the world frame). */
  readonly sunDirection: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 0, 1))

  /**
   * 1 once the lookup textures hold data, 0 before. Shaders compute both the atmospheric and a neutral
   * result and select on it, so nothing ever reads the empty textures' 0 / 0 into the frame.
   */
  readonly texturesReady: UniformNode<'float', number> = uniform(0)
  /** 0 to 1: how much of the sky and haze the aerial perspective applies (faded out on the flat map). */
  readonly opacity: UniformNode<'float', number> = uniform(1)
  /**
   * 0 to 1: how much of the sky clouds cover over the scene (0 clear, 1 an unbroken overcast), set by whatever draws the
   * clouds (`@earthkit/clouds`). The covered share of the sky's light, of the haze's and of the skylight on surfaces is
   * the deck's diffuse light (`OVERCAST_DIFFUSE_TRANSMITTANCE`); the sun's disc, the Moon and the moonlight fade with
   * it, and the sky behind and the stars where nothing draws the clouds (`drawnCloudShare`). The sun's direct light
   * on surfaces is left to the sun shadows, which know where the clouds are.
   */
  readonly sunOcclusion: UniformNode<'float', number> = uniform(0)
  /** 0 to 1: how much of `sunOcclusion` is clouds drawn over the sky (`Atmosphere.drawnCloudShare`), which hide it themselves. */
  readonly drawnCloudShare: UniformNode<'float', number> = uniform(0)
  /**
   * How bright the clouds that nothing draws show in the sky, against `getOvercastRadiance`: 1 (the default) for a deck of
   * middling thickness, less for a thick one. `@earthkit/clouds` sets it, so the sky keeps its light while its clouds do not show.
   */
  readonly undrawnDeckBrightness: UniformNode<'float', number> = uniform(1)
  /** Top of that deck above the ellipsoid, kilometres: a camera above it sees the sky and the haze clear. */
  readonly overcastTopKilometers: UniformNode<'float', number> = uniform(DEFAULT_OVERCAST_TOP_METERS / 1000)
  /** The share of the sky the clouds leave open (`1 - sunOcclusion`), seen from under them: moonlight, the fog's sunlight. */
  readonly uncovered: Node<'float'> = float(1).sub(this.sunOcclusion)
  protected readonly volumes = new Map<Camera, AerialPerspectiveVolume>()
  /** How many passes read each camera's volume (`retainAerialPerspectiveVolume`). */
  protected readonly volumeReferences = new Map<Camera, number>()

  /** `1 / radius²` per axis of the ellipsoid, in kilometres: a shader constant. */
  protected readonly inverseSquaredRadii: Node<'vec3'>

  /** The stars and the Moon behind the atmosphere. */
  readonly nightSky: NightSky
  /** Fog that pools at low altitude (valleys, the sea), drawn by the aerial perspective; off by default. */
  readonly heightFog: HeightFog
  /** The approximate sky shown while the lookup textures load (`AtmosphereOptions.standInSky`), or null. */
  readonly standInSky: StandInSky | null

  constructor(
    parameters: AtmosphereParameters,
    {
      nightSky = new NightSky(),
      heightFog = new HeightFog(),
      standInSky = null,
    }: { nightSky?: NightSky; heightFog?: HeightFog; standInSky?: StandInSky | null } = {},
  ) {
    this.standInSky = standInSky
    this.model = new AtmosphereModel(parameters)
    const radii = parameters.ellipsoidRadiiMeters

    this.inverseSquaredRadii = vec3((LENGTH_UNIT_METERS / radii.x) ** 2, (LENGTH_UNIT_METERS / radii.y) ** 2, (LENGTH_UNIT_METERS / radii.z) ** 2)
    this.sunShadowMap = new SunShadowMap(radii)
    this.skyLayerMap = new SkyLayerMap(radii)
    this.textures = new AtmosphereTextures(this.model)
    this.nightSky = nightSky
    this.heightFog = heightFog
  }

  /**
   * The sun shadows (`earth.sunShadows`) around the camera, which the light and the light shafts read: drawn by the earth
   * when they change (`SunShadowMap.update`, called every frame).
   */
  readonly sunShadowMap: SunShadowMap
  /** The shadows that models and buildings cast, off by default: drawn by the light from within the scene's render. */
  readonly objectShadows = new ObjectShadowMap()
  /**
   * The sky layers (`earth.skyLayers`) seen from the ground under the camera, which the sky's reflections read: drawn by
   * the earth when they change (`SkyLayerMap.update`, called every frame).
   */
  readonly skyLayerMap: SkyLayerMap
  protected readonly lightDrawnFrom = new DrawnValues()
  protected lightRevisionValue = 0

  /**
   * Goes up when the light or the air changes other than by the sun's direction (haze, moonlight, overcast, the lookup
   * textures loading), for what is drawn from them and kept. Call it once per frame.
   *
   * @internal
   * @hot
   */
  followLight(): number {
    const { lightDrawnFrom: from, model, nightSky } = this
    const moon = nightSky.moonDirection.value
    const moonlight = nightSky.drawnMoonlightShare

    from.begin()
    from.follow(this.texturesReady.value)
    from.follow(this.opacity.value, 1e-3)
    from.follow(this.standInSky?.share.value ?? 0, 1e-2)
    from.follow(this.sunOcclusion.value, 1e-3)
    from.follow(this.overcastTopKilometers.value, 1e-2)
    from.follow(model.hazeRevision)
    // Not the uniform, which takes this share at the render: a frame late, and on demand there is no other frame.
    from.follow(moonlight, 1e-3 * moonlight)
    from.follow(moon.x, 1e-3)
    from.follow(moon.y, 1e-3)
    from.follow(moon.z, 1e-3)
    if (from.stale) {
      from.drawn()
      this.lightRevisionValue++
    }

    return this.lightRevisionValue
  }

  get parameters(): AtmosphereParameters {
    return this.model.parameters
  }

  /**
   * The camera's ECEF position in kilometres, updated before each render. Pass a camera to follow it;
   * otherwise the node follows the camera being rendered (wrong inside a post-processing pass, where that
   * is the full-screen quad's).
   */
  createCameraNodes(camera?: Camera): AtmosphereCameraNodes {
    const positionKilometers = uniform(new Vector3())
    const atmospherePosition = uniform(new Vector3())
    const directionRotation = uniform(new Matrix3())
    // The three uniforms each call `update` once per render: the first does the work, the others find it done.
    let lastFrame: NodeFrame | undefined
    let lastRenderId = -1
    let lastFollowed: Camera | undefined
    const update = (frame: NodeFrame): void => {
      const followed = camera ?? frame.camera

      if (followed == null) return

      if (frame === lastFrame && frame.renderId === lastRenderId && followed === lastFollowed) return

      lastFrame = frame
      lastRenderId = frame.renderId
      lastFollowed = followed
      followed.updateMatrixWorld()
      cameraPositionScratch.setFromMatrixPosition(followed.matrixWorld)
      positionKilometers.value.copy(cameraPositionScratch).divideScalar(LENGTH_UNIT_METERS)
      this.toAtmosphereFrameKilometers(cameraPositionScratch, atmospherePosition.value)
      getEllipsoidToAtmosphereRotation(cameraPositionScratch, this.parameters.ellipsoidRadiiMeters, rotationScratch)
      directionRotation.value.setFromMatrix4(matrixScratch.makeRotationFromQuaternion(rotationScratch))
    }

    // Whichever of them a shader uses keeps all three current.
    positionKilometers.onRenderUpdate(update)
    atmospherePosition.onRenderUpdate(update)
    directionRotation.onRenderUpdate(update)

    return { positionKilometers, atmospherePosition, directionRotation, overcastRadiance: varying(this.getOvercastRadiance(positionKilometers)) }
  }

  /**
   * Adapts the shaders and textures to the renderer's features. Idempotent; called before any shader
   * using the model is built and before the textures are generated.
   */
  prepare(renderer: Renderer): void {
    const filterable = renderer.hasFeature('float32-filterable')

    this.model.hardwareFiltering = filterable
    this.textures.setHardwareFiltering(filterable)
  }

  /** The ellipsoid's outward normal at an ECEF position in kilometres (a world direction). */
  ellipsoidNormal(positionKilometers: Node<'vec3'>): Node<'vec3'> {
    return positionKilometers.mul(this.inverseSquaredRadii).normalize()
  }

  /** CPU counterpart of `toAtmosphereFrame`, for an ECEF position in metres. Returns kilometres. */
  toAtmosphereFrameKilometers(positionECEFMeters: Vector3, target = new Vector3()): Vector3 {
    const { ellipsoidRadiiMeters, bottomRadiusMeters } = this.parameters

    return correctPositionForEllipsoid(positionECEFMeters, ellipsoidRadiiMeters, bottomRadiusMeters, target).divideScalar(LENGTH_UNIT_METERS)
  }

  /**
   * Maps an ECEF position in kilometres to the model's frame (see `correctPositionForEllipsoid`): every
   * point, camera or fragment, lands at its own height above the ellipsoid, at any camera altitude.
   */
  toAtmosphereFrame(positionKilometers: Node<'vec3'>): Node<'vec3'> {
    const radius = positionKilometers.length().toConst()
    const direction = positionKilometers.div(radius).toConst()
    const ellipsoidRadius = inverseSqrt(direction.mul(direction).dot(this.inverseSquaredRadii))

    return direction.mul(radius.sub(ellipsoidRadius).add(this.model.bottomRadiusKilometers))
  }

  /**
   * Sunlight and skylight at an ECEF point, in shaders (the CPU counterpart is
   * `AtmosphereIlluminance.getSunAndSkyIlluminance`). Until the lookup textures are ready: plain sunlight,
   * and a skylight of `FALLBACK_SKY_SHARE` of it.
   *
   * @param positionKilometers ECEF position in kilometres. For a fragment, add its camera-relative offset to
   *   `createCameraNodes().positionKilometers`, which keeps float32 precision.
   * @param normal World normal of the lit surface. Default: the ellipsoid's normal (a surface facing up).
   */
  getSunAndSkyIlluminance(positionKilometers: Node<'vec3'>, normal?: Node<'vec3'>, options: SunAndSkyIlluminanceOptions = {}): SunAndSkyIlluminanceNodes {
    const { sun, moon, skyFacingUp, up } = this.getIlluminanceFacingUp(positionKilometers, options)

    return { sun, moon, sky: this.getSkyIlluminanceOnNormal(skyFacingUp, up, normal) }
  }

  /**
   * The part of `getSunAndSkyIlluminance` that depends on the point alone, not on the surface's normal: it varies slowly
   * over a surface, so a light may look it up per vertex (`AtmosphereLightNode`) and tilt the sky per pixel with
   * `getSkyIlluminanceOnNormal`.
   *
   * @param positionKilometers ECEF position in kilometres (see `getSunAndSkyIlluminance`).
   */
  getIlluminanceFacingUp(positionKilometers: Node<'vec3'>, options: SunAndSkyIlluminanceOptions = {}): IlluminanceFacingUpNodes {
    const position = this.toAtmosphereFrame(positionKilometers)
    // Sun elevation and sky factor against the true (ellipsoid) vertical: normal and sun are world
    // directions, untouched by the model's radial mapping.
    const up = this.ellipsoidNormal(positionKilometers).toConst()
    const { sun, sky } = this.model.getSunAndSkyIrradiance(this.textures, { pointPosition: position, normal: up, sunDirection: this.sunDirection, up })
    const unattenuated = this.model.solarIrradianceWattsPerSquareMeterNanometer.mul(this.sunLuminanceFactor)
    const ready = this.texturesReady.greaterThan(0.5)
    // The Moon lights like a faint sun from its own direction (the scattering is linear in the light), through the same
    // lookups; surface and sky moonlight are each built only from the part of the result they read.
    const moon = this.moonlightOnSurface(position, up)
    const moonSky = this.whenMoonlit(() => {
      const { sky: moonlitSky } = this.model.getSunAndSkyIrradiance(this.textures, {
        pointPosition: position,
        normal: up,
        sunDirection: this.nightSky.moonDirection,
        up,
      })

      return moonlitSky.mul(this.skyLuminanceFactor)
    })
    const clearSky = sky.mul(this.skyLuminanceFactor).add(moonSky).toConst()
    const sunlight = this.fromTextures(ready, sun.mul(this.sunLuminanceFactor), unattenuated)

    if (options.overcast === false) return { sun: sunlight, moon, skyFacingUp: clearSky, up }

    // Under an overcast, the covered share of the sky gives the deck's diffuse light (`getOvercastSkyIlluminance`): the
    // sun's and the Moon's light on the deck pass through it as skylight. Linear in the sky factor, as the clear sky is.
    const onHorizontal = sun
      .mul(this.sunLuminanceFactor)
      .mul(max(up.dot(this.sunDirection), 0))
      .add(moon.mul(max(up.dot(this.nightSky.moonDirection), 0)))
    const overcastSky = clearSky.add(onHorizontal).mul(OVERCAST_DIFFUSE_TRANSMITTANCE)

    return { sun: sunlight, moon: moon.mul(this.uncovered), skyFacingUp: mix(clearSky, overcastSky, this.sunOcclusion), up }
  }

  /**
   * The moonlight of `getIlluminanceFacingUp` alone, for a shader that keeps the rest per vertex: one transmittance lookup,
   * in a uniform branch skipped while the moonlight is off (`moonlightOn`).
   *
   * @param positionKilometers ECEF position in kilometres (see `getSunAndSkyIlluminance`).
   */
  getMoonIlluminance(positionKilometers: Node<'vec3'>, options: SunAndSkyIlluminanceOptions = {}): Node<'vec3'> {
    const moon = this.moonlightOnSurface(this.toAtmosphereFrame(positionKilometers), this.ellipsoidNormal(positionKilometers).toConst())

    return options.overcast === false ? moon : moon.mul(this.uncovered)
  }

  /** Moonlight on a surface facing the Moon, after the air above `position` (the model's frame), before any overcast. */
  protected moonlightOnSurface(position: Node<'vec3'>, up: Node<'vec3'>): Node<'vec3'> {
    return this.whenMoonlit(() => {
      const { sun } = this.model.getSunAndSkyIrradiance(this.textures, { pointPosition: position, normal: up, sunDirection: this.nightSky.moonDirection, up })

      return sun.mul(this.sunLuminanceFactor)
    })
  }

  /**
   * `getSunAndSkyIlluminance`'s skylight from the parts `getIlluminanceFacingUp` gives (as they are, or interpolated
   * from the vertices), on a surface with a world normal. Until the lookup textures are ready: the fallback skylight.
   *
   * @param normal World normal of the lit surface. Default: facing up.
   */
  getSkyIlluminanceOnNormal(skyFacingUp: Node<'vec3'>, up: Node<'vec3'>, normal?: Node<'vec3'>): Node<'vec3'> {
    const ready = this.texturesReady.greaterThan(0.5)
    const fallbackSky = this.model.solarIrradianceWattsPerSquareMeterNanometer.mul(this.sunLuminanceFactor).mul(FALLBACK_SKY_SHARE)
    const sky = normal === undefined ? skyFacingUp : skyFacingUp.mul(normal.dot(up).mul(0.5).add(0.5))

    return this.fromTextures(ready, sky, fallbackSky)
  }

  /**
   * The air between a camera and a point along a world direction: the transmittance, and the light
   * scattered in between (scaled luminance). The point need not be on any surface: use it for transparent
   * and volumetric effects (an @aeronautic plume) as `AerialPerspectiveNode` does for the opaque scene.
   * Until the lookup textures are ready: a transmittance of 1 and no light.
   *
   * @param camera From `createCameraNodes` (for the camera the effect is drawn with).
   * @param worldDirection Unit direction from the camera to the point, world (ECEF) axes.
   * @param distanceKilometers Distance from the camera to the point.
   */
  getAerialPerspective(camera: AtmosphereCameraNodes, worldDirection: Node<'vec3'>, distanceKilometers: Node<'float'>): AerialPerspectiveNodes {
    const { transmittance, clear, overcast } = this.getHaze(camera, worldDirection, distanceKilometers)
    const ready = this.texturesReady.greaterThan(0.5)

    return {
      transmittance: select(ready, transmittance, vec3(1)),
      radiance: select(ready, mix(clear, overcast, this.getSeenOcclusion(camera)), vec3(0)),
    }
  }

  /** The air up to a distance: its transmittance, and its light under a clear sky and under an unbroken deck. */
  protected getHaze(
    camera: AtmosphereCameraNodes,
    worldDirection: Node<'vec3'>,
    distanceKilometers: Node<'float'>,
  ): { transmittance: Node<'vec3'>; clear: Node<'vec3'>; overcast: Node<'vec3'> } {
    const { positionKilometers, atmospherePosition, directionRotation } = camera
    const distance = distanceKilometers.toConst()
    const viewDirectionModel = directionRotation.mul(worldDirection)
    // Near the camera, the mapping is the camera's position plus the rotation, which is exact in double
    // precision; far away, map the point itself (float32 rounding, under a metre, no longer matters).
    const nearPoint = atmospherePosition.add(viewDirectionModel.mul(distance))
    const farPoint = this.toAtmosphereFrame(positionKilometers.add(worldDirection.mul(distance)))
    const point = mix(nearPoint, farPoint, smoothstep(10, 20, distance))
    const between = this.model.getSkyRadianceToPoint(this.textures, atmospherePosition, point, directionRotation.mul(this.sunDirection))
    const moonlit = this.whenMoonlit(() => between.radianceFromLight(directionRotation.mul(this.nightSky.moonDirection)))
    const transmittance = between.transmittance.toConst()
    // Under an overcast, the haze is lit by the deck: towards its light, as much as the air hides (an even sky's limit).
    const clear = between.radiance.add(moonlit).mul(this.skyLuminanceFactor)
    const overcast = (camera.overcastRadiance ?? this.getOvercastRadiance(positionKilometers)).mul(vec3(1).sub(transmittance))

    return { transmittance, clear, overcast }
  }

  /**
   * What an overcast changes in the clear sky's light near the horizon, to add to it: the air under the deck is lit by the
   * deck, as the haze over the terrain and the clouds is. Without it the sky between them is a pale line. In `a`, how much
   * of the deck that air hides there (0 to 1).
   *
   * @internal
   */
  getOvercastHorizonHaze(camera: AtmosphereCameraNodes, worldDirection: Node<'vec3'>): Node<'vec4'> {
    return Fn(() => {
      const change = vec4(0).toVar()
      const radius = camera.atmospherePosition.length().toConst()
      const direction = camera.directionRotation.mul(worldDirection)
      const elevationSine = camera.atmospherePosition.dot(direction).div(radius).toConst()
      const nearHorizon = float(1)
        .sub(smoothstep(HORIZON_HAZE_FULL_SINE, HORIZON_HAZE_END_SINE, elevationSine))
        .toConst()
      const share = this.getSeenOcclusion(camera).mul(nearHorizon).toConst()

      If(share.greaterThan(0), () => {
        const along = radius.mul(elevationSine).toConst()
        const topRadius = this.overcastTopKilometers.add(this.model.bottomRadiusKilometers)
        // As (top - r) (top + r): float32 rounds each radius' square to 4 km².
        const climbSquared = topRadius.sub(radius).mul(topRadius.add(radius))
        const { clear, overcast, transmittance } = this.getHaze(camera, worldDirection, along.mul(along).add(climbSquared).max(0).sqrt().sub(along))

        change.assign(vec4(overcast.sub(clear).mul(share), float(1).sub(transmittance.y).mul(nearHorizon)))
      })

      return change
    })() as Node<'vec4'>
  }

  /**
   * The light of an unbroken cloud deck's underside over an ECEF point (scaled luminance, the same from every
   * direction): `OVERCAST_DIFFUSE_TRANSMITTANCE` of the sun's, the Moon's and the sky's light on a horizontal surface
   * there, spread evenly, so it matches the skylight `getSunAndSkyIlluminance` gives under it. What the covered share of
   * the sky shows when nothing draws the clouds themselves; 0 without lookups while `sunOcclusion` is 0.
   */
  getOvercastRadiance(positionKilometers: Node<'vec3'>): Node<'vec3'> {
    return Fn(() => {
      const radiance = vec3(0).toVar()

      If(this.sunOcclusion.greaterThan(0), () => {
        const { sun, sky, moon } = this.getSunAndSkyIlluminance(positionKilometers, undefined, { overcast: false })
        const up = this.ellipsoidNormal(positionKilometers).toConst()
        const onHorizontal = sun.mul(max(up.dot(this.sunDirection), 0)).add(moon.mul(max(up.dot(this.nightSky.moonDirection), 0)))

        radiance.assign(sky.add(onHorizontal).mul(OVERCAST_DIFFUSE_TRANSMITTANCE / Math.PI))
      })

      return radiance
    })() as Node<'vec3'>
  }

  /**
   * `sunOcclusion` as a camera sees it: the full value under the deck, fading to 0 over the last 500 m below its top
   * (`overcastTopKilometers`), so a camera above the clouds sees the sky, the sun and the stars clear.
   */
  getSeenOcclusion(camera: AtmosphereCameraNodes): Node<'float'> {
    const altitude = camera.atmospherePosition.length().sub(this.model.bottomRadiusKilometers)

    return this.sunOcclusion.mul(float(1).sub(smoothstep(this.overcastTopKilometers.sub(0.5), this.overcastTopKilometers, altitude)))
  }

  /**
   * The sky's light arriving at an ECEF point from a world direction (scaled luminance, without the sun's disc): what a
   * mirror there reflects. Rays towards the ground carry the light scattered by the air before it, not the ground's.
   * Until the lookup textures are ready: the fallback skylight, spread evenly over the sky.
   *
   * @param camera From `createCameraNodes`: its rotation into the model's frame turns the direction. That rotation is the
   *   camera's, not the point's: they differ by under 0.2° (the ellipsoid's normal against the radial direction), which
   *   only shows at grazing angles far from the camera.
   * @param positionKilometers ECEF position in kilometres (see `getSunAndSkyIlluminance`).
   * @param worldDirection Unit direction from the point towards the sky, world (ECEF) axes.
   * @param layersDrawn 1 when the caller draws the sky layers (clouds) over it, which then leave their gaps clear. Default: 0.
   */
  getSkyRadiance(
    camera: AtmosphereCameraNodes,
    positionKilometers: Node<'vec3'>,
    worldDirection: Node<'vec3'>,
    layersDrawn: Node<'float'> = float(0),
  ): Node<'vec3'> {
    const position = this.toAtmosphereFrame(positionKilometers)
    const { directionRotation } = camera
    const direction = directionRotation.mul(worldDirection).toConst()
    const sky = this.model.getSkyRadiance(this.textures, {
      cameraPosition: position,
      viewDirection: direction,
      sunDirection: directionRotation.mul(this.sunDirection),
    })
    const unattenuated = this.model.solarIrradianceWattsPerSquareMeterNanometer.mul(this.sunLuminanceFactor)
    const ready = this.texturesReady.greaterThan(0.5)
    const clear = sky.radiance.add(this.getMoonlitSkyRadiance(position, direction, directionRotation)).mul(this.skyLuminanceFactor)

    // Under an overcast, the covered share of the sky is the deck's underside, unless drawn clouds cover it.
    const undrawnOcclusion = this.sunOcclusion.mul(float(1).sub(this.drawnCloudShare.mul(layersDrawn)))

    return select(
      ready,
      mix(clear, this.getOvercastRadiance(positionKilometers).mul(this.undrawnDeckBrightness), undrawnOcclusion),
      unattenuated.mul(FALLBACK_SKY_SHARE / Math.PI),
    )
  }

  /**
   * The sky's light scattered from the Moon along a direction (radiance, in the model's units: multiply by
   * `skyLuminanceFactor`), 0 while the moonlight is off (`moonlightOn`).
   *
   * @param position The point, in the model's frame (`toAtmosphereFrame`), in kilometres.
   * @param direction The view direction, in the model's frame.
   * @param directionRotation From `createCameraNodes`, to turn the Moon's direction into the model's frame.
   * @param viewCamera The rendered camera's own sky (see `AtmosphereModel.getSkyRadiance`).
   */
  getMoonlitSkyRadiance(position: Node<'vec3'>, direction: Node<'vec3'>, directionRotation: Node<'mat3'>, viewCamera = false): Node<'vec3'> {
    return this.whenMoonlit(
      () =>
        this.model.getSkyRadiance(
          this.textures,
          { cameraPosition: position, viewDirection: direction, sunDirection: directionRotation.mul(this.nightSky.moonDirection) },
          viewCamera,
        ).radiance,
    )
  }

  /**
   * The light a source of sunlight's strength would give (`light`, built only inside the branch), times the moonlight's
   * share; 0 without the lookups while the moonlight is off or the textures are not ready. The branch sits in a function
   * of its own, so that it has a stack even when called outside any shader function (an app's setup code).
   */
  protected whenMoonlit(light: () => Node<'vec3'>): Node<'vec3'> {
    return Fn(() => {
      const moonlit = vec3(0).toVar()

      If(this.texturesReady.greaterThan(0.5).and(this.moonlightOn), () => {
        moonlit.assign(light().mul(this.nightSky.moonlight))
      })

      return moonlit
    })() as Node<'vec3'>
  }

  /**
   * The lit value once the lookup textures are ready, the fallback before; with a stand-in sky, faded from the fallback
   * over the stand-in's fade, so the lighting changes with the sky instead of at once.
   */
  protected fromTextures(ready: Node<'bool'>, lit: Node<'vec3'>, fallback: Node<'vec3'>): Node<'vec3'> {
    if (this.standInSky === null) return select(ready, lit, fallback)

    return select(ready, mix(lit, fallback, this.standInSky.share), fallback)
  }

  /** Whether the moonlight is bright enough to draw (`MOONLIGHT_MINIMUM_SHARE`): a uniform branch, the same for every pixel. */
  get moonlightOn(): Node<'bool'> {
    return this.nightSky.moonlight.greaterThan(MOONLIGHT_MINIMUM_SHARE)
  }

  /** Factor from sky radiance to scaled luminance. */
  get skyLuminanceFactor(): Node<'vec3'> {
    const value = this.parameters.skyRadianceToLuminanceLumensPerWatt

    return vec3(value.x, value.y, value.z).mul(this.parameters.getLuminanceScale())
  }

  /** Factor from sun radiance or irradiance to scaled luminance or illuminance. */
  get sunLuminanceFactor(): Node<'vec3'> {
    const value = this.parameters.sunRadianceToLuminanceLumensPerWatt

    return vec3(value.x, value.y, value.z).mul(this.parameters.getLuminanceScale())
  }

  /**
   * The aerial-perspective volume for a camera: one per camera, shared by every pass that reads it and filled once
   * per frame. Freed by `dispose`.
   */
  getAerialPerspectiveVolume(camera: Camera): AerialPerspectiveVolume {
    let volume = this.volumes.get(camera)

    if (volume === undefined) {
      volume = new AerialPerspectiveVolume(this, camera)
      this.volumes.set(camera, volume)
    }

    return volume
  }

  /** Counts a pass reading the camera's volume; `releaseAerialPerspectiveVolume` undoes it. */
  retainAerialPerspectiveVolume(camera: Camera): void {
    this.volumeReferences.set(camera, (this.volumeReferences.get(camera) ?? 0) + 1)
  }

  /** Undoes `retainAerialPerspectiveVolume`; the last release frees the camera's volume. */
  releaseAerialPerspectiveVolume(camera: Camera): void {
    const references = (this.volumeReferences.get(camera) ?? 0) - 1

    if (references > 0) {
      this.volumeReferences.set(camera, references)

      return
    }

    this.volumeReferences.delete(camera)
    this.volumes.get(camera)?.dispose()
    this.volumes.delete(camera)
  }

  dispose(): void {
    this.texturesReady.value = 0
    this.textures.dispose()
    this.standInSky?.dispose()
    for (const volume of this.volumes.values()) volume.dispose()

    this.volumes.clear()
    this.volumeReferences.clear()
    this.sunShadowMap.dispose()
    this.objectShadows.dispose()
    this.skyLayerMap.dispose()
  }
}
