import { Earth, toCartesian } from '@earthkit/globe'
import { MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { FirstPersonController } from '../src/FirstPersonController.js'
import { FlyController } from '../src/FlyController.js'
import { clampAboveTerrain, geodeticFromCartesian } from '../src/geodesy.js'
import { OrbitTargetController } from '../src/OrbitTargetController.js'
import { orientCamera, readHeadingPitch } from '../src/orientation.js'

const PARIS = { longitudeDegrees: 2.35, latitudeDegrees: 48.86 }

/** An earth whose terrain stands `groundMeters` high everywhere. */
function createEarth(groundMeters: number | null = 100) {
  const earth = new Earth()
  ;(earth as unknown as { terrain: object }).terrain = { sampleElevation: () => groundMeters }
  const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 1e8)
  return { earth, camera }
}

function heightOf(position: Vector3): number {
  return geodeticFromCartesian(position).heightMeters
}

function press(element: HTMLElement, code: string): void {
  element.dispatchEvent(new KeyboardEvent('keydown', { code }))
}

function frames(controller: { update(deltaSeconds: number): void }, count: number): void {
  for (let frame = 0; frame < count; frame++) controller.update(1 / 60)
}

describe('geodesy and orientation', () => {
  it('turns ECEF positions back into longitude, latitude and height', () => {
    for (const position of [
      { longitudeDegrees: 2.35, latitudeDegrees: 48.86, heightMeters: 35 },
      { longitudeDegrees: -122.4, latitudeDegrees: -37.8, heightMeters: 8848 },
      { longitudeDegrees: 45, latitudeDegrees: 89.999, heightMeters: 400_000 },
    ]) {
      const geodetic = geodeticFromCartesian(toCartesian(position))
      expect(MathUtils.radToDeg(geodetic.longitudeRadians)).toBeCloseTo(position.longitudeDegrees, 9)
      expect(MathUtils.radToDeg(geodetic.latitudeRadians)).toBeCloseTo(position.latitudeDegrees, 9)
      expect(geodetic.heightMeters).toBeCloseTo(position.heightMeters, 3)
    }
  })

  it('orients a camera level at a heading and pitch, and reads them back, straight down included', () => {
    const camera = new PerspectiveCamera()
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 500 }))
    orientCamera(camera, MathUtils.degToRad(30), MathUtils.degToRad(-20))
    const view = readHeadingPitch(camera)
    expect(MathUtils.radToDeg(view.headingRadians)).toBeCloseTo(30, 6)
    expect(MathUtils.radToDeg(view.pitchRadians)).toBeCloseTo(-20, 6)
    orientCamera(camera, MathUtils.degToRad(-60), -Math.PI / 2)
    expect(MathUtils.radToDeg(readHeadingPitch(camera).headingRadians)).toBeCloseTo(-60, 6)
  })

  it('lifts a camera under the terrain to the minimum height above it', () => {
    const { earth, camera } = createEarth(300)
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 250 }))
    expect(clampAboveTerrain(earth, camera, 2)).toBe(true)
    expect(heightOf(camera.position)).toBeCloseTo(302, 3)
    expect(clampAboveTerrain(earth, camera, 2)).toBe(false)
  })
})

describe('FirstPersonController', () => {
  it('walks where it looks at walking speed, eyes above the ground', () => {
    const { earth, camera } = createEarth(100)
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 101.7 }))
    orientCamera(camera, 0, MathUtils.degToRad(-10))
    const walker = new FirstPersonController(earth)
    const element = document.createElement('div')
    walker.setCamera(camera)
    walker.attach(element)
    let starts = 0
    walker.onStart = () => starts++
    const start = camera.position.clone()
    press(element, 'KeyW')
    expect(starts).toBe(1)
    frames(walker, 60)
    // A second at 5 m/s, north, along the ground whatever the pitch.
    expect(camera.position.distanceTo(start)).toBeCloseTo(5, 1)
    expect(geodeticFromCartesian(camera.position).latitudeRadians).toBeGreaterThan(geodeticFromCartesian(start).latitudeRadians)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 2)
    expect(MathUtils.radToDeg(readHeadingPitch(camera).pitchRadians)).toBeCloseTo(-10, 4)
    walker.dispose()
  })

  it('comes down from the sky to the ground, and never goes under it', () => {
    const { earth, camera } = createEarth(100)
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 5000 }))
    orientCamera(camera, 0, 0)
    const walker = new FirstPersonController(earth)
    walker.setCamera(camera)
    frames(walker, 120)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 0)
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 50 }))
    frames(walker, 1)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 3)
  })
})

describe('FlyController', () => {
  it('climbs with E, faster the higher it is, and slows to a stop when let go', () => {
    const { earth, camera } = createEarth(0)
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 100 }))
    orientCamera(camera, 0, 0)
    const drone = new FlyController(earth)
    const element = document.createElement('div')
    drone.setCamera(camera)
    drone.attach(element)
    press(element, 'KeyE')
    frames(drone, 60)
    const climbed = heightOf(camera.position) - 100
    // Speed 0.5 × height, eased in: more than at 100 m alone over a second's ease, less than unbounded.
    expect(climbed).toBeGreaterThan(20)
    expect(climbed).toBeLessThan(200)
    element.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE' }))
    frames(drone, 180)
    expect(drone.velocity.length()).toBe(0)
    drone.dispose()
  })

  it('stays above the terrain when flying down into it', () => {
    const { earth, camera } = createEarth(100)
    camera.position.copy(toCartesian({ ...PARIS, heightMeters: 110 }))
    orientCamera(camera, 0, 0)
    const drone = new FlyController(earth)
    const element = document.createElement('div')
    drone.setCamera(camera)
    drone.attach(element)
    press(element, 'KeyQ')
    frames(drone, 300)
    expect(heightOf(camera.position)).toBeCloseTo(102, 3)
    drone.dispose()
  })
})

describe('OrbitTargetController', () => {
  it('orbits the target at its distance, follows it, and turns on its own', () => {
    const { earth, camera } = createEarth(0)
    let target = { ...PARIS, heightMeters: 0 }
    const orbit = new OrbitTargetController(earth, { target: () => target, distanceMeters: 300, headingDegrees: 20, pitchDegrees: -30 })
    orbit.setCamera(camera)
    orbit.update(1 / 60)
    expect(camera.position.distanceTo(toCartesian(target))).toBeCloseTo(300, 3)
    const view = readHeadingPitch(camera)
    expect(MathUtils.radToDeg(view.pitchRadians)).toBeCloseTo(-30, 0)
    target = { ...target, longitudeDegrees: target.longitudeDegrees + 0.001 }
    frames(orbit, 120)
    expect(camera.position.distanceTo(toCartesian(target))).toBeCloseTo(300, 0)
    orbit.autoRotateRadiansPerSecond = Math.PI / 2
    const heading = orbit.headingRadians
    frames(orbit, 60)
    expect(orbit.headingRadians - heading).toBeCloseTo(Math.PI / 2, 6)
  })
})
