import { Object3D, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../src/core/camera.js'
import { createFlightPath, cubicBezier, fitBoundsOnMap, flightDurationSeconds, mercatorDistancePixels, toViewPadding } from '../src/core/cameraAnimation.js'
import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'
import { CameraMotionDetector, EarthEventTracker, type EarthEventType } from '../src/core/events.js'
import { formatViewHash, parseViewHash } from '../src/core/viewHash.js'
import { WIDTH_PIXELS, HEIGHT_PIXELS, renderer, createEarth, runAnimation, angleDifference, TOKYO, PARIS } from './helpers/cameraAnimationHelpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('easing and the flight path', () => {
  it('cubicBezier matches CSS ease at its ends and is monotonic', () => {
    const ease = cubicBezier(0.25, 0.1, 0.25, 1)

    expect(ease(0)).toBe(0)
    expect(ease(1)).toBe(1)
    // CSS `ease` at half time is about 0.8024.
    expect(ease(0.5)).toBeCloseTo(0.8024, 3)
    let previous = 0

    for (let time = 0.01; time <= 1; time += 0.01) {
      expect(ease(time)).toBeGreaterThanOrEqual(previous)
      previous = ease(time)
    }
  })

  it('starts at the start, ends at the end, and zooms out on the way', () => {
    const path = createFlightPath({ startWidthPixels: 800, distancePixels: 50_000, zoomChange: 1 })

    expect(path.length).toBeGreaterThan(0)
    expect(path.centerAmount(0)).toBeCloseTo(0, 9)
    expect(path.zoomChange(0)).toBeCloseTo(0, 9)
    expect(path.centerAmount(path.length)).toBeCloseTo(1, 6)
    expect(path.zoomChange(path.length)).toBeCloseTo(1, 6)
    expect(path.zoomChange(path.length / 2)).toBeLessThan(-3)
  })

  it('divides screenSpeed by the curvature minimumZoom calls for', () => {
    const path = createFlightPath({ startWidthPixels: 800, distancePixels: 50_000, zoomChange: 0, minimumZoomChange: -2 })

    expect(path.curve).not.toBeCloseTo(1.42, 2)
    expect(flightDurationSeconds(path, { screenSpeed: 1 })).toBeCloseTo(path.length / (1 / path.curve), 9)
  })

  it('zooms without panning when the centre stays', () => {
    const path = createFlightPath({ startWidthPixels: 800, distancePixels: 0, zoomChange: 3 })

    expect(path.length).toBeGreaterThan(0)
    expect(path.zoomChange(path.length)).toBeCloseTo(3, 9)
    expect(path.zoomChange(path.length / 2)).toBeCloseTo(1.5, 9)
    expect(createFlightPath({ startWidthPixels: 800, distancePixels: 0, zoomChange: 0 }).length).toBe(0)
  })
})

describe('flyTo and easeTo', () => {
  for (const view of ['3d', '2d'] as const) {
    it(`flies Tokyo to Paris and ends at the requested view (${view})`, async () => {
      const { earth } = createEarth(view)
      const target = { ...PARIS, zoom: 12, headingDegrees: 30, pitchDegrees: view === '3d' ? -50 : -90 }
      const done = earth.camera.flyTo(target)

      expect(earth.camera.animating).toBe(true)
      let lowestZoom = Infinity
      const frames = runAnimation(earth, () => (lowestZoom = Math.min(lowestZoom, earth.camera.getView().zoom)))

      await expect(done).resolves.toBe(true)
      const end = earth.camera.getView()

      expect(end.center[0]).toBeCloseTo(target.center[0], 6)
      expect(end.center[1]).toBeCloseTo(target.center[1], 6)
      expect(end.zoom).toBeCloseTo(target.zoom, 6)
      expect(angleDifference(end.headingDegrees, target.headingDegrees)).toBeCloseTo(0, 3)
      expect(end.pitchDegrees).toBeCloseTo(target.pitchDegrees, 3)
      // Zooms out far above both ends, and takes as long as the curve says.
      expect(lowestZoom).toBeLessThan(5)
      const flight = createFlightPath({ startWidthPixels: WIDTH_PIXELS, distancePixels: mercatorDistancePixels(TOKYO.center, PARIS.center, 10), zoomChange: 2 })
      const durationSeconds = flightDurationSeconds(flight, {})

      expect(Math.abs(frames - durationSeconds * 60)).toBeLessThanOrEqual(1)
      expect(durationSeconds).toBeGreaterThan(3)
    })
  }

  it('takes durationSeconds when given, and follows speed otherwise', () => {
    const { earth } = createEarth()

    void earth.camera.flyTo({ ...PARIS, zoom: 12 }, { durationSeconds: 2 })
    expect(runAnimation(earth)).toBe(120)
    earth.camera.jumpTo({ ...TOKYO, zoom: 10 })
    void earth.camera.flyTo({ ...PARIS, zoom: 12 }, { speed: 1.2 })
    const slow = runAnimation(earth)

    earth.camera.jumpTo({ ...TOKYO, zoom: 10 })
    void earth.camera.flyTo({ ...PARIS, zoom: 12 }, { speed: 2.4 })
    const fast = runAnimation(earth)

    expect(slow / fast).toBeCloseTo(2, 1)
  })

  it('jumps when the flight would take longer than maximumDurationSeconds', async () => {
    const { earth } = createEarth()
    const done = earth.camera.flyTo({ ...PARIS, zoom: 12 }, { maximumDurationSeconds: 0.5 })

    expect(earth.camera.animating).toBe(false)
    await expect(done).resolves.toBe(true)
    expect(earth.camera.getView().center[0]).toBeCloseTo(PARIS.center[0], 6)
  })

  it('eases along the short way round, heading included', () => {
    const { earth } = createEarth()

    earth.camera.jumpTo({ center: [175, 0], zoom: 6, headingDegrees: 170, pitchDegrees: -60 })
    void earth.camera.easeTo({ center: [-175, 0], headingDegrees: -170 }, { durationSeconds: 1 })
    for (let frame = 0; frame < 30; frame++) earth.camera.advanceAnimation(1 / 60)

    const middle = earth.camera.getView()

    expect(Math.abs(middle.center[0])).toBeGreaterThan(175)
    expect(Math.abs(middle.headingDegrees)).toBeGreaterThan(170)
    runAnimation(earth)
    expect(earth.camera.getView().center[0]).toBeCloseTo(-175, 6)
    expect(earth.camera.getView().zoom).toBeCloseTo(6, 6)
  })

  it('jumps instead when the user prefers reduced motion, unless essential', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
    const { earth } = createEarth()

    await expect(earth.camera.flyTo({ ...PARIS, zoom: 12 })).resolves.toBe(true)
    expect(earth.camera.getView().center[0]).toBeCloseTo(PARIS.center[0], 6)
    void earth.camera.flyTo({ ...TOKYO, zoom: 12 }, { essential: true })
    expect(earth.camera.animating).toBe(true)
  })

  it('zoomTo, rotateTo, resetNorth, resetNorthPitch and panBy', () => {
    const { earth } = createEarth()

    earth.camera.jumpTo({ ...TOKYO, zoom: 10, headingDegrees: 40, pitchDegrees: -60 })
    void earth.camera.zoomTo(12)
    runAnimation(earth)
    expect(earth.camera.getView().zoom).toBeCloseTo(12, 6)
    void earth.camera.rotateTo(-90)
    runAnimation(earth)
    expect(earth.camera.getView().headingDegrees).toBeCloseTo(-90, 4)
    void earth.camera.resetNorth()
    runAnimation(earth)
    expect(earth.camera.getView().headingDegrees).toBeCloseTo(0, 4)
    void earth.camera.resetNorthPitch()
    runAnimation(earth)
    expect(earth.camera.getView().pitchDegrees).toBeCloseTo(-90, 4)
    // Looking straight down with north up, 100 pixels right is east.
    const before = earth.camera.getView()
    const target = earth.unproject({ xPixels: WIDTH_PIXELS / 2 + 100, yPixels: HEIGHT_PIXELS / 2 })!

    void earth.camera.panBy({ xPixels: 100, yPixels: 0 })
    runAnimation(earth)
    const after = earth.camera.getView()

    expect(after.center[0]).toBeCloseTo(target[0], 6)
    expect(after.center[1]).toBeCloseTo(target[1], 6)
    expect(after.zoom).toBeCloseTo(before.zoom, 6)
    return Promise.resolve()
  })
})

describe('cancelling animations', () => {
  it('stop() leaves the camera where it is and resolves false', async () => {
    const { earth } = createEarth()
    const done = earth.camera.flyTo({ ...PARIS, zoom: 12 })

    for (let frame = 0; frame < 60; frame++) earth.camera.advanceAnimation(1 / 60)

    const middle = earth.camera.getView()

    earth.camera.stop()
    await expect(done).resolves.toBe(false)
    expect(earth.camera.animating).toBe(false)
    expect(earth.camera.advanceAnimation(1 / 60)).toBe(false)
    expect(earth.camera.getView().center[0]).toBeCloseTo(middle.center[0], 9)
  })

  it('jumpTo, another animation, a morph and user input on the controls stop it', async () => {
    const { earth, camera } = createEarth()
    const first = earth.camera.flyTo({ ...PARIS, zoom: 12 })

    earth.camera.jumpTo({ zoom: 9 })
    await expect(first).resolves.toBe(false)

    const second = earth.camera.easeTo({ zoom: 12 })
    const third = earth.camera.easeTo({ zoom: 13 })

    await expect(second).resolves.toBe(false)
    earth.camera.advanceAnimation(1 / 60)
    earth.setView('2d')
    earth.camera.advanceAnimation(1 / 60)
    await expect(third).resolves.toBe(false)
    earth.setView('3d', { durationSeconds: 0 })
    earth.view.update(camera, 0)

    const controls = new EarthViewControls(earth)
    const fourth = earth.camera.flyTo({ ...TOKYO, zoom: 12 })

    // What the controller calls when a press or a wheel step begins.
    controls.globe.onStart?.()
    await expect(fourth).resolves.toBe(false)
    controls.dispose()
  })

  it('waits for the camera before the first frame, then starts', async () => {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)
    const done = earth.camera.flyTo({ ...PARIS, zoom: 12 }, { durationSeconds: 1 })

    expect(earth.camera.animating).toBe(true)
    let frames = 0

    while (earth.update(camera, renderer, 1 / 60) && frames < 1000) frames++

    await expect(done).resolves.toBe(true)
    expect(earth.camera.getView().center[1]).toBeCloseTo(PARIS.center[1], 6)
  })
})
