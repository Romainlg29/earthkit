import { cloudDriftMeters } from '@earthkit/clouds'
import { MathUtils } from 'three'

/** What a storm or a front travels by: where from, how old, and the wind that carries it. */
export interface TravelSettings {
  readonly position: readonly [longitudeDegrees: number, latitudeDegrees: number]
  readonly ageSeconds: number
  readonly windMetersPerSecond: number
  readonly windDirectionDegrees: number
  /** When it is there and that old; undefined, as it is added or placed. */
  readonly date?: Date | undefined
}

const EARTH_RADIUS_METERS = 6_371_000
const FULL_TURN = 2 * Math.PI

/**
 * Seconds that go by with the earth's date when it changes and by the frames in between, as the clouds' wind blows
 * (`cloudDriftMeters`): a date comes back to its own seconds.
 *
 * @internal
 */
class StormClock {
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
    this.startFrom(0)
  }

  /** Has that many gone by, whatever it counted before. @hot */
  startFrom(seconds: number): void {
    this.seconds = seconds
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

  /** Has it leave from a place, degrees, its clock as it is. @hot */
  leaveFrom(position: TravelSettings['position']): void {
    this.startLongitude = MathUtils.degToRad(position[0])
    this.startLatitude = MathUtils.degToRad(position[1])
  }

  /** Puts it at a place, degrees, to leave from there now. */
  startAt(position: TravelSettings['position']): void {
    this.leaveFrom(position)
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
    this.travel(windMetersPerSecond * this.clock.seconds, directionDegrees + 180)
  }

  /** Finds where it is this far from its start, leaving it on a bearing. @hot */
  travel(meters: number, bearingDegrees: number): void {
    const { startLatitude, startLongitude } = this
    const angle = meters / EARTH_RADIUS_METERS
    const bearing = MathUtils.degToRad(bearingDegrees)
    const sine = Math.sin(startLatitude) * Math.cos(angle) + Math.cos(startLatitude) * Math.sin(angle) * Math.cos(bearing)
    const eastward = Math.atan2(Math.sin(bearing) * Math.sin(angle) * Math.cos(startLatitude), Math.cos(angle) - Math.sin(startLatitude) * sine)

    const northward = Math.cos(angle) * Math.cos(startLatitude) * Math.cos(bearing) - Math.sin(startLatitude) * Math.sin(angle)

    this.windDirectionDegrees = MathUtils.radToDeg(Math.atan2(Math.cos(startLatitude) * Math.sin(bearing), northward)) + 180
    this.latitude = Math.asin(MathUtils.clamp(sine, -1, 1))
    this.longitude = MathUtils.euclideanModulo(startLongitude + eastward + Math.PI, FULL_TURN) - Math.PI
  }
}

/**
 * The age and the place of a storm or a front as the earth's date moves on. New settings count from the next frame, once it has read the date.
 *
 * @internal
 */
export class StormTravel {
  readonly journey = new StormJourney()
  /** Set to start over in the next frame. */
  isReplayed = false
  /** The seconds lived since `ageSeconds` was set: they start over apart from the journey's, which `position` starts over. */
  protected readonly lived = new StormClock()
  protected followed: TravelSettings
  protected lastDateMilliseconds = Number.NaN

  constructor(settings: TravelSettings) {
    this.followed = settings
    this.journey.startAt(settings.position)
  }

  get ageSeconds(): number {
    return this.followed.ageSeconds + this.lived.seconds
  }

  /** Ages it to the date, or by the frame, and lets the wind carry it that long. @hot */
  live(settings: TravelSettings, dateMilliseconds: number, deltaSeconds: number): void {
    const { journey, lastDateMilliseconds } = this
    const dateChanged = Number.isFinite(lastDateMilliseconds) && Number.isFinite(dateMilliseconds) && dateMilliseconds !== lastDateMilliseconds
    const dateChangeSeconds = dateChanged ? (dateMilliseconds - lastDateMilliseconds) / 1000 : null

    this.lastDateMilliseconds = dateMilliseconds
    if (settings.date === undefined) {
      this.lived.advance(deltaSeconds, dateChangeSeconds)
      journey.clock.advance(deltaSeconds, dateChangeSeconds)
    }

    if (settings !== this.followed || this.isReplayed) this.follow(settings)

    if (settings.date !== undefined && Number.isFinite(dateMilliseconds)) this.liveByDate((dateMilliseconds - settings.date.getTime()) / 1000)

    journey.locate(settings.windMetersPerSecond, settings.windDirectionDegrees)
  }

  /** Takes over the age, the place and the wind of new settings, where they are new. */
  follow(next: TravelSettings): void {
    const { followed, isReplayed, journey, lived } = this

    this.followed = next
    this.isReplayed = false
    if (isReplayed || next.ageSeconds !== followed.ageSeconds) lived.restart()

    if (isReplayed || next.position[0] !== followed.position[0] || next.position[1] !== followed.position[1]) journey.startAt(next.position)
    else if (next.windMetersPerSecond !== followed.windMetersPerSecond || next.windDirectionDegrees !== followed.windDirectionDegrees) {
      journey.locate(followed.windMetersPerSecond, followed.windDirectionDegrees)
      journey.startAgainHere()
    }
  }

  /** By the date alone, not the frames, which each counts for itself: any two with the same settings are together. @hot */
  protected liveByDate(seconds: number): void {
    const { followed, journey, lived } = this

    journey.leaveFrom(followed.position)
    journey.clock.startFrom(seconds)
    lived.startFrom(seconds)
  }

  /** Taken off the earth: it stays as it is, whatever the date does until it is back. */
  keep(): void {
    this.lastDateMilliseconds = Number.NaN
    this.lived.keep()
    this.journey.clock.keep()
  }
}
