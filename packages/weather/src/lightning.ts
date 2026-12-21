import { withoutUndefined } from './precipitation.js'

/** What the `Lightning` effect (`@earthkit/weather/effects`) takes. */
export interface LightningSettings {
  /** How often the clouds flash, per minute, 0 to 60: 0 none (the pass stands by), a few in a thunderstorm. Default: 4. */
  flashesPerMinute?: number
  /** Scales how bright a flash is: 1 lights the sky about as bright as white on screen. Default: 1. */
  intensity?: number
  /** Seeds the flashes' timing and places, so a scene flashes the same way each time. Default: 1. */
  seed?: number
  /** The share of flashes that strike the ground as a visible bolt, 0 to 1; the others light the clouds only. Default: 0.4. */
  boltShare?: number
  /** Where the bolts start, metres above the ellipsoid: the clouds' base (`Clouds`' `altitudeMeters`). Default: 1500. */
  cloudBaseMeters?: number
  /**
   * How far from the camera bolts strike at most, metres, 2500 or more (they strike from 2500 out): within the haze's
   * visibility, or they fade into it. Default: 12000.
   */
  farthestBoltMeters?: number
}

/** How near the camera a bolt strikes at the least, metres: never on top of it. */
export const NEAREST_BOLT_METERS = 2500

/** The settings a `Lightning` effect starts from. */
export const LIGHTNING_DEFAULTS: Readonly<Required<LightningSettings>> = {
  flashesPerMinute: 4,
  intensity: 1,
  seed: 1,
  boltShare: 0.4,
  cloudBaseMeters: 1500,
  farthestBoltMeters: 12_000,
}

/**
 * Resolves settings against the defaults, throwing an error that states the fix on a value out of range.
 *
 * @example
 * import { resolveLightningSettings } from '@earthkit/weather'
 *
 * const settings = resolveLightningSettings({ flashesPerMinute: 8, seed: 3 })
 */
export const resolveLightningSettings = (settings: LightningSettings = {}): Required<LightningSettings> => {
  const resolved = { ...LIGHTNING_DEFAULTS, ...withoutUndefined(settings) }

  if (!(Number.isFinite(resolved.flashesPerMinute) && resolved.flashesPerMinute >= 0 && resolved.flashesPerMinute <= 60)) {
    throw new Error(`Lightning: flashesPerMinute must be between 0 (none) and 60, got ${String(resolved.flashesPerMinute)}.`)
  }

  if (!(Number.isFinite(resolved.intensity) && resolved.intensity >= 0)) {
    throw new Error(`Lightning: intensity must be 0 or more (1 is the default), got ${String(resolved.intensity)}.`)
  }

  if (!(Number.isFinite(resolved.boltShare) && resolved.boltShare >= 0 && resolved.boltShare <= 1)) {
    throw new Error(`Lightning: boltShare must be between 0 (no bolts) and 1 (every flash), got ${String(resolved.boltShare)}.`)
  }

  if (!(Number.isFinite(resolved.cloudBaseMeters) && resolved.cloudBaseMeters > 0)) {
    throw new Error(`Lightning: cloudBaseMeters must be over 0 (the clouds' base above the ellipsoid), got ${String(resolved.cloudBaseMeters)}.`)
  }

  if (!(Number.isFinite(resolved.farthestBoltMeters) && resolved.farthestBoltMeters >= NEAREST_BOLT_METERS)) {
    throw new Error(
      `Lightning: farthestBoltMeters must be ${NEAREST_BOLT_METERS} or more (bolts strike from ${NEAREST_BOLT_METERS} m out), got ${String(resolved.farthestBoltMeters)}.`,
    )
  }

  if (!Number.isInteger(resolved.seed)) throw new Error(`Lightning: seed must be a whole number, got ${String(resolved.seed)}.`)

  return resolved
}

/** One flash: when it starts, seconds, and the times of its strokes after that (a flash flickers two to four times). */
export interface LightningFlash {
  startSeconds: number
  strokeSeconds: number[]
  /** The direction it lights from, degrees clockwise from north. */
  azimuthDegrees: number
}

/** The least time between two flashes' starts, seconds: longer than a flash's strokes and afterglow. */
const MINIMUM_FLASH_GAP_SECONDS = 1

/**
 * The flashes of a storm, in order, from a seed: they come at random (a Poisson process at `flashesPerMinute`), each with
 * two to four strokes within half a second. The same seed and rate give the same storm.
 *
 * @example
 * import { LightningSchedule } from '@earthkit/weather'
 *
 * const schedule = new LightningSchedule(6, 1)
 * const flash = schedule.next()
 * console.log(flash.startSeconds, flash.azimuthDegrees)
 */
export class LightningSchedule {
  protected state: number
  protected nextStart: number
  constructor(
    protected readonly flashesPerMinute: number,
    seed: number,
  ) {
    this.state = (seed * 0x9e3779b1) >>> 0 || 1
    this.nextStart = this.interval()
  }

  /** The next flash, after the one returned before. Never ends while the rate is over 0. */
  next(): LightningFlash {
    const startSeconds = this.nextStart
    const strokes = 2 + Math.floor(this.random() * 3)
    const strokeSeconds = [0]

    for (let stroke = 1; stroke < strokes; stroke++) strokeSeconds.push(strokeSeconds[stroke - 1]! + 0.05 + this.random() * 0.15)

    const azimuthDegrees = this.random() * 360

    this.nextStart = startSeconds + this.interval()

    return { startSeconds, strokeSeconds, azimuthDegrees }
  }

  /**
   * Seconds to the next flash: at least `MINIMUM_FLASH_GAP_SECONDS`, so a flash ends before the next begins, and on average
   * 60 / `flashesPerMinute`, so the rate holds up to 60 a minute.
   */
  protected interval(): number {
    if (this.flashesPerMinute <= 0) return Infinity

    return MINIMUM_FLASH_GAP_SECONDS - Math.log(1 - this.random()) * (60 / this.flashesPerMinute - MINIMUM_FLASH_GAP_SECONDS)
  }

  /** Mulberry32: small, fast and the same everywhere. */
  protected random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let mixed = this.state

    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * How bright a flash is at a time after it starts, 0 to 1: each stroke flares and fades over about 60 milliseconds.
 *
 * @example
 * import { LightningSchedule, lightningBrightness } from '@earthkit/weather'
 *
 * const flash = new LightningSchedule(6, 1).next()
 * const brightness = lightningBrightness(flash, 0.05)
 */
export const lightningBrightness = (flash: LightningFlash, secondsSinceStart: number): number => {
  let brightness = 0

  for (const stroke of flash.strokeSeconds) {
    const since = secondsSinceStart - stroke

    if (since >= 0) brightness = Math.max(brightness, Math.exp(-since / 0.06))
  }

  return brightness
}
