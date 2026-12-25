import { cloudDriftMeters } from '@earthkit/clouds'
import { MathUtils } from 'three'

import type { ResolvedStormSettings } from './stormSettings.js'

const EARTH_RADIUS_METERS = 6_371_000
const FULL_TURN = 2 * Math.PI

/**
 * Seconds that go by with the earth's date when it changes and by the frames in between, as the clouds' wind blows
 * (`cloudDriftMeters`): a date comes back to its own seconds.
 *
 * @internal
 */
export class StormClock {
  seconds = 0
  /** Those counted by the frames since the date last changed, which its next change replaces. */
  protected freeSeconds = 0

  /** @hot */
  advance(deltaSeconds: number, dateChangeSeconds: number | null): void {
    // A wind of 1 m/s: seconds for metres.
    const seconds = cloudDriftMeters(1, deltaSeconds, dateChangeSeconds, this.freeSeconds)

    this.freeSeconds = dateChangeSeconds === null ? this.freeSeconds + seconds : 0
    this.seconds += seconds
  }

  /** Keeps the seconds as they are, whatever the date does next. */
  keep(): void {
    this.freeSeconds = 0
  }

  restart(): void {
    this.seconds = 0
    this.freeSeconds = 0
  }
}

/**
 * Where a steady wind has carried a storm from its start, along a great circle.
 *
 * @internal
 */
export class StormJourney {
  readonly clock = new StormClock()
  /** Where it is, radians, as of the last `locate`. */
  longitude = 0
  latitude = 0
  /** Where the wind blows from there: a great circle turns against north. */
  windDirectionDegrees = 270
  protected startLongitude = 0
  protected startLatitude = 0

  /** Puts it at a place, degrees, to leave from there. */
  startAt(position: ResolvedStormSettings['position']): void {
    this.startLongitude = MathUtils.degToRad(position[0])
    this.startLatitude = MathUtils.degToRad(position[1])
    this.clock.restart()
    this.locate(0, 0)
  }

  /** Leaves from where it was last found: another wind takes over there. */
  startAgainHere(): void {
    this.startLongitude = this.longitude
    this.startLatitude = this.latitude
    this.clock.restart()
  }

  /** Finds where it is after the clock's seconds in a wind from `directionDegrees`. @hot */
  locate(windMetersPerSecond: number, directionDegrees: number): void {
    const { startLatitude, startLongitude } = this
    const angle = (windMetersPerSecond * this.clock.seconds) / EARTH_RADIUS_METERS
    const bearing = MathUtils.degToRad(directionDegrees + 180)
    const sine = Math.sin(startLatitude) * Math.cos(angle) + Math.cos(startLatitude) * Math.sin(angle) * Math.cos(bearing)
    const eastward = Math.atan2(Math.sin(bearing) * Math.sin(angle) * Math.cos(startLatitude), Math.cos(angle) - Math.sin(startLatitude) * sine)

    const northward = Math.cos(angle) * Math.cos(startLatitude) * Math.cos(bearing) - Math.sin(startLatitude) * Math.sin(angle)

    this.windDirectionDegrees = MathUtils.radToDeg(Math.atan2(Math.cos(startLatitude) * Math.sin(bearing), northward)) + 180
    this.latitude = Math.asin(MathUtils.clamp(sine, -1, 1))
    this.longitude = MathUtils.euclideanModulo(startLongitude + eastward + Math.PI, FULL_TURN) - Math.PI
  }
}
