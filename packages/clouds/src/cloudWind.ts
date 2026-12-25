import type { Earth } from '@earthkit/globe'

import { EVOLUTION_PERIOD, EVOLUTION_RATE } from './cloudNodes.js'
import { cloudDriftMeters, type CloudState } from './cloudSettings.js'
import type { CloudShading } from './cloudShading.js'
import { WGS84_EQUATORIAL_RADIUS_METERS } from './shell.js'

/**
 * How far the wind has carried the clouds, by frame time or with the date of the earth.
 *
 * @internal
 */
export class CloudWind {
  /** The turn about the polar axis so far. */
  angleRadians = 0
  /** The earth's date at the last update, milliseconds since 1970 (NaN before the first): `windFollowsDate` drifts by its change. */
  protected lastDateMilliseconds = Number.NaN
  /** How far the wind carried the clouds by frame time since the date last changed, metres (`cloudDriftMeters`). */
  protected freeDriftMeters = 0

  /** Forgets the date, for clouds installed again. */
  reset(): void {
    this.lastDateMilliseconds = Number.NaN
    this.freeDriftMeters = 0
  }

  /** Moves the clouds by the wind over the frame, or with the earth's date, and reshapes them as they drift: whether they moved. @hot */
  advance(shading: CloudShading, { windMetersPerSecond, windFollowsDate, cloudSizeMeters }: CloudState, earth: Earth, deltaSeconds: number): boolean {
    const dateMilliseconds = earth.date.getTime()
    const dateChanged =
      windFollowsDate && Number.isFinite(this.lastDateMilliseconds) && Number.isFinite(dateMilliseconds) && dateMilliseconds !== this.lastDateMilliseconds
    const dateChangeSeconds = dateChanged ? (dateMilliseconds - this.lastDateMilliseconds) / 1000 : null
    const advanceMeters = cloudDriftMeters(windMetersPerSecond, deltaSeconds, dateChangeSeconds, this.freeDriftMeters)

    this.freeDriftMeters = windFollowsDate && !dateChanged ? this.freeDriftMeters + advanceMeters : 0
    this.lastDateMilliseconds = dateMilliseconds
    // Nothing to move while the wind is still or the frame has no usable time: the uniforms already hold the angle.
    if (advanceMeters === 0) return false

    this.angleRadians = (this.angleRadians + advanceMeters / WGS84_EQUATORIAL_RADIUS_METERS) % (2 * Math.PI)
    shading.windCosine.value = Math.cos(this.angleRadians)
    shading.windSine.value = Math.sin(this.angleRadians)
    // Signed by the time (the drift against the wind's direction), so the clouds unform as the date goes back. Kept within [0, EVOLUTION_PERIOD).
    const evolution = (shading.evolution.value + (advanceMeters * Math.sign(windMetersPerSecond) * EVOLUTION_RATE) / cloudSizeMeters) % EVOLUTION_PERIOD

    shading.evolution.value = evolution < 0 ? evolution + EVOLUTION_PERIOD : evolution

    return true
  }
}
