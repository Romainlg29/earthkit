import type { Earth } from '@earthkit/globe'
import { Matrix4, Quaternion, Vector3 } from 'three'

import { EVOLUTION_PERIOD, EVOLUTION_RATE } from './cloudNodes.js'
import { cloudDriftMeters, type CloudState } from './cloudSettings.js'
import type { CloudShading } from './cloudShading.js'
import { WGS84_EQUATORIAL_RADIUS_METERS } from './shell.js'

/** Past the latitude with this cosine (78°), an east wind turns the clouds about the pole no faster: at the pole it could not. */
const SMALLEST_LATITUDE_COSINE = 0.2

const scratchTurn = new Quaternion()
const scratchAxis = new Vector3()
const scratchMatrix = new Matrix4()

/**
 * How far the wind has carried the clouds, by frame time or with the date of the earth: a turn of the globe's clouds, at the
 * wind's speed and in its direction around the camera. Its eastward part turns them about the poles, so that a coverage map
 * keeps its latitudes; its northward part about an axis across the camera's meridian.
 *
 * @internal
 */
export class CloudWind {
  /** The camera, ECEF, kept up to date by its owner: where the wind's direction is measured. */
  protected readonly camera: Vector3
  /** Turns a point of the globe back to where the noise is read for it. */
  protected readonly turnBack = new Quaternion()
  /** The turn from the noise to the clouds as the coverage map loaded: the map drifts from there. */
  protected readonly mapStart = new Quaternion()
  protected readonly mapTurnBack = new Quaternion()
  /** All the way the clouds have come, back and forth, metres: it only grows. */
  travelledMeters = 0
  /** The earth's date at the last update, milliseconds since 1970 (NaN before the first): `windFollowsDate` drifts by its change. */
  protected lastDateMilliseconds = Number.NaN
  /** How far the wind carried the clouds by frame time since the date last changed, metres (`cloudDriftMeters`). */
  protected freeDriftMeters = 0

  constructor(camera: Vector3) {
    this.camera = camera
  }

  /** Forgets the date, for clouds installed again. */
  reset(): void {
    this.lastDateMilliseconds = Number.NaN
    this.freeDriftMeters = 0
  }

  /** Moves the clouds by the wind over the frame, or with the earth's date, and reshapes them as they drift. @hot */
  advance(shading: CloudShading, state: CloudState, earth: Earth, deltaSeconds: number): void {
    const { windMetersPerSecond, windFollowsDate, cloudSizeMeters } = state
    const dateMilliseconds = earth.date.getTime()
    const dateChanged =
      windFollowsDate && Number.isFinite(this.lastDateMilliseconds) && Number.isFinite(dateMilliseconds) && dateMilliseconds !== this.lastDateMilliseconds
    const dateChangeSeconds = dateChanged ? (dateMilliseconds - this.lastDateMilliseconds) / 1000 : null
    const advanceMeters = cloudDriftMeters(windMetersPerSecond, deltaSeconds, dateChangeSeconds, this.freeDriftMeters)

    this.freeDriftMeters = windFollowsDate && !dateChanged ? this.freeDriftMeters + advanceMeters : 0
    this.lastDateMilliseconds = dateMilliseconds
    // Nothing to move while the wind is still or the frame has no usable time: the uniforms already hold the turn.
    if (advanceMeters === 0) return

    this.turn(advanceMeters, state.windDirectionDegrees)
    this.show(shading)
    // Signed by the time (the drift against the wind's direction), so the clouds unform as the date goes back. Kept within [0, EVOLUTION_PERIOD).
    const evolution = (shading.evolution.value + (advanceMeters * Math.sign(windMetersPerSecond) * EVOLUTION_RATE) / cloudSizeMeters) % EVOLUTION_PERIOD

    shading.evolution.value = evolution < 0 ? evolution + EVOLUTION_PERIOD : evolution
  }

  /** Lets the coverage map drift from here on, as it has just loaded. */
  startMap(shading: CloudShading): void {
    this.mapStart.copy(this.turnBack).invert()
    this.show(shading)
  }

  /** Where the coverage map is read for a point of the globe, into `target`. @hot */
  mapPoint(point: Vector3, target: Vector3): Vector3 {
    return target.copy(point).applyQuaternion(this.mapTurnBack)
  }

  /** Turns the clouds `meters` further downwind, as the wind blows at the camera. @hot */
  protected turn(meters: number, directionDegrees: number): void {
    const { x, y, z } = this.camera
    const direction = (directionDegrees * Math.PI) / 180
    const radians = meters / WGS84_EQUATORIAL_RADIUS_METERS
    const fromAxis = Math.sqrt(x * x + y * y)
    const distance = Math.sqrt(fromAxis * fromAxis + z * z)
    const latitudeCosine = distance > 0 ? Math.max(fromAxis / distance, SMALLEST_LATITUDE_COSINE) : 1
    // Blowing from the direction: from the west, 270, towards the east.
    const eastward = -Math.sin(direction)
    const northward = -Math.cos(direction)

    // About the west at the camera for the northward part, and the pole for the eastward one; at a pole any west does.
    scratchAxis.set(fromAxis > 0 ? y / fromAxis : 0, fromAxis > 0 ? -x / fromAxis : -1, 0).multiplyScalar(northward)
    scratchAxis.z = eastward / latitudeCosine
    const rate = scratchAxis.length()

    // One turn for both parts, so that the same wind back undoes it.
    scratchTurn.setFromAxisAngle(scratchAxis.divideScalar(rate), -radians * rate)
    this.turnBack.multiply(scratchTurn).normalize()
    this.travelledMeters += Math.abs(meters)
  }

  /** Sets the uniforms the shaders read. @hot */
  protected show(shading: CloudShading): void {
    this.mapTurnBack.multiplyQuaternions(this.mapStart, this.turnBack)
    shading.windTurn.value.setFromMatrix4(scratchMatrix.makeRotationFromQuaternion(this.turnBack))
    shading.mapWindTurn.value.setFromMatrix4(scratchMatrix.makeRotationFromQuaternion(this.mapTurnBack))
  }
}
