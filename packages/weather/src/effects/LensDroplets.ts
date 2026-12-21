import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { type PluginContext, type PluginFrame, type RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectInspection, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { Vector3 } from 'three'
import {
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  hash,
  If,
  max,
  mix,
  rtt,
  screenSize,
  screenUV,
  smoothstep,
  sqrt,
  time,
  uint,
  uniform,
  vec2,
  vec4,
} from 'three/tsl'
import type { Node } from 'three/webgpu'

import { resolveLensDropletsSettings, type LensDropletsSettings } from '../lensDroplets.js'
import { withoutUndefined } from '../precipitation.js'
import { shareBelowCeiling } from './ceiling.js'

/** What `new LensDroplets(...)` takes: the settings (`LensDropletsSettings`) and the pass's `name`, `order` and `active`. */
export interface LensDropletsOptions extends ScreenEffectOptions, LensDropletsSettings {}

/** What `LensDroplets.inspect()` reports, read in `earth.inspect().plugins`. */
export interface LensDropletsInspection extends ScreenEffectInspection {
  /** How wet the lens is this frame, 0 to 1: the amount, faded on the flat map and above the ceiling; 0 while disabled. */
  wetness: number
}

/** The render pass's order in the `radiance` stage: last, after bloom (0), as the drops sit on the lens. */
export const LENS_DROPLETS_PASS_ORDER = 50
/** The drops' sizes, as shares of `radius`: a few large ones over many small ones. */
const DROP_LAYERS = [1, 0.55, 0.3]
/** How long a drop lasts on the lens before it runs off, seconds, at most. */
const DROP_LIFE_SECONDS = 9
/**
 * How a drop maps what is behind it: a point at a share `r` of its radius from the centre shows the scene from the opposite
 * side, `REFRACTION + REFRACTION_AT_RIM·(1 - sqrt(1 - r²))` of the radius away. Upside down all over, bending most at the rim.
 */
const REFRACTION = 0.5
const REFRACTION_AT_RIM = 0.3
/** How long the lens stays dry, seconds, before the pass is dropped: a camera hovering at the ceiling does not rebuild every frame. */
const DRY_SECONDS_BEFORE_DROP = 1

const scratchPosition = new Vector3()

type DropLayerInputs = {
  point: Node<'vec2'>
  share: number
  layer: number
  radius: Node<'float'>
  wetness: Node<'float'>
  offset: Node<'vec2'>
  rim: Node<'float'>
  covered: Node<'float'>
}

/** One layer of drops: the one drop of this layer under the pixel, if any, written into `offset`, `rim` and `covered`. */
const accumulateDropLayer = ({ point, share, layer, radius: baseRadius, wetness, offset, rim, covered }: DropLayerInputs): void => {
  const radius = baseRadius.mul(share)
  // A cell three radii across holds at most one drop.
  const cellSize = radius.mul(3)
  const cell = floor(point.div(cellSize)).toConst()
  const seed = cell.x
    .add(4096)
    .toUint()
    .mul(uint(73856093))
    .bitXor(cell.y.add(4096).toUint().mul(uint(19349663)))
    .bitXor(uint((layer + 1) * 83492791))
    .toConst()
  // Each drop lives for a while, then the place stays dry for a while: its own phase and length.
  const lifeSeconds = hash(seed.add(uint(3)))
    .mul(DROP_LIFE_SECONDS * 0.6)
    .add(DROP_LIFE_SECONDS * 0.4)
  const cycles = time.div(lifeSeconds).add(hash(seed.add(uint(4))))
  const age = fract(cycles)
  // Each life lands somewhere else in the cell, or not at all.
  const lifeSeed = seed.bitXor(floor(cycles).toUint().mul(uint(2654435761))).toConst()
  // Centred so the largest drop (a third of the cell across) never overhangs its cell.
  const centre = cell
    .add(
      vec2(hash(lifeSeed.add(uint(1))), hash(lifeSeed.add(uint(2))))
        .mul(0.32)
        .add(0.34),
    )
    .mul(cellSize)
  const present = hash(lifeSeed).lessThan(wetness)
  // Grows fast, lingers, evaporates.
  const life = smoothstep(0, 0.05, age).mul(smoothstep(0.7, 1, age).oneMinus())
  const size = radius.mul(life).mul(
    hash(seed.add(uint(5)))
      .mul(0.4)
      .add(0.6),
  )
  const fromCentre = point.sub(centre).div(max(size, 1e-5)).toConst()
  const distance = fromCentre.length()
  const inside = present.and(distance.lessThan(1)).and(life.greaterThan(0))

  If(inside, () => {
    // A spherical cap: steeper towards the rim, where it bends the light most.
    const height = sqrt(max(float(1).sub(dot(fromCentre, fromCentre)), 0))
    const coverage = smoothstep(0.92, 1, distance).oneMinus()

    // A drop on another hides what it covers, but its soft edge never cuts into the one beneath.
    If(coverage.greaterThan(covered), () => {
      offset.assign(
        fromCentre
          .mul(size)
          .mul(
            height
              .oneMinus()
              .mul(REFRACTION_AT_RIM)
              .add(1 + REFRACTION),
          )
          .negate(),
      )
      rim.assign(smoothstep(0.75, 1, distance))
      covered.assign(coverage)
    })
  })
}

/**
 * Raindrops on the camera's lens, as a screen effect at the end of the `radiance` stage: round drops that bend the picture
 * behind them (upside down, as a drop does), with a dark rim, coming and going over a few seconds. It renders the stage to
 * a half-float target to read it at the drops' offsets. It fades on the flat map and above `ceilingMeters`, and stands its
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
    const wasDropped = this.secondsDry >= DRY_SECONDS_BEFORE_DROP

    this.secondsDry = this.wetness.value > 0 ? 0 : this.secondsDry + Math.min(Math.max(deltaSeconds, 0), 0.25)
    if (wasDropped !== this.secondsDry >= DRY_SECONDS_BEFORE_DROP) this.syncPass()

    // While drying, keep drawing until the pass is dropped.
    return this.isDrawing && (this.wetness.value > 0 || !wasDropped)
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
    // The stage as a texture, read at the drops' offsets.
    const scene = rtt(color, null, null, { depthBuffer: false })

    disposeOnRebuild(scene)
    // Rendered once now (compiling its shader with the rebuild, not when the drops first show), then only while they draw.
    scene.textureNeedsUpdate = true
    scene.autoUpdate = this.drawing.value > 0
    this.sceneTexture = scene

    return Fn(() => {
      const result = vec4(scene).toVar()

      If(this.wetness.greaterThan(0), () => {
        const aspect = screenSize.x.div(screenSize.y)
        // Square cells over the screen, in heights of the screen.
        const point = vec2(screenUV.x.mul(aspect), screenUV.y).toConst()
        const offset = vec2(0).toVar()
        const rim = float(0).toVar()
        const covered = float(0).toVar()

        DROP_LAYERS.forEach((share, layer) => {
          accumulateDropLayer({ point, share, layer, radius: this.radius, wetness: this.wetness, offset, rim, covered })
        })
        If(covered.greaterThan(0), () => {
          const sampled = scene.sample(clamp(screenUV.add(vec2(offset.x.div(aspect), offset.y)), 0, 1)).rgb
          // The rim catches less light; the drop's body shows the scene a touch dimmer, as through water.
          const through = sampled.mul(mix(float(0.92), float(0.45), rim))

          result.assign(vec4(mix(result.rgb, through, covered), result.a))
        })
      })

      return result
    })() as unknown as Node
  }
}
