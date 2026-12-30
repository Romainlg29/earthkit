import { DirectionalLight, InterpolationSamplingMode, InterpolationSamplingType, type Material } from 'three'
import {
  cameraViewMatrix,
  cameraWorldMatrix,
  dot,
  exp2,
  float,
  Fn,
  If,
  log2,
  luminance,
  max,
  mix,
  normalView,
  normalWorld,
  positionView,
  reflect,
  roughness,
  select,
  smoothstep,
  varying,
  varyingProperty,
  vec3,
  vec4,
} from 'three/tsl'
import { AnalyticLightNode, NodeUpdateType, PhysicalLightingModel, type Node, type NodeBuilder, type NodeFrame } from 'three/webgpu'
import type { DirectLightData } from 'three/src/nodes/lighting/LightsNode.js'

import type { AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import type { SkyLayerMap } from './SkyLayerMap.js'

/**
 * Shades an `AtmosphereLight`, per fragment: sun illuminance attenuated by the transmittance from the fragment to the
 * sun (so terrain reddens at sunset), the sky's irradiance as diffuse ambient light, and the sky's reflection for the
 * indirect specular term (`skyReflection`). Works with any node material on the standard lighting model, so terrain
 * tiles need no custom material. Until the lookup textures are generated it lights with plain sunlight and a little
 * ambient. Why a light node: docs/spike/SPIKE.md, "Atmosphere light node".
 *
 * @example
 * ```ts
 * import { AtmosphereLight } from '@earthkit/globe/atmosphere'
 * import { AtmosphereLightNode } from '@earthkit/globe/nodes'
 * import type { Atmosphere } from '@earthkit/globe'
 *
 * declare const atmosphere: Atmosphere
 *
 * // Registered by AtmosphereLight itself: any node material this light shades builds the node.
 * const light = new AtmosphereLight(atmosphere.context)
 * const nodeClass: typeof AtmosphereLightNode = AtmosphereLightNode
 * const nodeType = nodeClass.type // 'AtmosphereLightNode'
 * const sameAtmosphere = light.atmosphere === atmosphere.context
 * ```
 */
export class AtmosphereLightNode extends AnalyticLightNode<AtmosphereLight> {
  static get type(): string {
    return 'AtmosphereLightNode'
  }

  /** The light's colour times its intensity (declared by three, missing from its typings). */
  declare colorNode: Node<'color'>

  /** The rendered camera, shared by every material this light shades. */
  protected camera: AtmosphereCameraNodes | null = null

  /**
   * The sky light the surface reflects, for the indirect specular term: the even sky (irradiance over π) on a matte
   * surface, the sky and its layers (clouds) along the mirror direction on a glossy one. Without the sun's disc, which the
   * direct term draws. Details: docs/spike/SPIKE.md, "Atmosphere light node".
   */
  protected skyReflection(positionKilometers: Node<'vec3'>, offsetWorld: Node<'vec3'>, skyIrradiance: Node<'vec3'>): Node<'vec3'> {
    const context = this.light!.atmosphere
    const camera = this.camera!
    const evenSky = skyIrradiance.div(Math.PI).toVar()
    const reflected = evenSky.toVar()

    If(roughness.lessThan(SKY_REFLECTION_MAXIMUM_ROUGHNESS), () => {
      const mirror = reflect(offsetWorld.normalize(), normalWorld).toConst()
      // A mirror ray below the layers' reach draws none of them: it keeps the overcast's light.
      const layersDrawn = select(meetsSkyLayers(context.skyLayerMap, positionKilometers, mirror), float(1), float(0))
      const clearSky = context.getSkyRadiance(camera, positionKilometers, mirror, layersDrawn)
      const sky = skyThroughLayers(clearSky, context.skyLayerMap, positionKilometers, mirror)

      reflected.assign(mix(sky, evenSky, smoothstep(0, SKY_REFLECTION_MAXIMUM_ROUGHNESS, roughness)))
    })

    return reflected as unknown as Node<'vec3'>
  }

  constructor(light: AtmosphereLight | null = null) {
    super(light)
    this.updateBeforeType = NodeUpdateType.RENDER
  }

  /** Draws the objects' shadows before the scene that shows them, whose matrices are this frame's by now. */
  override updateBefore(frame: NodeFrame): boolean | undefined {
    const context = this.light?.atmosphere

    context?.objectShadows.update(frame, context.sunDirection.value, context.opacity.value)

    return undefined
  }

  override setupDirect(builder: NodeBuilder): DirectLightData | undefined {
    const light = this.light

    if (light == null) return undefined

    const context = light.atmosphere

    context.prepare(builder.renderer)
    this.camera ??= context.createCameraNodes()

    // Fragment position relative to the camera, which is exact under `renderer.highPrecision` (computed
    // from the 64-bit model-view matrix), rotated to world axes and added to the camera's ECEF position.
    const offsetWorld = cameraWorldMatrix.mul(vec4(positionView, 0)).xyz
    const positionKilometers = this.camera.positionKilometers.add(offsetWorld.div(LENGTH_UNIT_METERS)).toConst()
    // What depends on the point alone changes over kilometres: looked up per vertex, the sky tilted by the normal per pixel.
    const { sun, moon, skyFacingUp, altitudeKilometers } = lightsPerPixel.has(builder.material)
      ? getIlluminancePerPixel(context, positionKilometers)
      : getIlluminancePerVertex(context, positionKilometers, `${light.id}`)
    const ambient = context.getSkyIlluminanceOnNormal(skyFacingUp, context.ellipsoidNormal(positionKilometers), normalWorld)
    // What stands between the fragment and the sun (`earth.sunShadows`: clouds) dims the direct light only. Read from the
    // atmosphere's sun shadow map, the same in every lit shader whatever the shadows: registering one recompiles nothing.
    const direct = sun
      .mul(context.sunShadowMap.transmittance(positionKilometers, altitudeKilometers))
      .mul(context.objectShadows.transmittance(positionView, normalView))

    const lighting = builder.context as unknown as {
      irradiance: { addAssign(node: unknown): void }
      radiance: { addAssign(node: unknown): void }
      lightingModel?: unknown
    }

    lighting.irradiance.addAssign(ambient.mul(this.colorNode))
    // Only the physically based model reads the reflected light (Lambert and Phong leave roughness unset). A constant
    // roughness above the reflection's range (default terrain, buildings) skips the mirror branch and its clouds lookup.
    if (lighting.lightingModel instanceof PhysicalLightingModel) {
      const reflected = isMatte(builder.material) ? ambient.div(Math.PI) : this.skyReflection(positionKilometers, offsetWorld, ambient)

      lighting.radiance.addAssign(reflected.mul(this.colorNode))
    }

    // One direct light carries both: from the sun's direction while it outshines the Moon here, from the Moon's at night
    // (each is negligible beside the other, except for the few minutes the sun takes to set behind a ridge).
    // The sun shadows (clouds) dim the sunlight only: they are cast along the sun's direction.
    const moonOutshinesSun = luminance(moon).greaterThan(luminance(direct))
    const direction = select(moonOutshinesSun, context.nightSky.moonDirection, context.sunDirection)

    return {
      lightDirection: cameraViewMatrix.mul(vec4(direction, 0)).xyz.normalize(),
      lightColor: direct.add(moon).mul(this.colorNode),
    }
  }
}

/**
 * What `getIlluminancePerVertex` gives: `AtmosphereContext.getIlluminanceFacingUp`'s light, the sun and the sky interpolated
 * from the vertices in two of the shader's 15 (WebGL 2) or 16 (WebGPU) interpolants, the Moon per pixel.
 */
interface IlluminancePerVertex {
  sun: Node<'vec3'>
  moon: Node<'vec3'>
  skyFacingUp: Node<'vec3'>
  /** The altitude over the ground, kilometres, for the sun shadow map. */
  altitudeKilometers: Node<'float'>
}

/** The least sunlight interpolated in log space: far under the faintest moonlight drawn, far above float32's smallest number. */
const LEAST_LOGARITHM_SUNLIGHT = 2 ** -60

/**
 * The light at a surface's points that does not depend on its normal, looked up in the vertex stage and read per pixel.
 * The sunlight is interpolated as a logarithm (the air's transmittance is exponential: a low sun reddens between vertices
 * kilometres apart), at the centroid (extrapolated past a silhouette, its exponential would flare). One function in the
 * vertex stage, whose own stack keeps the lookups' constants out of the fragment shader (`toConst` adds to the current stack).
 * Details: docs/spike/SPIKE.md, "Atmosphere light per vertex".
 *
 * @param key Makes the varyings' names unique to one light.
 *
 * @internal
 */
export const getIlluminancePerVertex = (context: AtmosphereContext, positionKilometers: Node<'vec3'>, key: string): IlluminancePerVertex => {
  const skyFacingUp = varyingProperty('vec3', `v_atmosphereSky${key}`)
  // The sun carries the other varyings: every lit shader reads it, so the function always reaches the vertex stage. The
  // altitude rides in its fourth component: a varying takes a whole vec4 slot whatever its size.
  const logarithmSunAndAltitude = varying(
    Fn(() => {
      const facingUp = context.getIlluminanceFacingUp(positionKilometers)
      const altitude = context.toAtmosphereFrame(positionKilometers).length().sub(context.model.bottomRadiusKilometers)

      skyFacingUp.assign(facingUp.skyFacingUp)

      return vec4(log2(max(facingUp.sun, LEAST_LOGARITHM_SUNLIGHT)), altitude)
    })(),
  ).setInterpolation(InterpolationSamplingType.PERSPECTIVE, InterpolationSamplingMode.CENTROID) as unknown as Node<'vec4'>

  // The Moon per pixel, in a uniform branch skipped while its light is off: a third varying overflowed instanced materials.
  const moon = context.getMoonIlluminance(positionKilometers)

  return { sun: exp2(logarithmSunAndAltitude.xyz), moon, skyFacingUp, altitudeKilometers: logarithmSunAndAltitude.w } as unknown as IlluminancePerVertex
}

/** The light of `getIlluminancePerVertex`, looked up per pixel, for a material marked by `lightWithAtmospherePerPixel`. */
const getIlluminancePerPixel = (context: AtmosphereContext, positionKilometers: Node<'vec3'>): IlluminancePerVertex => {
  const { sun, moon, skyFacingUp } = context.getIlluminanceFacingUp(positionKilometers)
  const altitudeKilometers = context.toAtmosphereFrame(positionKilometers).length().sub(context.model.bottomRadiusKilometers)

  return { sun, moon, skyFacingUp, altitudeKilometers } as unknown as IlluminancePerVertex
}

/** The materials `lightWithAtmospherePerPixel` marked. */
const lightsPerPixel = new WeakSet<object>()

/**
 * Has `AtmosphereLight` look its light up per pixel on `material`, instead of per vertex through two interpolants: for a
 * material whose own varyings leave fewer than two of the 15 (WebGL 2) or 16 (WebGPU) a shader has, which then fails to
 * compile ("location too large"). Costs the six transmittance and irradiance lookups per pixel. Mark before the first
 * render; a clone is not marked.
 *
 * @example
 * ```ts
 * import { lightWithAtmospherePerPixel } from '@earthkit/globe/nodes'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const impostors = lightWithAtmospherePerPixel(new MeshStandardNodeMaterial())
 * ```
 */
export const lightWithAtmospherePerPixel = <MaterialType extends Material>(material: MaterialType): MaterialType => {
  if (lightsPerPixel.has(material)) return material

  lightsPerPixel.add(material)
  // In the program's key: else a marked and an unmarked material with the same nodes share whichever program built first.
  const readKey = material.customProgramCacheKey.bind(material)

  material.customProgramCacheKey = () => `${readKey()}|atmosphereLightPerPixel`

  return material
}

/**
 * Below this roughness a surface reflects the sky along its mirror direction, fading to the even sky above. The
 * lookup costs two 3D texture samples per pixel, so matte ground (the default terrain, roughness 1) skips it, and a
 * constant roughness above it (`isMatte`) leaves it out of the shader.
 */
const SKY_REFLECTION_MAXIMUM_ROUGHNESS = 0.6

/**
 * Whether a material's roughness is a constant node (`roughnessNode = float(1)`) at or above
 * `SKY_REFLECTION_MAXIMUM_ROUGHNESS`, so its shader can leave the mirror reflection out. A `roughness` property or a
 * computed node may change without a rebuild, so it keeps the branch.
 *
 * @internal
 */
export const isMatte = (material: unknown): boolean => {
  const node = (material as { roughnessNode?: { isConstNode?: boolean; value?: unknown } | null } | null)?.roughnessNode

  return node?.isConstNode === true && typeof node.value === 'number' && node.value >= SKY_REFLECTION_MAXIMUM_ROUGHNESS
}

/**
 * Whether a material whose shader holds the mirror reflection takes it when drawn: its roughness is a node or a map, or a
 * number below `SKY_REFLECTION_MAXIMUM_ROUGHNESS`. The sky layer map is drawn only for those (`SkyLayerMap.radiance`).
 *
 * @internal
 * @hot
 */
export const mayReflectSky = (material: Material | null): boolean => {
  const surface = material as { roughness?: unknown; roughnessNode?: unknown; roughnessMap?: unknown } | null

  if (surface === null || surface.roughnessNode != null || surface.roughnessMap != null) return true

  return !(typeof surface.roughness === 'number' && surface.roughness >= SKY_REFLECTION_MAXIMUM_ROUGHNESS)
}

/**
 * Below this sine of the elevation over the point's horizon a mirror ray skips the sky layers: it meets the ground first
 * from up to about 8 km above it (the horizon's dip there, √(2h / R)), and the layers would give nothing.
 */
const SKY_LAYER_LOWEST_ELEVATION_SINE = -0.05

/** Whether a ray reads the sky layer map: it holds the layers, and the ray does not go down into the ground first. */
const meetsSkyLayers = (skyLayerMap: SkyLayerMap, positionKilometers: Node<'vec3'>, direction: Node<'vec3'>): Node<'bool'> =>
  skyLayerMap.active
    .greaterThan(0.5)
    .and(dot(direction, positionKilometers.normalize()).greaterThan(SKY_LAYER_LOWEST_ELEVATION_SINE)) as unknown as Node<'bool'>

/**
 * The sky seen from a point along a mirror ray through the sky layers (`earth.skyLayers`: clouds) in front of it:
 * `sky × transmittance + light`, with one read of the sky layer map, skipped for rays into the ground (below
 * `SKY_LAYER_LOWEST_ELEVATION_SINE`) and while the map holds no layer. `sky` itself without a map. The same shader
 * whatever the layers: registering one recompiles nothing here. Uses no derivatives, so this may run inside a branch.
 * The map is drawn for the objects whose material may be glossy (`mayReflectSky`).
 *
 * @param positionKilometers The point, ECEF, kilometres.
 * @param direction Unit, ECEF (world) axes.
 *
 * @internal
 */
export const skyThroughLayers = (
  sky: Node<'vec3'>,
  skyLayerMap: SkyLayerMap | null,
  positionKilometers: Node<'vec3'>,
  direction: Node<'vec3'>,
): Node<'vec3'> => {
  if (skyLayerMap === null) return sky

  return Fn(() => {
    const seen = vec3(sky).toVar()

    If(meetsSkyLayers(skyLayerMap, positionKilometers, direction), () => {
      const layers = skyLayerMap.radiance(positionKilometers, direction, mayReflectSky).toConst()

      seen.assign(seen.mul(layers.w).add(layers.xyz))
    })

    return seen
  })() as unknown as Node<'vec3'>
}

/**
 * The sun, as a light that physically based node materials understand. Its colour and intensity scale
 * the physical result (leave them at white and 1). It points itself: `Atmosphere.update` moves it.
 * `castShadow` stays false (setting it warns): objects cast shadows through `Atmosphere.objectShadows`.
 *
 * @example
 * ```ts
 * import { AtmosphereLight } from '@earthkit/globe/atmosphere'
 * import type { Atmosphere, Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const atmosphere: Atmosphere
 *
 * // An <Atmosphere> already adds its own light (`atmosphere.light`); build one for a second scene lit by the same sky.
 * const light = new AtmosphereLight(atmosphere.context)
 * earth.add(light)
 * ```
 */
export class AtmosphereLight extends DirectionalLight {
  static {
    AtmosphereLight.registerNode(AtmosphereLightNode)
  }

  /** The atmosphere that lights it, fixed for the light's life so its shaders never need rebuilding. */
  readonly atmosphere: AtmosphereContext
  constructor(atmosphere: AtmosphereContext) {
    super(0xffffff, 1)
    this.name = 'AtmosphereLight'
    this.atmosphere = atmosphere
    Object.defineProperty(this, 'castShadow', {
      configurable: true,
      get: () => false,
      set: (value: boolean) => {
        if (value) {
          console.warn(
            'AtmosphereLight: castShadow stays false. Turn the shadows on with atmosphere.objectShadows.set() (<AtmosphereObjectShadows> in React) instead.',
          )
        }
      },
    })
  }

  /** A copy lit by the same atmosphere (three's default clone calls the constructor without arguments). */
  override clone(): this {
    const Constructor = this.constructor as new (atmosphere: AtmosphereContext) => this

    // DirectionalLight.copy always copies children (it takes no `recursive` flag).
    return new Constructor(this.atmosphere).copy(this)
  }
}
