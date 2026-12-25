import type { CloudFlash, StormClouds } from '@earthkit/clouds'
import type { EventDispatcher, Vector3 } from 'three'

import { lightningBrightness, LightningSchedule, type LightningFlash } from '../lightning.js'
import { ThunderQueue, type LightningDischarge, type LightningEventMap, type LightningThunder } from '../thunder.js'
import type { StormAtAge } from './stormLife.js'

/** The flash's colour, and its light on cloud a kilometre away, against white on screen: as the `Lightning` effect's. */
const FLASH_COLOR = [0.85, 0.9, 1] as const
const ILLUMINANCE_AT_ONE_KILOMETER = 150
/** Where a flash is: this share up the tower, and at most this share of its radius from its axis. */
const HEIGHT_SHARE = 0.35
const REACH_SHARE = 0.7
/** How long its channel is, metres, upright through the tower. */
const CHANNEL_METERS = 3000
/** A flash is over before the next. */
const SHORTEST_GAP_SECONDS = 1

/** Where a storm stands: its foot on the ellipsoid and its axes there. */
export interface StormGround {
  position: Vector3
  up: Vector3
  east: Vector3
  north: Vector3
}

/** What a frame of the lightning needs besides the storm: where it stands, its base, the camera and the renderer's exposure. */
export interface StormLightningFrame {
  ground: StormGround
  baseMeters: number
  listener: Vector3
  exposure: number
}

/**
 * The lightning inside one `Storm`: flashes in its tower, fewer as its rain fades, lit in the clouds, and their thunder.
 *
 * @internal
 */
export class StormLightning {
  protected readonly events: EventDispatcher<LightningEventMap>
  protected readonly flashLight: CloudFlash
  protected readonly thunder = new ThunderQueue()
  /** The strokes of each flash; when it comes follows the storm's rate instead. */
  protected readonly strokes: LightningSchedule
  protected flash: LightningFlash | null = null
  protected secondsElapsed = 0
  /** Flashes due at the storm's rate since the last, and how many of them the next one waits for: a Poisson process, whatever the rate does. */
  protected due = 0
  protected awaited: number
  protected randomState: number
  /** How many flashes the storm has had. */
  count = 0
  protected readonly onThunder = (thunder: LightningThunder): void => this.events.dispatchEvent({ type: 'thunder', thunder })

  constructor(stormClouds: StormClouds, events: EventDispatcher<LightningEventMap>, seed: number) {
    this.events = events
    this.flashLight = stormClouds.createFlash()
    this.strokes = new LightningSchedule(1, seed)
    this.randomState = Math.imul(seed, 0x9e3779b1) >>> 0
    this.awaited = this.wait()
  }

  /** A frame of the storm: starts the flashes due, shows the one that burns, and lets the thunder reach the camera. @hot */
  update(deltaSeconds: number, storm: StormAtAge, { ground, baseMeters, listener, exposure }: StormLightningFrame): void {
    // As `Lightning`: a stall does not jump over a whole storm.
    const seconds = Math.min(Math.max(deltaSeconds, 0), 0.25)

    this.secondsElapsed += seconds
    this.due += (storm.flashesPerMinute / 60) * seconds
    const isOver = this.flash === null || this.secondsElapsed - this.flash.startSeconds >= SHORTEST_GAP_SECONDS

    if (isOver && this.due >= this.awaited) this.discharge(storm, ground, baseMeters)

    const brightness = this.flash === null ? 0 : lightningBrightness(this.flash, this.secondsElapsed - this.flash.startSeconds)
    const strength = brightness < 1e-3 ? 0 : (brightness * ILLUMINANCE_AT_ONE_KILOMETER) / Math.max(exposure, 1e-9)

    this.flashLight.illuminance.set(FLASH_COLOR[0], FLASH_COLOR[1], FLASH_COLOR[2]).multiplyScalar(strength)
    this.thunder.update(this.secondsElapsed, listener, this.onThunder)
  }

  /** Whether another frame has something of it to show or to sound: a flash that may come or burns still, or thunder on its way. @hot */
  isActive(storm: StormAtAge): boolean {
    const isBurning = this.flash !== null && this.secondsElapsed - this.flash.startSeconds < SHORTEST_GAP_SECONDS

    return storm.flashesPerMinute > 0 || isBurning || this.thunder.isWaiting
  }

  /** The storm is out of sight: no light, and nothing of it is heard. */
  clear(): void {
    this.flash = null
    this.flashLight.illuminance.setScalar(0)
    this.thunder.clear()
  }

  dispose(): void {
    this.flashLight.dispose()
    this.thunder.clear()
  }

  /** How many flashes' time to the next: exponential, 1 on average. */
  protected wait(): number {
    return -Math.log(1 - this.random())
  }

  /** A number from 0 to 1 for the storm's next draw, the same for a seed. */
  protected random(): number {
    this.randomState = (Math.imul(this.randomState, 1_664_525) + 1_013_904_223) >>> 0

    return this.randomState / 2 ** 32
  }

  /** Flashes now, somewhere in the tower. */
  protected discharge(storm: StormAtAge, ground: StormGround, baseMeters: number): void {
    const flash = this.strokes.next()

    flash.startSeconds = this.secondsElapsed
    this.flash = flash
    // What a gap held back stays due, so that the rate holds.
    this.due -= this.awaited
    this.awaited = this.wait()
    const heading = this.random() * 2 * Math.PI
    const reachMeters = Math.sqrt(this.random()) * REACH_SHARE * storm.radiusMeters
    const heightMeters = baseMeters + HEIGHT_SHARE * (storm.topMeters - baseMeters)
    const position = ground.position
      .clone()
      .addScaledVector(ground.east, Math.sin(heading) * reachMeters)
      .addScaledVector(ground.north, Math.cos(heading) * reachMeters)
      .addScaledVector(ground.up, heightMeters)
    const discharge: LightningDischarge = {
      kind: 'cloud',
      position,
      start: position.clone().addScaledVector(ground.up, CHANNEL_METERS / 2),
      end: position.clone().addScaledVector(ground.up, -CHANNEL_METERS / 2),
    }

    this.count++
    this.flashLight.position.copy(position)
    this.thunder.add(discharge, flash.startSeconds)
    this.events.dispatchEvent({ type: 'flash', discharge })
  }
}
