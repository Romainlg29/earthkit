import { LinearFilter, NoColorSpace, RedFormat, RenderTarget, UnsignedByteType, Vector2, Vector3, Vector4, type Camera } from 'three'
import { clamp, dot, float, Fn, fract, If, max, select, sqrt, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { NodeMaterial, QuadMesh, type ArrayCamera, type Node, type Renderer, type UniformNode } from 'three/webgpu'

import { compileInBackground } from '../core/backgroundCompilation.js'
import type { SunShadowRegistry } from '../plugins/sunShadows.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import { DrawnValues } from './DrawnValues.js'
import { fullScreenTriangleVertex } from './fullScreenPass.js'

/** Texels across each cascade of the sun shadow map (`SunShadowMap`). */
export const SUN_SHADOW_MAP_SIZE = 512
/**
 * Half the width of the near cascade, in kilometres, at least and at most: three times the camera's altitude between,
 * rounded up to a power of two so the texels keep their size (and the shadows stand still) while the camera climbs.
 */
const SUN_SHADOW_NEAR_EXTENT_KILOMETERS: readonly [number, number] = [8, 256]
/**
 * The far cascade is this many times as wide as the near one, or as wide as the camera's horizon if that is wider (both
 * rounded up to a power of two), up to `SUN_SHADOW_FAR_EXTENT_MAXIMUM_KILOMETERS`.
 */
const SUN_SHADOW_FAR_EXTENT_RATIO = 16
/** Half the far cascade's width at most, kilometres: once it is wider than the Earth it is centred on it, covering it whole. */
const SUN_SHADOW_FAR_EXTENT_MAXIMUM_KILOMETERS = 8192
/** How far under the ellipsoid the map's texels are evaluated: below every caster, on the same sun ray. */
const EVALUATION_DEPTH_KILOMETERS = 5
/** The share of the far cascade, at its edge, over which the shadow fades out. */
const EDGE_FADE = 0.1
/** Above any caster when no shadow gives its top altitude. */
const NO_TOP_KILOMETERS = 1e9

/**
 * How far the sun may turn from the direction the map was drawn along before it is drawn again, radians: a shadow cast
 * from 2 km up moves by 20 cm, and the real sun takes over a second.
 */
const SUN_TURN_RADIANS = 1e-4

const scratchPosition = /*#__PURE__*/ new Vector3()

/** Where a sun shadow map lies: its axes across the sun's rays (unit, ECEF), cascade centres and half widths (kilometres). */
interface SunShadowMapPlacement {
  axisU: UniformNode<'vec3', Vector3>
  axisV: UniformNode<'vec3', Vector3>
  /** Each cascade's centre along the axes (x, y near; z, w far), snapped to its texels so it does not crawl. */
  centers: UniformNode<'vec4', Vector4>
  /** Each cascade's half width (near, far). */
  extents: UniformNode<'vec2', Vector2>
}

const createPlacement = (): SunShadowMapPlacement => {
  return { axisU: uniform(new Vector3(1, 0, 0)), axisV: uniform(new Vector3(0, 1, 0)), centers: uniform(new Vector4()), extents: uniform(new Vector2(1, 1)) }
}

const copyPlacement = (source: SunShadowMapPlacement, target: SunShadowMapPlacement): void => {
  target.axisU.value.copy(source.axisU.value)
  target.axisV.value.copy(source.axisV.value)
  target.centers.value.copy(source.centers.value)
  target.extents.value.copy(source.extents.value)
}
const scratchReference = /*#__PURE__*/ new Vector3()

/** Where the atmosphere's maps are drawn from this frame: reuse one object and update its fields. */
export interface AtmosphereMapView {
  /** The camera's position, ECEF metres. */
  cameraPositionMeters: Vector3
  /** Unit direction towards the sun, ECEF. */
  sunDirection: Vector3
  /** The camera's height over the ground, kilometres. */
  altitudeKilometers: number
  /** Changes whenever the light or the air the sky layers are lit and hazed by does, besides the sun (the shadow map does not read it). */
  lightRevision?: number
}

/**
 * The sun shadows (`earth.sunShadows`: clouds) as a texture around the camera, which every lit material and the light
 * shafts sample, so that a shadow registered or removed changes no shader but this map's own pass. Each texel is one sun
 * ray and holds the light that reaches the ground through every registered shadow along it, so terrain, sea, buildings
 * and models below the casters share it; points above every caster's `topAltitudeMeters` are in the sun. Two cascades:
 * a near one around the camera and a far one to its horizon; beyond, no shadow. Call `update` every frame: it draws when
 * a shadow, the sun or the camera's surroundings changed. Details: docs/spike/SPIKE.md, "Sun shadow map".
 *
 * @example
 * ```ts
 * import { SunShadowMap, type AtmosphereMapView } from '@earthkit/globe/atmosphere'
 * import type { Earth } from '@earthkit/globe'
 * import { Vector3, type PerspectiveCamera } from 'three'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const earth: Earth
 * declare const renderer: WebGPURenderer
 * declare const camera: PerspectiveCamera
 * declare const sunDirection: Vector3
 *
 * const map = new SunShadowMap(new Vector3(6_378_137, 6_378_137, 6_356_752.314245))
 * // Made once: its fields follow the camera and the sun (set `altitudeKilometers` as the camera moves).
 * const view: AtmosphereMapView = { cameraPositionMeters: camera.position, sunDirection, altitudeKilometers: 0.1 }
 *
 * // Each frame: draws the shadows the plugins registered, along the sun's rays around the camera, when they changed.
 * map.update(renderer, camera, earth.sunShadows, view)
 * map.dispose()
 * ```
 */
export class SunShadowMap {
  readonly target: RenderTarget
  /** 1 while the map holds the registered shadows, 0 without any (the readers then skip it). */
  readonly active: UniformNode<'float', number> = uniform(0)
  /** Towards the sun the map was drawn for, unit, ECEF. */
  protected readonly lightDirection: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 0, 1))
  /** The pass's placement: its axes across the sun's rays (unit, ECEF), cascade centres and half widths (kilometres). */
  protected readonly passPlacement: SunShadowMapPlacement = createPlacement()
  /**
   * The placement of what the map holds, which the readers use: the pass's, copied once a draw has happened, so the last
   * shadows stay where they were while a new pass compiles.
   */
  protected readonly placement: SunShadowMapPlacement = createPlacement()
  /** The distance of the map's plane from the Earth's centre along the sun (where the texels' rays start), kilometres. */
  protected readonly planeDistance: UniformNode<'float', number> = uniform(0)
  /** One over the radii of the ellipsoid under the ground the texels are evaluated on, per kilometre. */
  protected readonly inverseEvaluationRadii: Vector3
  /** Above the highest caster (`topAltitudeMeters`), kilometres: points above are in the sun. */
  protected readonly topAltitude: UniformNode<'float', number> = uniform(NO_TOP_KILOMETERS)
  protected readonly quad: QuadMesh
  /** The registry and its version the pass was built for. */
  protected builtFor: SunShadowRegistry | null = null
  protected builtVersion = -1
  /** Whether the pass built for the current shadows has compiled (it then draws them). */
  protected built = false
  /** What the map's content was drawn from. */
  protected readonly drawnFrom = new DrawnValues()

  /** @param ellipsoidRadiiMeters The ellipsoid's semi-axes (x, y, z). */
  constructor(ellipsoidRadiiMeters: Vector3) {
    const depthMeters = EVALUATION_DEPTH_KILOMETERS * LENGTH_UNIT_METERS

    this.inverseEvaluationRadii = new Vector3(
      LENGTH_UNIT_METERS / (ellipsoidRadiiMeters.x - depthMeters),
      LENGTH_UNIT_METERS / (ellipsoidRadiiMeters.y - depthMeters),
      LENGTH_UNIT_METERS / (ellipsoidRadiiMeters.z - depthMeters),
    )
    this.target = new RenderTarget(SUN_SHADOW_MAP_SIZE * 2, SUN_SHADOW_MAP_SIZE, { depthBuffer: false, format: RedFormat, type: UnsignedByteType })
    const map = this.target.texture

    map.name = 'sunShadowMap'
    map.minFilter = LinearFilter
    map.magFilter = LinearFilter
    map.colorSpace = NoColorSpace
    map.generateMipmaps = false
    const material = new NodeMaterial()

    material.name = 'SunShadowMap'
    material.fragmentNode = vec4(1)
    // Drawn with the scene's camera (`update`), so the layers' nodes that follow the rendered camera see that one: the
    // vertices fill the target whatever the camera.
    material.vertexNode = fullScreenTriangleVertex
    this.quad = new QuadMesh(material)
    this.quad.frustumCulled = false
    this.quad.layers.enableAll()
    this.quad.name = 'Sun shadow map'
  }

  protected get material(): NodeMaterial {
    return this.quad.material as NodeMaterial
  }

  /**
   * Draws the registered shadows, with the scene's `camera`, for the camera and sun in `view` (whose altitude sizes the
   * cascades), unless the map already holds them (`SunShadowDefinition.revision`). Rebuilds the pass, in the background,
   * after the registry changed. Call once per frame, before the scene renders.
   *
   * @hot
   */
  update(renderer: Renderer, camera: Camera, registry: SunShadowRegistry | null, view: AtmosphereMapView): void {
    const { cameraPositionMeters, sunDirection, altitudeKilometers } = view

    if (registry === null || registry.size === 0) {
      this.active.value = 0
      this.drawnFrom.invalidate()

      // Kept as it is for a registry that comes back with the same version; dropped otherwise at the next build.
      return
    }

    if (registry !== this.builtFor || registry.version !== this.builtVersion) this.build(registry)

    this.topAltitude.value = registry.topAltitudeKilometers() ?? NO_TOP_KILOMETERS
    this.place(cameraPositionMeters, sunDirection, altitudeKilometers)
    if (!this.needsDrawing(registry)) return

    const previousTarget = renderer.getRenderTarget()
    const previousCubeFace = renderer.getActiveCubeFace()
    const previousMipmapLevel = renderer.getActiveMipmapLevel()
    const previousAutoClear = renderer.autoClear

    // Every texel is written: no clear needed. While the pass compiles, the draw is skipped and the map keeps its content.
    renderer.autoClear = false
    try {
      renderer.setRenderTarget(this.target)
      // One view of a multi-view camera: an array camera would draw each of its viewports into the map.
      renderer.render(this.quad, (camera as ArrayCamera).isArrayCamera ? ((camera as ArrayCamera).cameras[0] ?? camera) : camera)
    } finally {
      renderer.autoClear = previousAutoClear
      renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel)
    }

    // Shown once the pass for the current shadows has drawn; a change keeps the last ones shown, where they were, until the new one has.
    if (this.built) {
      copyPlacement(this.passPlacement, this.placement)
      this.active.value = 1
      this.drawnFrom.drawn()
    }
  }

  /** Whether the shadows, or where the pass is placed, differ from what the map holds. @hot */
  protected needsDrawing(registry: SunShadowRegistry): boolean {
    const { drawnFrom, lightDirection, passPlacement } = this
    const light = lightDirection.value
    const centers = passPlacement.centers.value
    const extents = passPlacement.extents.value

    drawnFrom.begin()
    drawnFrom.follow(registry.revision())
    drawnFrom.follow(light.x)
    drawnFrom.follow(light.y)
    drawnFrom.follow(light.z)
    drawnFrom.follow(centers.x)
    drawnFrom.follow(centers.y)
    drawnFrom.follow(centers.z)
    drawnFrom.follow(centers.w)
    drawnFrom.follow(extents.x)
    drawnFrom.follow(extents.y)

    return drawnFrom.stale
  }

  /**
   * The share of the direct sunlight that reaches a point (ECEF, kilometres) at `altitudeKilometers` over the ground:
   * 1 off the map, above every caster, or with no shadow registered. Samples without derivatives, so it may be read in
   * non-uniform control flow.
   */
  transmittance(positionKilometers: Node<'vec3'>, altitudeKilometers: Node<'float'>): Node<'float'> {
    return Fn(() => {
      const result = float(1).toVar()

      If(this.active.greaterThan(0.5).and(altitudeKilometers.lessThan(this.topAltitude)), () => {
        const { axisU, axisV, centers, extents } = this.placement
        const across = vec2(positionKilometers.dot(axisU), positionKilometers.dot(axisV)).toConst()
        const near = across.sub(centers.xy).div(extents.x).toConst()
        const far = across.sub(centers.zw).div(extents.y).toConst()
        const inNear = max(near.x.abs(), near.y.abs()).lessThan(1)
        const farReach = max(far.x.abs(), far.y.abs()).toConst()
        const local = select(inNear, near, far).mul(0.5).add(0.5)
        const inset = 0.5 / SUN_SHADOW_MAP_SIZE
        const clamped = clamp(local, vec2(inset), vec2(1 - inset))
        const atlas = vec2(clamped.x.add(select(inNear, float(0), float(1))).mul(0.5), clamped.y)
        const sampled = texture(this.target.texture, atlas).level(float(0)).r.toConst()
        // The far cascade's edge fades to the sun, so the shadow has no line where the map ends.
        const fade = clamp(float(1).sub(farReach).div(EDGE_FADE), 0, 1)

        If(inNear.or(farReach.lessThan(1)), () => {
          result.assign(select(inNear, sampled, float(1).sub(fade).add(sampled.mul(fade))))
        })
      })

      return result
    })() as unknown as Node<'float'>
  }

  dispose(): void {
    this.target.dispose()
    this.material.dispose()
  }

  /** The pass for the registry's shadows: one sun ray per texel, evaluated under the ground. */
  protected build(registry: SunShadowRegistry): void {
    this.builtFor = registry
    this.builtVersion = registry.version
    this.built = false
    this.drawnFrom.invalidate()
    const { lightDirection, planeDistance } = this
    const { axisU, axisV, centers, extents } = this.passPlacement
    const inverseRadii = vec3(this.inverseEvaluationRadii.x, this.inverseEvaluationRadii.y, this.inverseEvaluationRadii.z)
    const fragment = Fn(() => {
      const coordinate = uv()
      const isFar = coordinate.x.greaterThanEqual(0.5).toConst()
      const local = vec2(fract(coordinate.x.mul(2)), coordinate.y)
        .mul(2)
        .sub(1)
        .toConst()
      const extent = select(isFar, extents.y, extents.x).toConst()
      const center = select(isFar, centers.zw, centers.xy)
      const across = center.add(local.mul(extent))
      // The texel's ray, from the map's plane, to where it crosses the ellipsoid under the ground on the sun's side (scaled
      // to a unit sphere). A ray that misses it (a sun within a few degrees of the horizon) takes its deepest point, still
      // under every caster.
      const start = axisU.mul(across.x).add(axisV.mul(across.y)).add(lightDirection.mul(planeDistance)).toConst()
      const scaledStart = start.mul(inverseRadii).toConst()
      const scaledDirection = lightDirection.mul(inverseRadii).toConst()
      const directionSquared = dot(scaledDirection, scaledDirection).toConst()
      const alongRay = dot(scaledStart, scaledDirection).toConst()
      const discriminant = alongRay.mul(alongRay).sub(directionSquared.mul(dot(scaledStart, scaledStart).sub(1)))
      const distanceKilometers = alongRay
        .negate()
        .add(sqrt(max(discriminant, 0)))
        .div(directionSquared)
      const point = start.add(lightDirection.mul(distanceKilometers)).toConst()
      const shadow = registry.transmittance({
        positionKilometers: point,
        lightDirection,
        pixelSizeKilometers: extent.mul(2 / SUN_SHADOW_MAP_SIZE) as unknown as Node<'float'>,
      })

      return vec4(vec3(shadow === null ? float(1) : clamp(shadow, 0, 1)), 1)
    })()
    const material = this.material

    material.fragmentNode = fragment
    material.needsUpdate = true
    // Marked again for each build: until it has compiled, the draw is skipped and the last shadows stay shown.
    compileInBackground(material, { onReady: () => void (this.built = this.builtFor === registry && this.builtVersion === registry.version) })
  }

  /** Points the map along the sun, centred under the camera, and sizes the cascades for its altitude. */
  protected place(cameraPositionMeters: Vector3, sunDirection: Vector3, altitudeKilometers: number): void {
    const light = this.lightDirection.value

    // Held until the sun has turned enough to show: the axes and the snapped centres would follow each tiny turn.
    scratchReference.copy(sunDirection).normalize()
    if (scratchReference.distanceTo(light) > SUN_TURN_RADIANS) light.copy(scratchReference)

    // Any axes across the sun: from whichever world axis is farthest from it.
    scratchReference.set(0, 0, 1)
    if (Math.abs(light.z) > 0.9) scratchReference.set(1, 0, 0)

    const { axisU, axisV, centers, extents } = this.passPlacement
    const uAxis = axisU.value.crossVectors(scratchReference, light).normalize()
    const vAxis = axisV.value.crossVectors(light, uAxis)
    const camera = scratchPosition.copy(cameraPositionMeters).divideScalar(LENGTH_UNIT_METERS)
    const height = Math.max(altitudeKilometers, 0)
    const wanted = Math.min(Math.max(height * 3, SUN_SHADOW_NEAR_EXTENT_KILOMETERS[0]), SUN_SHADOW_NEAR_EXTENT_KILOMETERS[1])
    const near = Math.min(2 ** Math.ceil(Math.log2(wanted)), SUN_SHADOW_NEAR_EXTENT_KILOMETERS[1])
    const groundRadius = Math.max(camera.length() - height, 1)
    // As far as the camera sees: to its horizon, the whole globe from orbit.
    const horizon = Math.sqrt(height * (2 * groundRadius + height))
    const far = Math.min(2 ** Math.ceil(Math.log2(Math.max(near * SUN_SHADOW_FAR_EXTENT_RATIO, horizon))), SUN_SHADOW_FAR_EXTENT_MAXIMUM_KILOMETERS)

    extents.value.set(near, far)
    // Snapped to whole texels of each cascade, so the shadows stand still while the camera moves.
    const snap = (value: number, extent: number): number => {
      const texel = (2 * extent) / SUN_SHADOW_MAP_SIZE

      return Math.round(value / texel) * texel
    }
    const alongU = camera.dot(uAxis)
    const alongV = camera.dot(vAxis)
    // A far cascade wider than the Earth covers all of it from the Earth's centre, wherever the camera is.
    const farCentred = far >= groundRadius

    centers.value.set(snap(alongU, near), snap(alongV, near), farCentred ? 0 : snap(alongU, far), farCentred ? 0 : snap(alongV, far))
    // The plane through the camera's ground point, across the sun.
    this.planeDistance.value = camera.dot(light) * (groundRadius / Math.max(camera.length(), 1e-6))
  }
}
