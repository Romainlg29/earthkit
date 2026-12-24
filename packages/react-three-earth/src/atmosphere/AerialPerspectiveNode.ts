import { Vector2, type Camera, type PerspectiveCamera, type Vector3 } from 'three'
import {
  abs,
  select,
  exp,
  float,
  Fn,
  Loop,
  max,
  pow,
  sqrt,
  If,
  isBackgroundDepth,
  luminance as relativeLuminance,
  mix,
  min,
  smoothstep,
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl'
import { Node, NodeUpdateType, type NodeBuilder, type NodeFrame, type TextureNode } from 'three/webgpu'

import {
  createScreenCameraNodes,
  forEachNeighbouringDepth,
  interleavedGradientNoise,
  screenViewDirection,
  viewToWorldDirection,
  viewZFromDepth,
  type ScreenCameraNodes,
} from '../core/screenNodes.js'
import type { AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'
import type { AtmosphereTextures } from './AtmosphereTextures.js'
import type { StandInSky } from './StandInSky.js'
import type { SunShadowMap } from './SunShadowMap.js'
import { AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS, type AerialPerspectiveVolume } from './AerialPerspectiveVolume.js'
import { LENGTH_UNIT_METERS, type AtmosphereModel } from './AtmosphereModel.js'
import { removeRefraction } from './refraction.js'

const drawingBufferScratch = /*#__PURE__*/ new Vector2()

/**
 * The exponents α of the sun's limb darkening, I(μ) = μ^α, at the channels' wavelengths: Hestroffer and Magnan's fit
 * (1998), α = -0.023 + 0.292 / λ in micrometres (0.41 at 680 nm, 0.51 at 550 nm, 0.64 at 440 nm).
 */
const limbDarkeningExponents = (wavelengthsNanometers: Vector3): Node<'vec3'> => {
  const exponent = (nanometers: number) => -0.023 + 0.292 / (nanometers / 1000)

  return vec3(exponent(wavelengthsNanometers.x), exponent(wavelengthsNanometers.y), exponent(wavelengthsNanometers.z))
}

/** What `nearestNeighbourKilometers` returns when no pixel beside has geometry. */
const NO_NEIGHBOUR_KILOMETERS = 1e9
/** How far along a ray the haze is tested against the sun shadows for light shafts. */
const LIGHT_SHAFT_RANGE_KILOMETERS = 40
/** Samples per pixel of the light shafts. */
const LIGHT_SHAFT_SAMPLES = 12
/** Share of the haze's light that comes straight from the sun (single scattering), the part a shadow takes away. */
const LIGHT_SHAFT_SINGLE_SCATTERING_SHARE = 0.75
/** The sky's distance for the height fog: past any fog, which `HeightFog.getFog` cuts to its own shell and the ground. */
const BACKGROUND_FOG_DISTANCE_KILOMETERS = 1e5

/** How an `AerialPerspectiveNode` is built: its scene camera and what it draws, all fixed at build. */
export interface AerialPerspectiveNodeOptions {
  /** The scene camera (perspective). */
  camera: Camera
  /** Whether the sky shows the sun disk. Default true. */
  showSun?: boolean
  /** Whether nearby geometry reads the precomputed volume (`AerialPerspectiveVolume`). Default false. */
  volume?: boolean
  /** Whether the haze is shadowed by the sun shadows (light shafts under clouds). Default false. */
  lightShafts?: boolean
}

/** What the pass's shading reads, made once in `setup`. */
export interface AerialPerspectivePass {
  model: AtmosphereModel
  textures: AtmosphereTextures
  sunDirection: Node<'vec3'>
  texturesReady: Node<'float'>
  opacity: Node<'float'>
  screenCamera: ScreenCameraNodes
  pixelAngle: Node<'float'>
  cameraNodes: AtmosphereCameraNodes
  skyLuminanceFactor: Node<'vec3'>
  volume: AerialPerspectiveVolume | null
  shadowMap: SunShadowMap | null
}

/** The pixel being shaded: its ray, its depth, the light shafts' share, and the result being built. */
export interface AerialPerspectivePixel {
  depth: Node<'float'>
  viewDirection: Node<'vec3'>
  worldDirection: Node<'vec3'>
  viewDirectionModel: Node<'vec3'>
  sunDirectionModel: Node<'vec3'>
  luminance: Node<'vec3'>
  litShare: Node<'float'>
}

/** A ray through the height fog: from the camera, along a world direction, over a distance. */
export interface FoggedRay {
  cameraNodes: AtmosphereCameraNodes
  worldDirection: Node<'vec3'>
  distanceKilometers: Node<'float'>
}

/**
 * Post-processing node that puts the scene inside the atmosphere: geometry is dimmed and hazed by the air between it and
 * the camera; background pixels get the sky and the sun disk. The output is opaque. It reads the scene `camera` it is
 * given (perspective only), never the renderer's. Use a reversed depth buffer: a standard one bands the haze from orbit.
 * Until the lookup textures are generated it passes the scene through, or draws the stand-in sky. With `volume: true`,
 * geometry within `AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS` reads the camera's `AerialPerspectiveVolume`.
 *
 * @example
 * ```ts
 * import { AerialPerspectiveNode } from '@earthkit/globe/nodes'
 * import type { Atmosphere } from '@earthkit/globe'
 * import type { PerspectiveCamera } from 'three'
 * import type { Node } from 'three/webgpu'
 *
 * declare const atmosphere: Atmosphere
 * declare const camera: PerspectiveCamera
 * declare const sceneColor: Node<'vec4'>
 * declare const sceneDepth: Node<'vec4'>
 *
 * // As `atmosphere.createAerialPerspective(color, depth, camera)` builds it, here with the precomputed volume: the sky behind the geometry, haze in front of it.
 * const aerialPerspective = new AerialPerspectiveNode(atmosphere.context, sceneColor, sceneDepth, { camera, showSun: true, volume: true })
 * ```
 */
export class AerialPerspectiveNode extends Node {
  static get type(): string {
    return 'AerialPerspectiveNode'
  }

  readonly context: AtmosphereContext
  readonly colorNode: Node<'vec4'>
  readonly depthNode: Node<'vec4'>
  /** The scene camera. Fixed: the shader is built for it. */
  readonly camera: Camera
  /** Whether the sky shows the sun disk. Fixed: the shader is built with or without it. */
  readonly showSun: boolean
  /** Whether nearby geometry reads the precomputed volume (`AerialPerspectiveVolume`). Fixed at build. */
  readonly volume: boolean
  /** Whether this node holds a reference on its camera's volume, released by `dispose`. */
  protected retainsVolume = false
  /**
   * Whether the haze is shadowed by the sun shadows (light shafts under clouds), read from the atmosphere's sun shadow map
   * (`AtmosphereContext.sunShadowMap`): skipped at a uniform branch while no shadow is registered. Fixed at build.
   */
  readonly lightShafts: boolean

  constructor(
    context: AtmosphereContext,
    colorNode: Node<'vec4'>,
    depthNode: Node<'vec4'>,
    { camera, showSun = true, volume = false, lightShafts = false }: AerialPerspectiveNodeOptions,
  ) {
    super('vec4')
    this.volume = volume
    this.lightShafts = lightShafts
    // Fills the volume before the pass draws.
    if (volume) this.updateBeforeType = NodeUpdateType.FRAME

    this.context = context
    this.colorNode = colorNode
    this.depthNode = depthNode
    this.camera = camera
    this.showSun = showSun
  }

  override setup(builder: NodeBuilder): Node<'vec4'> {
    const camera = this.camera as PerspectiveCamera

    if (!camera.isPerspectiveCamera) throw new Error('AerialPerspectiveNode: only perspective cameras are supported.')

    const renderer = builder.renderer

    const { model, textures, sunDirection, texturesReady, opacity } = this.context
    const screenCamera = createScreenCameraNodes(camera)
    // The angle one pixel covers at the centre of the view, for the Moon's edge and the stars' size.
    const pixelAngle = uniform(1e-3).onRenderUpdate(({ renderer }) => {
      const height = renderer?.getDrawingBufferSize(drawingBufferScratch).height ?? 1

      return (2 * Math.tan((camera.fov * Math.PI) / 180 / 2)) / Math.max(height, 1) / camera.zoom
    })

    this.context.prepare(renderer)
    const cameraNodes = this.context.createCameraNodes(camera)
    const skyLuminanceFactor = this.context.skyLuminanceFactor
    const volume = this.volume ? this.context.getAerialPerspectiveVolume(camera) : null
    const shadowMap = this.lightShafts ? this.context.sunShadowMap : null

    if (volume !== null && !this.retainsVolume) {
      this.context.retainAerialPerspectiveVolume(camera)
      this.retainsVolume = true
    }

    const pass: AerialPerspectivePass = {
      model,
      textures,
      sunDirection,
      texturesReady,
      opacity,
      screenCamera,
      pixelAngle,
      cameraNodes,
      skyLuminanceFactor,
      volume,
      shadowMap,
    }

    return Fn(() => this.shade(pass))()
  }

  /** The pass's colour at this pixel: the scene inside the atmosphere, opaque. */
  protected shade(pass: AerialPerspectivePass): Node<'vec4'> {
    const { texturesReady, opacity } = pass
    const { colorNode } = this
    const pixel = this.createPixel(pass)
    const { luminance, depth } = pixel

    // Until the lookup textures are generated, and on the flat map, show the scene as it is (no sky).
    If(texturesReady.lessThan(0.5).or(opacity.lessThanEqual(0)), () => {
      luminance.assign(colorNode.rgb)
    })
      .ElseIf(isBackgroundDepth(depth), () => {
        luminance.assign(this.shadeBackground(pass, pixel))
      })
      .Else(() => {
        this.shadeGeometry(pass, pixel)
      })
    // The stand-in sky (`AtmosphereOptions.standInSky`) while the lookup textures load, then faded into the real one.
    const standInSky = this.context.standInSky

    if (standInSky !== null) this.blendStandInSky(pass, pixel, standInSky)

    // The sky covers every pixel the scene left empty, so the result is opaque. Keeping the scene's cleared
    // alpha (0) would show the page behind the canvas where the sky should be.
    return vec4(mix(colorNode.rgb, luminance, opacity), 1)
  }

  /** The pixel's view ray in world and model axes, its depth, and the light shafts' share. */
  protected createPixel(pass: AerialPerspectivePass): AerialPerspectivePixel {
    const { sunDirection, texturesReady, opacity, screenCamera, cameraNodes, shadowMap } = pass
    const { near, far } = screenCamera
    const depth = this.depthNode.x.toConst()
    const viewDirection = screenViewDirection(uv(), screenCamera.projectionMatrixInverse).toConst()
    const worldDirection = viewToWorldDirection(viewDirection, screenCamera.worldMatrix).toConst()

    // The model's frame tilts the vertical by up to 0.19° (see correctPositionForEllipsoid): directions are
    // rotated to match at the camera, so the sky's horizon meets the terrain's and the sun sets on time.
    const { directionRotation } = cameraNodes
    const viewDirectionModel = directionRotation.mul(worldDirection).toConst()
    const sunDirectionModel = directionRotation.mul(sunDirection).toConst()
    const luminance = vec3(0).toVar()
    // Light shafts: built once for both the sky and the geometry (the sky's ray runs past any shadow), and only run
    // while the sky is drawn.
    const litShare = float(1).toVar()

    if (shadowMap !== null) {
      If(texturesReady.greaterThan(0.5).and(opacity.greaterThan(0)).and(shadowMap.active.greaterThan(0.5)), () => {
        const viewZ = viewZFromDepth(depth, near, far)
        const sceneDistance = select(isBackgroundDepth(depth), float(BACKGROUND_FOG_DISTANCE_KILOMETERS), viewZ.div(viewDirection.z).div(LENGTH_UNIT_METERS))

        litShare.assign(this.hazeLitShare(shadowMap, cameraNodes, worldDirection, sceneDistance.toConst()))
      })
    }

    return { depth, viewDirection, worldDirection, viewDirectionModel, sunDirectionModel, luminance, litShare }
  }

  /** A view ray's direction before the air bent it (it lifts the sun, the Moon and the stars near the horizon), world axes. */
  protected celestialDirection({ model, cameraNodes }: AerialPerspectivePass, worldDirection: Node<'vec3'>): Node<'vec3'> {
    const up = this.context.ellipsoidNormal(cameraNodes.positionKilometers)
    const altitudeKilometers = cameraNodes.atmospherePosition.length().sub(model.bottomRadiusKilometers)

    return removeRefraction(worldDirection, up, altitudeKilometers).toConst()
  }

  /** The sky behind a background pixel (sun, Moon, stars, airglow, fogged), under what the scene drew without depth. */
  protected shadeBackground(pass: AerialPerspectivePass, pixel: AerialPerspectivePixel): Node<'vec3'> {
    const { model, textures, pixelAngle, cameraNodes, skyLuminanceFactor } = pass
    const { worldDirection, viewDirectionModel, sunDirectionModel, litShare } = pixel
    const celestialDirection = this.celestialDirection(pass, worldDirection)
    const sunDisk = this.sunDisk(celestialDirection, pixelAngle)
    const { atmospherePosition: cameraPosition, directionRotation } = cameraNodes
    const sky = model.getSkyRadiance(textures, { cameraPosition, viewDirection: viewDirectionModel, sunDirection: sunDirectionModel }, true)
    // Under an overcast (`sunOcclusion`, as seen from the camera: clear above the deck), no sun or Moon: drawn clouds let
    // a little light through, enough of a disc's to show.
    const seenOcclusion = this.context.getSeenOcclusion(cameraNodes).toConst()
    const openSky = float(1).sub(seenOcclusion).toConst()
    const sun = sky.transmittance.mul(model.solarRadiance).mul(this.context.sunLuminanceFactor).mul(sunDisk).mul(openSky)
    const horizonHaze = this.context.getOvercastHorizonHaze(cameraNodes, worldDirection).toConst()
    const clearSky = sky.radiance
      .mul(litShare)
      .add(this.context.getMoonlitSkyRadiance(cameraPosition, viewDirectionModel, directionRotation, true))
      .mul(skyLuminanceFactor)
      .add(horizonHaze.rgb.mul(litShare))
      .max(0)
    // The covered share shows the deck's underside, unless drawn clouds cover it: the sky stays clear in their gaps.
    const undrawnOcclusion = seenOcclusion.mul(float(1).sub(this.context.drawnCloudShare)).toConst()
    const deck = cameraNodes.overcastRadiance ?? this.context.getOvercastRadiance(cameraNodes.positionKilometers)
    // Near the horizon the air in front of that deck, lit by it, takes over: the terrain's haze meets the sky at the same grey.
    const skyRadiance = mix(clearSky, deck.mul(mix(this.context.undrawnDeckBrightness, 1, horizonHaze.a)), undrawnOcclusion).toConst()
    // The Moon and the stars, seen through the air.
    const sunIrradiance = model.solarIrradianceWattsPerSquareMeterNanometer.mul(this.context.sunLuminanceFactor).toConst()
    const nightSky = this.context.nightSky
    const moon = nightSky.getMoonRadiance({
      cameraPositionKilometers: cameraNodes.positionKilometers,
      worldDirection: celestialDirection,
      sunDirection: this.context.sunDirection,
      sunIrradiance,
      pixelAngleRadians: pixelAngle,
    })
    const stars = nightSky.getStarRadiance(celestialDirection, sunIrradiance, relativeLuminance(skyRadiance), pixelAngle)
    // The airglow, the upper air's own faint light (in front of the Moon, over the deck): a floor under the stars.
    const airglow = nightSky.getAirglowRadiance({
      position: cameraPosition,
      direction: viewDirectionModel,
      bottomRadiusKilometers: model.bottomRadiusKilometers,
      sunIrradiance,
      sunDirection: sunDirectionModel,
      transmittance: sky.transmittance,
    })
    const besideMoon = float(1).sub(moon.coverage)
    const behind = this.fogged(
      skyRadiance
        .add(sun.mul(besideMoon))
        .add(moon.radiance.mul(sky.transmittance).mul(openSky))
        .add(stars.mul(besideMoon).mul(sky.transmittance).add(airglow).mul(float(1).sub(undrawnOcclusion))),
      { cameraNodes, worldDirection, distanceKilometers: float(BACKGROUND_FOG_DISTANCE_KILOMETERS) },
    )

    return this.overSky(pass, pixel, behind)
  }

  /**
   * What the scene drew without depth over a background pixel (premultiplied, coverage in alpha), hazed as far away as
   * the nearest geometry beside it, over the sky `behind`. Why: docs/spike/SPIKE.md, "Aerial perspective and the depth buffer".
   */
  protected overSky(pass: AerialPerspectivePass, pixel: AerialPerspectivePixel, behind: Node<'vec3'>): Node<'vec3'> {
    const { cameraNodes, screenCamera } = pass
    const { worldDirection, viewDirection } = pixel
    const coverage = this.colorNode.a.toConst()
    const front = this.colorNode.rgb.toVar()

    // Empty sky, most of it, reads no depth beside it.
    If(coverage.greaterThan(0), () => {
      const neighbourKilometers = this.nearestNeighbourKilometers(viewDirection, screenCamera.near, screenCamera.far)

      If(neighbourKilometers.lessThan(NO_NEIGHBOUR_KILOMETERS), () => {
        const between = this.context.getAerialPerspective(cameraNodes, worldDirection, neighbourKilometers)

        front.assign(this.fogged(front, { cameraNodes, worldDirection, distanceKilometers: neighbourKilometers }, coverage))
        front.assign(front.mul(between.transmittance).add(between.radiance.mul(coverage)))
      })
    })

    return front.add(behind.mul(float(1).sub(coverage)))
  }

  /** Geometry hazed by the fog and the air in front of it, from the volume within its range or the exact lookup. */
  protected shadeGeometry(pass: AerialPerspectivePass, pixel: AerialPerspectivePixel): void {
    const { colorNode } = this
    const { screenCamera, cameraNodes, volume } = pass
    const { depth, viewDirection, worldDirection, luminance, litShare } = pixel
    const viewZ = viewZFromDepth(depth, screenCamera.near, screenCamera.far)
    const distanceKilometers = viewZ.div(viewDirection.z).div(LENGTH_UNIT_METERS).toConst()
    // The fog sits within the scene: it covers the geometry, and the air between it and the camera covers both.
    const scene = this.fogged(colorNode.rgb, { cameraNodes, worldDirection, distanceKilometers })

    if (volume === null) {
      const between = this.context.getAerialPerspective(cameraNodes, worldDirection, distanceKilometers)

      luminance.assign(scene.mul(between.transmittance).add(between.radiance.mul(litShare)))

      return
    }

    // Within its range, the precomputed volume; beyond it, and whenever this frame did not fill it (a camera too
    // high for terrain to be in range), the exact lookup.
    If(distanceKilometers.lessThan(AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS).and(volume.filled.greaterThan(0.5)), () => {
      const between = volume.sample(uv(), distanceKilometers)

      luminance.assign(scene.mul(between.transmittance).add(between.radiance.mul(litShare)))
    }).Else(() => {
      const between = this.context.getAerialPerspective(cameraNodes, worldDirection, distanceKilometers)

      luminance.assign(scene.mul(between.transmittance).add(between.radiance.mul(litShare)))
    })
  }

  /** Fades the stand-in sky into the pixel while the lookup textures load. */
  protected blendStandInSky(pass: AerialPerspectivePass, pixel: AerialPerspectivePixel, standInSky: StandInSky): void {
    const { colorNode } = this
    const { model, opacity, screenCamera, cameraNodes, skyLuminanceFactor, pixelAngle } = pass
    const { depth, viewDirection, worldDirection, viewDirectionModel, sunDirectionModel, luminance } = pixel
    const cameraPosition = cameraNodes.atmospherePosition

    If(standInSky.share.greaterThan(0).and(opacity.greaterThan(0)), () => {
      const ray = standInSky.sample(cameraPosition, viewDirectionModel, sunDirectionModel)
      const standIn = vec3(0).toVar()

      If(isBackgroundDepth(depth), () => {
        const sunDisk = this.sunDisk(this.celestialDirection(pass, worldDirection), pixelAngle)
        const sun = standInSky.sunTransmittance.mul(model.solarRadiance).mul(this.context.sunLuminanceFactor).mul(sunDisk)

        // Premultiplied geometry that writes no depth goes over the sky, as above.
        standIn.assign(colorNode.rgb.add(ray.radiance.add(ray.ground).mul(skyLuminanceFactor).add(sun).mul(float(1).sub(colorNode.a))))
      }).Else(() => {
        const viewZ = viewZFromDepth(depth, screenCamera.near, screenCamera.far)
        const distanceKilometers = viewZ.div(viewDirection.z).div(LENGTH_UNIT_METERS)
        const between = standInSky.getAerialPerspective(cameraPosition, viewDirectionModel, distanceKilometers, ray)

        standIn.assign(colorNode.rgb.mul(between.transmittance).add(between.radiance.mul(skyLuminanceFactor)))
      })
      luminance.assign(mix(luminance, standIn, standInSky.share))
    })
  }

  /**
   * The share of the sky's sunlight along a ray that the sun shadows leave (light shafts): the air within
   * `LIGHT_SHAFT_RANGE_KILOMETERS`, sampled at `LIGHT_SHAFT_SAMPLES` jittered points weighted by how much it scatters (haze
   * and molecules, each by its own scale height), sees the sun through the shadows (under clouds: dark bands between
   * bright ones, converging on the sun). The air beyond the range counts as in the sun. Only the single scattering is
   * shadowed (`LIGHT_SHAFT_SINGLE_SCATTERING_SHARE`): the light the sky scatters again still reaches the shade. Fades out
   * as the sun sets at the camera, so moonlight is never shadowed by the sun's shadows. 1 without shadows.
   */
  protected hazeLitShare(
    shadowMap: SunShadowMap,
    cameraNodes: AtmosphereCameraNodes,
    worldDirection: Node<'vec3'>,
    distanceKilometers: Node<'float'>,
  ): Node<'float'> {
    const { model, sunDirection } = this.context
    const { parameters } = model
    // The haze's from uniforms (`AtmosphereModel.updateHaze`), so a new haze compiles nothing.
    const hazeScaleHeight = model.mieScaleHeightKilometers
    const moleculeScaleHeight = parameters.rayleighScaleHeightMeters / 1000
    // Green-channel scattering at the ground: how much each kind of air contributes per kilometre.
    const hazeScattering = model.mieScatteringPerKilometer.y
    const moleculeScattering = parameters.rayleighScatteringPerMeter.y * 1000
    const range = min(distanceKilometers, LIGHT_SHAFT_RANGE_KILOMETERS).toConst()
    const step = range.div(LIGHT_SHAFT_SAMPLES).toConst()
    const up = this.context.ellipsoidNormal(cameraNodes.positionKilometers).toConst()
    const cameraAltitude = cameraNodes.atmospherePosition.length().sub(model.bottomRadiusKilometers).toConst()
    const climb = worldDirection.dot(up).toConst()
    // A different offset per pixel turns the samples' banding into fine grain.
    const jitter = interleavedGradientNoise().toConst()
    const altitudeAt = (distance: Node<'float'>) =>
      max(cameraAltitude.add(climb.mul(distance)).add(distance.mul(distance).div(2 * model.bottomRadiusKilometers)), 0)
    const scatteringAt = (altitude: Node<'float'>) =>
      exp(altitude.negate().div(hazeScaleHeight))
        .mul(hazeScattering)
        .add(exp(altitude.div(-moleculeScaleHeight)).mul(moleculeScattering))
    // The mean of exp(-altitude / scale height) between two altitudes, exact for an altitude linear along the way.
    const meanDensity = (from: Node<'float'>, to: Node<'float'>, scaleHeight: Node<'float'> | number) => {
      const fromHeights = from.div(scaleHeight).toConst()
      const toHeights = to.div(scaleHeight).toConst()

      return select(
        abs(toHeights.sub(fromHeights)).lessThan(1e-3),
        exp(fromHeights.add(toHeights).mul(-0.5)),
        exp(fromHeights.negate()).sub(exp(toHeights.negate())).div(toHeights.sub(fromHeights)),
      )
    }
    const lit = float(0).toVar()
    const total = float(0).toVar()

    Loop(LIGHT_SHAFT_SAMPLES, ({ i }) => {
      const distance = float(i).add(jitter).mul(step).toConst()
      const weight = scatteringAt(altitudeAt(distance)).mul(step).toConst()
      const transmittance = shadowMap.transmittance(cameraNodes.positionKilometers.add(worldDirection.mul(distance)), altitudeAt(distance))

      lit.addAssign(weight.mul(transmittance))
      total.addAssign(weight)
    })
    // The air beyond the range, in the sun, up to the end of the ray or the top of the atmosphere.
    const beyond = max(distanceKilometers.sub(range), 0)
    const tailLength = min(beyond, float(model.topRadiusKilometers - model.bottomRadiusKilometers).div(max(abs(climb), 0.02)))
    const rangeAltitude = altitudeAt(range).toConst()
    const tailAltitude = altitudeAt(range.add(tailLength)).toConst()
    const tail = meanDensity(rangeAltitude, tailAltitude, hazeScaleHeight)
      .mul(hazeScattering)
      .add(meanDensity(rangeAltitude, tailAltitude, moleculeScaleHeight).mul(moleculeScattering))
      .mul(tailLength)
    const weights = total.add(tail).toConst()
    const visibility = select(weights.greaterThan(1e-9), lit.add(tail).div(max(weights, 1e-9)), float(1))
    // The sun's shadows shade sunlight only: none once the sun has set at the camera.
    const sunUp = smoothstep(-0.02, 0.02, up.dot(sunDirection))

    return mix(float(1), visibility, sunUp.mul(LIGHT_SHAFT_SINGLE_SCATTERING_SHARE))
  }

  /**
   * A light seen through the height fog over a distance; the light unchanged while the fog is off.
   *
   * @param coverage For premultiplied light (edge pixels): the share of the pixel it covers, which scales the fog's light.
   */
  protected fogged(light: Node<'vec3'>, ray: FoggedRay, coverage: Node<'float'> = float(1)): Node<'vec3'> {
    const { cameraNodes, worldDirection, distanceKilometers } = ray
    const heightFog = this.context.heightFog
    const result = vec3(light).toVar()

    If(heightFog.extinctionPerKilometer.greaterThan(0), () => {
      const fog = heightFog.getFog(this.context, cameraNodes, worldDirection, distanceKilometers)

      result.assign(result.mul(fog.transmittance).add(fog.radiance.mul(coverage)))
    })

    return result
  }

  /** Releases the camera's volume (freed once no node reads it). */
  override dispose(): void {
    if (this.retainsVolume) {
      this.retainsVolume = false
      this.context.releaseAerialPerspectiveVolume(this.camera)
    }

    super.dispose()
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const { renderer } = frame

    if (renderer === null || this.context.texturesReady.value < 0.5 || this.context.opacity.value <= 0) return undefined

    this.context.getAerialPerspectiveVolume(this.camera).update(renderer, frame.frameId)

    return undefined
  }

  /**
   * Distance in kilometres to the nearest geometry among the four pixels beside this one, or
   * `NO_NEIGHBOUR_KILOMETERS` when they are all background (or the depth is not a texture to sample around).
   */
  protected nearestNeighbourKilometers(viewDirection: Node<'vec3'>, near: Node<'float'>, far: Node<'float'>): Node<'float'> {
    const depthTexture = this.depthNode as unknown as TextureNode

    if (!depthTexture.isTextureNode) return float(NO_NEIGHBOUR_KILOMETERS)

    const nearest = float(NO_NEIGHBOUR_KILOMETERS).toVar()

    forEachNeighbouringDepth(depthTexture, depth => {
      const viewZ = viewZFromDepth(depth, near, far)

      nearest.assign(min(nearest, viewZ.div(viewDirection.z).div(LENGTH_UNIT_METERS)))
    })

    return nearest
  }

  /**
   * The sun's disk: 0 outside, inside its brightness relative to the disk's average, darker and redder towards the edge
   * (limb darkening: I(μ) = μ^α, α from Hestroffer and Magnan 1998 at each channel's wavelength, scaled by (α + 2) / 2 so
   * that the disk's light is unchanged), with a one-pixel soft edge. Uses no derivatives: may be called in a branch.
   *
   * @param celestialDirection The view ray's true direction (`celestialDirection`), world axes.
   * @param pixelAngle The angle a pixel covers, for the edge.
   */
  protected sunDisk(celestialDirection: Node<'vec3'>, pixelAngle: Node<'float'>): Node<'vec3'> {
    if (!this.showSun) return vec3(0)

    const angularRadius = this.context.parameters.sunAngularRadiusRadians
    const threshold = 1 - Math.cos(angularRadius)
    const exponents = limbDarkeningExponents(this.context.parameters.wavelengthsNanometers)

    return Fn(() => {
      const disk = vec3(0).toVar()
      // 1 - cos θ from the two directions' difference: a dot product near 1 keeps only 7 bits of it in 32-bit floats.
      const difference = celestialDirection.sub(this.context.sunDirection).toConst()
      const distanceFromCenter = difference.dot(difference).mul(0.5).toConst()
      // What a pixel covers of it at the edge, averaged over the edge's directions (4 / π).
      const edgeWidth = pixelAngle.mul((Math.sin(angularRadius) * 4) / Math.PI).toConst()
      const outerEdge = edgeWidth.add(threshold).toConst()

      // The powers only on the disk: a few pixels of the sky.
      If(distanceFromCenter.lessThan(outerEdge), () => {
        const mask = float(1).sub(smoothstep(float(threshold).sub(edgeWidth), outerEdge, distanceFromCenter))
        // μ, the cosine of the angle at the sun's surface: 1 at the centre, 0 at the edge (1 - cos θ grows as θ²).
        // Measured against the outer edge of the soft blend, so that the blend's outer half still carries light.
        const mu = sqrt(max(float(1).sub(distanceFromCenter.div(outerEdge)), 0)).toConst()
        const limb = vec3(pow(mu, exponents.x), pow(mu, exponents.y), pow(mu, exponents.z)).mul(exponents.add(2).mul(0.5))

        disk.assign(limb.mul(mask))
      })

      return disk
    })() as Node<'vec3'>
  }
}
