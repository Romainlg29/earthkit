import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { PerspectiveCamera, Plane, Vector2, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthControls.js'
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

  /** Wheel steps (`zoomDelta`, as the controls' wheel listener adds them) with the pointer at `cursor`, then a settle. */
  function wheel(zoomDelta: number, cursor: [number, number]) {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, widthPixels / heightPixels, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(widthPixels, heightPixels)
    // A tilted regional view, as the gallery's Alps
    earth.camera.jumpTo({ longitudeDegrees: 7.1, latitudeDegrees: 45.35, zoom: 7, pitchDegrees: -30, headingDegrees: 15 })
    const controls = new EarthViewControls(earth)
    controls.setCamera(camera)
    const globe = controls.globe as unknown as { domElement: object; pointerTracker: { getLatestPoint(target: Vector2): boolean }; zoomDelta: number; needsUpdate: boolean }
    globe.domElement = { clientWidth: widthPixels, clientHeight: heightPixels }
    globe.pointerTracker.getLatestPoint = target => (target.set(cursor[0], cursor[1]), true)
    earth.update(camera, renderer, 1 / 60)
    const before = earth.camera.getView()
    const startDistanceMeters = camera.position.length()
    for (let frame = 0; frame < 30; frame++) {
      if (frame < 3) {
        globe.zoomDelta += zoomDelta
        globe.needsUpdate = true
      }
      controls.update(1 / 60)
      earth.update(camera, renderer, 1 / 60)
    }
    const after = earth.camera.getView()
    controls.dispose()
    return { before, after, cameraDistanceMeters: camera.position.length() - startDistanceMeters }
  }

  it('keeps the pitch when zooming out over a tilted view, the pointer towards the horizon', () => {
    // GlobeControls alone tilts the camera about 10° towards looking down over these three steps.
    const { before, after, cameraDistanceMeters } = wheel(-25, [700, 120])
    expect(cameraDistanceMeters).toBeGreaterThan(1_000)
    expect(Math.abs(after.pitchDegrees - before.pitchDegrees)).toBeLessThan(0.5)
  })
})
