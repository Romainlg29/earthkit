import { PerspectiveCamera } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CameraMotionDetector, EarthEventTracker, type EarthEventType } from '../src/core/events.js'
import { createEarth, createElement, HEIGHT_PIXELS, renderer, TOKYO, WIDTH_PIXELS } from './helpers/cameraAnimationHelpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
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

  it('end a move once, when the press is released, not at each pause of the drag', () => {
    const tracker = new EarthEventTracker()

    tracker.update({ cameraMoved: false, busy: false })
    expect(tracker.update({ cameraMoved: true, busy: false, pressHeld: true })).toEqual(['movestart', 'move'])
    expect(tracker.update({ cameraMoved: false, busy: false, pressHeld: true })).toEqual([])
    expect(tracker.update({ cameraMoved: true, busy: false, pressHeld: true })).toEqual(['move'])
    expect(tracker.update({ cameraMoved: false, busy: false, pressHeld: false })).toEqual(['moveend', 'idle'])
    // A held zoom ends with the move, not at each pause.
    expect(tracker.update({ cameraMoved: true, busy: false, pressHeld: true, view: view(10) })).toEqual(['movestart', 'move'])
    expect(tracker.update({ cameraMoved: true, busy: false, pressHeld: true, view: view(5) })).toEqual(['zoomstart', 'move', 'zoom'])
    expect(tracker.update({ cameraMoved: false, busy: false, pressHeld: true })).toEqual([])
    expect(tracker.update({ cameraMoved: true, busy: false, pressHeld: true, view: view(4) })).toEqual(['move', 'zoom'])
    expect(tracker.update({ cameraMoved: false, busy: false, pressHeld: false })).toEqual(['zoomend', 'moveend', 'idle'])
    // A press on a still map holds nothing back.
    expect(tracker.update({ cameraMoved: false, busy: false, pressHeld: true })).toEqual([])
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

describe('pointer events, positions on screen and Earth', () => {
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

describe('pointer events, the sky', () => {
  it('reports null on sky', () => {
    const { earth } = createEarth()

    earth.camera.jumpTo({ zoom: 12, pitchDegrees: 0 })
    const element = createElement()

    earth.attachPointerEvents(element as unknown as HTMLElement)
    let geographic: unknown = 'unset'

    earth.addEventListener('click', event => (geographic = event.geographic))
    element.fire('pointerdown', { clientX: 410, clientY: 30, isPrimary: true })
    element.fire('click', { clientX: 410, clientY: 30 })
    expect(geographic).toBeNull()
  })
})
