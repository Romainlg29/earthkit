import type { RenderPassInputs } from '@earthkit/globe/plugin'
import { luminance, max, mix, uniform, vec3, vec4 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { ScreenEffect, type ScreenEffectOptions } from '../ScreenEffect.js'

/** What a `ColorGrading` can change while it runs (`setSettings`); a setting left out keeps its value. */
export interface ColorGradingSettings {
  /** Scales the brightness: 1 leaves it, 1.1 is 10 % brighter. Default: 1. */
  brightness?: number
  /** Stretches the tones away from mid grey (over 1) or towards it (under 1). Default: 1. */
  contrast?: number
  /** 0 is grey, 1 leaves the colours, over 1 makes them more vivid. Default: 1. */
  saturation?: number
}

/**
 * The options of a `ColorGrading`: its settings, and the name, order and `active` every screen effect takes.
 */
export interface ColorGradingOptions extends ScreenEffectOptions, ColorGradingSettings {}

/** The settings a `ColorGrading` starts from: the picture as it is. */
export const COLOR_GRADING_DEFAULTS: Readonly<Required<ColorGradingSettings>> = { brightness: 1, contrast: 1, saturation: 1 }

/**
 * Brightness, contrast and saturation on the tone-mapped picture (`display` stage), so the look holds at every exposure.
 * Its settings are uniforms: changing them rebuilds nothing, except all three reaching or leaving 1, which drops or adds
 * the pass (at 1, 1, 1 the picture is left as it is).
 *
 * @example
 * import { ColorGrading } from '@earthkit/postprocessing'
 *
 * earth.addPlugin(new ColorGrading({ contrast: 1.05, saturation: 1.15 }))
 */
export class ColorGrading extends ScreenEffect {
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly brightness: UniformNode<'float', number>
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly contrast: UniformNode<'float', number>
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly saturation: UniformNode<'float', number>

  constructor({
    brightness = COLOR_GRADING_DEFAULTS.brightness,
    contrast = COLOR_GRADING_DEFAULTS.contrast,
    saturation = COLOR_GRADING_DEFAULTS.saturation,
    ...options
  }: ColorGradingOptions = {}) {
    super({ name: 'color-grading', stage: 'display' }, options)
    this.brightness = uniform(brightness)
    this.contrast = uniform(contrast)
    this.saturation = uniform(saturation)
  }

  /** At a brightness, contrast and saturation of 1 the picture is left as it is, so the pass is dropped. */
  protected override wantsPass(): boolean {
    return super.wantsPass() && (this.brightness.value !== 1 || this.contrast.value !== 1 || this.saturation.value !== 1)
  }

  /** Changes the settings given, leaving the others. */
  setSettings({ brightness, contrast, saturation }: ColorGradingSettings): void {
    if (brightness !== undefined) this.brightness.value = brightness

    if (contrast !== undefined) this.contrast.value = contrast

    if (saturation !== undefined) this.saturation.value = saturation

    this.changed()
  }

  protected build({ color }: RenderPassInputs): Node {
    const bright = color.rgb.mul(this.brightness)
    const contrasted = bright.sub(0.5).mul(this.contrast).add(0.5)
    const graded = mix(vec3(luminance(contrasted)), contrasted, this.saturation)

    return vec4(max(graded, vec3(0)), color.a) as unknown as Node
  }
}
