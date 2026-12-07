import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { PerspectiveCamera, Plane, Sphere, Vector2, Vector3, type Raycaster } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import type { MapViewChange } from '../src/core/EarthCamera.js'
import type { CameraController } from '../src/core/CameraController.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnGlobe, applyTwoFingerTransformOnPlane, getScreenRay, getTiltRadians, type TwoFingerFrame } from '../src/core/TouchGestures.js'

function frame(previous: [number, number, number, number], current: [number, number, number, number], mode: TwoFingerFrame['mode'] = 'transform'): TwoFingerFrame {
  return {
    mode,
    previous: [new Vector2(previous[0], previous[1]), new Vector2(previous[2], previous[3])],
    current: [new Vector2(current[0], current[1]), new Vector2(current[2], current[3])],
    heightPixels: 700,
  }
}

function groundOnPlane(camera: PerspectiveCamera, plane: Plane, x: number, y: number): Vector3 {
  return getScreenRay(camera, new Vector2(x, y)).intersectPlane(plane, new Vector3())!
}

describe('two-finger gestures on the map', () => {
  const plane = new Plane(new Vector3(0, 0, 1), 0)
  function topDown(): PerspectiveCamera {
    const camera = new PerspectiveCamera(60, 0.6, 1, 1e8)
    camera.position.set(0, 0, 10_000)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    return camera
  }

  it('keeps the ground under both fingers while they pinch, twist and move together', () => {
    const camera = topDown()
    const gesture = frame([-0.2, 0, 0.2, 0], [-0.1, 0.3, 0.5, 0.1])
    const ground0 = groundOnPlane(camera, plane, -0.2, 0)
    const ground1 = groundOnPlane(camera, plane, 0.2, 0)
    expect(applyTwoFingerTransformOnPlane(camera, plane, gesture)).toBe(true)
    expect(groundOnPlane(camera, plane, -0.1, 0.3).distanceTo(ground0)).toBeLessThan(1e-6 * 10_000)
    expect(groundOnPlane(camera, plane, 0.5, 0.1).distanceTo(ground1)).toBeLessThan(1e-6 * 10_000)
  })

  it('keeps the same tilt and stays within the height limits', () => {
    const camera = topDown()
    // Fingers pinch in ten times: zoom out, capped
    applyTwoFingerTransformOnPlane(camera, plane, frame([-0.5, 0, 0.5, 0], [-0.05, 0, 0.05, 0]), { maximumHeightMeters: 20_000 })
    expect(camera.position.z).toBeCloseTo(20_000, 3)
    expect(getTiltRadians(camera, plane.normal)).toBeCloseTo(0, 9)
  })

  it('tilts towards the horizon when both fingers move up the screen, within the limit', () => {
    const camera = topDown()
    const pivot = new Vector3()
    applyTwoFingerTilt(camera, frame([-0.2, -0.5, 0.2, -0.5], [-0.2, 0, 0.2, 0], 'tilt'), pivot, plane.normal, Math.PI / 3)
    expect(getTiltRadians(camera, plane.normal)).toBeCloseTo(Math.PI / 4, 6)
    // Still looking at the pivot, from the same distance
    expect(groundOnPlane(camera, plane, 0, 0).length()).toBeLessThan(1e-3)
    expect(camera.position.length()).toBeCloseTo(10_000, 3)
    applyTwoFingerTilt(camera, frame([-0.2, -1, 0.2, -1], [-0.2, 1, 0.2, 1], 'tilt'), pivot, plane.normal, Math.PI / 3)
    expect(getTiltRadians(camera, plane.normal)).toBeCloseTo(Math.PI / 3, 6)
  })
})

describe('two-finger gestures on the globe', () => {
  function groundOnGlobe(camera: PerspectiveCamera, x: number, y: number): Vector3 {
    return WGS84_ELLIPSOID.intersectRay(getScreenRay(camera, new Vector2(x, y)), new Vector3())!
  }

  it('keeps the ground under the fingers when zoomed in', () => {
    const camera = new PerspectiveCamera(60, 0.6, 1, 1e8)
    setCameraView(camera, { longitudeDegrees: 2.35, latitudeDegrees: 48.85, distanceMeters: 20_000, pitchDegrees: -90 })
    const ground0 = groundOnGlobe(camera, -0.2, 0)
    const ground1 = groundOnGlobe(camera, 0.2, 0)
    applyTwoFingerTransformOnGlobe(camera, frame([-0.2, 0, 0.2, 0], [-0.3, 0.2, 0.3, -0.1]))
    // Within a few metres over a ~10 km span: the globe is not quite a plane
    expect(groundOnGlobe(camera, -0.3, 0.2).distanceTo(ground0)).toBeLessThan(20)
    expect(groundOnGlobe(camera, 0.3, -0.1).distanceTo(ground1)).toBeLessThan(20)
  })

  it('zooms towards the Earth from orbit when the fingers miss the globe', () => {
    const camera = new PerspectiveCamera(60, 0.6, 1, 1e9)
    setCameraView(camera, { longitudeDegrees: 0, latitudeDegrees: 0, distanceMeters: 40_000_000, pitchDegrees: -90 })
    const altitude = camera.position.length() - WGS84_ELLIPSOID.radius.x
    applyTwoFingerTransformOnGlobe(camera, frame([-0.9, 0, 0.9, 0], [-0.95, 0, 0.95, 0]))
    expect((camera.position.length() - WGS84_ELLIPSOID.radius.x) / altitude).toBeCloseTo(0.9 / 0.95, 6)
  })
})

describe('wheel zoom on the globe', () => {
  const widthPixels = 800
  const heightPixels = 600
  const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(widthPixels, heightPixels) } as unknown as WebGPURenderer

  // A tilted regional view, as the gallery's Alps
  const ALPS: MapViewChange = { longitudeDegrees: 7.1, latitudeDegrees: 45.35, zoom: 7, pitchDegrees: -30, headingDegrees: 15 }

  function heightMeters(position: Vector3): number {
    const cartographic = { lat: 0, lon: 0, height: 0 }
    WGS84_ELLIPSOID.getPositionToCartographic(position, cartographic)
    return cartographic.height
  }

  /**
   * Wheel steps (`zoomDelta`, as the controls' wheel listener adds them, one a frame) with the pointer at `cursor`. With
   * `hillRadiusMeters`, the controls meet a round hill that wide, centred on the view's centre, before the ellipsoid.
   */
  function wheel(zoomDelta: number, steps: number, cursor: [number, number], view: MapViewChange = ALPS, hillRadiusMeters?: number) {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, widthPixels / heightPixels, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(widthPixels, heightPixels)
    earth.camera.jumpTo(view)
    const controls = new EarthViewControls(earth)
    controls.setCamera(camera)
    const globe = (controls.globe as unknown as { controls: unknown }).controls as { domElement: object; pointerTracker: { getLatestPoint(target: Vector2): boolean }; zoomDelta: number; needsUpdate: boolean; _raycast(raycaster: Raycaster): { point: Vector3; distance: number } | null }
    let pointHeightMeters = 0
    if (hillRadiusMeters !== undefined) {
      const hill = new Sphere(earth.camera.toScenePosition({ longitudeDegrees: view.longitudeDegrees!, latitudeDegrees: view.latitudeDegrees! }), hillRadiusMeters)
      globe._raycast = raycaster => {
        const onHill = raycaster.ray.intersectSphere(hill, new Vector3())
        if (onHill !== null) pointHeightMeters = Math.max(pointHeightMeters, heightMeters(onHill))
        const point = onHill ?? WGS84_ELLIPSOID.intersectRay(raycaster.ray, new Vector3())
        if (point === null) return null
        return { point, distance: point.distanceTo(raycaster.ray.origin) }
      }
    }
    globe.domElement = { clientWidth: widthPixels, clientHeight: heightPixels }
    globe.pointerTracker.getLatestPoint = target => (target.set(cursor[0], cursor[1]), true)
    earth.update(camera, renderer, 1 / 60)
    const before = { ...earth.camera.getView(), heightMeters: heightMeters(camera.position) }
    const underPointer = earth.camera.unproject({ xPixels: cursor[0], yPixels: cursor[1] })
    for (let frame = 0; frame < steps + 10; frame++) {
      if (frame < steps) {
        globe.zoomDelta += zoomDelta
        globe.needsUpdate = true
      }
      controls.update(1 / 60)
      earth.update(camera, renderer, 1 / 60)
    }
    const after = { ...earth.camera.getView(), heightMeters: heightMeters(camera.position) }
    const pointer = underPointer === null ? null : earth.camera.project(underPointer)
    controls.dispose()
    return { before, after, pointHeightMeters, pointerSlipPixels: pointer === null ? NaN : Math.hypot(pointer.xPixels - cursor[0], pointer.yPixels - cursor[1]) }
  }

  it('zooms out over a tilted view keeping the pitch and the ground under the pointer', () => {
    // GlobeControls alone tilts the camera about 2.5° towards looking down over these three steps (31° over the next test's).
    const { before, after, pointerSlipPixels } = wheel(-25, 3, [700, 200])
    expect(after.heightMeters / before.heightMeters).toBeGreaterThan(1.15)
    expect(Math.abs(after.pitchDegrees - before.pitchDegrees)).toBeLessThan(0.5)
    expect(Math.abs(after.headingDegrees - before.headingDegrees)).toBeLessThan(0.5)
    expect(pointerSlipPixels).toBeLessThan(1)
  })

  it('keeps zooming out with the pointer towards the horizon, rather than sliding the map', () => {
    const { before, after } = wheel(-25, 20, [400, 120])
    expect(after.heightMeters / before.heightMeters).toBeGreaterThan(2.5)
    expect(Math.abs(after.pitchDegrees - before.pitchDegrees)).toBeLessThan(6)
  })
  it('zooms out with the pointer on a hillside higher than the camera', () => {
    // 440 m up, 5 km from a 3 km high hill, the pointer near the top of the screen, on the hill above the camera (its
    // highest hit is above the camera)
    const view = { longitudeDegrees: 7.1, latitudeDegrees: 45.35, heightMeters: 0, distanceMeters: 5000, pitchDegrees: -5, headingDegrees: 15 }
    const { before, after, pointHeightMeters } = wheel(-25, 5, [400, 60], view, 3000)
    expect(pointHeightMeters).toBeGreaterThan(before.heightMeters)
    expect(after.heightMeters - before.heightMeters).toBeGreaterThan(250)
  })
})

describe('EarthViewControls with an app\'s own controller', () => {
  function createController() {
    const calls = { updates: 0, attached: 0, detached: 0, disposed: 0, stopped: 0 }
    const controller: CameraController = {
      enabled: false,
      onStart: null,
      setCamera() {},
      attach() { calls.attached++ },
      detach() { calls.detached++ },
      update() { calls.updates++ },
      dispose() { calls.disposed++ },
      stopMotion() { calls.stopped++ },
    }
    return { controller, calls }
  }

  it('drives the controller of the view shown, and ends a camera animation when its input starts', async () => {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, 4 / 3, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(800, 600)
    const { controller, calls } = createController()
    const controls = new EarthViewControls(earth, { globe: controller })
    controls.setCamera(camera)
    controls.update(1 / 60)
    expect(controller.enabled).toBe(true)
    expect(controls.flatMap.enabled).toBe(false)
    expect(calls.updates).toBe(1)
    // No tilt of its own: the keyboard tilts up to the horizon
    expect(controls.keyboard.maximumTiltDegrees).toBe(90)
    // No two-finger gestures of its own: every touch reaches it as it is
    expect(controls.touchGestures.enabled).toBe(false)
    const flight = earth.camera.flyTo({ longitudeDegrees: 2.35, latitudeDegrees: 48.86, zoom: 10 })
    controller.onStart?.()
    await expect(flight).resolves.toBe(false)
    controls.dispose()
    expect(calls.detached).toBe(1)
    expect(calls.disposed).toBe(1)
  })
})
