import {
  createScreenCameraNodes,
  getEastNorthUpAxes,
  getHeightAboveEllipsoidMeters,
  screenViewDirection,
  viewToWorldDirection,
  viewZFromDepth,
} from '@earthkit/globe/nodes'
import { type Anchor } from '@earthkit/globe'
import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from '@earthkit/globe/geodesy'
import { type PluginContext, type PluginFrame, type RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectInspection, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { EventDispatcher, MathUtils, Vector2, Vector3 } from 'three'
import { dot, float, Fn, If, isBackgroundDepth, max, mix, pow, screenUV, select, smoothstep, toneMappingExposure, uniform, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import {
  lightningBrightness,
  LightningSchedule,
  NEAREST_BOLT_METERS,
  resolveLightningSettings,
  type LightningFlash,
  type LightningSettings,
} from '../lightning.js'
import { buildLightningChannel } from '../lightningChannel.js'
import { withoutUndefined } from '../precipitation.js'
import { type LightningDischarge, type LightningEventMap, type LightningThunder, ThunderQueue } from '../thunder.js'
import { shareBelowCeiling } from './ceiling.js'
import { LightningBolt } from './lightningBolt.js'
import { LightningGlow } from './lightningGlow.js'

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
/** The share of the flare left where the clouds draw the flash themselves: what scatters far and wide. */
const FLARE_SHARE_WITH_CLOUDS = 0.3
/** How far a flash that stays in the clouds runs level through them, metres. */
const CLOUD_CHANNEL_METERS = 3000
/** How high above the horizon a flash lights from, as the sine of its elevation. */
const FLASH_ELEVATION_SINE = 0.3
/** The shortest bolt, metres: under clouds lower than this over the ground, bolts still reach down this far. */
const SHORTEST_BOLT_METERS = 300

const scratchPosition = new Vector3()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()
const scratchUp = new Vector3()
const scratchStrike = new Vector3()
const scratchSize = new Vector2()
const scratchPoint = [0, 0, 0]
const scratchGeodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/** A number from 0 to 1 for a flash of a storm, apart from the schedule's own draws so its timing stays as it was. */
const flashRandom = (seed: number, flash: number, salt: number): number => {
  let mixed = Math.imul(seed ^ 0x2c1b3c6d, 0x9e3779b1) ^ Math.imul(flash + 1, 0x85ebca6b) ^ Math.imul(salt + 1, 0xc2b2ae35)

  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x7feb352d)
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x846ca68b)

  return ((mixed ^ (mixed >>> 16)) >>> 0) / 4294967296
}

/** What `Lightning.addEventListener` calls: the event, with its `type`. */
export type LightningListener<Type extends keyof LightningEventMap> = (event: LightningEventMap[Type] & { readonly type: Type }) => void

/** A place in radians and metres above the ellipsoid, in the globe's world axes. */
const earthCentered = (longitude: number, latitude: number, heightMeters: number): Vector3 => {
  geodeticToEarthCentered(longitude, latitude, heightMeters, scratchPoint)

  return new Vector3().fromArray(scratchPoint)
}

/** The ends of a channel that runs level through the clouds around `position`, towards `heading` (radians). */
const levelChannel = (position: Vector3, heading: number): Pick<LightningDischarge, 'end' | 'start'> => {
  const half = scratchNorth
    .clone()
    .multiplyScalar((Math.cos(heading) * CLOUD_CHANNEL_METERS) / 2)
    .addScaledVector(scratchEast, (Math.sin(heading) * CLOUD_CHANNEL_METERS) / 2)

  return { start: position.clone().add(half), end: position.clone().sub(half) }
}

/**
 * Flashes of lightning inside the clouds, as a screen effect in the `radiance` stage: at random times (`flashesPerMinute`),
 * each flickering two to four times, the sky and the clouds flare from one side and the ground takes a little of it;
 * `boltShare` of them strike the ground 2.5 km to `farthestBoltMeters` (12 km) away as a branching bolt from the clouds' base. A
 * `Clouds` layer whose volume holds `cloudBaseMeters` glows around each. Its `flash` and `thunder` events are for sound. It
 * reads the same by day and by night, and fades on the flat map and above 10 km. At a rate or an intensity of 0 it stands by.
 *
 * @example
 * import { Lightning } from '@earthkit/weather/effects'
 *
 * const lightning = new Lightning({ flashesPerMinute: 6 })
 *
 * lightning.addEventListener('thunder', ({ thunder }) => console.log(thunder.distanceMeters, thunder.loudness))
 * earth.addPlugin(lightning)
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
  /** The flash's place in the schedule, from 0 at its start: what its bolt is drawn from, so a seed gives the same bolts. */
  protected scheduleIndex = 0
  protected boltCount = 0
  /** The bolt and where it strikes, while installed. */
  protected bolt: LightningBolt | null = null
  protected boltAnchor: Anchor | null = null
  /** Whether the flash showing now strikes the ground. */
  protected striking = false
  protected readonly glow = new LightningGlow()
  protected readonly thunder = new ThunderQueue()
  protected readonly events = new EventDispatcher<LightningEventMap>()
  /** Who listens for thunder: with no one, it asks for no frames. */
  protected readonly thunderListeners = new Set<unknown>()
  protected readonly onThunder = (thunder: LightningThunder): void => this.events.dispatchEvent({ type: 'thunder', thunder })
  protected readonly brightness = uniform(0)
  /** `FLARE_SHARE_WITH_CLOUDS` while the clouds draw the flash themselves, else 1. */
  protected readonly flareShare = uniform(1)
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

  /** Listens to `flash` (a flash lights up) or `thunder` (its sound reaches the camera, seconds later). */
  addEventListener<Type extends keyof LightningEventMap>(type: Type, listener: LightningListener<Type>): void {
    this.events.addEventListener(type, listener)
    if (type === 'thunder') this.thunderListeners.add(listener)
  }

  /** Stops listening. */
  removeEventListener<Type extends keyof LightningEventMap>(type: Type, listener: LightningListener<Type>): void {
    this.events.removeEventListener(type, listener)
    this.thunderListeners.delete(listener)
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
      this.glow.dispose()
      this.thunder.clear()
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
    this.scheduleIndex = 0
  }

  /**
   * Advances the storm; asks for frames while it shows, to time the flashes. On the flat map or high above, it asks for
   * none and its clock waits, but for thunder on its way that something listens for.
   *
   * @hot
   */
  protected update({ earth, deltaSeconds, camera, morph, renderer }: PluginFrame): boolean {
    camera.updateMatrixWorld()
    scratchPosition.setFromMatrixPosition(camera.matrixWorld)
    // Standing by too: the clouds are built with the flashes' light before they show, not as a storm begins.
    if (this.active) this.glow.follow(earth, this.settingsValue.cloudBaseMeters)

    if (!this.isDrawing) {
      this.brightness.value = 0
      this.showFlash(camera, renderer)
      if (this.thunder.isWaiting) this.secondsElapsed += Math.min(Math.max(deltaSeconds, 0), 0.25)

      return this.hearThunder()
    }

    const visibility = (1 - morph) * shareBelowCeiling(getHeightAboveEllipsoidMeters(scratchPosition), Infinity)

    // A slow frame counts a quarter of a second at most, so a stall does not jump over a whole storm.
    this.secondsElapsed += Math.min(Math.max(deltaSeconds, 0), 0.25)
    // Past the flash's last stroke: on to the next one, skipping those missed while no frame was drawn.
    while (this.secondsElapsed > this.flash.startSeconds + this.flash.strokeSeconds.at(-1)! + 0.5) {
      if (this.litFlash !== this.flash) this.flashCount++

      this.flash = this.schedule.next()
      this.flash.startSeconds += this.offset
      this.scheduleIndex++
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
      this.discharge(earth, azimuth, visibility)
    }

    const seen = brightness * visibility

    this.brightness.value = seen < 1e-3 ? 0 : seen
    this.showFlash(camera, renderer)

    return this.hearThunder() || visibility > 0
  }

  /** Fires the thunder that has reached the camera: whether more is on its way, which needs frames though no flash shows. @hot */
  protected hearThunder(): boolean {
    this.thunder.update(this.secondsElapsed, scratchPosition, this.onThunder)

    return this.thunder.isWaiting && this.thunderListeners.size > 0
  }

  /**
   * Places the flash that starts now, towards `azimuth` (radians from north) from the camera: down to the ground for
   * `boltShare` of them, or through the clouds. None while the storm is out of sight (`visibility` 0).
   */
  protected discharge(earth: PluginFrame['earth'], azimuth: number, visibility: number): void {
    const { seed, boltShare, cloudBaseMeters, farthestBoltMeters } = this.settingsValue
    const { bolt, scheduleIndex } = this

    this.striking = visibility > 0 && flashRandom(seed, scheduleIndex, 0) < boltShare
    if (!this.striking) bolt?.clear()

    if (visibility <= 0) return

    const distanceMeters = MathUtils.lerp(NEAREST_BOLT_METERS, farthestBoltMeters, Math.sqrt(flashRandom(seed, scheduleIndex, 1)))

    scratchStrike
      .copy(scratchPosition)
      .addScaledVector(scratchNorth, Math.cos(azimuth) * distanceMeters)
      .addScaledVector(scratchEast, Math.sin(azimuth) * distanceMeters)
    const { longitude, latitude } = earthCenteredToGeodetic(scratchStrike.x, scratchStrike.y, scratchStrike.z, scratchGeodetic)
    const position = earthCentered(longitude, latitude, this.glow.heightMeters(cloudBaseMeters))
    const discharge = this.striking
      ? this.strike(earth, longitude, latitude, position)
      : { kind: 'cloud' as const, position, ...levelChannel(position, flashRandom(seed, scheduleIndex, 3) * 2 * Math.PI) }

    this.glow.place(position)
    this.flareShare.value = this.glow.isSeen ? FLARE_SHARE_WITH_CLOUDS : 1
    this.thunder.add(discharge, this.flash.startSeconds)
    this.events.dispatchEvent({ type: 'flash', discharge })
  }

  /** Strikes the ground at a place (radians) under the flash's `position`, with a new channel down from the clouds' base. */
  protected strike(earth: PluginFrame['earth'], longitude: number, latitude: number, position: Vector3): LightningDischarge {
    const { seed, cloudBaseMeters } = this.settingsValue
    const { bolt, boltAnchor: anchor, scheduleIndex } = this
    const groundMeters = this.groundHeight(earth, longitude, latitude)
    const discharge: LightningDischarge = { kind: 'ground', position, start: position.clone(), end: earthCentered(longitude, latitude, groundMeters) }

    if (bolt === null || anchor === null) return discharge

    anchor.setPosition([MathUtils.radToDeg(longitude), MathUtils.radToDeg(latitude), groundMeters])
    // Placed now: the earth updated its anchors before this frame's plugins.
    anchor.update(earth.view)
    bolt.setChannel(
      buildLightningChannel({
        seed: Math.floor(flashRandom(seed, scheduleIndex, 2) * 2 ** 31),
        heightMeters: Math.max(cloudBaseMeters - groundMeters, SHORTEST_BOLT_METERS),
      }),
    )
    this.boltCount++

    return discharge
  }

  /**
   * The ground's height where a bolt strikes: the terrain's there if a visible tile covers it, else the ground's under
   * the camera (a bolt off screen), else the ellipsoid.
   */
  protected groundHeight(earth: PluginFrame['earth'], longitude: number, latitude: number): number {
    const terrain = earth.terrain

    if (!terrain) return 0

    const below = terrain.sampleElevation(longitude, latitude)

    if (below !== null) return below

    const camera = earthCenteredToGeodetic(scratchPosition.x, scratchPosition.y, scratchPosition.z, scratchGeodetic)

    return terrain.sampleElevation(camera.longitude, camera.latitude) ?? 0
  }

  /** The clouds around the flash and its bolt while it strikes, as bright as it is now. @hot */
  protected showFlash(camera: PluginFrame['camera'], renderer: PluginFrame['renderer']): void {
    this.glow.show(this.brightness.value * this.settingsValue.intensity, FLASH_COLOR, renderer.toneMappingExposure)
    const { bolt, boltAnchor: anchor } = this

    if (bolt === null || anchor === null) return

    bolt.show(this.striking ? this.brightness.value * this.settingsValue.intensity : 0)
    if (bolt.brightness.value > 0) this.followCamera(camera, renderer, bolt, anchor)
  }

  /** The camera in the strike's frame and a pixel's angle, which the bolt's ribbons face and keep a few pixels wide by. @hot */
  protected followCamera(camera: PluginFrame['camera'], renderer: PluginFrame['renderer'], bolt: LightningBolt, anchor: Anchor): void {
    anchor.updateMatrixWorld()
    bolt.cameraPosition.value.copy(scratchPosition)
    anchor.worldToLocal(bolt.cameraPosition.value)
    renderer.getDrawingBufferSize(scratchSize)
    // The screen's height over the projection's vertical scale: its zoom counted, as the field of view alone would not.
    bolt.pixelAngle.value = 2 / (camera.projectionMatrix.elements[5]! * Math.max(scratchSize.y, 1))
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
        const light = vec3(...FLASH_COLOR).mul(this.brightness.mul(this.intensity).mul(this.flareShare).mul(sky).mul(toward).div(exposure))

        result.assign(vec4(color.rgb.add(light), color.a))
      })

      return result
    })() as unknown as Node
  }
}
