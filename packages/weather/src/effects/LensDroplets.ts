import { getEastNorthUpAxes, getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { type PluginContext, type PluginFrame, type RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectInspection, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { LinearMipmapLinearFilter, Vector2, Vector3, type Camera } from 'three'
import { float, Fn, If, rtt, uniform, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { resolveLensDropletsSettings, type LensDropletsSettings } from '../lensDroplets.js'
import { withoutUndefined } from '../precipitation.js'
import { shareBelowCeiling } from './ceiling.js'
import { createLensDropletsNode } from './lensDropletsNodes.js'

/** What `new LensDroplets(...)` takes: the settings (`LensDropletsSettings`) and the pass's `name`, `order` and `active`. */
export interface LensDropletsOptions extends ScreenEffectOptions, LensDropletsSettings {}

/** What `LensDroplets.inspect()` reports, read in `earth.inspect().plugins`. */
export interface LensDropletsInspection extends ScreenEffectInspection {
  /** How wet the lens is this frame, 0 to 1: the amount, faded on the flat map and above the ceiling; 0 while disabled. */
  wetness: number
}

/** The render pass's order in the `radiance` stage: last, after bloom (0), as the drops sit on the lens. */
export const LENS_DROPLETS_PASS_ORDER = 50
/** How fast the drops that run go on an upright lens, on average, heights of the screen per second. */
const RUN_SPEED = 0.12
/** How long the lens stays dry, seconds, before the pass is dropped: a camera hovering at the ceiling does not rebuild every frame. */
const DRY_SECONDS_BEFORE_DROP = 1

const scratchPosition = new Vector3()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()
const scratchDown = new Vector3()

/**
 * Raindrops on the camera's lens, as a screen effect at the end of the `radiance` stage: uneven drops and beads that
 * show the scene upside down and tiny, as real drops do, and a few that run down, wiping others off and leaving a trail. It
 * renders the stage to a half-float target with mip levels to read it through the drops. It fades on the flat map and above `ceilingMeters`, and stands its
 * pass by while the lens stays dry there or at an amount of 0 (no texture rendered then).
 *
 * @example
 * import { LensDroplets } from '@earthkit/weather/effects'
 *
 * earth.addPlugin(new LensDroplets({ amount: 0.5 }))
 */
export class LensDroplets extends ScreenEffect {
  protected settingsValue: Required<LensDropletsSettings>
  protected readonly amount = uniform(0)
  protected readonly radius = uniform(0)
  /** The amount after the flat map's and the ceiling's fades. */
  protected readonly wetness = uniform(0)
  /** Which way gravity pulls on the screen, y down, of length 1. */
  protected readonly down = uniform(new Vector2(0, 1))
  /** How far the running drops have run, heights of the screen. */
  protected readonly travel = uniform(0)
  /** Seconds the lens has been dry (above the ceiling or on the flat map); past `DRY_SECONDS_BEFORE_DROP` the pass goes. */
  protected secondsDry = 0
  /** The stage rendered to a texture by the last build: rendered only while the drops draw (`syncPass`). */
  protected sceneTexture: ReturnType<typeof rtt> | null = null

  constructor({ name, order = LENS_DROPLETS_PASS_ORDER, active, ...settings }: LensDropletsOptions = {}) {
    super({ name: 'lens-droplets', stage: 'radiance', order: LENS_DROPLETS_PASS_ORDER, standby: true }, { name, order, active })
    this.settingsValue = resolveLensDropletsSettings(settings)
    this.applySettings()
  }

  /** The settings, resolved against `LENS_DROPLETS_DEFAULTS`. */
  get settings(): Readonly<Required<LensDropletsSettings>> {
    return this.settingsValue
  }

  /** Changes the settings given, leaving the others (uniforms only). Throws, stating the fix, on a value out of range. An amount of 0 stands the pass by. */
  setSettings(settings: LensDropletsSettings): void {
    this.settingsValue = resolveLensDropletsSettings({ ...this.settingsValue, ...withoutUndefined(settings) })
    this.applySettings()
    this.syncPass()
    this.context?.earth.requestFrame()
  }

  override install(context: PluginContext): void {
    super.install(context)
    context.onUpdate(frame => this.update(frame))
  }

  override inspect(): LensDropletsInspection {
    return { ...super.inspect(), wetness: this.wetness.value }
  }

  /** Also renders the stage to its texture only while the drops draw: standing by, the pass costs a branch. */
  protected override syncPass(): void {
    super.syncPass()
    if (this.sceneTexture !== null) this.sceneTexture.autoUpdate = this.drawing.value > 0
  }

  protected override wantsPass(): boolean {
    return super.wantsPass() && this.settingsValue.amount > 0 && this.secondsDry < DRY_SECONDS_BEFORE_DROP
  }

  protected applySettings(): void {
    this.amount.value = this.settingsValue.amount
    this.radius.value = this.settingsValue.radius
  }

  /**
   * Fades the drops on the flat map and above the ceiling, and drops the pass once the lens has stayed dry a moment (it
   * comes back as soon as the drops would show); asks for frames while they show, as they come and go.
   */
  protected update({ morph, camera, deltaSeconds }: PluginFrame): boolean {
    // Disabled or at an amount of 0 nothing shows: no work until it is turned on again. Turned on, the pass comes back at
    // once if the lens was not dry long (drawing nothing until the next frame computes the wetness), else at the next
    // frame that wets it.
    if (!this._active || this.settingsValue.amount === 0) {
      this.wetness.value = 0

      return false
    }

    camera.updateMatrixWorld()
    const heightMeters = getHeightAboveEllipsoidMeters(scratchPosition.setFromMatrixPosition(camera.matrixWorld))

    this.wetness.value = this.amount.value * (1 - morph) * shareBelowCeiling(heightMeters, this.settingsValue.ceilingMeters)
    if (this.wetness.value > 0) this.runDrops(camera, deltaSeconds)

    const wasDropped = this.secondsDry >= DRY_SECONDS_BEFORE_DROP

    this.secondsDry = this.wetness.value > 0 ? 0 : this.secondsDry + Math.min(Math.max(deltaSeconds, 0), 0.25)
    if (wasDropped !== this.secondsDry >= DRY_SECONDS_BEFORE_DROP) this.syncPass()

    // While drying, keep drawing until the pass is dropped.
    return this.isDrawing && (this.wetness.value > 0 || !wasDropped)
  }

  /** Runs the drops down the screen: as fast as gravity pulls along the lens, so not at all looking straight down. @hot */
  protected runDrops(camera: Camera, deltaSeconds: number): void {
    getEastNorthUpAxes(scratchPosition, scratchEast, scratchNorth, scratchDown)
    scratchDown.negate().transformDirection(camera.matrixWorldInverse)
    const alongLens = Math.sqrt(scratchDown.x * scratchDown.x + scratchDown.y * scratchDown.y)

    // Looking straight up or down the direction is noise: it stays as it was.
    if (alongLens > 0.05) this.down.value.set(scratchDown.x / alongLens, -scratchDown.y / alongLens)

    this.travel.value += Math.min(Math.max(deltaSeconds, 0), 0.25) * RUN_SPEED * alongLens
  }

  /**
   * The drops read the stage from its texture: its colour is evaluated only while they stand by. The base class evaluates
   * it in both cases, which ran the sky, haze and clouds twice a pixel while the drops drew.
   */
  protected override buildWithStandby(inputs: RenderPassInputs): Node {
    const drops = this.build(inputs) as Node<'vec4'>

    return Fn(() => {
      const result = vec4(0).toVar()

      If(this.drawing.greaterThan(0.5), () => {
        result.assign(drops)
      }).Else(() => {
        result.assign(vec4(inputs.color))
      })

      return result
    })() as unknown as Node
  }

  protected build({ color, disposeOnRebuild }: RenderPassInputs): Node {
    // The stage as a texture: a drop shows most of it in a few pixels, read from its mip levels.
    const scene = rtt(color, null, null, { depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter })

    disposeOnRebuild(scene)
    // Rendered once now (compiling its shader with the rebuild, not when the drops first show), then only while they draw.
    scene.textureNeedsUpdate = true
    scene.autoUpdate = this.drawing.value > 0
    this.sceneTexture = scene

    return Fn(() => {
      // At its full size: without a level the GPU would work one out and blend two.
      const result = vec4(scene.level(float(0))).toVar()

      If(this.wetness.greaterThan(0), () => {
        const { wetness, radius, down, travel } = this
        const sampleScene = (uv: Node<'vec2'>, level: Node<'float'>): Node<'vec3'> => scene.sample(uv).level(level).rgb

        result.rgb.assign(createLensDropletsNode({ color: result.rgb, sampleScene, wetness, radius, down, travel }))
      })

      return result
    })() as unknown as Node
  }
}
