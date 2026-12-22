import { Group, PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { geodeticToEarthCentered } from '../src/geodesy.js'
import { GroundPlane } from '../src/nodes.js'

const RADIANS = Math.PI / 180

const earthCentered = (longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): Vector3 => {
  const target = [0, 0, 0]

  geodeticToEarthCentered(longitudeDegrees * RADIANS, latitudeDegrees * RADIANS, heightMeters, target)

  return new Vector3(...(target as [number, number, number]))
}

describe('GroundPlane', () => {
  it('gives metres east, north and up of its anchor', () => {
    const plane = new GroundPlane()

    plane.place(7 * RADIANS, 46 * RADIANS, 500)
    const above = plane.fromEarthCentered(earthCentered(7, 46, 530), new Vector3())

    expect(above.x).toBeCloseTo(0, 5)
    expect(above.y).toBeCloseTo(0, 5)
    expect(above.z).toBeCloseTo(30, 5)
    // A minute of latitude is a nautical mile, near enough.
    expect(plane.fromEarthCentered(earthCentered(7, 46 + 1 / 60, 500), new Vector3()).y).toBeCloseTo(1852, -1)
  })

  it('lays geographic positions within a metre of their place, 10 km away, and back', () => {
    const plane = new GroundPlane()

    plane.place(7 * RADIANS, 46 * RADIANS, 0)
    const direct = plane.fromEarthCentered(earthCentered(7.08, 46.06, 0), new Vector3())
    const laid = plane.fromGeographic(7.08 * RADIANS, 46.06 * RADIANS, { x: 0, y: 0 })

    expect(Math.hypot(direct.x - laid.x, direct.y - laid.y)).toBeLessThan(1)
    const back = plane.toGeographic(direct.x, direct.y, { longitude: 0, latitude: 0, heightMeters: 0 })

    expect(back.longitude / RADIANS).toBeCloseTo(7.08, 5)
    expect(back.latitude / RADIANS).toBeCloseTo(46.06, 5)
  })

  it('crosses the antimeridian without going round the Earth', () => {
    const plane = new GroundPlane()

    plane.place(179.99 * RADIANS, 0, 0)
    const { x } = plane.fromGeographic(-179.99 * RADIANS, 0, { x: 0, y: 0 })

    expect(x).toBeGreaterThan(2000)
    expect(x).toBeLessThan(2500)
  })

  it('follows the camera exactly, on an earth moved off the origin', () => {
    const plane = new GroundPlane()
    const earth = new Group()
    const camera = new PerspectiveCamera()

    earth.position.set(1000, -2000, 3000)
    earth.rotation.set(0.1, 0.4, -0.2)
    earth.updateMatrixWorld(true)
    plane.place(-74 * RADIANS, 40.7 * RADIANS, 10)
    camera.position.copy(earthCentered(-74, 40.7, 12)).applyMatrix4(earth.matrixWorld)
    camera.updateMatrixWorld(true)
    plane.follow(camera, earth)
    expect(plane.camera.value.z).toBeCloseTo(2, 5)
    expect(plane.cameraFromAnchor.value.length()).toBeCloseTo(2, 5)
    expect(plane.cameraFromAnchor.value.dot(plane.up.value)).toBeCloseTo(2, 5)
  })
})
