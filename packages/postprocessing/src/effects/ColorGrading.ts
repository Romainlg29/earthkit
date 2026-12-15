import type { RenderPassInputs } from '@earthkit/globe/plugin'
import { luminance, max, mix, pow, uniform, vec3, vec4 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { ScreenEffect, type ScreenEffectOptions } from '../ScreenEffect.js'

/** What a `ColorGrading` can change while it runs (`setSettings`); a setting left out keeps its value. */
export interface ColorGradingSettings {
  /** Scales the brightness: 1 leaves it, 1.1 is 10 % brighter. Default: 1. */
  brightness?: number
  /**
   * Raises each channel of the display colour to this power: over 1 deepens the mid tones and gives the picture more
   * punch (1.15 is a cinematic look), between 0 and 1 lifts them. Black and white stay. Default: 1.
   */
  power?: number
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
export const COLOR_GRADING_DEFAULTS: Readonly<Required<ColorGradingSettings>> = { brightness: 1, power: 1, contrast: 1, saturation: 1 }

/**
 * Brightness, power, contrast and saturation on the tone-mapped picture (`display` stage), so the look holds at every
 * exposure. Its settings are uniforms: changing them rebuilds nothing, except all of them reaching or leaving 1, which drops
 * or adds the pass (at 1 the picture is left as it is).
 *
 * @example
 * import { ColorGrading } from '@earthkit/postprocessing'
 *
 * earth.addPlugin(new ColorGrading({ power: 1.15, saturation: 1.15 }))
 */
export class ColorGrading extends ScreenEffect {
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly brightness: UniformNode<'float', number>
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly power: UniformNode<'float', number>
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly contrast: UniformNode<'float', number>
  /** Change it with `setSettings`: writing `.value` directly does not add or drop the pass at 1. */
  readonly saturation: UniformNode<'float', number>

  constructor({
    brightness = COLOR_GRADING_DEFAULTS.brightness,
    power = COLOR_GRADING_DEFAULTS.power,
    contrast = COLOR_GRADING_DEFAULTS.contrast,
    saturation = COLOR_GRADING_DEFAULTS.saturation,
    ...options
  }: ColorGradingOptions = {}) {
    super({ name: 'color-grading', stage: 'display' }, options)
    this.brightness = uniform(brightness)
    this.power = uniform(power)
    this.contrast = uniform(contrast)
    this.saturation = uniform(saturation)
  }

  /** With every setting at 1 the picture is left as it is, so the pass is dropped. */
  protected override wantsPass(): boolean {
    const { brightness, power, contrast, saturation } = this

    return super.wantsPass() && (brightness.value !== 1 || power.value !== 1 || contrast.value !== 1 || saturation.value !== 1)
  }

  /** Changes the settings given, leaving the others. */
  setSettings({ brightness, power, contrast, saturation }: ColorGradingSettings): void {
    if (brightness !== undefined) this.brightness.value = brightness

    if (power !== undefined) this.power.value = power

    if (contrast !== undefined) this.contrast.value = contrast

    if (saturation !== undefined) this.saturation.value = saturation

    this.changed()
  }

  protected build({ color }: RenderPassInputs): Node {
    const bright = color.rgb.mul(this.brightness)
    const curved = pow(max(bright, vec3(0)), vec3(this.power))
    const contrasted = curved.sub(0.5).mul(this.contrast).add(0.5)
    const graded = mix(vec3(luminance(contrasted)), contrasted, this.saturation)

    return vec4(max(graded, vec3(0)), color.a) as unknown as Node
  }
}
