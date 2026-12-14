import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { PerspectiveCamera, Quaternion, Vector2, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { setCameraView, toCartesian } from '../src/core/camera.js'
import {
  angularVelocityOf,
  dampingRetention,
  dragGlobe,
  EARTH_RADIUS_METERS,
  fitGlobeClippingPlanes,
  intersectSphereOrHorizon,
  keepAboveGround,
  levelCamera,
  maximumGlobeDistanceMeters,
  riseAroundPoint,
  rotateAroundPivot,
  spinAboutCenter,
  tiltAtRadians,
  zoomOutFromCenter,
  zoomTowards,
  zoomTowardsOnGlobe,
} from '../src/core/globe/globeMotion.js'
import { getScreenRay } from '../src/core/TouchGestures.js'
import { createCartographicTarget } from './helpers/cartographicTarget.js'

const cameraAt = (view: Parameters<typeof setCameraView>[1]): PerspectiveCamera => {
  const camera = new PerspectiveCamera(60, 1.5, 1, 1e9)

  setCameraView(camera, view)

  return camera
}
/** Where the camera looks, against the ground's normal under it: 0 straight down, 90 at the horizon, in degrees. */
const pitchFromDownDegrees = (camera: PerspectiveCamera): number => {
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld)
  const up = WGS84_ELLIPSOID.getPositionToNormal(camera.position, new Vector3())

  return (Math.acos(-forward.dot(up)) * 180) / Math.PI
}
/** Where the camera faces on the ground, clockwise from north, in degrees. */
const headingDegrees = (camera: PerspectiveCamera): number => {
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld)
  const cartographic = createCartographicTarget()

  WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
  const east = new Vector3()
  const north = new Vector3()
  const up = new Vector3()

  WGS84_ELLIPSOID.getEastNorthUpAxes(cartographic.lat, cartographic.lon, east, north, up)

  return (Math.atan2(forward.dot(east), forward.dot(north)) * 180) / Math.PI
}
const rollDegrees = (camera: PerspectiveCamera): number => {
  const right = new Vector3(1, 0, 0).transformDirection(camera.matrixWorld)
  const up = WGS84_ELLIPSOID.getPositionToNormal(camera.position, new Vector3())

  return (Math.asin(right.dot(up)) * 180) / Math.PI
}
/** Where the top of the screen points on the ground, clockwise from north, in degrees: the heading looking straight down. */
const screenUpHeadingDegrees = (camera: PerspectiveCamera): number => {
  const screenUp = new Vector3(0, 1, 0).transformDirection(camera.matrixWorld)
  const cartographic = createCartographicTarget()

  WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
  const east = new Vector3()
  const north = new Vector3()
  const up = new Vector3()

  WGS84_ELLIPSOID.getEastNorthUpAxes(cartographic.lat, cartographic.lon, east, north, up)

  return (Math.atan2(screenUp.dot(east), screenUp.dot(north)) * 180) / Math.PI
}
const screenPointOf = (camera: PerspectiveCamera, point: Vector3): Vector2 => {
  const projected = point.clone().project(camera)

  return new Vector2(projected.x, projected.y)
}

// Regression: from far out, the camera came down along the line to the point keeping its direction in space, so it
// reached the ground tilted sideways and levelling it spun the view (a north-up view ended 139° round).
describe('globe camera moves, the sphere and drags', () => {
  it('meets the sphere, or its horizon beside it', () => {
    const camera = cameraAt({ center: [0, 0], distanceMeters: 2e7, pitchDegrees: -90 })
    const onGlobe = intersectSphereOrHorizon(getScreenRay(camera, new Vector2(0, 0)), EARTH_RADIUS_METERS, new Vector3())

    expect(onGlobe.length()).toBeCloseTo(EARTH_RADIUS_METERS, 0)
    expect(onGlobe.x).toBeGreaterThan(0)
    const beside = intersectSphereOrHorizon(getScreenRay(camera, new Vector2(0.99, 0.99)), EARTH_RADIUS_METERS, new Vector3())

    expect(beside.length()).toBeCloseTo(EARTH_RADIUS_METERS, 0)
  })

  it('keeps the grabbed point under the pointer through a drag', () => {
    const camera = cameraAt({ center: [2.35, 48.85], distanceMeters: 50_000, pitchDegrees: -60, headingDegrees: 30 })
    const grabbed = intersectSphereOrHorizon(getScreenRay(camera, new Vector2(0.1, -0.2)), EARTH_RADIUS_METERS, new Vector3())
    const pointer = new Vector2(0.4, 0.1)

    // As a drag: several steps towards the pointer.
    for (let step = 1; step <= 4; step++) dragGlobe(camera, grabbed, getScreenRay(camera, new Vector2(0.1, -0.2).lerp(pointer, step / 4)))

    const seen = screenPointOf(camera, grabbed)

    expect(seen.x).toBeCloseTo(pointer.x, 3)
    expect(seen.y).toBeCloseTo(pointer.y, 3)
  })

  it('zooms in towards the point, which stays under the pointer', () => {
    const camera = cameraAt({ center: [10, 45], distanceMeters: 100_000, pitchDegrees: -50 })
    const pointer = new Vector2(0.3, -0.4)
    const point = intersectSphereOrHorizon(getScreenRay(camera, pointer), EARTH_RADIUS_METERS, new Vector3())
    const before = camera.position.distanceTo(point)

    zoomTowards(camera, point, 0.25, 10)
    expect(camera.position.distanceTo(point)).toBeCloseTo((before - 10) * 0.75 + 10, 3)
    const seen = screenPointOf(camera, point)

    expect(seen.x).toBeCloseTo(pointer.x, 6)
    expect(seen.y).toBeCloseTo(pointer.y, 6)
    zoomTowards(camera, point, 5, 10)
    expect(camera.position.distanceTo(point)).toBeCloseTo(10, 3)
  })
})

describe('globe camera moves, zooming in on the globe and slopes', () => {
  it('zooms in on the globe keeping heading, pitch and the point under the pointer', () => {
    const camera = cameraAt({ center: [10, 45], distanceMeters: 100_000, pitchDegrees: -50, headingDegrees: 70 })
    const pitch = pitchFromDownDegrees(camera)
    const heading = headingDegrees(camera)
    const pointer = new Vector2(0.3, -0.4)
    const point = intersectSphereOrHorizon(getScreenRay(camera, pointer), EARTH_RADIUS_METERS, new Vector3())
    const heightBefore = WGS84_ELLIPSOID.getPositionElevation(camera.position)

    zoomTowardsOnGlobe(camera, point, 0.25, 10)
    expect(WGS84_ELLIPSOID.getPositionElevation(camera.position)).toBeLessThan(heightBefore)
    expect(pitchFromDownDegrees(camera)).toBeCloseTo(pitch, 1)
    // Within the meridians closing in over the few tens of kilometres crossed.
    expect(headingDegrees(camera)).toBeCloseTo(heading, 0)
    const seen = screenPointOf(camera, point)

    expect(seen.x).toBeCloseTo(pointer.x, 6)
    expect(seen.y).toBeCloseTo(pointer.y, 6)
  })

  it('zooms in on a far slope seen nearly level, and on a summit above the camera, by the step and under the pointer', () => {
    const cases = [
      // Nearly level, 3 km up: the pointer's ray dips below the point's sphere before reaching it.
      { view: { center: [7, 46, 3000] as [number, number, number], distanceMeters: 0.001, pitchDegrees: -0.2, headingDegrees: 40 }, along: 50_000 },
      // In a valley, a summit 500 m and 2 km away, above the camera.
      { view: { center: [7, 46, 1000] as [number, number, number], distanceMeters: 0.001, pitchDegrees: 10, headingDegrees: 200 }, along: 500 },
      { view: { center: [7, 46, 1000] as [number, number, number], distanceMeters: 0.001, pitchDegrees: 10, headingDegrees: 200 }, along: 2000 },
    ]

    for (const { view, along } of cases) {
      const camera = cameraAt(view)
      const pointer = new Vector2(0.1, 0.2)
      const ray = getScreenRay(camera, pointer)
      const point = ray.at(along, new Vector3())
      const before = camera.position.distanceTo(point)

      zoomTowardsOnGlobe(camera, point, 0.25, 10)
      // By the step, within the small shift of turning with the ground crossed.
      expect(camera.position.distanceTo(point) / ((before - 10) * 0.75 + 10)).toBeCloseTo(1, 1)
      const seen = screenPointOf(camera, point)

      expect(seen.x).toBeCloseTo(pointer.x, 5)
      expect(seen.y).toBeCloseTo(pointer.y, 5)
    }
  })
})

describe('globe camera moves, zooming from far out and in', () => {
  it('zooms in from far out without turning or tilting the view', () => {
    const camera = cameraAt({ center: [0, 0], distanceMeters: 2.5e7, pitchDegrees: -90 })
    const pointer = new Vector2(0.15, 0.1)
    let heading = screenUpHeadingDegrees(camera)

    for (let step = 0; step < 120; step++) {
      const point = intersectSphereOrHorizon(getScreenRay(camera, pointer), EARTH_RADIUS_METERS, new Vector3())

      zoomTowardsOnGlobe(camera, point, 0.0625, 10)
      levelCamera(camera)
      const seen = screenPointOf(camera, point)

      expect(seen.x).toBeCloseTo(pointer.x, 5)
      expect(seen.y).toBeCloseTo(pointer.y, 5)
      expect(pitchFromDownDegrees(camera)).toBeLessThan(0.5)
      const nextHeading = screenUpHeadingDegrees(camera)

      // Only the meridians closing in turn it, a fraction of a degree per step.
      expect(Math.abs(nextHeading - heading)).toBeLessThan(0.5)
      heading = nextHeading
    }

    expect(WGS84_ELLIPSOID.getPositionElevation(camera.position)).toBeLessThan(30_000)
    expect(Math.abs(heading)).toBeLessThan(10)
  })

  it('zooms out near the ground keeping heading, pitch and the point under the pointer', () => {
    const camera = cameraAt({ center: [6.86, 45.83, 4000], distanceMeters: 5000, pitchDegrees: -20, headingDegrees: 120 })
    const pitch = pitchFromDownDegrees(camera)
    const heading = headingDegrees(camera)
    const pointer = new Vector2(-0.2, -0.3)
    const ray = getScreenRay(camera, pointer)
    const point = intersectSphereOrHorizon(ray, toCartesian([6.86, 45.83, 3000]).length(), new Vector3())
    const heightBefore = WGS84_ELLIPSOID.getPositionElevation(camera.position)

    riseAroundPoint(camera, point, ray.direction.clone(), 0.2)
    expect(WGS84_ELLIPSOID.getPositionElevation(camera.position)).toBeGreaterThan(heightBefore)
    expect(pitchFromDownDegrees(camera)).toBeCloseTo(pitch, 1)
    expect(headingDegrees(camera)).toBeCloseTo(heading, 1)
    const seen = screenPointOf(camera, point)

    expect(seen.x).toBeCloseTo(pointer.x, 3)
    expect(seen.y).toBeCloseTo(pointer.y, 3)
  })

  it('zooms out from the centre up to the farthest distance, turning towards the globe', () => {
    const camera = cameraAt({ center: [0, 20], distanceMeters: 8e6, pitchDegrees: -40 })
    const maximum = maximumGlobeDistanceMeters(camera)

    for (let step = 0; step < 200; step++) zoomOutFromCenter(camera, 0.2, maximum, 0.2)

    expect(camera.position.length()).toBeCloseTo(maximum, -1)
    const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld)

    expect(forward.dot(camera.position.clone().negate().normalize())).toBeGreaterThan(0.999)
  })
})

describe('globe camera moves, levelling, planes and horizon rays', () => {
  it('levels the camera and keeps it above the ground', () => {
    const camera = cameraAt({ center: [0, 0], distanceMeters: 2000, pitchDegrees: -30 })

    camera.rotateZ(0.3)
    camera.updateMatrixWorld()
    expect(Math.abs(rollDegrees(camera))).toBeGreaterThan(5)
    levelCamera(camera)
    expect(rollDegrees(camera)).toBeCloseTo(0, 4)

    const height = WGS84_ELLIPSOID.getPositionElevation(camera.position)

    expect(keepAboveGround(camera, height - 100, 10)).toBe(false)
    expect(keepAboveGround(camera, height + 500, 10)).toBe(true)
    expect(WGS84_ELLIPSOID.getPositionElevation(camera.position)).toBeCloseTo(height + 510, 3)
  })

  it('fits the near and far planes to the height', () => {
    const ground = cameraAt({ center: [0, 0], distanceMeters: 2, pitchDegrees: -10 })

    fitGlobeClippingPlanes(ground)
    expect(ground.near).toBeLessThan(2)
    expect(ground.far).toBeGreaterThan(100_000)
    const space = cameraAt({ center: [0, 0], distanceMeters: 3e7, pitchDegrees: -90 })

    fitGlobeClippingPlanes(space)
    expect(space.near).toBeGreaterThan(1e7)
    expect(space.far).toBeGreaterThan(3e7)
  })

  it('drags from below the grabbed point without swinging across the planet', () => {
    // A camera in a valley, 1500 m up, grabbing a slope at 4000 m.
    const camera = cameraAt({ center: [6.87, 45.92, 1000], distanceMeters: 600, pitchDegrees: -60 })
    const grabbed = toCartesian([6.86, 45.83, 4000])
    const before = camera.position.clone()

    dragGlobe(camera, grabbed, getScreenRay(camera, new Vector2(0, -0.8)))
    expect(camera.position.distanceTo(before)).toBeLessThan(50_000)
  })

  it('maps rays beside the globe onto its horizon, continuously', () => {
    const camera = cameraAt({ center: [0, 0, 1000], distanceMeters: 1000, pitchDegrees: 0 })
    const below = intersectSphereOrHorizon(getScreenRay(camera, new Vector2(0, -0.01)), EARTH_RADIUS_METERS - 10, new Vector3())
    const above = intersectSphereOrHorizon(getScreenRay(camera, new Vector2(0, 0.5)), EARTH_RADIUS_METERS - 10, new Vector3())

    // Both far ahead, not at the camera's feet.
    expect(below.distanceTo(camera.position)).toBeGreaterThan(50_000)
    expect(above.distanceTo(camera.position)).toBeGreaterThan(50_000)
  })

  it('zooms towards the centre into the sky', () => {
    const camera = cameraAt({ center: [0, 0], distanceMeters: 3e7, pitchDegrees: -90 })
    const before = camera.position.length()

    zoomOutFromCenter(camera, -0.1, Infinity)
    expect(camera.position.length()).toBeCloseTo(before - (before - EARTH_RADIUS_METERS) * 0.1, -1)
  })
})

describe('globe camera moves, turning and tilting about a pivot', () => {
  it('turns and tilts about the pivot, within the tilt range', () => {
    const camera = cameraAt({ center: [6.86, 45.83, 1000], distanceMeters: 8000, pitchDegrees: -60, headingDegrees: 10 })
    const pivot = toCartesian([6.86, 45.83, 1000])
    const up = WGS84_ELLIPSOID.getPositionToNormal(pivot, new Vector3())
    const distance = camera.position.distanceTo(pivot)

    rotateAroundPivot(camera, { pivot, groundUp: up, headingRadians: Math.PI / 4, tiltRadians: 0.2, minimumTiltRadians: 0, maximumTiltRadians: Math.PI / 2 })
    // The pivot stays at the centre of the screen, at the same distance.
    const seen = screenPointOf(camera, pivot)

    expect(seen.x).toBeCloseTo(0, 6)
    expect(seen.y).toBeCloseTo(0, 6)
    expect(camera.position.distanceTo(pivot)).toBeCloseTo(distance, 3)
    expect(headingDegrees(camera)).toBeCloseTo(55, 0)
    expect((tiltAtRadians(camera, up) * 180) / Math.PI).toBeCloseTo(30 + (0.2 * 180) / Math.PI, 3)
    // About the pivot's normal, not the camera's: a ten-thousandth of a degree of roll, levelled after.
    expect(rollDegrees(camera)).toBeCloseTo(0, 2)
    // Clamped at the steepest tilt, and at straight down.
    rotateAroundPivot(camera, { pivot, groundUp: up, headingRadians: 0, tiltRadians: 2, minimumTiltRadians: 0, maximumTiltRadians: Math.PI / 3 })
    expect(tiltAtRadians(camera, up)).toBeCloseTo(Math.PI / 3, 6)
    rotateAroundPivot(camera, { pivot, groundUp: up, headingRadians: 0, tiltRadians: -3, minimumTiltRadians: 0.1, maximumTiltRadians: Math.PI / 3 })
    expect(tiltAtRadians(camera, up)).toBeCloseTo(0.1, 6)
  })

  it('keeps the camera above a pivot that sits high on the screen while tilting to the horizon', () => {
    const camera = cameraAt({ center: [6.86, 45.83], distanceMeters: 2000, pitchDegrees: -50 })
    // The point 2 km away along the ray through the top of the screen.
    const pivot = new Vector3(0, 0.8, 0.5).unproject(camera).sub(camera.position).setLength(2000).add(camera.position)
    const up = WGS84_ELLIPSOID.getPositionToNormal(pivot, new Vector3())

    for (let step = 0; step < 40; step++) {
      rotateAroundPivot(camera, { pivot, groundUp: up, headingRadians: 0, tiltRadians: 0.05, minimumTiltRadians: 0, maximumTiltRadians: (80 * Math.PI) / 180 })
    }

    expect(camera.position.clone().sub(pivot).dot(up)).toBeGreaterThan(0)
  })
})

describe('globe camera moves, flings', () => {
  it('measures a drag turn as an angular velocity, and a fling goes on along it', () => {
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.01)
    const velocity = angularVelocityOf(turn, 1 / 60, new Vector3())

    expect(velocity.x).toBeCloseTo(0, 9)
    expect(velocity.y).toBeCloseTo(0, 9)
    expect(velocity.z).toBeCloseTo(0.6, 9)
    // The same turn written as -q is measured the same way round.
    const negated = new Quaternion(-turn.x, -turn.y, -turn.z, -turn.w)

    expect(angularVelocityOf(negated, 1 / 60, new Vector3()).z).toBeCloseTo(0.6, 9)
    expect(angularVelocityOf(new Quaternion(), 1 / 60, new Vector3()).length()).toBe(0)

    // A drag, then a fling of one frame at its speed, turns the camera again by as much.
    const camera = cameraAt({ center: [2, 48], distanceMeters: 20000, pitchDegrees: -90 })
    const grabbed = toCartesian([2, 48, 0])
    const applied = new Quaternion()
    const before = camera.position.clone()

    dragGlobe(camera, grabbed, getScreenRay(camera, new Vector2(0.1, 0)), applied)
    const dragged = camera.position.clone()
    const dragVelocity = angularVelocityOf(applied, 1 / 60, new Vector3())

    spinAboutCenter(camera, dragVelocity, 1 / 60)
    expect(camera.position.distanceTo(dragged)).toBeCloseTo(dragged.distanceTo(before), 1)
    expect(camera.position.clone().sub(dragged).dot(dragged.clone().sub(before))).toBeGreaterThan(0)
  })

  it('damps a fling the same over a second at any frame rate', () => {
    expect(dampingRetention(0.15, 1 / 60)).toBeCloseTo(0.85, 12)
    expect(dampingRetention(0.15, 1 / 120) ** 120).toBeCloseTo(dampingRetention(0.15, 1 / 30) ** 30, 12)
    expect(dampingRetention(0, 1)).toBe(1)
  })
})
