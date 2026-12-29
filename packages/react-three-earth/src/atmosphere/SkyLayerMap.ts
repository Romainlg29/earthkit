import { HalfFloatType, RenderTarget, RGBAFormat, Vector3, type Camera, type Material } from 'three'
import { abs, dot, float, Fn, max, normalize, select, sqrt, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { Node, NodeUpdateType, RendererUtils, type NodeFrame, type NodeMaterial, type QuadMesh, type Renderer, type UniformNode } from 'three/webgpu'

import { backgroundDrawsSkipped, compileInBackground } from '../core/backgroundCompilation.js'
import type { SkyLayerRegistry } from '../plugins/skyLayers.js'
import type { AtmosphereMapView } from './SunShadowMap.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import { DrawnValues } from './DrawnValues.js'
import { configureMapTexture, createMapQuad, drawMap } from './fullScreenPass.js'

/** Texels across the sky layer map (`SkyLayerMap`), which holds the upper hemisphere. */
export const SKY_LAYER_MAP_SIZE = 256
/** The lowest direction the map's texels look along, as the sine of its elevation: rays lower than this read it. */
const LOWEST_ELEVATION_SINE = 0.02

/** How far the sun may turn from the direction the map was drawn for before it is drawn again, radians. */
const SUN_TURN_RADIANS = 1e-4
/**
 * How far the ground point may move from where the map was drawn, as a share of the lowest layer's height: under a texel
 * (0.7°) of the layer overhead, which the readers correct for (`parallax`). Within the two bounds after it.
 */
const ORIGIN_MOVE_SHARE = 0.005
const LEAST_ORIGIN_MOVE_KILOMETERS = 0.0005
const LARGEST_ORIGIN_MOVE_KILOMETERS = 0.05

const scratchProbe = /*#__PURE__*/ new Vector3()
const scratchReference = /*#__PURE__*/ new Vector3()

/**
 * The sky layers (`earth.skyLayers`: clouds) as seen from the ground under the camera, in every direction, as a texture
 * that the sky's reflections sample (a sea's), so that a layer registered or removed changes no shader but this map's own
 * pass. Reflections read it where their mirror ray meets the lowest layer, so the clouds mirror where they stand. Call
 * `update` every frame: the map is drawn when a layer, its light or the camera's ground changed, and only in a frame that
 * draws something reading it (`radiance`). Layout: SPIKE.md, "Sky layer map".
 *
 * @example
 * ```ts
 * import { SkyLayerMap, type AtmosphereMapView } from '@earthkit/globe/atmosphere'
 * import type { Earth } from '@earthkit/globe'
 * import { Vector3, type PerspectiveCamera } from 'three'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const earth: Earth
 * declare const renderer: WebGPURenderer
 * declare const camera: PerspectiveCamera
 *
 * const map = new SkyLayerMap(new Vector3(6_378_137, 6_378_137, 6_356_752.314245))
 * // Made once: its fields follow the camera (set `altitudeKilometers` as the camera moves) and the sun that lights the layers.
 * const view: AtmosphereMapView = { cameraPositionMeters: camera.position, sunDirection: new Vector3(0, 0, 1), altitudeKilometers: 0.1 }
 *
 * // Each frame: follows the layers the plugins registered, as seen from the ground under the camera. Materials that read
 * // `radiance` draw the map when it changed; an app that samples `map.target` itself draws it after `update`.
 * map.update(renderer, camera, earth.skyLayers, view)
 * map.drawForReader(renderer)
 * map.dispose()
 * ```
 */
export class SkyLayerMap {
  readonly target: RenderTarget
  /** 1 while the map holds the registered layers, 0 without any (the readers then skip it). */
  readonly active: UniformNode<'float', number> = uniform(0)
  /** The point the pass looks from (the ground under the camera), ECEF, kilometres. */
  protected readonly passOrigin: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** The pass's frame: east, north and up at that point, unit, ECEF. */
  protected readonly passEast: UniformNode<'vec3', Vector3> = uniform(new Vector3(1, 0, 0))
  protected readonly passNorth: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 1, 0))
  protected readonly passUp: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 0, 1))
  /** The frame of what the map holds, which the readers use: the pass's, copied once a draw has happened. */
  protected readonly east: UniformNode<'vec3', Vector3> = uniform(new Vector3(1, 0, 0))
  protected readonly north: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 1, 0))
  protected readonly up: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 0, 1))
  /** The ground point of what the map holds, ECEF, kilometres. */
  protected readonly origin: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** One over the radii of the ellipsoid at the lowest layer's height, per kilometre (`parallax` 1), for the readers. */
  protected readonly inverseLayerRadii: UniformNode<'vec3', Vector3> = uniform(new Vector3(1, 1, 1))
  /** 1 when the layers give their height (readers then correct for the parallax), 0 otherwise. */
  protected readonly parallax: UniformNode<'float', number> = uniform(0)
  /** The ellipsoid's semi-axes, kilometres. */
  protected readonly radiiKilometers: Vector3
  protected readonly quad: QuadMesh
  /** The registry and its version the pass was built for. */
  protected builtFor: SkyLayerRegistry | null = null
  protected builtVersion = -1
  /** Whether the pass built for the current layers has compiled (it then draws them). */
  protected built = false
  /** What the map's content was drawn from. */
  protected readonly drawnFrom = new DrawnValues()
  /** Whether this frame's `update` found the map stale: it is drawn when the first reader is (`drawForReader`). */
  protected staleThisFrame = false
  /** What this frame's `update` was given, for the draw a reader asks for. */
  protected frameRenderer: Renderer | null = null
  protected frameCamera: Camera | null = null
  protected frameLayerKilometers: number | null = null
  /** The renderer's state around a draw from within a render (`drawForReader`): the outer render's filters stay out of it. */
  protected readonly rendererState = {} as RendererUtils.RendererState

  /** @param ellipsoidRadiiMeters The ellipsoid's semi-axes (x, y, z). */
  constructor(ellipsoidRadiiMeters: Vector3) {
    this.radiiKilometers = ellipsoidRadiiMeters.clone().divideScalar(LENGTH_UNIT_METERS)
    this.target = new RenderTarget(SKY_LAYER_MAP_SIZE, SKY_LAYER_MAP_SIZE, { depthBuffer: false, format: RGBAFormat, type: HalfFloatType })
    configureMapTexture(this.target.texture, 'skyLayerMap')
    this.quad = createMapQuad('SkyLayerMap', 'Sky layer map', vec4(0, 0, 0, 1))
  }

  protected get material(): NodeMaterial {
    return this.quad.material as NodeMaterial
  }

  /**
   * Follows the registered layers, with the scene's `camera`, as seen from the ground under the camera in `view`. The map
   * is drawn again, unless it already holds them (`SkyLayerDefinition.revision`), when something that reads it is drawn
   * this frame: before it, from within the render. Rebuilds the pass, in the background, after the registry changed. Call
   * once per frame, before the scene renders.
   *
   * @hot
   */
  update(renderer: Renderer, camera: Camera, registry: SkyLayerRegistry | null, view: AtmosphereMapView): void {
    const { cameraPositionMeters, altitudeKilometers } = view

    this.staleThisFrame = false
    if (registry === null || registry.size === 0) {
      this.active.value = 0
      this.drawnFrom.invalidate()

      return
    }

    if (registry !== this.builtFor || registry.version !== this.builtVersion) this.build(registry)

    this.place(cameraPositionMeters, altitudeKilometers)
    const layerKilometers = registry.altitudeKilometers()

    this.staleThisFrame = this.needsDrawing(registry, view, layerKilometers)
    this.frameRenderer = renderer
    this.frameCamera = camera
    this.frameLayerKilometers = layerKilometers
  }

  /**
   * Draws the map now if this frame's `update` found it stale and `renderer` is the one it was given: called by the first
   * reader drawn after each `update` (`radiance`), or by an app that samples `target` itself. True once nothing is left
   * to draw until the next `update`, including while the pass compiles (the map then keeps its last content).
   *
   * @hot
   */
  drawForReader(renderer: Renderer | null): boolean {
    if (!this.staleThisFrame) return true

    const camera = this.frameCamera

    if (renderer !== this.frameRenderer || renderer === null || camera === null) return false

    this.staleThisFrame = false
    const skipped = backgroundDrawsSkipped()
    // Called from within a render: its object filter, MRT or opaque-only setting would leave the quad out.
    const state = RendererUtils.resetRendererState(renderer, this.rendererState)

    try {
      drawMap(renderer, this.target, this.quad, camera)
    } finally {
      RendererUtils.restoreRendererState(renderer, state)
    }

    // Shown once the pass for the current layers has drawn; a change keeps the last ones shown, as they were, until then.
    // A draw skipped while the quad's pipeline compiles for this render's context leaves the map stale.
    if (!this.built || backgroundDrawsSkipped() !== skipped) return true

    const layerKilometers = this.frameLayerKilometers

    this.east.value.copy(this.passEast.value)
    this.north.value.copy(this.passNorth.value)
    this.up.value.copy(this.passUp.value)
    this.origin.value.copy(this.passOrigin.value)
    this.parallax.value = layerKilometers === null ? 0 : 1
    if (layerKilometers !== null) {
      const radii = this.radiiKilometers

      this.inverseLayerRadii.value.set(1 / (radii.x + layerKilometers), 1 / (radii.y + layerKilometers), 1 / (radii.z + layerKilometers))
    }

    this.active.value = 1
    this.drawnFrom.drawn()

    return true
  }

  /** Whether the layers, their light or the ground point differ from what the map holds. @hot */
  protected needsDrawing(registry: SkyLayerRegistry, { sunDirection, lightRevision = 0 }: AtmosphereMapView, layerKilometers: number | null): boolean {
    const { drawnFrom } = this
    const origin = this.passOrigin.value
    const move = Math.min(Math.max(Math.abs(layerKilometers ?? 0) * ORIGIN_MOVE_SHARE, LEAST_ORIGIN_MOVE_KILOMETERS), LARGEST_ORIGIN_MOVE_KILOMETERS)

    drawnFrom.begin()
    drawnFrom.follow(registry.revision())
    drawnFrom.follow(lightRevision)
    drawnFrom.follow(layerKilometers ?? -1)
    drawnFrom.follow(origin.x, move)
    drawnFrom.follow(origin.y, move)
    drawnFrom.follow(origin.z, move)
    drawnFrom.follow(sunDirection.x, SUN_TURN_RADIANS)
    drawnFrom.follow(sunDirection.y, SUN_TURN_RADIANS)
    drawnFrom.follow(sunDirection.z, SUN_TURN_RADIANS)

    return drawnFrom.stale
  }

  /**
   * The layers seen from `positionKilometers` (ECEF) along `direction` (unit, ECEF axes): premultiplied light (rgb) and
   * transmittance (a), to compose over the sky as `sky * a + rgb`. Read it only while `active` is 1. Samples without
   * derivatives, so it may be read in non-uniform control flow. Drawing a material that reads it has the map drawn first,
   * when stale; `readsFor` leaves out the materials whose reading is skipped at run time (a rough surface).
   */
  radiance(positionKilometers: Node<'vec3'>, direction: Node<'vec3'>, readsFor?: (material: Material | null) => boolean): Node<'vec4'> {
    const sample = Fn(() => {
      // Where the ray leaves the ellipsoid at the layer's height (scaled to a unit sphere: the far root, from beneath it),
      // seen from the ground point. Without a height, the ray's own direction.
      const scaledOrigin = positionKilometers.mul(this.inverseLayerRadii).toConst()
      const scaledDirection = direction.mul(this.inverseLayerRadii).toConst()
      const directionSquared = dot(scaledDirection, scaledDirection).toConst()
      const alongRay = dot(scaledOrigin, scaledDirection).toConst()
      const discriminant = alongRay.mul(alongRay).sub(directionSquared.mul(dot(scaledOrigin, scaledOrigin).sub(1)))
      const distanceKilometers = max(
        alongRay
          .negate()
          .add(sqrt(max(discriminant, 0)))
          .div(directionSquared),
        0,
      )
      const towardsLayer = positionKilometers.add(direction.mul(distanceKilometers)).sub(this.origin).normalize()
      const seen = select(this.parallax.greaterThan(0.5), towardsLayer, direction).toConst()
      const local = vec3(seen.dot(this.east), seen.dot(this.north), seen.dot(this.up))

      return texture(this.target.texture, hemiOctahedralCoordinate(local)).level(float(0))
    })() as unknown as Node<'vec4'>

    return new SkyLayerMapReadNode(this, sample, readsFor) as unknown as Node<'vec4'>
  }

  dispose(): void {
    this.target.dispose()
    this.material.dispose()
  }

  /** The pass for the registry's layers: one direction per texel, from the ground point. */
  protected build(registry: SkyLayerRegistry): void {
    this.builtFor = registry
    this.builtVersion = registry.version
    this.built = false
    this.drawnFrom.invalidate()
    const { passEast, passNorth, passUp, passOrigin } = this
    const fragment = Fn(() => {
      const local = hemiOctahedralDirection(uv())
      const direction = normalize(passEast.mul(local.x).add(passNorth.mul(local.y)).add(passUp.mul(local.z))) as unknown as Node<'vec3'>

      return registry.radiance({ positionKilometers: passOrigin as unknown as Node<'vec3'>, direction }) ?? vec4(0, 0, 0, 1)
    })()
    const material = this.material

    material.fragmentNode = fragment
    material.needsUpdate = true
    // Marked again for each build: until it has compiled, the draw is skipped and the last layers stay shown.
    compileInBackground(material, { onReady: () => void (this.built = this.builtFor === registry && this.builtVersion === registry.version) })
  }

  /** Puts the pass's point on the ground under the camera, with its east, north and up. */
  protected place(cameraPositionMeters: Vector3, altitudeKilometers: number): void {
    const camera = scratchProbe.copy(cameraPositionMeters).divideScalar(LENGTH_UNIT_METERS)
    const distance = Math.max(camera.length(), 1e-6)
    const up = this.passUp.value.copy(camera).divideScalar(distance)

    this.passOrigin.value.copy(up).multiplyScalar(Math.max(distance - Math.max(altitudeKilometers, 0), 1))
    scratchReference.set(0, 0, 1)
    if (Math.abs(up.z) > 0.99) scratchReference.set(0, 1, 0)

    const east = this.passEast.value.crossVectors(scratchReference, up).normalize()

    this.passNorth.value.crossVectors(up, east)
  }
}

/** A direction (x, y, z up) to its hemi-octahedral texture coordinate, 0 to 1: a direction below the horizon reads it. */
const hemiOctahedralCoordinate = (direction: Node<'vec3'>): Node<'vec2'> => {
  const z = max(direction.z, 0)
  const folded = direction.xy.div(abs(direction.x).add(abs(direction.y)).add(z).max(1e-6)).toConst()

  return vec2(folded.x.add(folded.y), folded.x.sub(folded.y)).mul(0.5).add(0.5) as unknown as Node<'vec2'>
}

/**
 * A hemi-octahedral texture coordinate, 0 to 1, to its direction (x, y, z up), not normalised: no lower than
 * `LOWEST_ELEVATION_SINE`, so the horizon's texels look just above the ground.
 */
const hemiOctahedralDirection = (coordinate: Node<'vec2'>): Node<'vec3'> => {
  const square = coordinate.mul(2).sub(1).toConst()
  const folded = vec2(square.x.add(square.y), square.x.sub(square.y)).mul(0.5).toConst()
  const z = float(1).sub(abs(folded.x)).sub(abs(folded.y))

  return vec3(folded, max(z, LOWEST_ELEVATION_SINE)) as unknown as Node<'vec3'>
}

/**
 * A read of the sky layer map: `sample`, and before each render's first object drawn with it (whose material `readsFor`
 * accepts), the map drawn if stale (`SkyLayerMap.drawForReader`).
 */
class SkyLayerMapReadNode extends Node {
  constructor(
    readonly map: SkyLayerMap,
    readonly sample: Node<'vec4'>,
    readonly readsFor: ((material: Material | null) => boolean) | undefined,
  ) {
    super('vec4')
    // Per render, not per frame: three counts frames in its own animation loop, and an app may update and render several times in one.
    this.updateBeforeType = NodeUpdateType.RENDER
  }

  override setup(): Node {
    return this.sample as unknown as Node
  }

  /** False when this object neither drew the map nor needed to (a matte material, another renderer): the next one drawn with it asks again. @hot */
  override updateBefore(frame: NodeFrame): boolean {
    if (this.readsFor !== undefined && !this.readsFor(frame.material as Material | null)) return false

    return this.map.drawForReader(frame.renderer as Renderer | null)
  }
}
