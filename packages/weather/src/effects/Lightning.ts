import {
  createScreenCameraNodes,
  getEastNorthUpAxes,
  getHeightAboveEllipsoidMeters,
  screenViewDirection,
  viewToWorldDirection,
  viewZFromDepth,
} from '@earthkit/globe/nodes'
import { type Anchor } from '@earthkit/globe'
import { earthCenteredToGeodetic, type GeodeticRadians } from '@earthkit/globe/geodesy'
import { type PluginContext, type PluginFrame, type RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectInspection, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { MathUtils, Vector2, Vector3, type PerspectiveCamera } from 'three'
import { dot, float, Fn, If, isBackgroundDepth, max, mix, pow, screenUV, select, smoothstep, toneMappingExposure, uniform, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { lightningBrightness, LightningSchedule, resolveLightningSettings, type LightningFlash, type LightningSettings } from '../lightning.js'
import { buildLightningChannel } from '../lightningChannel.js'
import { withoutUndefined } from '../precipitation.js'
import { shareBelowCeiling } from './ceiling.js'
import { LightningBolt } from './lightningBolt.js'

/** What `new Lightning(...)` takes: the settings (`LightningSettings`) and the pass's `name`, `order` and `active`. */
export interface LightningOptions extends ScreenEffectOptions, LightningSettings {}

/** What `Lightning.inspect()` reports, read in `earth.inspect().plugins`. */
export interface LightningInspection extends ScreenEffectInspection {
  /** How bright the flash is this frame, 0 to 1. */
  brightness: number
  /** Flashes that have started since the effect was made, seen or not. */
  flashes: number
  /** Of those, the ones that struck the ground as a bolt. */
  bolts: number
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
/** The shortest bolt, metres: under clouds lower than this over the ground, bolts still reach down this far. */
const SHORTEST_BOLT_METERS = 300
/** How far from the camera a bolt strikes, metres: near enough to see under the clouds, never on top of the camera. */
const NEAREST_BOLT_METERS = 2500
const FARTHEST_BOLT_METERS = 12_000

const scratchPosition = new Vector3()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()
const scratchUp = new Vector3()
const scratchStrike = new Vector3()
const scratchSize = new Vector2()
const scratchGeodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/** A number from 0 to 1 for a flash of a storm, apart from the schedule's own draws so its timing stays as it was. */
const flashRandom = (seed: number, flash: number, salt: number): number => {
  let mixed = Math.imul(seed ^ 0x2c1b3c6d, 0x9e3779b1) ^ Math.imul(flash + 1, 0x85ebca6b) ^ Math.imul(salt + 1, 0xc2b2ae35)

  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x7feb352d)
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x846ca68b)

  return ((mixed ^ (mixed >>> 16)) >>> 0) / 4294967296
}

/**
 * Flashes of lightning inside the clouds, as a screen effect in the `radiance` stage: at random times (`flashesPerMinute`),
 * each flickering two to four times, the sky and the clouds flare from one side and the ground takes a little of it;
 * `boltShare` of them strike the ground 2.5 to 12 km away as a branching bolt from the clouds' base. The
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
  protected boltCount = 0
  /** The bolt and where it strikes, while installed. */
  protected bolt: LightningBolt | null = null
  protected boltAnchor: Anchor | null = null
  /** Whether the flash showing now strikes the ground. */
  protected striking = false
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
    const anchor = context.earth.createAnchor([0, 0, 0])
    const bolt = new LightningBolt()

    anchor.name = 'Lightning bolt'
    anchor.add(bolt.mesh)
    this.bolt = bolt
    this.boltAnchor = anchor
    context.addObject(anchor)
    context.onDispose(() => {
      anchor.remove(bolt.mesh)
      bolt.dispose()
      this.bolt = null
      this.boltAnchor = null
      this.striking = false
    })
    context.onUpdate(frame => this.update(frame))
  }

  override inspect(): LightningInspection {
    return { ...super.inspect(), brightness: this.brightness.value, flashes: this.flashCount, bolts: this.boltCount }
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
  protected update({ earth, deltaSeconds, camera, morph, renderer }: PluginFrame): boolean {
    if (!this.isDrawing) {
      this.brightness.value = 0
      this.showBolt(camera, renderer)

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
      this.strike(earth, azimuth)
    }

    const seen = brightness * visibility

    this.brightness.value = seen < 1e-3 ? 0 : seen
    this.showBolt(camera, renderer)

    return visibility > 0
  }

  /**
   * Whether the flash that starts now strikes the ground (`boltShare` of them), and if so where: towards `azimuth`
   * (radians from north) from the camera, on the ground there, with a new channel down from the clouds' base.
   */
  protected strike(earth: PluginFrame['earth'], azimuth: number): void {
    const { seed, boltShare, cloudBaseMeters } = this.settingsValue
    const { bolt, boltAnchor: anchor } = this

    this.striking = flashRandom(seed, this.flashCount, 0) < boltShare
    if (bolt === null || anchor === null) return

    if (!this.striking) {
      bolt.clear()

      return
    }

    const distanceMeters = MathUtils.lerp(NEAREST_BOLT_METERS, FARTHEST_BOLT_METERS, Math.sqrt(flashRandom(seed, this.flashCount, 1)))

    scratchStrike
      .copy(scratchPosition)
      .addScaledVector(scratchNorth, Math.cos(azimuth) * distanceMeters)
      .addScaledVector(scratchEast, Math.sin(azimuth) * distanceMeters)
    const { longitude, latitude } = earthCenteredToGeodetic(scratchStrike.x, scratchStrike.y, scratchStrike.z, scratchGeodetic)
    // On the ground there where its tile is loaded; the channel runs on below, so it meets ground a little higher too.
    const groundMeters = earth.terrain?.sampleElevation(longitude, latitude) ?? 0

    anchor.setPosition([MathUtils.radToDeg(longitude), MathUtils.radToDeg(latitude), groundMeters])
    bolt.setChannel(
      buildLightningChannel({
        seed: Math.floor(flashRandom(seed, this.flashCount, 2) * 2 ** 31),
        heightMeters: Math.max(cloudBaseMeters - groundMeters, SHORTEST_BOLT_METERS),
      }),
    )
    this.boltCount++
  }

  /** The bolt as bright as the flash while it strikes, facing the camera; dark otherwise. */
  protected showBolt(camera: PluginFrame['camera'], renderer: PluginFrame['renderer']): void {
    const { bolt, boltAnchor: anchor } = this

    if (bolt === null || anchor === null) return

    bolt.brightness.value = this.striking ? this.brightness.value * this.settingsValue.intensity : 0
    if (bolt.brightness.value > 0) this.followCamera(camera, renderer, bolt, anchor)
  }

  /** The camera in the strike's frame and a pixel's angle, which the bolt's ribbons face and keep a few pixels wide by. */
  protected followCamera(camera: PluginFrame['camera'], renderer: PluginFrame['renderer'], bolt: LightningBolt, anchor: Anchor): void {
    anchor.updateMatrixWorld()
    bolt.cameraPosition.value.copy(scratchPosition)
    anchor.worldToLocal(bolt.cameraPosition.value)
    const fieldOfView = (camera as PerspectiveCamera).isPerspectiveCamera ? MathUtils.degToRad((camera as PerspectiveCamera).fov) : 1

    renderer.getDrawingBufferSize(scratchSize)
    bolt.pixelAngle.value = fieldOfView / Math.max(scratchSize.y, 1)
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
