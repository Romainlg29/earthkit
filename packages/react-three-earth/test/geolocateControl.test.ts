// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Controls } from '../src/controls/Controls.js'
import { geolocateSetup, stubGeolocation } from './helpers/mapControlsHelpers.js'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('GeolocateControl, triggering and the first fix', () => {
  it('is unavailable where the browser has no geolocation', () => {
    vi.stubGlobal('navigator', {})
    const { geolocate } = geolocateSetup()

    expect(geolocate.getState()).toMatchObject({ available: false, disabled: true, label: 'This browser cannot tell where you are' })
  })

  it('asks only when triggered, flies to the first fix and gives the position', () => {
    const { watchers, geolocation, position } = stubGeolocation()
    const { geolocate, camera, unsubscribe } = geolocateSetup()

    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled()
    const located = vi.fn()

    geolocate.events.addEventListener('geolocate', located)
    geolocate.trigger()
    expect(geolocate.getState()).toMatchObject({ status: 'waiting', busy: true, label: 'Finding your location' })
    watchers[0]!.success(position(2.35, 48.85))
    expect(camera.flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [2.35, 48.85] }), {})
    expect(located).toHaveBeenCalledOnce()
    // 20 m of accuracy at 100 m a pixel: under a pixel
    expect(geolocate.getState()).toMatchObject({ status: 'off', userLocation: { position: [2.35, 48.85], accuracyMeters: 20 }, accuracyDiameterPixels: 0 })
    unsubscribe()
    expect(geolocate.getState().userLocation).toBeNull()
  })

  it('ignores a one-off answer that arrives after it stopped', () => {
    const { watchers, position } = stubGeolocation()
    const { geolocate, camera, unsubscribe } = geolocateSetup()

    geolocate.trigger()
    unsubscribe()
    watchers[0]!.success(position(1, 1))
    expect(camera.flyTo).not.toHaveBeenCalled()
  })
})

describe('GeolocateControl, following the user', () => {
  it('follows with trackUser, pauses when the user moves the map, and stops on a second trigger', () => {
    const { watchers, geolocation, position } = stubGeolocation()
    const { geolocate, container, camera } = geolocateSetup(true)
    const started = vi.fn()
    const ended = vi.fn()

    geolocate.events.addEventListener('trackuserlocationstart', started)
    geolocate.events.addEventListener('trackuserlocationend', ended)
    geolocate.trigger()
    expect(started).toHaveBeenCalledOnce()
    watchers[0]!.success(position(1, 1))
    expect(geolocate.getState()).toMatchObject({ status: 'tracking', pressed: true })
    watchers[0]!.success(position(1.1, 1.1))
    expect(camera.easeTo).toHaveBeenCalledWith({ center: [1.1, 1.1] }, expect.anything())
    // A press inside the controls is not the user taking the map
    const controls = new Controls({ container })
    const button = document.createElement('button')

    controls.element.append(button)
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(geolocate.getState().status).toBe('tracking')
    // The user touches the map
    container.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(geolocate.getState().status).toBe('background')
    camera.easeTo.mockClear()
    watchers[0]!.success(position(1.2, 1.2))
    expect(camera.easeTo).not.toHaveBeenCalled()
    geolocate.trigger()
    expect(geolocate.getState().status).toBe('tracking')
    geolocate.trigger()
    expect(geolocation.clearWatch).toHaveBeenCalled()
    expect(ended).toHaveBeenCalled()
    expect(geolocate.getState()).toMatchObject({ status: 'off', userLocation: null })
  })

  it('disables itself when access is denied and tells why', () => {
    const { watchers } = stubGeolocation()
    const { geolocate } = geolocateSetup()
    const failed = vi.fn()

    geolocate.events.addEventListener('error', failed)
    geolocate.trigger()
    watchers[0]!.error({ code: 1, message: 'denied' } as GeolocationPositionError)
    expect(failed).toHaveBeenCalledOnce()
    expect(geolocate.getState()).toMatchObject({ disabled: true, permissionDenied: true, label: 'Location access is turned off for this site' })
  })
})

describe('GeolocateControl, watches and timeouts', () => {
  it("never leaves a watch running: a second trigger while waiting stops, and a lost fix keeps the user's choice", () => {
    const { watchers, geolocation, position } = stubGeolocation()
    const { geolocate, container, unsubscribe } = geolocateSetup(true)
    const ended = vi.fn()

    geolocate.events.addEventListener('trackuserlocationend', ended)
    geolocate.trigger()
    geolocate.trigger()
    expect(geolocation.watchPosition).toHaveBeenCalledOnce()
    expect(geolocation.clearWatch).toHaveBeenCalledOnce()
    expect(ended).toHaveBeenCalledOnce()
    // Follow, pan away, lose the fix, get it back: still panned away
    geolocate.trigger()
    watchers[1]!.success(position(1, 1))
    container.dispatchEvent(new Event('wheel', { bubbles: true }))
    expect(geolocate.getState().status).toBe('background')
    watchers[1]!.error({ code: 3, message: 'timeout' } as GeolocationPositionError)
    expect(geolocate.getState()).toMatchObject({ status: 'error', stale: true })
    watchers[1]!.success(position(1.1, 1.1))
    expect(geolocate.getState()).toMatchObject({ status: 'background', stale: false })
    unsubscribe()
    expect(geolocation.clearWatch).toHaveBeenCalledTimes(2)
  })

  it('lets the user try again after a timeout', () => {
    const { watchers } = stubGeolocation()
    const { geolocate } = geolocateSetup()

    geolocate.trigger()
    watchers[0]!.error({ code: 3, message: 'timeout' } as GeolocationPositionError)
    expect(geolocate.getState()).toMatchObject({ status: 'error', disabled: false, label: 'Your location could not be found, try again' })
  })
})
