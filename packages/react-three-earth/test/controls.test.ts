import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, PerspectiveCamera, Plane, Sphere, Vector2, Vector3, type Ray } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import type { MapViewChange } from '../src/core/EarthCamera.js'
import type { CameraController } from '../src/core/CameraController.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'
import { levelCamera } from '../src/core/globe/globeMotion.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnGlobe, applyTwoFingerTransformOnPlane, getScreenRay, getTiltRadians, type TwoFingerFrame } from '../src/core/TouchGestures.js'

const frame = (previous: [number, number, number, number], current: [number, number, number, number], mode: TwoFingerFrame['mode'] = 'transform'): TwoFingerFrame => {
  return {
    mode,
    previous: [new Vector2(previous[0], previous[1]), new Vector2(previous[2], previous[3])],
    current: [new Vector2(current[0], current[1]), new Vector2(current[2], current[3])],
    heightPixels: 700,
  }
}

const groundOnPlane = (camera: PerspectiveCamera, plane: Plane, x: number, y: number): Vector3 => {
  return getScreenRay(camera, new Vector2(x, y)).intersectPlane(plane, new Vector3())!
}

describe('two-finger gestures on the map', () => {
  const plane = new Plane(new Vector3(0, 0, 1), 0)
  const topDown = (): PerspectiveCamera => {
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
  const groundOnGlobe = (camera: PerspectiveCamera, x: number, y: number): Vector3 => {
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

  // Regression: the pinch came down along the line to the fingers keeping its direction in space, so from far out it
  // reached the ground tilted sideways, and levelling it spun the view.
  it('pinches in from far out without turning or tilting the view', () => {
    const camera = new PerspectiveCamera(60, 0.6, 1, 1e9)
    setCameraView(camera, { longitudeDegrees: 0, latitudeDegrees: 0, distanceMeters: 2e7, pitchDegrees: -90 })
    const north = new Vector3(0, 0, 1)
    for (let step = 0; step < 60; step++) {
      const middle = groundOnGlobe(camera, 0.1, 0.25)
      applyTwoFingerTransformOnGlobe(camera, frame([0, 0.25, 0.2, 0.25], [-0.01, 0.25, 0.21, 0.25]))
      levelCamera(camera)
      expect(groundOnGlobe(camera, 0.1, 0.25).distanceTo(middle) / camera.position.distanceTo(middle)).toBeLessThan(1e-3)
      const up = WGS84_ELLIPSOID.getPositionToNormal(camera.position, new Vector3())
      const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld)
      expect(getTiltRadians(camera, up)).toBeLessThan(MathUtils.degToRad(0.5))
      // The top of the screen stays within a few degrees of north (the meridians close in a little on the way).
      const screenUp = new Vector3(0, 1, 0).transformDirection(camera.matrixWorld)
      const northOnScreen = north.clone().projectOnPlane(up).projectOnPlane(forward).normalize()
      expect(MathUtils.radToDeg(screenUp.angleTo(northOnScreen))).toBeLessThan(10)
    }
    expect(WGS84_ELLIPSOID.getPositionElevation(camera.position)).toBeLessThan(500_000)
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

  const heightMeters = (position: Vector3): number => {
    const cartographic = { lat: 0, lon: 0, height: 0 }
    WGS84_ELLIPSOID.getPositionToCartographic(position, cartographic)
    return cartographic.height
  }

  /**
   * Wheel steps of `pixels` (one a frame, positive out) with the pointer at `cursor`. With `hillRadiusMeters`, the
   * point under the pointer is on a round hill that wide, centred on the view's centre, before the ellipsoid.
   */
  const wheel = (pixels: number, steps: number, cursor: [number, number], view: MapViewChange = ALPS, hillRadiusMeters?: number) => {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, widthPixels / heightPixels, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(widthPixels, heightPixels)
    earth.camera.jumpTo(view)
    const controls = new EarthViewControls(earth)
    controls.setCamera(camera)
    const globe = controls.globe as unknown as {
      element: object | null
      wheelPixels: number
      setPointer(xPixels: number, yPixels: number): void
      screenRay(clientX: number, clientY: number): Ray
      pointUnder(clientX: number, clientY: number, target: Vector3): Vector3 | null
    }
    globe.element = { clientHeight: heightPixels, getBoundingClientRect: () => ({ left: 0, top: 0, width: widthPixels, height: heightPixels }) }
    globe.setPointer(cursor[0], cursor[1])
    let pointHeightMeters = 0
    if (hillRadiusMeters !== undefined) {
      const hill = new Sphere(earth.camera.toScenePosition({ longitudeDegrees: view.longitudeDegrees!, latitudeDegrees: view.latitudeDegrees! }), hillRadiusMeters)
      globe.pointUnder = (clientX, clientY, target) => {
        const ray = globe.screenRay(clientX, clientY)
        const onHill = ray.intersectSphere(hill, target)
        if (onHill !== null) pointHeightMeters = Math.max(pointHeightMeters, heightMeters(onHill))
        return onHill ?? WGS84_ELLIPSOID.intersectRay(ray, target)
      }
    }
    earth.update(camera, renderer, 1 / 60)
    const before = { ...earth.camera.getView(), heightMeters: heightMeters(camera.position) }
    const underPointer = earth.camera.unproject({ xPixels: cursor[0], yPixels: cursor[1] })
    for (let frame = 0; frame < steps + 10; frame++) {
      if (frame < steps) globe.wheelPixels += pixels
      controls.update(1 / 60)
      earth.update(camera, renderer, 1 / 60)
    }
    const after = { ...earth.camera.getView(), heightMeters: heightMeters(camera.position) }
    const pointer = underPointer === null ? null : earth.camera.project(underPointer)
    // Never attached: nothing to detach from.
    globe.element = null
    controls.dispose()
    return { before, after, pointHeightMeters, pointerSlipPixels: pointer === null ? NaN : Math.hypot(pointer.xPixels - cursor[0], pointer.yPixels - cursor[1]) }
  }

  it('zooms out over a tilted view keeping the pitch and the ground under the pointer', () => {
    const { before, after, pointerSlipPixels } = wheel(100, 3, [700, 200])
    expect(after.heightMeters / before.heightMeters).toBeGreaterThan(1.15)
    expect(Math.abs(after.pitchDegrees - before.pitchDegrees)).toBeLessThan(0.5)
    // The view's centre moves tens of kilometres east as the camera rises about the point at the right: north turns
    // there by the meridians' convergence, half a degree over these three steps.
    expect(Math.abs(after.headingDegrees - before.headingDegrees)).toBeLessThan(1)
    expect(pointerSlipPixels).toBeLessThan(1)
  })

  it('keeps zooming out with the pointer towards the horizon, rather than sliding the map', () => {
    const { before, after } = wheel(100, 20, [400, 120])
    expect(after.heightMeters / before.heightMeters).toBeGreaterThan(2.5)
    // Over 20 steps, the view's centre moves far enough that the ground's curve tilts it a few degrees.
    expect(Math.abs(after.pitchDegrees - before.pitchDegrees)).toBeLessThan(7)
  })
  it('zooms out with the pointer on a hillside higher than the camera', () => {
    // 440 m up, 5 km from a 3 km high hill, the pointer near the top of the screen, on the hill above the camera (its
    // highest hit is above the camera)
    const view = { longitudeDegrees: 7.1, latitudeDegrees: 45.35, heightMeters: 0, distanceMeters: 5000, pitchDegrees: -5, headingDegrees: 15 }
    const { before, after, pointHeightMeters } = wheel(100, 5, [400, 60], view, 3000)
    expect(pointHeightMeters).toBeGreaterThan(before.heightMeters)
    // Not held at its height by the hill above it: five notches raise it by about half its height.
    expect(after.heightMeters - before.heightMeters).toBeGreaterThan(180)
  })
})

describe('EarthViewControls with an app\'s own controller', () => {
  const createController = () => {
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

describe('the default globe controller\'s pointer input', () => {
  const widthPixels = 800
  const heightPixels = 600
  const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(widthPixels, heightPixels) } as unknown as WebGPURenderer

  interface PointerInput {
    element: object | null
    handlePointerDown(event: object): void
    handlePointerMove(event: object): void
    handlePointerUp(event: object): void
  }

  const createGlobe = () => {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, widthPixels / heightPixels, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(widthPixels, heightPixels)
    earth.camera.jumpTo({ longitudeDegrees: 2.35, latitudeDegrees: 48.86, zoom: 10, pitchDegrees: -90 })
    const controls = new EarthViewControls(earth)
    controls.setCamera(camera)
    const input = controls.globe as unknown as PointerInput
    input.element = { clientHeight: heightPixels, getBoundingClientRect: () => ({ left: 0, top: 0, width: widthPixels, height: heightPixels }) }
    let starts = 0
    controls.globe.onStart = () => starts++
    const frame = () => {
      controls.update(1 / 60)
      earth.update(camera, renderer, 1 / 60)
    }
    frame()
    const press = (clientX: number, clientY: number, button = 0) =>
      input.handlePointerDown({ isPrimary: true, button, pointerType: 'mouse', pointerId: 1, clientX, clientY, ctrlKey: false, shiftKey: false, preventDefault() {} })
    const move = (clientX: number, clientY: number, buttons = 1) => input.handlePointerMove({ pointerId: 1, pointerType: 'mouse', buttons, clientX, clientY })
    const release = (clientX: number, clientY: number, button = 0) => input.handlePointerUp({ pointerId: 1, button, clientX, clientY, timeStamp: 0 })
    const dispose = () => {
      // Never attached: nothing to detach from.
      input.element = null
      controls.dispose()
    }
    return { earth, controls, frame, press, move, release, dispose, starts: () => starts }
  }

  it('drags the point grabbed under the pointer, flings on after a release while moving, then stops', () => {
    const { earth, controls, frame, press, move, release, dispose, starts } = createGlobe()
    const grabbed = earth.camera.unproject({ xPixels: 400, yPixels: 300 })!
    press(400, 300)
    expect(controls.globe.panning).toBe(true)
    expect(starts()).toBe(1)
    for (let step = 1; step <= 5; step++) {
      move(400 + step * 20, 300)
      frame()
    }
    const seen = earth.camera.project(grabbed)!
    expect(Math.hypot(seen.xPixels - 500, seen.yPixels - 300)).toBeLessThan(1)
    release(500, 300)
    expect(controls.globe.panning).toBe(false)
    const atRelease = earth.camera.getView()
    for (let step = 0; step < 5; step++) frame()
    const flung = earth.camera.getView()
    // On past the release, the way the drag went: the pointer moved right, so the camera goes west.
    expect(flung.longitudeDegrees).toBeLessThan(atRelease.longitudeDegrees)
    for (let step = 0; step < 120; step++) frame()
    const stopped = earth.camera.getView()
    frame()
    expect(earth.camera.getView().longitudeDegrees).toBe(stopped.longitudeDegrees)
    dispose()
  })

  it('flings nothing after a press held still, and ends a press when turned off', () => {
    const { earth, controls, frame, press, move, release, dispose } = createGlobe()
    press(400, 300)
    for (let step = 1; step <= 5; step++) {
      move(400 + step * 20, 300)
      frame()
    }
    for (let step = 0; step < 10; step++) frame()
    release(500, 300)
    const atRelease = earth.camera.getView()
    for (let step = 0; step < 10; step++) frame()
    expect(earth.camera.getView().longitudeDegrees).toBe(atRelease.longitudeDegrees)
    press(400, 300)
    controls.globe.enabled = false
    expect(controls.globe.panning).toBe(false)
    dispose()
  })

  it('turns with the right button, held at the camera\'s tilt limit', () => {
    const { earth, frame, press, move, release, dispose } = createGlobe()
    earth.camera.setLimits({ maximumTiltDegrees: 45 })
    press(400, 300, 2)
    for (let step = 1; step <= 30; step++) {
      move(400 + step * 2, 300 - step * 10, 2)
      frame()
    }
    release(460, 0, 2)
    const view = earth.camera.getView()
    expect(view.pitchDegrees).toBeGreaterThan(-90 + 30)
    expect(view.pitchDegrees).toBeLessThanOrEqual(-45 + 0.1)
    expect(Math.abs(view.headingDegrees)).toBeGreaterThan(5)
    dispose()
  })
})
