import {
  createScreenCameraNodes,
  getEastNorthUpAxes,
  getHeightAboveEllipsoidMeters,
  screenViewDirection,
  viewToWorldDirection,
  viewZFromDepth,
} from '@earthkit/globe/nodes'
import { type PluginContext, type PluginFrame, type RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectInspection, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { Vector3 } from 'three'
import { dot, float, Fn, If, isBackgroundDepth, max, mix, pow, screenUV, select, smoothstep, toneMappingExposure, uniform, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { lightningBrightness, LightningSchedule, resolveLightningSettings, type LightningFlash, type LightningSettings } from '../lightning.js'
import { withoutUndefined } from '../precipitation.js'
import { shareBelowCeiling } from './ceiling.js'

/** What `new Lightning(...)` takes: the settings (`LightningSettings`) and the pass's `name`, `order` and `active`. */
export interface LightningOptions extends ScreenEffectOptions, LightningSettings {}

/** What `Lightning.inspect()` reports, read in `earth.inspect().plugins`. */
export interface LightningInspection extends ScreenEffectInspection {
  /** How bright the flash is this frame, 0 to 1. */
  brightness: number
  /** Flashes that have started since the effect was made, seen or not. */
  flashes: number
}

/** The render pass's order in the `radiance` stage: after the clouds (-100) and the rain (-50), before bloom. */
export const LIGHTNING_PASS_ORDER = -40
/** The flash's colour: lightning is a little blue against daylight. */
const FLASH_COLOR = [0.85, 0.9, 1] as const
/** Beyond this distance, metres, a pixel is sky or cloud, lit fully by a flash; nearer ground takes `GROUND_SHARE` of it. */
const SKY_DISTANCE_METERS = 5000
const GROUND_SHARE = 0.25
/** How high above the horizon a flash lights from, as the sine of its elevation. */
const FLASH_ELEVATION_SINE = 0.3

const scratchPosition = new Vector3()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()
const scratchUp = new Vector3()

/**
 * Flashes of lightning inside the clouds, as a screen effect in the `radiance` stage: at random times (`flashesPerMinute`),
 * each flickering two to four times, the sky and the clouds flare from one side and the ground takes a little of it. The
 * flash is measured against the exposure, so it reads the same by day and by night. It fades on the flat map and above
 * `PRECIPITATION_MAXIMUM_HEIGHT_METERS` (10 km), where the storm is far below. Its settings are uniforms; at a rate or an
 * intensity of 0 the pass stands by (built in).
 *
 * @example
 * import { Lightning } from '@earthkit/weather/effects'
 *
 * earth.addPlugin(new Lightning({ flashesPerMinute: 6 }))
 */
export class Lightning extends ScreenEffect {
  protected settingsValue: Required<LightningSettings>
  protected schedule: LightningSchedule
  protected flash: LightningFlash
  protected secondsElapsed = 0
  /** Seconds added to the schedule's times: when it was started. */
  protected offset = 0
  /** The flash whose side the light comes from, once it has started. */
  protected litFlash: LightningFlash | null = null
  protected flashCount = 0
  protected readonly brightness = uniform(0)
  protected readonly intensity = uniform(1)
  /** The world direction the flash lights from. */
  protected readonly flashDirection = uniform(new Vector3(0, 0, 1))

  constructor({ name, order = LIGHTNING_PASS_ORDER, active, ...settings }: LightningOptions = {}) {
    super({ name: 'lightning', stage: 'radiance', order: LIGHTNING_PASS_ORDER, standby: true }, { name, order, active })
    this.settingsValue = resolveLightningSettings(settings)
    this.intensity.value = this.settingsValue.intensity
    this.schedule = new LightningSchedule(this.settingsValue.flashesPerMinute, this.settingsValue.seed)
    this.flash = this.schedule.next()
  }

  /** The settings, resolved against `LIGHTNING_DEFAULTS`. */
  get settings(): Readonly<Required<LightningSettings>> {
    return this.settingsValue
  }

  /**
   * Changes the settings given, leaving the others. A new rate or seed starts a new storm from now. Throws, stating the
   * fix, on a value out of range (nothing changes then). A rate of 0 stands the pass by.
   */
  setSettings(settings: LightningSettings): void {
    const previous = this.settingsValue

    this.settingsValue = resolveLightningSettings({ ...previous, ...withoutUndefined(settings) })
    this.intensity.value = this.settingsValue.intensity
    if (this.settingsValue.flashesPerMinute !== previous.flashesPerMinute || this.settingsValue.seed !== previous.seed) this.restartSchedule()

    this.syncPass()
    this.context?.earth.requestFrame()
  }

  override install(context: PluginContext): void {
    super.install(context)
    context.onUpdate(frame => this.update(frame))
  }

  override inspect(): LightningInspection {
    return { ...super.inspect(), brightness: this.brightness.value, flashes: this.flashCount }
  }

  protected override wantsPass(): boolean {
    return super.wantsPass() && this.settingsValue.flashesPerMinute > 0 && this.settingsValue.intensity > 0
  }

  protected restartSchedule(): void {
    this.schedule = new LightningSchedule(this.settingsValue.flashesPerMinute, this.settingsValue.seed)
    this.offset = this.secondsElapsed
    this.flash = this.schedule.next()
    this.flash.startSeconds += this.offset
  }

  /**
   * Advances the storm; asks for frames while it shows, to time the flashes. On the flat map or high above, it asks for
   * none and its clock waits.
   */
  protected update({ deltaSeconds, camera, morph }: PluginFrame): boolean {
    if (!this.isDrawing) {
      this.brightness.value = 0

      return false
    }

    camera.updateMatrixWorld()
    scratchPosition.setFromMatrixPosition(camera.matrixWorld)
    const visibility = (1 - morph) * shareBelowCeiling(getHeightAboveEllipsoidMeters(scratchPosition), Infinity)

    // A slow frame counts a quarter of a second at most, so a stall does not jump over a whole storm.
    this.secondsElapsed += Math.min(Math.max(deltaSeconds, 0), 0.25)
    // Past the flash's last stroke: on to the next one, skipping those missed while no frame was drawn.
    while (this.secondsElapsed > this.flash.startSeconds + this.flash.strokeSeconds.at(-1)! + 0.5) {
      if (this.litFlash !== this.flash) this.flashCount++

      this.flash = this.schedule.next()
      this.flash.startSeconds += this.offset
    }

    const since = this.secondsElapsed - this.flash.startSeconds
    const brightness = since >= 0 ? lightningBrightness(this.flash, since) : 0

    if (since >= 0 && this.litFlash !== this.flash) {
      this.litFlash = this.flash
      this.flashCount++
      // Lit from the flash's side, a little above the horizon around the camera.
      getEastNorthUpAxes(scratchPosition, scratchEast, scratchNorth, scratchUp)
      const azimuth = (this.flash.azimuthDegrees * Math.PI) / 180
      const horizontal = Math.sqrt(1 - FLASH_ELEVATION_SINE * FLASH_ELEVATION_SINE)

      this.flashDirection.value
        .copy(scratchNorth)
        .multiplyScalar(Math.cos(azimuth) * horizontal)
        .addScaledVector(scratchEast, Math.sin(azimuth) * horizontal)
        .addScaledVector(scratchUp, FLASH_ELEVATION_SINE)
    }

    const seen = brightness * visibility

    this.brightness.value = seen < 1e-3 ? 0 : seen

    return visibility > 0
  }

  protected build({ color, depth, camera }: RenderPassInputs): Node {
    const { projectionMatrixInverse, worldMatrix, near, far } = createScreenCameraNodes(camera)
    const exposure = toneMappingExposure as unknown as Node<'float'>

    return Fn(() => {
      const result = vec4(color).toVar()

      If(this.brightness.greaterThan(0), () => {
        const viewDirection = screenViewDirection(screenUV, projectionMatrixInverse).toConst()
        const direction = viewToWorldDirection(viewDirection, worldMatrix)
        const distance = select(isBackgroundDepth(depth), float(1e9), viewZFromDepth(depth, near, far).div(viewDirection.z))
        // The sky and the clouds flare; the ground nearby takes a share of the light.
        const sky = mix(float(GROUND_SHARE), float(1), smoothstep(SKY_DISTANCE_METERS * 0.5, SKY_DISTANCE_METERS, distance))
        // Brightest towards the flash, never dark away from it: the clouds carry its light all round.
        const toward = float(0.35).add(pow(max(dot(direction, this.flashDirection), 0), 2).mul(0.65))
        // In exposed units, so a flash of intensity 1 lights the sky about as bright as white on screen.
        const light = vec3(...FLASH_COLOR).mul(this.brightness.mul(this.intensity).mul(sky).mul(toward).div(exposure))

        result.assign(vec4(color.rgb.add(light), color.a))
      })

      return result
    })() as unknown as Node
  }
}
