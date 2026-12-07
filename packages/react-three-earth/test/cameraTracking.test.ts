import type { FeatureCollection, Geometry } from 'geojson'
import { PerspectiveCamera, type EventDispatcher } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'
import { geographicBoundsOf } from '../src/core/geographicBounds.js'

const WIDTH_PIXELS = 800
const HEIGHT_PIXELS = 600

function createEarth(view: '2d' | '3d' = '3d') {
  const earth = new Earth()
  const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)
  earth.camera.setCamera(camera)
  earth.camera.setViewportSize(WIDTH_PIXELS, HEIGHT_PIXELS)
  earth.camera.jumpTo({ longitudeDegrees: 139.69, latitudeDegrees: 35.69, zoom: 10, headingDegrees: 0, pitchDegrees: -90 })
  if (view === '2d') {
    earth.setView('2d', { durationSeconds: 0 })
    earth.view.update(camera, 0)
    earth.view.updateWorldCopies(camera)
  }
  return { earth, camera }
}

/** Runs the flight to the target, then lets the follow or orbit lock on (a promise settles). */
async function arrive(earth: Earth): Promise<void> {
  let frames = 0
  while (earth.camera.animating) {
    earth.camera.advanceAnimation(1 / 60)
    if (++frames > 100_000) throw new Error('the flight never ends')
  }
  await Promise.resolve()
  await Promise.resolve()
}

function frames(earth: Earth, count: number): void {
  for (let frame = 0; frame < count; frame++) earth.camera.advanceAnimation(1 / 60)
}

const angleDifference = (a: number, b: number) => ((((a - b + 180) % 360) + 360) % 360) - 180

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('geographicBoundsOf', () => {
  it('reads position objects, longitude-latitude pairs, features and geometries', () => {
    expect(
      geographicBoundsOf([
        { longitudeDegrees: 2.35, latitudeDegrees: 48.86 },
        [-0.13, 51.51],
      ]),
    ).toEqual({ westDegrees: -0.13, southDegrees: 48.86, eastDegrees: 2.35, northDegrees: 51.51 })
    const collection: FeatureCollection<Geometry | null> = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [10, 20] } },
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[12, 18], [14, 25]] } },
        { type: 'Feature', properties: {}, geometry: null },
      ],
    }
    expect(geographicBoundsOf(collection)).toEqual({ westDegrees: 10, southDegrees: 18, eastDegrees: 14, northDegrees: 25 })
    expect(geographicBoundsOf({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] })).toEqual({
      westDegrees: 0,
      southDegrees: 0,
      eastDegrees: 1,
      northDegrees: 1,
    })
  })

  it('takes the short way round across the antimeridian', () => {
    const fiji = geographicBoundsOf([[177.5, -18], [-179.8, -16.5], [179, -17]])!
    expect(fiji.westDegrees).toBeCloseTo(177.5, 9)
    expect(fiji.eastDegrees).toBeCloseTo(-179.8, 9)
    expect(fiji.westDegrees).toBeGreaterThan(fiji.eastDegrees)
  })

  it('gives a box of no size for one point, and null without coordinates', () => {
    expect(geographicBoundsOf([[5, 6]])).toEqual({ westDegrees: 5, southDegrees: 6, eastDegrees: 5, northDegrees: 6 })
    expect(geographicBoundsOf([])).toBeNull()
    expect(geographicBoundsOf({ type: 'FeatureCollection', features: [] })).toBeNull()
    expect(geographicBoundsOf([[Number.NaN, 3]])).toBeNull()
  })
})

describe('fitBounds on features', () => {
  it('frames positions and GeoJSON like their box, and resolves false without coordinates', async () => {
    const { earth } = createEarth()
    const points = [[2.35, 48.86], [-0.13, 51.51], [4.9, 52.37]]
    const fromBox = earth.camera.cameraForBounds(geographicBoundsOf(points)!)!
    const fromPoints = earth.camera.cameraForBounds(points)!
    expect(fromPoints.zoom).toBeCloseTo(fromBox.zoom!, 9)
    expect(fromPoints.longitudeDegrees).toBeCloseTo(fromBox.longitudeDegrees!, 9)

    const done = earth.camera.fitBounds({ type: 'MultiPoint', coordinates: points }, { durationSeconds: 1 })
    await arrive(earth)
    await expect(done).resolves.toBe(true)
    expect(earth.camera.getView().zoom).toBeCloseTo(fromBox.zoom!, 6)
    await expect(earth.camera.fitBounds([])).resolves.toBe(false)
  })
})

describe('follow', () => {
  it('flies to the target with the options given, then keeps it at the centre as it moves', async () => {
    const { earth } = createEarth()
    const target = { longitudeDegrees: 2.35, latitudeDegrees: 48.86, heightMeters: 0 }
    earth.camera.follow(target, { zoom: 14, pitchDegrees: -50, headingDegrees: 30 })
    expect(earth.camera.trackingMode).toBe('follow')
    await arrive(earth)
    let view = earth.camera.getView()
    expect(view.longitudeDegrees).toBeCloseTo(2.35, 6)
    expect(view.zoom).toBeCloseTo(14, 6)
    const distanceMeters = view.distanceMeters

    target.longitudeDegrees = 2.36
    target.latitudeDegrees = 48.87
    frames(earth, 1)
    view = earth.camera.getView()
    expect(view.longitudeDegrees).toBeCloseTo(2.36, 6)
    expect(view.latitudeDegrees).toBeCloseTo(48.87, 6)
    // The distance stays; the zoom follows the latitude (the ground's scale on the map).
    expect(view.distanceMeters).toBeCloseTo(distanceMeters, 3)
    expect(view.zoom).toBeCloseTo(14, 2)
    expect(view.pitchDegrees).toBeCloseTo(-50, 4)
    expect(angleDifference(view.headingDegrees, 30)).toBeCloseTo(0, 4)
  })

  it('holds the target from the frame its flight lands, without waiting for a promise', () => {
    const { earth } = createEarth()
    const target = { longitudeDegrees: 2.35, latitudeDegrees: 48.86, heightMeters: 0 }
    earth.camera.follow(target, { durationSeconds: 0.5 })
    while (earth.camera.animating) earth.camera.advanceAnimation(1 / 60)
    target.longitudeDegrees = 2.36
    earth.camera.advanceAnimation(1 / 60)
    expect(earth.camera.getView().longitudeDegrees).toBeCloseTo(2.36, 6)
  })

  it('follows a moving target during the flight, and reads markers, anchors and functions', async () => {
    const { earth } = createEarth()
    let longitudeDegrees = 100
    earth.camera.follow(() => ({ longitudeDegrees, latitudeDegrees: 10, heightMeters: 0 }), { durationSeconds: 1 })
    for (let frame = 0; frame < 30; frame++) {
      longitudeDegrees += 0.01
      earth.camera.advanceAnimation(1 / 60)
    }
    await arrive(earth)
    expect(earth.camera.getView().longitudeDegrees).toBeCloseTo(longitudeDegrees, 6)

    const marker = { getPosition: () => ({ longitudeDegrees: 5, latitudeDegrees: 45, heightMeters: 0 }) }
    earth.camera.follow(marker, { durationSeconds: 0 })
    await arrive(earth)
    expect(earth.camera.getView().latitudeDegrees).toBeCloseTo(45, 6)

    const anchor = { geographicPosition: { longitudeDegrees: 7, latitudeDegrees: 46, heightMeters: 0 } }
    earth.camera.follow(anchor, { durationSeconds: 0 })
    await arrive(earth)
    anchor.geographicPosition.longitudeDegrees = 7.01
    frames(earth, 1)
    expect(earth.camera.getView().longitudeDegrees).toBeCloseTo(7.01, 6)
  })

  it('keeps the user\'s zoom, turn and tilt, and zoomTo and jumpTo without a centre', async () => {
    const { earth, camera } = createEarth()
    const target = { longitudeDegrees: 2.35, latitudeDegrees: 48.86, heightMeters: 0 }
    earth.camera.follow(target, { zoom: 12, durationSeconds: 0 })
    await arrive(earth)
    // The user zooms in and turns: the camera moves, as the controls would move it.
    earth.camera.handleUserInput()
    camera.position.multiplyScalar(1 - 1e-4)
    camera.updateMatrixWorld()
    target.longitudeDegrees = 2.4
    frames(earth, 1)
    expect(earth.camera.trackingMode).toBe('follow')
    expect(earth.camera.getView().longitudeDegrees).toBeCloseTo(2.4, 6)

    earth.camera.jumpTo({ zoom: 15, headingDegrees: 90 })
    const distanceMeters = earth.camera.getView().distanceMeters
    target.latitudeDegrees = 48.9
    frames(earth, 1)
    let view = earth.camera.getView()
    expect(earth.camera.trackingMode).toBe('follow')
    expect(view.distanceMeters).toBeCloseTo(distanceMeters, 3)
    expect(view.latitudeDegrees).toBeCloseTo(48.9, 6)
    expect(angleDifference(view.headingDegrees, 90)).toBeCloseTo(0, 4)

    const zoomed = earth.camera.zoomTo(13, { durationSeconds: 0.5 })
    target.longitudeDegrees = 2.5
    frames(earth, 40)
    await expect(zoomed).resolves.toBe(true)
    frames(earth, 1)
    view = earth.camera.getView()
    expect(earth.camera.trackingMode).toBe('follow')
    expect(view.zoom).toBeCloseTo(13, 4)
    expect(view.longitudeDegrees).toBeCloseTo(2.5, 6)
  })

  it('ends on a pan, an animation or jump that moves the centre, stop, and its own stop function', async () => {
    const { earth } = createEarth()
    const target = { longitudeDegrees: 2.35, latitudeDegrees: 48.86 }
    const cases: ((stopFollow: () => void) => void)[] = [
      () => earth.camera.handleUserInput('pan'),
      () => void earth.camera.panTo({ longitudeDegrees: 3, latitudeDegrees: 49 }),
      () => earth.camera.jumpTo({ longitudeDegrees: 3, latitudeDegrees: 49 }),
      () => earth.camera.stop(),
      stopFollow => stopFollow(),
    ]
    for (const end of cases) {
      const stopFollow = earth.camera.follow(target, { durationSeconds: 0 })
      await arrive(earth)
      end(stopFollow)
      expect(earth.camera.trackingMode).toBeNull()
    }
  })

  it('a drag on the controls ends it; a press without moving and the start of a zoom do not', async () => {
    const { earth } = createEarth()
    const controls = new EarthViewControls(earth)
    const pointer = controls as unknown as {
      handlePointerDown(event: { clientX: number; clientY: number }): void
      handlePointerMove(event: { clientX: number; clientY: number }): void
    }
    earth.camera.follow({ longitudeDegrees: 2.35, latitudeDegrees: 48.86 }, { durationSeconds: 0 })
    await arrive(earth)
    const globeControls = (controls.globe as unknown as { controls: EventDispatcher & { setState(state: number): void } }).controls
    globeControls.dispatchEvent({ type: 'start' } as never)
    expect(earth.camera.trackingMode).toBe('follow')
    // The controls enter their drag state on the press itself: a tap or the first click of a double click.
    pointer.handlePointerDown({ clientX: 100, clientY: 100 })
    globeControls.setState(1)
    pointer.handlePointerMove({ clientX: 102, clientY: 101 })
    expect(earth.camera.trackingMode).toBe('follow')
    pointer.handlePointerMove({ clientX: 120, clientY: 110 })
    expect(earth.camera.trackingMode).toBeNull()
    controls.dispose()
  })

  it('user input during the flight ends it, and a stop function does not end a later follow', async () => {
    const { earth } = createEarth()
    earth.camera.follow({ longitudeDegrees: 2.35, latitudeDegrees: 48.86 })
    frames(earth, 5)
    earth.camera.handleUserInput()
    await Promise.resolve()
    expect(earth.camera.trackingMode).toBeNull()

    const stopFirst = earth.camera.follow({ longitudeDegrees: 2.35, latitudeDegrees: 48.86 }, { durationSeconds: 0 })
    earth.camera.follow({ longitudeDegrees: 3, latitudeDegrees: 49 }, { durationSeconds: 0 })
    await arrive(earth)
    stopFirst()
    expect(earth.camera.trackingMode).toBe('follow')
  })

  it('holds while the target has no position, then centres it', async () => {
    const { earth } = createEarth()
    let position: { longitudeDegrees: number; latitudeDegrees: number; heightMeters: number } | null = null
    earth.camera.follow(() => position)
    await arrive(earth)
    const before = earth.camera.getView()
    frames(earth, 3)
    expect(earth.camera.getView().longitudeDegrees).toBeCloseTo(before.longitudeDegrees, 9)
    position = { longitudeDegrees: 140, latitudeDegrees: 36, heightMeters: 0 }
    frames(earth, 1)
    const view = earth.camera.getView()
    expect(view.longitudeDegrees).toBeCloseTo(140, 6)
    expect(view.distanceMeters).toBeCloseTo(before.distanceMeters, 3)
  })

  it('keeps to the camera limits', async () => {
    const { earth } = createEarth()
    earth.camera.setLimits({ maximumZoom: 12, maximumBounds: { westDegrees: 0, southDegrees: 40, eastDegrees: 10, northDegrees: 50 } })
    const target = { longitudeDegrees: 5, latitudeDegrees: 45, heightMeters: 0 }
    earth.camera.follow(target, { zoom: 16, durationSeconds: 0 })
    await arrive(earth)
    expect(earth.camera.getView().zoom).toBeCloseTo(12, 4)
    target.longitudeDegrees = 20
    frames(earth, 1)
    expect(earth.camera.getView().longitudeDegrees).toBeLessThanOrEqual(10 + 1e-6)
  })

  it('follows on the flat map', async () => {
    const { earth } = createEarth('2d')
    const target = { longitudeDegrees: 139.7, latitudeDegrees: 35.7, heightMeters: 0 }
    earth.camera.follow(target, { zoom: 12, durationSeconds: 0 })
    await arrive(earth)
    target.longitudeDegrees = 139.72
    frames(earth, 1)
    const view = earth.camera.getView()
    expect(view.longitudeDegrees).toBeCloseTo(139.72, 5)
    expect(view.zoom).toBeCloseTo(12, 4)
  })
})

describe('orbit', () => {
  it('turns around the point at the speed given after easing in, keeping zoom and tilt', async () => {
    const { earth } = createEarth()
    const point = { longitudeDegrees: 6.86, latitudeDegrees: 45.83, heightMeters: 0 }
    earth.camera.orbit(point, { zoom: 12, pitchDegrees: -40, headingDegrees: 0, degreesPerSecond: 10, durationSeconds: 0 })
    expect(earth.camera.trackingMode).toBe('orbit')
    await arrive(earth)
    // A frame of its own every frame.
    expect(earth.camera.advanceAnimation(1 / 60)).toBe(true)
    frames(earth, 59)
    const eased = earth.camera.getView().headingDegrees
    expect(eased).toBeGreaterThan(0)
    expect(eased).toBeLessThan(10)
    frames(earth, 60)
    const view = earth.camera.getView()
    expect(angleDifference(view.headingDegrees, eased)).toBeCloseTo(10, 1)
    expect(view.longitudeDegrees).toBeCloseTo(6.86, 6)
    expect(view.zoom).toBeCloseTo(12, 4)
    expect(view.pitchDegrees).toBeCloseTo(-40, 4)
  })

  it('circles the centre of the screen when given no point, and any user input ends it', async () => {
    const { earth } = createEarth()
    earth.camera.orbit(undefined, { pitchDegrees: -45, durationSeconds: 0 })
    await arrive(earth)
    frames(earth, 120)
    expect(earth.camera.getView().longitudeDegrees).toBeCloseTo(139.69, 6)
    earth.camera.handleUserInput()
    expect(earth.camera.trackingMode).toBeNull()
  })

  it('holds still for users who prefer reduced motion, unless essential', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
    const { earth } = createEarth()
    earth.camera.orbit(undefined, { pitchDegrees: -45 })
    await arrive(earth)
    const heading = earth.camera.getView().headingDegrees
    frames(earth, 120)
    expect(earth.camera.getView().headingDegrees).toBeCloseTo(heading, 6)
    earth.camera.orbit(undefined, { essential: true, durationSeconds: 0 })
    await arrive(earth)
    frames(earth, 120)
    expect(Math.abs(angleDifference(earth.camera.getView().headingDegrees, heading))).toBeGreaterThan(1)
  })
})
