// @vitest-environment happy-dom
import { EventDispatcher } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AttributionControl, appendAttribution } from '../src/controls/AttributionControl.js'
import { Controls } from '../src/controls/Controls.js'
import { FullscreenControl } from '../src/controls/FullscreenControl.js'
import { GeolocateControl } from '../src/controls/GeolocateControl.js'
import { DEFAULT_CONTROLS_LOCALE, resolveLocale } from '../src/controls/locale.js'
import { compassIsReset, compassRotation, compassTransform } from '../src/controls/navigation.js'
import { NavigationControl } from '../src/controls/NavigationControl.js'
import { computeScaleBar, formatScaleBar, roundScaleLength } from '../src/controls/scale.js'
import { ScaleControl } from '../src/controls/ScaleControl.js'
import { ViewControl } from '../src/controls/ViewControl.js'
import type { Earth } from '../src/core/Earth.js'
import { setup, stubGeolocation, geolocateSetup } from './helpers/mapControlsHelpers.js'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('GeolocateControl (2 of 3)', () => {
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

describe('GeolocateControl (3 of 3)', () => {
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

describe('AttributionControl', () => {
  const attributionSetup = (credits: string[], widthPixels: number) => {
    const fake = setup()

    Object.defineProperty(fake.container, 'clientWidth', { value: widthPixels, configurable: true })
    const earth = fake.earth as unknown as Earth & { getAttributions: () => string[] }

    earth.getAttributions = () => credits

    return { ...fake, earth, credits }
  }

  it('parses the credits into text and safe links, and follows the earth', () => {
    const { earth, container, credits } = attributionSetup(['© <a href="https://openstreetmap.org">OSM</a> <a href="javascript:alert(1)">x</a>'], 1000)
    const attribution = new AttributionControl({ earth, container, customAttribution: 'Mine' })

    attribution.subscribe(() => {})
    const state = attribution.getState()

    expect(state).toMatchObject({ visible: true, compact: false, textVisible: true, groupLabel: 'Map attribution' })
    expect(state.entries).toHaveLength(2)
    expect(state.entries[0]!.filter(segment => segment.href !== undefined)).toEqual([
      { text: 'OSM', href: expect.stringMatching(/^https:\/\/openstreetmap\.org/) },
    ])
    credits.push('Terrain')
    earth.dispatchEvent({ type: 'attributionchange' } as never)
    expect(attribution.getState().entries).toHaveLength(3)
    const element = document.createElement('div')

    appendAttribution(element, attribution.getState().entries)
    expect(element.querySelectorAll('a')).toHaveLength(1)
    expect(element.querySelector('a')!.rel).toBe('noopener noreferrer')
    expect(element.textContent).toBe('© OSM x | Terrain | Mine')
  })

  it('is compact on narrow containers, and toggle expands it', () => {
    const { earth, container } = attributionSetup(['A'], 400)
    const attribution = new AttributionControl({ earth, container, locale: { showAttribution: 'Crédits' } })

    expect(attribution.getState()).toMatchObject({ compact: true, textVisible: false, toggleLabel: 'Crédits' })
    attribution.toggle()
    expect(attribution.getState()).toMatchObject({ expanded: true, textVisible: true, toggleLabel: 'Hide attribution' })
    attribution.setCompact(false)
    expect(attribution.getState().compact).toBe(false)
  })

  it('reports nothing to show without credits', () => {
    const { earth, container } = attributionSetup([], 1000)

    expect(new AttributionControl({ earth, container }).getState().visible).toBe(false)
  })
})
