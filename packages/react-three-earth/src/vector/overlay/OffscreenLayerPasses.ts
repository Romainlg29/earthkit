import { Color, HalfFloatType, LinearFilter, LinearSRGBColorSpace, type Mesh, type OrthographicCamera, RenderTarget, Scene } from 'three'
import { texture } from 'three/tsl'
import type { WebGPURenderer } from 'three/webgpu'

import type { CustomLayerType, PlacedMesh } from '../mapStyleOverlaySupport.js'

/** The meshes of one offscreen layer group in a region, drawn into the layer target together. */
interface OffscreenPass {
  type: CustomLayerType
  layerId: string
  meshes: Mesh[]
}

/** One pass per offscreen layer group (its render orders share `group * 10_000`; a custom layer has a group of its own). */
const collectPasses = (placed: readonly PlacedMesh[]): Array<[number, OffscreenPass]> => {
  const passes = new Map<number, OffscreenPass>()

  for (const { mesh, renderOrder, offscreen, layerId = '' } of placed) {
    if (offscreen === null) continue

    const group = Math.floor(renderOrder / 10_000)
    let pass = passes.get(group)

    if (pass === undefined) passes.set(group, (pass = { type: offscreen, layerId, meshes: [] }))

    pass.meshes.push(mesh)
  }

  return [...passes].sort(([first], [second]) => first - second)
}

/**
 * Draws a region scene in passes split at each offscreen custom layer (heatmaps, plugins' offscreen types): what is
 * below it into the scratch, the layer into the layer target (maximum or additive blending), then the target
 * composited over the scratch; and so on.
 *
 * @internal
 */
export class OffscreenLayerPasses {
  /** Where offscreen layers draw before they are composited (one per overlay, region-sized). */
  protected layerTarget: RenderTarget | null = null

  protected readonly placeholderLayerTarget = new RenderTarget(1, 1)

  /** The layer target's texture, as composite materials read it. */
  readonly layerTexture = texture(this.placeholderLayerTarget.texture)

  protected readonly layerScene = new Scene()

  protected readonly compositeScene = new Scene()

  protected readonly clearColor = new Color()

  protected clearAlpha = 1

  constructor(
    protected readonly scene: Scene,
    protected readonly camera: OrthographicCamera,
  ) {}

  /** Draws the region scene and the `placed` offscreen meshes into `scratch`, for a region at `level`. */
  render(renderer: WebGPURenderer, scratch: RenderTarget, placed: readonly PlacedMesh[], level: number): void {
    const passes = collectPasses(placed)
    const autoClear = renderer.autoClear

    renderer.getClearColor(this.clearColor)
    this.clearAlpha = renderer.getClearAlpha()

    try {
      renderer.autoClear = true
      for (const [group, pass] of passes) {
        this.renderBelow(renderer, scratch, group * 10_000)
        this.renderPass(renderer, scratch, pass, level)
      }

      this.renderBelow(renderer, scratch, Infinity)
    } finally {
      renderer.autoClear = autoClear
      renderer.setClearColor(this.clearColor, this.clearAlpha)
      for (const child of this.scene.children) {
        child.visible = true
        delete child.userData.drawn
      }

      this.layerScene.clear()
      this.compositeScene.clear()
    }
  }

  /** Draws the scene's meshes below `limit` not drawn yet into the scratch; later passes draw over the first. */
  protected renderBelow(renderer: WebGPURenderer, scratch: RenderTarget, limit: number): void {
    const { scene } = this

    for (const child of scene.children) child.visible = child.renderOrder < limit && child.userData.drawn !== true

    renderer.setRenderTarget(scratch)
    renderer.render(scene, this.camera)
    for (const child of scene.children) if (child.visible) child.userData.drawn = true

    renderer.autoClear = false
  }

  /** Draws one offscreen layer into the layer target, then composites it over the scratch. */
  protected renderPass(renderer: WebGPURenderer, scratch: RenderTarget, pass: OffscreenPass, level: number): void {
    const { type, layerId, meshes } = pass
    const layerTarget = this.getLayerTarget(scratch.width)
    const composite = type.composite!

    this.layerScene.clear()
    for (const mesh of meshes) this.layerScene.add(mesh)

    renderer.setRenderTarget(layerTarget)
    renderer.setClearColor(0x000000, 0)
    renderer.clear()
    renderer.render(this.layerScene, this.camera)
    renderer.setClearColor(this.clearColor, this.clearAlpha)
    this.compositeScene.clear()
    type.prepareComposite?.(composite, layerId, level)
    this.compositeScene.add(composite)
    renderer.setRenderTarget(scratch)
    renderer.render(this.compositeScene, this.camera)
  }

  /** The offscreen layers' target: linear, half float (sums and maxima above 1 stay exact), no multisampling. */
  protected getLayerTarget(resolution: number): RenderTarget {
    if (this.layerTarget?.width === resolution) return this.layerTarget

    this.layerTarget?.dispose()
    this.placeholderLayerTarget.dispose()
    this.layerTarget = new RenderTarget(resolution, resolution, {
      type: HalfFloatType,
      colorSpace: LinearSRGBColorSpace,
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    })
    this.layerTarget.texture.name = 'MapStyleLayerTarget'
    this.layerTexture.value = this.layerTarget.texture

    return this.layerTarget
  }

  dispose(): void {
    this.layerTarget?.dispose()
    this.placeholderLayerTarget.dispose()
  }
}
