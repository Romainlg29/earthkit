import { Object3D, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../src/core/camera.js'
import { createFlightPath, cubicBezier, fitBoundsOnMap, flightDurationSeconds, mercatorDistancePixels, toViewPadding } from '../src/core/cameraAnimation.js'
import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'
import { CameraMotionDetector, EarthEventTracker, type EarthEventType } from '../src/core/events.js'
import { formatViewHash, parseViewHash } from '../src/core/viewHash.js'
import {
  WIDTH_PIXELS,
  HEIGHT_PIXELS,
  renderer,
  createEarth,
  runAnimation,
  TOKYO,
  PARIS,
  projectBoundsEdges,
  createElement,
} from './helpers/cameraAnimationHelpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fitBounds', () => {
  const cases: { name: string; bounds: GeographicBounds; padding?: number | object; viewPadding?: object; headingDegrees?: number }[] = [
    { name: 'a city', bounds: { westDegrees: 2.22, southDegrees: 48.81, eastDegrees: 2.47, northDegrees: 48.9 }, padding: 20 },
    {
      name: 'a wide region with uneven padding',
      bounds: { westDegrees: -5, southDegrees: 42, eastDegrees: 8, northDegrees: 51 },
      padding: { leftPixels: 300, topPixels: 40 },
    },
    { name: 'across the antimeridian', bounds: { westDegrees: 170, southDegrees: -20, eastDegrees: -170, northDegrees: -10 }, padding: 50 },
    { name: 'rotated', bounds: { westDegrees: 10, southDegrees: 45, eastDegrees: 12, northDegrees: 46 }, padding: 30, headingDegrees: 35 },
    {
      name: 'with view padding',
      bounds: { westDegrees: 135, southDegrees: 34, eastDegrees: 141, northDegrees: 37 },
      padding: 10,
      viewPadding: { rightPixels: 250, bottomPixels: 60 },
    },
  ]

  for (const view of ['2d', '3d'] as const) {
    for (const { name, bounds, padding, viewPadding, headingDegrees } of cases) {
      it(`contains ${name} inside the padding (${view})`, () => {
        const { earth } = createEarth(view)

        if (viewPadding !== undefined) earth.camera.setPadding(viewPadding)

        const change = earth.camera.cameraForBounds(bounds, { paddingPixels: padding as never, headingDegrees, pitchDegrees: -90 })

        expect(change).not.toBeNull()
        earth.camera.jumpTo(change!)
        const total = toViewPadding(padding as never)
        const own = toViewPadding(viewPadding as never)
        const left = total.leftPixels + own.leftPixels
        const right = WIDTH_PIXELS - total.rightPixels - own.rightPixels
        const top = total.topPixels + own.topPixels
        const bottom = HEIGHT_PIXELS - total.bottomPixels - own.bottomPixels
        const points = projectBoundsEdges(earth, bounds)

        // Inside, within half a pixel...
        for (const point of points) {
          expect(point.xPixels).toBeGreaterThan(left - 0.5)
          expect(point.xPixels).toBeLessThan(right + 0.5)
          expect(point.yPixels).toBeGreaterThan(top - 0.5)
          expect(point.yPixels).toBeLessThan(bottom + 0.5)
        }

        // ...and snug: the box reaches the padding on at least one side.
        const gap = Math.min(
          Math.min(...points.map(point => point.xPixels)) - left,
          right - Math.max(...points.map(point => point.xPixels)),
          Math.min(...points.map(point => point.yPixels)) - top,
          bottom - Math.max(...points.map(point => point.yPixels)),
        )

        expect(gap).toBeLessThan(0.5)
      })
    }
  }

  it('fits a tilted view on screen too', () => {
    const { earth } = createEarth()
    const bounds = { westDegrees: 138.5, southDegrees: 35, eastDegrees: 139.5, northDegrees: 36 }

    earth.camera.jumpTo(earth.camera.cameraForBounds(bounds, { paddingPixels: 40, headingDegrees: 20, pitchDegrees: -45 })!)
    const points = projectBoundsEdges(earth, bounds)

    expect(Math.min(...points.map(point => point.xPixels))).toBeGreaterThan(39.5)
    expect(Math.max(...points.map(point => point.xPixels))).toBeLessThan(WIDTH_PIXELS - 39.5)
    expect(Math.min(...points.map(point => point.yPixels))).toBeGreaterThan(39.5)
    expect(Math.max(...points.map(point => point.yPixels))).toBeLessThan(HEIGHT_PIXELS - 39.5)
  })

  it('zooms out until a box wider than the visible globe shows, then fits it', () => {
    const { earth } = createEarth()
    const pacific = { westDegrees: 120, southDegrees: -40, eastDegrees: -120, northDegrees: 40 }

    earth.camera.jumpTo(earth.camera.cameraForBounds(pacific, { paddingPixels: 20, pitchDegrees: -90 })!)
    const points = projectBoundsEdges(earth, pacific)

    expect(points.every(point => point.visible)).toBe(true)
  })

  it("keeps the map's fit for a box no single view of the globe shows whole", () => {
    const { earth } = createEarth()
    const world = { westDegrees: -180, southDegrees: -80, eastDegrees: 180, northDegrees: 80 }
    const mapFit = fitBoundsOnMap(world, {
      widthPixels: WIDTH_PIXELS,
      heightPixels: HEIGHT_PIXELS,
      padding: toViewPadding(0),
      viewPadding: toViewPadding(0),
      headingDegrees: 0,
    })!

    expect(earth.camera.cameraForBounds(world, { headingDegrees: 0, pitchDegrees: -90 })!.zoom).toBeCloseTo(mapFit.zoom, 9)
  })

  it("keeps the fit scratch camera free of the camera's children", () => {
    const { earth, camera } = createEarth()

    camera.add(new Object3D())
    const bounds = { westDegrees: 2.22, southDegrees: 48.81, eastDegrees: 2.47, northDegrees: 48.9 }

    earth.camera.cameraForBounds(bounds, { paddingPixels: 20 })
    earth.camera.cameraForBounds(bounds, { paddingPixels: 20 })
    const scratch = (earth.camera as unknown as { fitCamera: PerspectiveCamera | null }).fitCamera

    expect(scratch).not.toBeNull()
    expect(scratch!.children).toHaveLength(0)
    expect(camera.children).toHaveLength(1)
  })

  it('stops at maximumZoom, and refuses padding that leaves no room', async () => {
    const { earth } = createEarth()
    const tiny = { westDegrees: 2.35, southDegrees: 48.86, eastDegrees: 2.3501, northDegrees: 48.8601 }

    expect(earth.camera.cameraForBounds(tiny, { maximumZoom: 15 })!.zoom).toBe(15)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(earth.camera.cameraForBounds(tiny, { paddingPixels: 400 })).toBeNull()
    await expect(earth.camera.fitBounds(tiny, { paddingPixels: 400 })).resolves.toBe(false)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('animates there with flyTo, or easeTo when linear', async () => {
    const { earth } = createEarth()
    const bounds = { westDegrees: -5, southDegrees: 42, eastDegrees: 8, northDegrees: 51 }
    const expected = earth.camera.cameraForBounds(bounds, { pitchDegrees: -90 })!
    const done = earth.camera.fitBounds(bounds, { linear: true, pitchDegrees: -90 })

    expect(runAnimation(earth)).toBe(30) // easeTo's 0.5 s
    await expect(done).resolves.toBe(true)
    expect(earth.camera.getView().zoom).toBeCloseTo(expected.zoom!, 6)
  })

  it('fitBoundsOnMap puts the box centre at the middle of the padded area', () => {
    const fit = fitBoundsOnMap(
      { westDegrees: -1, southDegrees: -1, eastDegrees: 1, northDegrees: 1 },
      { widthPixels: 800, heightPixels: 600, padding: toViewPadding({ leftPixels: 200 }), viewPadding: toViewPadding(0), headingDegrees: 0 },
    )!

    // The free area is 600 wide, its middle 100 pixels right of the screen's: the centre sits west of the box's.
    expect(fit.center[0]).toBeLessThan(0)
    expect(fit.center[1]).toBeCloseTo(0, 9)
  })
})

describe('view padding', () => {
  for (const view of ['3d', '2d'] as const) {
    it(`centres jumpTo and getView in the padded area (${view})`, () => {
      const { earth } = createEarth(view)

      earth.camera.setPadding({ leftPixels: 300, topPixels: 100 })
      earth.camera.jumpTo({ ...PARIS, zoom: 11, headingDegrees: 20, pitchDegrees: -60 })
      const projected = earth.project(PARIS.center)

      expect(projected.xPixels).toBeCloseTo(300 + (WIDTH_PIXELS - 300) / 2, 3)
      expect(projected.yPixels).toBeCloseTo(100 + (HEIGHT_PIXELS - 100) / 2, 3)
      const read = earth.camera.getView()

      expect(read.center[0]).toBeCloseTo(PARIS.center[0], 6)
      expect(read.center[1]).toBeCloseTo(PARIS.center[1], 6)
      expect(read.zoom).toBeCloseTo(11, 6)
      expect(read.headingDegrees).toBeCloseTo(20, 4)
      expect(read.pitchDegrees).toBeCloseTo(-60, 4)
    })
  }
})

describe('zoom, rotate and pitch events', () => {
  const view = (groundMetersPerPixel: number, headingDegrees = 0, pitchDegrees = -90) => ({ groundMetersPerPixel, headingDegrees, pitchDegrees })

  it('start, repeat and end with the quantity, inside movestart and moveend', () => {
    const tracker = new EarthEventTracker()

    tracker.update({ cameraMoved: false, busy: true, view: view(10) })
    expect(tracker.update({ cameraMoved: true, busy: false, view: view(5) })).toEqual(['movestart', 'zoomstart', 'move', 'zoom'])
    expect(tracker.update({ cameraMoved: true, busy: false, view: view(4, 10) })).toEqual(['rotatestart', 'move', 'zoom', 'rotate'])
    // Panning only: zoom and rotate end while the camera keeps moving.
    expect(tracker.update({ cameraMoved: true, busy: false, view: view(4, 10) })).toEqual(['move', 'zoomend', 'rotateend'])
    expect(tracker.update({ cameraMoved: true, busy: false, view: view(4, 10, -60) })).toEqual(['pitchstart', 'move', 'pitch'])
    expect(tracker.update({ cameraMoved: false, busy: false })).toEqual(['pitchend', 'moveend', 'load', 'idle'])
  })

  it('treat a heading across ±180 as a small turn', () => {
    const tracker = new EarthEventTracker()

    tracker.update({ cameraMoved: false, busy: true, view: view(10, 179.99995) })
    expect(tracker.update({ cameraMoved: true, busy: true, view: view(10, -179.99995) })).toEqual(['movestart', 'move'])
  })

  it('fire from earth.update during an animation', () => {
    const { earth, camera } = createEarth()
    const fired: EarthEventType[] = []

    for (const type of ['movestart', 'zoomstart', 'zoomend', 'rotatestart', 'rotateend', 'pitchstart', 'moveend'] as const) {
      earth.addEventListener(type, () => fired.push(type))
    }

    earth.update(camera, renderer, 1 / 60)
    void earth.camera.easeTo({ zoom: 12, headingDegrees: 45 })
    let frames = 0

    while (earth.update(camera, renderer, 1 / 60) && frames < 1000) frames++

    expect(fired).toEqual(['movestart', 'zoomstart', 'rotatestart', 'zoomend', 'rotateend', 'moveend'])
  })
})

describe('camera motion', () => {
  it('ignores rounding noise in the camera matrix, but adds up a slow creep', () => {
    const detector = new CameraMotionDetector()
    const camera = new PerspectiveCamera(60, 4 / 3, 1, 1e8)

    camera.position.set(6_378_137, 1000, 2000)
    camera.updateMatrixWorld()
    detector.update(camera, 800, 600)
    // Flip the last bits, as controls re-deriving the same pose do.
    camera.matrixWorld.elements[12] = 6_378_137 + 2e-9
    expect(detector.update(camera, 800, 600)).toBe(false)
    camera.matrixWorld.elements[12] = 6_378_137 - 2e-9
    expect(detector.update(camera, 800, 600)).toBe(false)
    let moved = false

    for (let step = 1; step <= 10 && !moved; step++) {
      camera.matrixWorld.elements[12] = 6_378_137 + step * 2e-6
      moved = detector.update(camera, 800, 600)
    }

    expect(moved).toBe(true)
  })
})

describe('initialView', () => {
  it('does not stop an animation called before the first frame; it starts from the initial view', async () => {
    const earth = new Earth({ initialView: { ...TOKYO, zoom: 9, pitchDegrees: -90 } })
    const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)
    const done = earth.camera.easeTo({ zoom: 11 }, { durationSeconds: 0.5 })

    earth.update(camera, renderer, 1 / 60)
    expect(earth.camera.getView().center[0]).toBeCloseTo(TOKYO.center[0], 6)
    let frames = 0

    while (earth.update(camera, renderer, 1 / 60) && frames < 1000) frames++

    await expect(done).resolves.toBe(true)
    expect(earth.camera.getView().zoom).toBeCloseTo(11, 6)
  })

  it("counts at most one frame of the host's idle time on the first step", () => {
    const { earth } = createEarth()

    void earth.camera.flyTo({ ...PARIS, zoom: 12 }, { durationSeconds: 2 })
    // A vanilla host rendering on demand, idle for 5 s before this frame.
    expect(earth.camera.advanceAnimation(5)).toBe(true)
  })

  it('applies on the first update, once the camera is known', () => {
    const earth = new Earth({ initialView: { ...PARIS, zoom: 9, pitchDegrees: -70 } })
    const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)

    earth.update(camera, renderer, 1 / 60)
    const view = earth.camera.getView()

    expect(view.center[0]).toBeCloseTo(PARIS.center[0], 6)
    expect(view.zoom).toBeCloseTo(9, 6)
    expect(view.pitchDegrees).toBeCloseTo(-70, 4)
  })
})

describe('pointer events (1 of 2)', () => {
  it('report the screen position and the position on Earth, and tell clicks from drags', () => {
    const { earth } = createEarth()
    const element = createElement()

    earth.attachPointerEvents(element as unknown as HTMLElement)
    const clicks: { screen: unknown; geographic: unknown }[] = []
    const fired: string[] = []

    earth.addEventListener('click', event => clicks.push({ screen: event.screen, geographic: event.geographic }))
    for (const type of ['doubleclick', 'contextmenu', 'pointermove'] as const) {
      earth.addEventListener(type, event => fired.push(`${type}:${event.screen.xPixels}`))
    }

    // The centre of the canvas, which starts 10 pixels right and 20 down in the page.
    const center = { clientX: 10 + WIDTH_PIXELS / 2, clientY: 20 + HEIGHT_PIXELS / 2 }

    element.fire('pointerdown', { ...center, isPrimary: true })
    element.fire('click', center)
    expect(clicks).toHaveLength(1)
    expect(clicks[0]!.screen).toEqual({ xPixels: WIDTH_PIXELS / 2, yPixels: HEIGHT_PIXELS / 2 })
    expect(clicks[0]!.geographic).toEqual([expect.closeTo(TOKYO.center[0], 6), expect.closeTo(TOKYO.center[1], 6), expect.any(Number)])

    // A drag of 10 pixels is not a click.
    element.fire('pointerdown', { ...center, isPrimary: true })
    element.fire('click', { clientX: center.clientX + 10, clientY: center.clientY })
    expect(clicks).toHaveLength(1)

    element.fire('dblclick', center)
    element.fire('contextmenu', center)
    element.fire('pointermove', { clientX: 15, clientY: 20 })
    expect(fired).toEqual([`doubleclick:${WIDTH_PIXELS / 2}`, `contextmenu:${WIDTH_PIXELS / 2}`, 'pointermove:5'])

    earth.detachPointerEvents()
    expect(element.count()).toBe(0)
  })

  it('measures from the canvas when events come from another element', () => {
    const { earth } = createEarth()
    const source = createElement()
    const canvas = { getBoundingClientRect: () => ({ left: 110, top: 70, width: WIDTH_PIXELS, height: HEIGHT_PIXELS }) }

    earth.attachPointerEvents(source as unknown as HTMLElement, { canvas: canvas as unknown as HTMLElement })
    let screen: unknown

    earth.addEventListener('pointermove', event => (screen = event.screen))
    source.fire('pointermove', { clientX: 120, clientY: 75 })
    expect(screen).toEqual({ xPixels: 10, yPixels: 5 })
  })
})
