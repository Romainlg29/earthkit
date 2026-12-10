import { HalfFloatType, LinearFilter, NoColorSpace, RenderTarget, RGBAFormat, Vector3, type Camera } from 'three'
import { abs, dot, float, Fn, max, normalize, select, sqrt, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { NodeMaterial, QuadMesh, type ArrayCamera, type Node, type Renderer, type UniformNode } from 'three/webgpu'

import { compileInBackground } from '../core/backgroundCompilation.js'
import type { SkyLayerRegistry } from '../plugins/skyLayers.js'
import { LENGTH_UNIT_METERS } from './AtmosphereModel.js'
import { fullScreenTriangleVertex } from './fullScreenPass.js'

/** Texels across the sky layer map (`SkyLayerMap`), which holds the upper hemisphere. */
export const SKY_LAYER_MAP_SIZE = 256
/** The lowest direction the map's texels look along, as the sine of its elevation: rays lower than this read it. */
const LOWEST_ELEVATION_SINE = 0.02

const scratchProbe = /*#__PURE__*/ new Vector3()
const scratchReference = /*#__PURE__*/ new Vector3()

/**
 * The sky layers (`earth.skyLayers`: clouds) as seen from the ground under the camera, in every direction, as a texture
 * that the sky's reflections sample (a sea's), so that a layer registered or removed changes no shader but this map's own
 * pass (compiled in the background, the map keeping its last content meanwhile). Redrawn every frame while layers are
 * registered (`update`), so they move with the wind and the sun.
 *
 * A hemi-octahedral map of the upper hemisphere in the frame of the ground point (up its vertical), without a seam. Each
 * texel holds the layers' premultiplied light (rgb) and transmittance (a) along its direction, from that point. A
 * reflection elsewhere reads it where its mirror ray meets the lowest layer's height (`SkyLayerDefinition.altitudeMeters`),
 * seen from the ground point, so the clouds mirror where they stand; without a height, along its own direction. Rays
 * that look below the point's horizon read the horizon.
 *
 * @example
 * ```ts
 * import { SkyLayerMap } from '@earthkit/globe/atmosphere'
 * import type { Earth } from '@earthkit/globe'
 * import { Vector3, type PerspectiveCamera } from 'three'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const earth: Earth
 * declare const renderer: WebGPURenderer
 * declare const camera: PerspectiveCamera
 *
 * const map = new SkyLayerMap(new Vector3(6_378_137, 6_378_137, 6_356_752.314245))
 * // Each frame: redraw the layers the plugins registered, as seen from the ground under the camera.
 * map.update(renderer, camera, earth.skyLayers, camera.position, 0.1)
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

  /** @param ellipsoidRadiiMeters The ellipsoid's semi-axes (x, y, z). */
  constructor(ellipsoidRadiiMeters: Vector3) {
    this.radiiKilometers = ellipsoidRadiiMeters.clone().divideScalar(LENGTH_UNIT_METERS)
    this.target = new RenderTarget(SKY_LAYER_MAP_SIZE, SKY_LAYER_MAP_SIZE, { depthBuffer: false, format: RGBAFormat, type: HalfFloatType })
    const map = this.target.texture

    map.name = 'skyLayerMap'
    map.minFilter = LinearFilter
    map.magFilter = LinearFilter
    map.colorSpace = NoColorSpace
    map.generateMipmaps = false
    const material = new NodeMaterial()

    material.name = 'SkyLayerMap'
    material.fragmentNode = vec4(0, 0, 0, 1)
    // Drawn with the scene's camera (`update`), so the layers' nodes that follow the rendered camera see that one: the
    // vertices fill the target whatever the camera.
    material.vertexNode = fullScreenTriangleVertex
    this.quad = new QuadMesh(material)
    this.quad.frustumCulled = false
    this.quad.layers.enableAll()
    this.quad.name = 'Sky layer map'
  }

  protected get material(): NodeMaterial {
    return this.quad.material as NodeMaterial
  }

  /**
   * Draws the registered layers, with the scene's `camera`, as seen from the ground under the camera at `cameraPositionMeters` (ECEF), which is
   * `altitudeKilometers` above it. Rebuilds the pass, in the background, after the registry changed. Call once per
   * frame, before the scene renders.
   */
  update(renderer: Renderer, camera: Camera, registry: SkyLayerRegistry | null, cameraPositionMeters: Vector3, altitudeKilometers: number): void {
    if (registry === null || registry.size === 0) {
      this.active.value = 0

      return
    }

    if (registry !== this.builtFor || registry.version !== this.builtVersion) this.build(registry)

    this.place(cameraPositionMeters, altitudeKilometers)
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

    // Shown once the pass for the current layers has drawn; a change keeps the last ones shown, as they were, until then.
    if (this.built) {
      this.east.value.copy(this.passEast.value)
      this.north.value.copy(this.passNorth.value)
      this.up.value.copy(this.passUp.value)
      this.origin.value.copy(this.passOrigin.value)
      const layerKilometers = registry.altitudeKilometers()

      this.parallax.value = layerKilometers === null ? 0 : 1
      if (layerKilometers !== null) {
        const radii = this.radiiKilometers

        this.inverseLayerRadii.value.set(1 / (radii.x + layerKilometers), 1 / (radii.y + layerKilometers), 1 / (radii.z + layerKilometers))
      }

      this.active.value = 1
    }
  }

  /**
   * The layers seen from `positionKilometers` (ECEF) along `direction` (unit, ECEF axes): premultiplied light (rgb) and
   * transmittance (a), to compose over the sky as `sky * a + rgb`. Read it only while `active` is 1. Samples without
   * derivatives, so it may be read in non-uniform control flow.
   */
  radiance(positionKilometers: Node<'vec3'>, direction: Node<'vec3'>): Node<'vec4'> {
    return Fn(() => {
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
