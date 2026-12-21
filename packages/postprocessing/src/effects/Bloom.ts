import type { RenderPassInputs } from '@earthkit/globe/plugin'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { rtt, toneMappingExposure, uniform, vec4 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { ScreenEffect, type ScreenEffectOptions } from '../ScreenEffect.js'

/** What a `Bloom` can change while it runs (`setSettings`); a setting left out keeps its value. */
export interface BloomSettings {
  /** How much light the glow adds: 0 none, 1 as much as the bright pixels themselves. Default: 0.3. */
  strength?: number
  /** How far the glow spreads, 0 (tight) to 1 (wide). Default: 0.4. */
  radius?: number
  /**
   * Brightness after exposure (1 is white on screen) above which pixels glow. Measured after the exposure, so the same
   * pixels glow at noon and at dusk. Default: 1.
   */
  threshold?: number
}

/**
 * The options of a `Bloom`: its settings, and the name, order and `active` every screen effect takes.
 */
export interface BloomOptions extends ScreenEffectOptions, BloomSettings {}

/** The settings a `Bloom` starts from. */
export const BLOOM_DEFAULTS: Readonly<Required<BloomSettings>> = { strength: 0.3, radius: 0.4, threshold: 1 }

/**
 * Light spilling around bright pixels (the sun, its glints on the sea, lit windows at night), in the `radiance` stage on
 * linear HDR colour (three's `BloomNode`). It renders the stage's colour to a half-float target once, then blurs the bright
 * part at five sizes: a few fullscreen passes, the costliest of the effects on a phone. Its settings are uniforms: changing
 * them rebuilds nothing, except a strength reaching or leaving 0, which adds or drops the pass.
 *
 * @example
 * import { Bloom } from '@earthkit/postprocessing'
 *
 * earth.addPlugin(new Bloom({ strength: 0.4 }))
 */
export class Bloom extends ScreenEffect {
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 0. */
  readonly strength: UniformNode<'float', number>
  readonly radius: UniformNode<'float', number>
  readonly threshold: UniformNode<'float', number>

  constructor({ strength = BLOOM_DEFAULTS.strength, radius = BLOOM_DEFAULTS.radius, threshold = BLOOM_DEFAULTS.threshold, ...options }: BloomOptions = {}) {
    super({ name: 'bloom', stage: 'radiance' }, options)
    this.strength = uniform(strength)
    this.radius = uniform(radius)
    this.threshold = uniform(threshold)
  }

  /** A strength of 0 adds nothing (the output is the input exactly), so the pass is dropped. A negative strength keeps it. */
  protected override wantsPass(): boolean {
    return super.wantsPass() && this.strength.value !== 0 && !Number.isNaN(this.strength.value)
  }

  /** Changes the settings given, leaving the others. */
  setSettings({ strength, radius, threshold }: BloomSettings): void {
    if (strength !== undefined) this.strength.value = strength

    if (radius !== undefined) this.radius.value = radius

    if (threshold !== undefined) this.threshold.value = threshold

    this.changed()
  }

  protected build({ color, disposeOnRebuild }: RenderPassInputs): Node {
    // One texture for both the glow and the picture, so the stage before (the atmosphere) runs once per pixel, not once
    // per read. Its half-float target (rtt's default) keeps the HDR highlights the glow comes from.
    const scene = rtt(color, null, null, { depthBuffer: false })

    disposeOnRebuild(scene)
    // In exposed units, so the threshold means the same at every exposure; back to scene units after.
    const exposure = toneMappingExposure as unknown as Node<'float'>
    const glow = bloom(scene.mul(exposure), this.strength, this.radius, this.threshold)

    disposeOnRebuild(glow)

    return vec4(scene.rgb.add(glow.rgb.div(exposure)), scene.a) as unknown as Node
  }
}
