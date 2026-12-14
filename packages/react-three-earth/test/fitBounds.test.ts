import type { PerspectiveCamera } from 'three'
import { Object3D } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../src/core/camera.js'
import { fitBoundsOnMap, toViewPadding } from '../src/core/cameraAnimation.js'
import { createEarth, HEIGHT_PIXELS, PARIS, projectBoundsEdges, runAnimation, WIDTH_PIXELS } from './helpers/cameraAnimationHelpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fitBounds, boxes inside the padding', () => {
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
})

describe('fitBounds, tilted views and wide boxes', () => {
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
    const scratch = (earth.camera as unknown as { fitter: { fitCamera: PerspectiveCamera | null } }).fitter.fitCamera

    expect(scratch).not.toBeNull()
    expect(scratch!.children).toHaveLength(0)
    expect(camera.children).toHaveLength(1)
  })
})

describe('fitBounds, maximumZoom and animation', () => {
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
