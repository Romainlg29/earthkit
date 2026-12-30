// @vitest-environment happy-dom
import { EventDispatcher } from 'three'
import { vi } from 'vitest'

import { GeolocateControl } from '../../src/controls/GeolocateControl.js'
import type { Earth } from '../../src/core/Earth.js'

/** The parts of an Earth that controls read: events, a camera with a view, and the view mode. */
export const createFakeEarth = () => {
  const earth = new EventDispatcher() as unknown as Record<string, unknown> & EventDispatcher<Record<string, unknown>>
  const state = { zoom: 5, headingDegrees: 0, pitchDegrees: -90, animating: false }
  const zoomTo = vi.fn((zoom: number) => {
    state.animating = true

    return new Promise<boolean>(resolve => {
      ;(zoomTo as unknown as { finish: () => void }).finish = () => {
        state.zoom = zoom
        state.animating = false
        resolve(true)
      }
    })
  })
  const camera = {
    ready: true,
    get animating() {
      return state.animating
    },
    getView: () => ({ zoom: state.zoom, headingDegrees: state.headingDegrees, pitchDegrees: state.pitchDegrees, center: [0, 0, 0] }),
    readEllipsoidView: () => ({ zoom: state.zoom, headingDegrees: state.headingDegrees, pitchDegrees: state.pitchDegrees, center: [0, 0, 0] }),
    getGroundResolutionMetersPerPixel: () => 100,
    zoomTo,
    resetNorth: vi.fn(() => Promise.resolve(true)),
    resetNorthPitch: vi.fn(() => Promise.resolve(true)),
    easeTo: vi.fn(() => Promise.resolve(true)),
    flyTo: vi.fn(() => Promise.resolve(true)),
  }

  Object.assign(earth, {
    camera,
    view: { mode: '3d' },
    requestFrame: vi.fn(),
    setView: vi.fn((mode: string) => ((earth.view as { mode: string }).mode = mode)),
  })

  return { earth: earth as unknown as Earth & { view: { mode: string }; setView: ReturnType<typeof vi.fn> }, state, camera }
}

export const setup = () => {
  const container = document.createElement('div')

  document.body.append(container)

  return { container, ...createFakeEarth() }
}

export const stubGeolocation = () => {
  const watchers: Array<{ success: PositionCallback; error: PositionErrorCallback }> = []
  const geolocation = {
    getCurrentPosition: vi.fn((success: PositionCallback, error: PositionErrorCallback) => watchers.push({ success, error })),
    watchPosition: vi.fn((success: PositionCallback, error: PositionErrorCallback) => {
      watchers.push({ success, error })

      return watchers.length
    }),
    clearWatch: vi.fn(),
  }

  vi.stubGlobal('navigator', { geolocation })
  const position = (longitude: number, latitude: number, accuracy = 20) =>
    ({ coords: { longitude, latitude, accuracy }, timestamp: 1 }) as unknown as GeolocationPosition

  return { geolocation, watchers, position }
}

export const geolocateSetup = (trackUser = false) => {
  const fake = setup()
  const geolocate = new GeolocateControl({ earth: fake.earth, container: fake.container, trackUser })
  const unsubscribe = geolocate.subscribe(() => {})

  return { ...fake, geolocate, unsubscribe }
}
