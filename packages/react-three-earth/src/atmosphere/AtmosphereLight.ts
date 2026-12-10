import { DirectionalLight } from 'three'
import {
  cameraViewMatrix,
  cameraWorldMatrix,
  dot,
  Fn,
  If,
  luminance,
  mix,
  normalWorld,
  positionView,
  reflect,
  roughness,
  select,
  smoothstep,
  vec3,
  vec4,
} from 'three/tsl'
import { AnalyticLightNode, PhysicalLightingModel, type Node, type NodeBuilder } from 'three/webgpu'
import type { DirectLightData } from 'three/src/nodes/lighting/LightsNode.js'

import type { AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import type { SkyLayerMap } from './SkyLayerMap.js'

/**
 * Shades an `AtmosphereLight`, per fragment: sun illuminance attenuated by the transmittance from the
 * fragment to the sun (so terrain reddens and darkens at sunset, and mountains are brighter than valleys),
 * plus the sky's irradiance as diffuse ambient light, and the sky's reflection for the indirect specular term
 * (`skyReflectionNode`).
 *
 * Why a light node rather than a DirectionalLight whose colour the CPU updates: a CPU colour would be one
 * value for the whole view, and the sky irradiance would need a light probe re-fitted every frame. A light
 * node reads the lookup textures where each fragment is and works with any node material that uses the
 * standard lighting model (MeshStandardNodeMaterial, MeshPhysicalNodeMaterial, ...), so terrain tiles need
 * no custom material. three r187 binds light classes to node classes with `Light.registerNode()` (the
 * renderer-wide `renderer.library.addLight()` is deprecated).
 *
 * Until the lookup textures are generated it lights with plain, unattenuated sunlight and a little ambient.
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

  protected skyReflection(positionKilometers: Node<'vec3'>, offsetWorld: Node<'vec3'>, skyIrradiance: Node<'vec3'>): Node<'vec3'> {
    return skyReflectionNode(this.light!.atmosphere, this.camera!, positionKilometers, offsetWorld, skyIrradiance)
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
    const { sun, sky: ambient, moon } = context.getSunAndSkyIlluminance(positionKilometers, normalWorld)
    // What stands between the fragment and the sun (`earth.sunShadows`: clouds) dims the direct light only. Read from the
    // atmosphere's sun shadow map, the same in every lit shader whatever the shadows: registering one recompiles nothing.
    const altitudeKilometers = context.toAtmosphereFrame(positionKilometers).length().sub(context.model.bottomRadiusKilometers)
    const direct = sun.mul(context.sunShadowMap.transmittance(positionKilometers, altitudeKilometers))

    const lighting = builder.context as unknown as {
      irradiance: { addAssign(node: unknown): void }
      radiance: { addAssign(node: unknown): void }
      lightingModel?: unknown
    }

    lighting.irradiance.addAssign(ambient.mul(this.colorNode))
    // Only the physically based model reads the reflected light (Lambert and Phong would leave roughness unset, at 0
    // in WGSL, and pay for a lookup they never use).
    // A material whose roughness is a constant above the reflection's range (the default terrain and buildings) gets the
    // even sky without the mirror branch: compiled, that branch costs the sky layers' (clouds') whole lookup in the shader.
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
 * The sky light the surface reflects, for the lighting model's indirect specular term (which applies the Fresnel and
 * roughness weighting, as for an environment map). A matte surface sees the whole sky: the irradiance spread over the
 * hemisphere (divided by π). A glossy one sees the sky along its mirror direction: water turns orange at sunset and pale
 * towards the horizon. The sun's disc is left out, the light's direct term draws its glint (dimmed by the sun shadows,
 * which are the clouds on the same path: from the fragment towards the sun).
 *
 * What stands in the sky (`earth.skyLayers`: clouds) shows in the mirror direction over the atmosphere's sky
 * (`skyThroughLayers`, from the atmosphere's sky layer map), so a sea under broken cloud mirrors the clouds rather than
 * a clear blue.
 */
const skyReflectionNode = (
  context: AtmosphereContext,
  camera: AtmosphereCameraNodes,
  positionKilometers: Node<'vec3'>,
  offsetWorld: Node<'vec3'>,
  skyIrradiance: Node<'vec3'>,
): Node<'vec3'> => {
  const evenSky = skyIrradiance.div(Math.PI).toVar()
  const reflected = evenSky.toVar()

  If(roughness.lessThan(SKY_REFLECTION_MAXIMUM_ROUGHNESS), () => {
    const mirror = reflect(offsetWorld.normalize(), normalWorld).toConst()
    const sky = skyThroughLayers(context.getSkyRadiance(camera, positionKilometers, mirror), context.skyLayerMap, positionKilometers, mirror)

    reflected.assign(mix(sky, evenSky, smoothstep(0, SKY_REFLECTION_MAXIMUM_ROUGHNESS, roughness)))
  })

  return reflected as unknown as Node<'vec3'>
}

/**
 * Below this sine of the elevation over the point's horizon a mirror ray skips the sky layers: it meets the ground first
 * from up to about 8 km above it (the horizon's dip there, √(2h / R)), and the layers would give nothing.
 */
const SKY_LAYER_LOWEST_ELEVATION_SINE = -0.05

/**
 * The sky seen from a point along a direction through the sky layers (`earth.skyLayers`: clouds) in front of it:
 * `sky × transmittance + light`, with one read of the sky layer map, skipped for rays into the ground (below
 * `SKY_LAYER_LOWEST_ELEVATION_SINE`) and while the map holds no layer. `sky` itself without a map. The same shader
 * whatever the layers: registering one recompiles nothing here. Uses no derivatives, so this may run inside a branch.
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

    If(skyLayerMap.active.greaterThan(0.5).and(dot(direction, positionKilometers.normalize()).greaterThan(SKY_LAYER_LOWEST_ELEVATION_SINE)), () => {
      const layers = skyLayerMap.radiance(positionKilometers, direction).toConst()

      seen.assign(seen.mul(layers.w).add(layers.xyz))
    })

    return seen
  })() as unknown as Node<'vec3'>
}

/**
 * The sun, as a light that physically based node materials understand. Its colour and intensity scale
 * the physical result (leave them at white and 1). It points itself: `Atmosphere.update` moves it.
 * It casts no shadows: `castShadow` stays false (setting it warns), since its shading ignores shadow maps.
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
        if (value) console.warn('AtmosphereLight: shadows are not supported; castShadow stays false.')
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
