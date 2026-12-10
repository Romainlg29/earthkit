import { HalfFloatType, LinearFilter, NoColorSpace, RenderTarget, RGBAFormat, Vector3, type Camera, type Texture } from 'three'
import { clamp, float, floor, Fn, fract, max, min, mix, mrt, screenUV, select, sqrt, struct, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { NodeMaterial, QuadMesh, type Node, type Renderer, type UniformNode } from 'three/webgpu'

import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection } from '../core/screenNodes.js'
import type { AerialPerspectiveNodes, AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'

/** Cells across and down the screen, and depth slices. Hillaire 2020 uses 32 × 32 × 32. */
export const AERIAL_PERSPECTIVE_VOLUME_CELLS = 32
/**
 * Depth slices of an `AerialPerspectiveVolume`, spaced quadratically out to `AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS`.
 */
export const AERIAL_PERSPECTIVE_VOLUME_SLICES = 32
/** Distance of the farthest slice, in kilometres. Points farther away get the exact lookup. */
export const AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS = 256

const cameraPositionScratch = /*#__PURE__*/ new Vector3()
const atmospherePositionScratch = /*#__PURE__*/ new Vector3()
const AerialPerspectiveStruct = /*#__PURE__*/ struct({ radiance: 'vec3', transmittance: 'vec3' }, 'AerialPerspectiveVolumeTexel')

/**
 * The air between a camera and the scene, precomputed on a coarse grid (Hillaire 2020, "A Scalable and
 * Production Ready Sky and Atmosphere Rendering Technique", §5.4): 32 × 32 cells across the screen, each with 32
 * depth slices spaced quadratically out to `AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS`, holding the light scattered
 * in and the transmittance. Filling it costs 32 768 evaluations of the model, where the full-screen pass would make
 * one per pixel; each pixel then reads four filtered taps instead of the model's lookups and coordinate maths.
 *
 * The slices are laid side by side in one 2D texture per quantity (1024 × 32, half floats), filled in one draw with
 * two outputs, so WebGL2 and WebGPU fill and read it the same way. It is refilled once per frame for the camera
 * (`update`), from `AtmosphereContext.getAerialPerspective`, so the model, the ellipsoid mapping and the sun are the
 * same as the exact path's. Only perspective cameras.
 *
 * @example
 * ```ts
 * import { AerialPerspectiveVolume } from '@earthkit/globe/atmosphere'
 * import type { Atmosphere } from '@earthkit/globe'
 * import type { PerspectiveCamera } from 'three'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const atmosphere: Atmosphere
 * declare const renderer: WebGPURenderer
 * declare const camera: PerspectiveCamera
 *
 * const volume = new AerialPerspectiveVolume(atmosphere.context, camera)
 * // Each frame, before the scene draws: refill the grid for this camera.
 * volume.update(renderer, 1)
 * volume.dispose()
 * ```
 */
export class AerialPerspectiveVolume {
  readonly context: AtmosphereContext
  readonly camera: Camera
  readonly target: RenderTarget
  protected readonly quad: QuadMesh
  protected readonly cameraNodes: AtmosphereCameraNodes
  /**
   * 1 when the volume holds this frame's haze, 0 when its fill was skipped (camera too high): readers then take the exact
   * lookup, so geometry near a high camera (a satellite model) never reads an empty or stale volume.
   */
  readonly filled: UniformNode<'float', number> = uniform(0)
  /** The frame the volume was last filled in, so that several readers fill it once. */
  protected lastFrame = -1

  constructor(context: AtmosphereContext, camera: Camera) {
    this.context = context
    this.camera = camera
    const width = AERIAL_PERSPECTIVE_VOLUME_CELLS * AERIAL_PERSPECTIVE_VOLUME_SLICES

    this.target = new RenderTarget(width, AERIAL_PERSPECTIVE_VOLUME_CELLS, { depthBuffer: false, format: RGBAFormat, type: HalfFloatType, count: 2 })
    const [radiance, transmittance] = this.target.textures as [Texture, Texture]

    for (const [texture, name] of [
      [radiance, 'aerialPerspectiveRadiance'],
      [transmittance, 'aerialPerspectiveTransmittance'],
    ] as const) {
      texture.name = name
      texture.minFilter = LinearFilter
      texture.magFilter = LinearFilter
      texture.colorSpace = NoColorSpace
      texture.generateMipmaps = false
    }

    this.cameraNodes = context.createCameraNodes(camera)
    this.quad = new QuadMesh(this.createFillMaterial())
    this.quad.name = 'Aerial perspective volume'
  }

  /** The radiance texture: slices side by side, `AERIAL_PERSPECTIVE_VOLUME_CELLS` texels wide each. */
  get radianceTexture(): Texture {
    return this.target.textures[0]!
  }

  get transmittanceTexture(): Texture {
    return this.target.textures[1]!
  }

  /**
   * Fills the volume for the camera as it is now, once per `frameId`. Skipped while the camera is too high for any
   * point to fall inside the range, where every pixel takes the exact lookup anyway.
   */
  update(renderer: Renderer, frameId: number): void {
    if (frameId === this.lastFrame) return

    this.lastFrame = frameId
    this.camera.updateMatrixWorld()
    cameraPositionScratch.setFromMatrixPosition(this.camera.matrixWorld)
    const altitudeKilometers =
      this.context.toAtmosphereFrameKilometers(cameraPositionScratch, atmospherePositionScratch).length() - this.context.model.bottomRadiusKilometers

    // The highest summits are under 9 km.
    if (altitudeKilometers > AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS + 10) {
      this.filled.value = 0

      return
    }

    this.filled.value = 1
    const previousTarget = renderer.getRenderTarget()
    const previousCubeFace = renderer.getActiveCubeFace()
    const previousMipmapLevel = renderer.getActiveMipmapLevel()
    const previousAutoClear = renderer.autoClear

    // Every texel is written: no clear needed.
    renderer.autoClear = false
    try {
      renderer.setRenderTarget(this.target)
      this.quad.render(renderer)
    } finally {
      renderer.autoClear = previousAutoClear
      renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel)
    }
  }

  /**
   * The air between the camera and the point `distanceKilometers` along the pixel at `screenPosition` (screen UV, as
   * `uv()` in a full-screen pass). Valid up to `AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS`; take the exact lookup
   * beyond. Samples without derivatives, so it may be called in non-uniform control flow.
   */
  sample(screenPosition: Node<'vec2'>, distanceKilometers: Node<'float'>): AerialPerspectiveNodes {
    const cells = AERIAL_PERSPECTIVE_VOLUME_CELLS
    const slices = AERIAL_PERSPECTIVE_VOLUME_SLICES
    // Continuous slice index: slice i lies at range × ((i + 1) / slices)², and -1 is the camera itself.
    const slice = clamp(sqrt(max(distanceKilometers, 0).div(AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS)).mul(slices).sub(1), -1, slices - 1).toConst()
    const lower = min(floor(slice), slices - 2).toConst()
    const blend = slice.sub(lower).toConst()
    // Keep inside the outer cell centres, so that filtering never reaches into the neighbouring slice.
    const cell = clamp(screenPosition, vec2(0.5 / cells), vec2(1 - 0.5 / cells)).toConst()
    const at = (index: Node<'float'>) => vec2(index.add(cell.x).div(slices), cell.y)
    const lowerIndex = max(lower, 0)
    const lowerRadiance = texture(this.radianceTexture, at(lowerIndex)).level(float(0)).rgb
    const lowerTransmittance = texture(this.transmittanceTexture, at(lowerIndex)).level(float(0)).rgb
    const upperRadiance = texture(this.radianceTexture, at(lower.add(1))).level(float(0)).rgb
    const upperTransmittance = texture(this.transmittanceTexture, at(lower.add(1))).level(float(0)).rgb
    const atCamera = lower.lessThan(0)

    return {
      radiance: mix(select(atCamera, vec3(0), lowerRadiance), upperRadiance, blend),
      transmittance: mix(select(atCamera, vec3(1), lowerTransmittance), upperTransmittance, blend),
    }
  }

  dispose(): void {
    this.target.dispose()
    const material = this.quad.material as NodeMaterial

    material.dispose()
  }

  protected createFillMaterial(): NodeMaterial {
    const camera = this.camera
    const slices = AERIAL_PERSPECTIVE_VOLUME_SLICES
    const { projectionMatrixInverse, worldMatrix } = createScreenCameraNodes(camera)
    // A multiple-render-target output must be the material's fragment node itself: the evaluation returns a struct,
    // held in a variable, read twice (as AtmosphereTextures does).
    const evaluation = Fn(() => {
      const slice = floor(screenUV.x.mul(slices)).toConst()
      const cell = vec2(fract(screenUV.x.mul(slices)), screenUV.y).toConst()
      const distance = float(AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS).mul(slice.add(1).div(slices).pow(2))
      const worldDirection = viewToWorldDirection(screenViewDirection(cell, projectionMatrixInverse), worldMatrix)
      const between = this.context.getAerialPerspective(this.cameraNodes, worldDirection, distance)

      return AerialPerspectiveStruct(between.radiance, between.transmittance)
    })() as unknown as { toVar(name: string): { get(member: 'radiance' | 'transmittance'): Node<'vec3'> } }
    const between = evaluation.toVar('aerialPerspective')
    const material = new NodeMaterial()

    material.name = 'Aerial perspective volume'
    material.fragmentNode = mrt({
      aerialPerspectiveRadiance: vec4(between.get('radiance'), 1),
      aerialPerspectiveTransmittance: vec4(between.get('transmittance'), 1),
    }) as unknown as Node

    return material
  }
}
