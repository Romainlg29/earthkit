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
  /** Targets of passes before FXAA that follow the scale (`followsScale`), with the scale last given them. */
  protected readonly passTargets = new WeakMap<object, number>()

  /** Sizes `scenePass` from now on, giving the one before back its own scale. */
  setScenePass(scenePass: PassNode | null, scale: number): void {
    if (this.scenePass !== scenePass) {
      this.releaseScenePass()
      this.scenePass = scenePass
    }

    this.scaleScenePass(scale)
  }

  /** Gives the scene pass `scale` times its own scale (an app's own), which it gets back at 1. */
  scaleScenePass(scale: number): void {
    const scenePass = this.scenePass

    if (scenePass === null || (scale === 1 && this.scenePassOwnScale === null)) return

    this.scenePassOwnScale ??= scenePass.getResolutionScale()
    scenePass.setResolutionScale(this.scenePassOwnScale * scale)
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
    if (compositeTarget !== null && this.followsScale(compositeTarget)) this.scaleTarget(compositeTarget, scale)

    for (let index = 0; index < resources.length; index++) {
      const resource = resources[index]!

      if (resource instanceof TranslucentPassNode) (resource as unknown as ScalableTarget).setResolutionScale(scale)
      else if (this.followsScale(resource)) this.scaleTarget(resource as unknown as ScalableTarget, scale)
    }
  }

  protected scaleTarget(target: ScalableTarget, scale: number): void {
    target.setResolutionScale(scale)
    this.passTargets.set(target, scale)
  }

  /**
   * Whether a pass's resource is a target sized from the canvas at full resolution (`rtt(color)`: Bloom's, the lens
   * droplets' copy of the stage, a texture handed to FXAA), read by UV, which then follows the scale. One at a scale of its
   * own (the clouds') keeps it, and so does one whose pass changed its scale since (it no longer has the one last given).
   */
  protected followsScale(resource: object): boolean {
    const current = isAutoResizedTarget(resource) ? (resource as { getResolutionScale?: () => number }).getResolutionScale?.() : undefined
    const given = this.passTargets.get(resource)

    if (given === undefined) return current === 1

    if (current === given) return true

    this.passTargets.delete(resource)

    return false
  }
}
