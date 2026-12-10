import type { RenderPassInputs } from '@earthkit/globe/plugin'
import { screenUV, smoothstep, uniform, vec4 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { ScreenEffect, type ScreenEffectOptions } from '../ScreenEffect.js'

/** What a `Vignette` can change while it runs (`setSettings`); a setting left out keeps its value. */
export interface VignetteSettings {
  /** How dark the corners get: 0 leaves them, 1 makes them black. Default: 0.5. */
  strength?: number
  /** Where the darkening starts, from the centre (0) to the corners (1). Default: 0.35. */
  start?: number
}

/**
 * The options of a `Vignette`: its settings, and the name, order and `active` every screen effect takes.
 */
export interface VignetteOptions extends ScreenEffectOptions, VignetteSettings {}

/** The settings a `Vignette` starts from. */
export const VIGNETTE_DEFAULTS: Readonly<Required<VignetteSettings>> = { strength: 0.5, start: 0.35 }

/**
 * Darkens the corners of the picture, in the `display` stage (tone-mapped colour, before FXAA). Its settings are uniforms:
 * changing them rebuilds nothing, except a strength reaching or leaving 0, which adds or drops the pass.
 *
 * @example
 * import { Vignette } from '@earthkit/postprocessing'
 *
 * earth.addPlugin(new Vignette({ strength: 0.4 }))
 */
export class Vignette extends ScreenEffect {
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 0. */
  readonly strength: UniformNode<'float', number>
  readonly start: UniformNode<'float', number>

  constructor({ strength = VIGNETTE_DEFAULTS.strength, start = VIGNETTE_DEFAULTS.start, ...options }: VignetteOptions = {}) {
    super({ name: 'vignette', stage: 'display' }, options)
    this.strength = uniform(strength)
    this.start = uniform(start)
  }

  /** A strength of 0 adds nothing (the output is the input exactly), so the pass is dropped. A negative strength keeps it. */
  protected override wantsPass(): boolean {
    return super.wantsPass() && this.strength.value !== 0 && !Number.isNaN(this.strength.value)
  }

  /** Changes the settings given, leaving the others. */
  setSettings({ strength, start }: VignetteSettings): void {
    if (strength !== undefined) this.strength.value = strength

    if (start !== undefined) this.start.value = start

    this.changed()
  }

  protected build({ color }: RenderPassInputs): Node {
    const distance = screenUV.sub(0.5).length().mul(Math.SQRT2) // 0 at the centre, 1 in the corners
    const darkening = smoothstep(this.start, 1, distance).mul(this.strength).oneMinus()

    return vec4(color.rgb.mul(darkening), color.a) as unknown as Node
  }
}
