import type { PassNode } from 'three/webgpu'

import type { RenderPassResource } from '../plugins/renderPasses.js'
import { TranslucentPassNode } from './TranslucentPass.js'
import { isAutoResizedTarget, type ScalableTarget } from './renderPipelineNodes.js'

/**
 * What an `EarthRenderPipeline`'s render scale sizes: the scene pass, whose own scale it gives back, and the targets of an
 * output drawn at the scene pass's size. See "Automatic render scale" in SPIKE.md.
 *
 * @internal
 */
export class RenderScaleTargets {
  /** The scene pass `attach` was given; null for `attachInputs`. */
  protected scenePass: PassNode | null = null
  /** The scene pass's own scale before it was changed, given back by `releaseScenePass`; null while unchanged. */
  protected scenePassOwnScale: number | null = null
  /** FXAA's input by FXAA's output: the composite's target. */
  protected readonly compositeTargets = new WeakMap<object, ScalableTarget>()
  /** Targets of passes before FXAA that follow the scale (`followsScale`). */
  protected readonly passTargets = new WeakSet<object>()

  /** Sizes `scenePass` from now on, giving the one before back its own scale. */
  setScenePass(scenePass: PassNode | null, scale: number): void {
    if (this.scenePass !== scenePass) {
      this.releaseScenePass()
      this.scenePass = scenePass
    }

    this.scaleScenePass(scale)
  }

  /** Gives the scene pass `scale`; at 1 a pass never changed keeps the scale it has (an app's own), one changed gets it back. */
  scaleScenePass(scale: number): void {
    const scenePass = this.scenePass

    if (scenePass === null || (scale === 1 && this.scenePassOwnScale === null)) return

    this.scenePassOwnScale ??= scenePass.getResolutionScale()
    scenePass.setResolutionScale(scale === 1 ? this.scenePassOwnScale : scale)
    if (scale === 1) this.scenePassOwnScale = null
  }

  /** Gives the scene pass back the scale it had before it was changed, and stops sizing it. */
  releaseScenePass(): void {
    if (this.scenePassOwnScale !== null) this.scenePass?.setResolutionScale(this.scenePassOwnScale)

    this.scenePassOwnScale = null
    this.scenePass = null
  }

  /** Records FXAA's input, when the render scale can size it. */
  addCompositeTarget(fxaaOutput: object, target: ScalableTarget | null): void {
    if (target !== null) this.compositeTargets.set(fxaaOutput, target)
  }

  /** FXAA's input, by FXAA's output in a build. */
  compositeTargetOf(fxaaOutput: object | undefined): ScalableTarget | null {
    return fxaaOutput === undefined ? null : (this.compositeTargets.get(fxaaOutput) ?? null)
  }

  /**
   * Sizes the composite's target, the translucent pass and the passes' canvas-sized targets of an output: drawn at the scene
   * pass's size, they cost what the scale saves, and FXAA scales the picture up once.
   */
  scaleOutput(compositeTarget: ScalableTarget | null, resources: readonly RenderPassResource[], scale: number): void {
    compositeTarget?.setResolutionScale(scale)
    for (let index = 0; index < resources.length; index++) {
      const resource = resources[index]!

      if (resource instanceof TranslucentPassNode || this.followsScale(resource)) (resource as unknown as ScalableTarget).setResolutionScale(scale)
    }
  }

  /**
   * Whether a pass's resource is a target sized from the canvas at full resolution (`rtt(color)`: Bloom's, the lens
   * droplets' copy of the stage), read by UV, which then follows the scale. One at a scale of its own (the clouds') keeps it.
   */
  protected followsScale(resource: RenderPassResource): boolean {
    if (this.passTargets.has(resource)) return true

    if (!isAutoResizedTarget(resource) || (resource as { getResolutionScale?: () => number }).getResolutionScale?.() !== 1) return false

    this.passTargets.add(resource)

    return true
  }
}
