import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type RenderPassInputs, type RenderPassStage } from '@earthkit/globe/plugin'
import { Fn, If, uniform, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/** What every screen effect takes, besides its own settings. */
export interface ScreenEffectOptions {
  /** The plugin's and its render pass's name, unique on an earth: give two of the same effect different names. Default: the effect's. */
  name?: string
  /** Lower runs first within the stage; the same order runs in the order the effects were added. Default: the effect's. */
  order?: number
  /** False keeps the effect installed but registers no pass, so it costs nothing until turned on again. Default: true. */
  enabled?: boolean
  /**
   * Keeps the pass built while the settings make the effect invisible (a zero strength, no rain), skipping its work by
   * a uniform branch, instead of removing it: turning it visible again then compiles no shader, where adding the pass
   * would rebuild the pipeline's output (a hitch of up to a second on some GPUs, mid-drag of a slider). For effects
   * whose settings move in and out of their visible range at run time. The branch skips per-pixel work only: an effect
   * that renders a target of its own (an `rtt`, a blur) stops it itself while `isDrawing` is false, as `@earthkit/weather`'s
   * lens droplets do. `Bloom` does not, so it still blurs while standing by. Default: the effect's (false for most).
   */
  standby?: boolean
}

/** The fixed part of an effect, given by the subclass. */
export interface ScreenEffectDefinition {
  /** The default name: `'bloom'`, `'@acme/underwater'`. */
  name: string
  /** Where the effect runs (`EarthRenderPipeline`): `scene`, `radiance` (linear HDR, after the sky and haze) or `display` (tone-mapped). */
  stage: RenderPassStage
  /** The default order within the stage. Default: 0. */
  order?: number
  /** The default of `ScreenEffectOptions.standby`. Default: false. */
  standby?: boolean
}

/** What `inspect()` reports, read in `earth.inspect().plugins`. */
export interface ScreenEffectInspection {
  stage: RenderPassStage
  order: number
  enabled: boolean
  /** True while the effect's pass is registered: installed, enabled and with something to draw, or in `standby`. */
  active: boolean
  /** True while the effect draws: installed, enabled and with something to draw. */
  drawing: boolean
}

/**
 * One screen effect as a plugin: it registers one render pass on the earth's `EarthRenderPipeline` while it is installed
 * and enabled. Subclass it and write `build`, which returns the stage's new colour from its inputs; keep the settings in
 * uniforms so that changing them never rebuilds the pipeline. Effects are independent: add as many as you like, from an
 * app or from another package, and remove them at any time.
 *
 * @example
 * class Underwater extends ScreenEffect {
 *   readonly tint = uniform(new Color('#2a6f8f'))
 *   constructor(options: ScreenEffectOptions = {}) {
 *     super({ name: 'underwater', stage: 'radiance' }, options)
 *   }
 *   protected build({ color }: RenderPassInputs) {
 *     return vec4(color.rgb.mul(this.tint), color.a)
 *   }
 * }
 * earth.addPlugin(new Underwater())
 */
export abstract class ScreenEffect implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly stage: RenderPassStage
  readonly order: number
  protected context: PluginContext | null = null
  protected removePass: (() => void) | null = null
  protected _enabled: boolean
  /** `ScreenEffectOptions.standby`. */
  readonly standby: boolean
  /** 1 while the effect draws, 0 while its pass stands by (`standby`): the branch that skips its work. */
  protected readonly drawing = uniform(1)

  constructor(definition: ScreenEffectDefinition, { name = definition.name, order = definition.order ?? 0, enabled = true, standby = definition.standby ?? false }: ScreenEffectOptions = {}) {
    this.name = name
    this.stage = definition.stage
    this.order = order
    this._enabled = enabled
    this.standby = standby
  }

  /** Whether the effect draws now: its pass registered and not standing by. Its per-frame work can stop otherwise. */
  protected get isDrawing(): boolean {
    return this.removePass !== null && this.drawing.value > 0
  }

  get enabled(): boolean {
    return this._enabled
  }

  /** Registers or removes the pass: the pipeline is rebuilt once. */
  set enabled(value: boolean) {
    if (this._enabled === value) return
    this._enabled = value
    this.syncPass()
  }

  install(context: PluginContext): void {
    this.context = context
    try {
      this.syncPass()
    } catch (error) {
      this.context = null
      throw error
    }
  }

  uninstall(): void {
    this.removePass?.()
    this.removePass = null
    this.context = null
  }

  inspect(): ScreenEffectInspection {
    return { stage: this.stage, order: this.order, enabled: this._enabled, active: this.removePass !== null, drawing: this.isDrawing }
  }

  /**
   * Returns the stage's new colour node. Called when the pipeline is rebuilt and what the pass reads changed (an effect
   * added or removed before it, the atmosphere or the camera), never per frame. Hand anything that owns GPU memory to `inputs.disposeOnRebuild`.
   */
  protected abstract build(inputs: RenderPassInputs): Node

  /**
   * Whether the effect has anything to draw: `enabled` here. Override it to drop the pass while the settings make the
   * effect invisible (no rain falling, a zero strength), and call `syncPass` when they change.
   */
  protected wantsPass(): boolean {
    return this._enabled
  }

  /**
   * Call it after changing a setting: syncs the pass (see `wantsPass`) and asks the earth for a frame, so the change
   * shows on an on-demand render loop too.
   */
  protected changed(): void {
    this.syncPass()
    this.context?.earth.requestFrame()
  }

  /**
   * Registers the pass while installed and wanted (`wantsPass`), or enabled in `standby`, and removes it otherwise. It
   * goes through the earth's registry, not `context.registerRenderPass`, which would keep one clean-up step per
   * registration until the plugin is removed: an effect toggled on every change of state would collect them.
   * `uninstall` removes the pass.
   */
  protected syncPass(): void {
    const drawing = this.context !== null && this.wantsPass()
    this.drawing.value = drawing ? 1 : 0
    const wanted = drawing || (this.context !== null && this.standby && this._enabled)
    if (wanted && this.removePass === null) {
      this.removePass = this.context!.earth.renderPasses.register({ name: this.name, stage: this.stage, order: this.order, build: inputs => (this.standby ? this.buildWithStandby(inputs) : this.build(inputs)) })
    } else if (!wanted && this.removePass !== null) {
      this.removePass()
      this.removePass = null
    }
  }

  /** `build` behind the `drawing` branch: the stage's colour as it came while the effect stands by. */
  protected buildWithStandby(inputs: RenderPassInputs): Node {
    const effect = this.build(inputs) as Node<'vec4'>
    return Fn(() => {
      const result = vec4(inputs.color).toVar()
      If(this.drawing.greaterThan(0.5), () => {
        result.assign(effect)
      })
      return result
    })() as unknown as Node
  }
}
