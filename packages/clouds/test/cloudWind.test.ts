import type { Earth } from '@earthkit/globe'
import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { CloudShading } from '../src/cloudShading.js'
import { resolveCloudState, type CloudSettings } from '../src/cloudSettings.js'
import { CloudWind } from '../src/cloudWind.js'
import { WGS84_EQUATORIAL_RADIUS_METERS } from '../src/index.js'

const RADIUS = WGS84_EQUATORIAL_RADIUS_METERS
const at = (longitudeDegrees: number, latitudeDegrees: number): Vector3 => {
  const longitude = (longitudeDegrees * Math.PI) / 180
  const latitude = (latitudeDegrees * Math.PI) / 180

  return new Vector3(Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)).multiplyScalar(RADIUS)
}

/** Where a cloud over `camera` goes in a wind, metres east and north, after `seconds` of date. */
const drift = (settings: CloudSettings, camera: Vector3, seconds = 100) => {
  const wind = new CloudWind(camera)
  const shading = new CloudShading(() => 'high')
  const state = resolveCloudState(settings)
  const earth = { date: new Date(0) }
  const go = (toSeconds: number): void => {
    earth.date = new Date(toSeconds * 1000)
    wind.advance(shading, state, earth as Earth, 0)
  }

  go(0)
  go(seconds)
  const back = (wind as unknown as { turnBack: Quaternion }).turnBack
  const moved = camera.clone().applyQuaternion(back.clone().invert()).sub(camera)
  const east = new Vector3(-camera.y, camera.x, 0).normalize()
  const north = camera.clone().normalize().cross(east)

  return { east: moved.dot(east), north: moved.dot(north), wind, shading, go, back }
}

describe('CloudWind', () => {
  it('carries the clouds at the wind’s speed, away from where it blows, at any latitude and longitude', () => {
    for (const camera of [at(0, 0), at(120, 45), at(-75, -60)]) {
      for (const [from, east, north] of [
        [270, 1, 0],
        [90, -1, 0],
        [0, 0, -1],
        [180, 0, 1],
        [225, Math.SQRT1_2, Math.SQRT1_2],
      ] as const) {
        const moved = drift({ windMetersPerSecond: 10, windDirectionDegrees: from }, camera)

        expect(moved.east).toBeCloseTo(1000 * east, 0)
        expect(moved.north).toBeCloseTo(1000 * north, 0)
      }
    }
  })

  it('goes back to the same sky as the date does', () => {
    const { go, back, shading } = drift({ windMetersPerSecond: 20, windDirectionDegrees: 310 }, at(10, 50), 6 * 3600)

    expect(back.angleTo(new Quaternion())).toBeGreaterThan(0.05)
    go(0)
    expect(back.angleTo(new Quaternion())).toBeLessThan(1e-7)
    expect(shading.evolution.value).toBeCloseTo(0, 9)
  })

  it('keeps the latitudes of the globe in a west wind', () => {
    const { shading } = drift({ windMetersPerSecond: 20 }, at(10, 50), 6 * 3600)

    expect(at(-60, 30).applyMatrix3(shading.windTurn.value).z).toBeCloseTo(at(-60, 30).z, 0)
  })
})

describe('the wind over cirrus and coverage maps', () => {
  it('lays the cirrus’ fibres along the wind, and as they were in a west wind', () => {
    const camera = at(30, 40)

    // The point downwind lies east of the camera in the fibres' own frame, at the same latitude.
    for (const [from, east, north] of [
      [270, 1, 0],
      [180, 0, 1],
      [45, -Math.SQRT1_2, -Math.SQRT1_2],
    ] as const) {
      const { shading } = drift({ windMetersPerSecond: 0, windDirectionDegrees: from }, camera)
      const eastAxis = new Vector3(-camera.y, camera.x, 0).normalize()
      const northAxis = camera.clone().normalize().cross(eastAxis)
      const downwind = camera
        .clone()
        .addScaledVector(eastAxis, 1000 * east)
        .addScaledVector(northAxis, 1000 * north)
      const here = camera.clone().applyMatrix3(shading.fibreTurn.value)
      const there = downwind.applyMatrix3(shading.fibreTurn.value)

      expect(Math.abs(there.z - here.z)).toBeLessThan(1)
      expect(here.x * there.y - here.y * there.x).toBeGreaterThan(0)
    }

    const { shading } = drift({ windDirectionDegrees: 270 }, camera)

    expect(camera.clone().applyMatrix3(shading.fibreTurn.value).distanceTo(camera)).toBeLessThan(1e-3)
  })

  it('waits for the camera to be placed before laying the fibres', () => {
    const camera = new Vector3(0, 0, 5)
    const { shading, go } = drift({ windMetersPerSecond: 0, windDirectionDegrees: 180 }, camera)

    camera.copy(at(-74, 40))
    go(200)
    const placed = drift({ windMetersPerSecond: 0, windDirectionDegrees: 180 }, camera)

    expect(shading.fibreTurn.value.elements).toEqual(placed.shading.fibreTurn.value.elements)
  })

  it('moves a coverage map only from where it loaded, and counts the way it comes', () => {
    const camera = at(0, 20)
    const { wind, shading, go } = drift({ windMetersPerSecond: 10, windDirectionDegrees: 180 }, camera)
    const read = new Vector3()

    wind.startMap(shading)
    expect(wind.mapPoint(camera, read).distanceTo(camera)).toBeLessThan(0.01)
    go(200)
    // A south wind brings what was a kilometre further south.
    expect(read.copy(wind.mapPoint(camera, read)).z).toBeLessThan(camera.z)
    expect(read.distanceTo(camera)).toBeCloseTo(1000, 0)
    expect(read.distanceTo(camera.clone().applyMatrix3(shading.mapWindTurn.value))).toBeLessThan(0.01)
    expect(wind.travelledMeters).toBeCloseTo(2000)
  })
})
