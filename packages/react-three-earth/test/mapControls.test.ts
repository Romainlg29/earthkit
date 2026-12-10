// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Controls } from '../src/controls/Controls.js'
import { FullscreenControl } from '../src/controls/FullscreenControl.js'
import { NavigationControl } from '../src/controls/NavigationControl.js'
import { ScaleControl } from '../src/controls/ScaleControl.js'
import { ViewControl } from '../src/controls/ViewControl.js'
import { setup } from './helpers/mapControlsHelpers.js'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('Controls', () => {
  it('adds an unstyled element that keeps presses from the map, and removes it', () => {
    const { container } = setup()
    const controls = new Controls({ container })

    expect(controls.element.className).toBe('')
    expect(controls.element.hasAttribute('data-earthkit-controls')).toBe(true)
    expect(controls.element.getAttribute('style')).toBeNull()
    expect(document.head.querySelector('style')).toBeNull()
    const button = document.createElement('button')

    controls.element.append(button)
    const onContainer = vi.fn()

    container.addEventListener('click', onContainer)
    container.addEventListener('pointerdown', onContainer)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(onContainer).not.toHaveBeenCalled()
    controls.dispose()
    expect(container.querySelector('[data-earthkit-controls]')).toBeNull()
  })
})

describe('MapControl', () => {
  it('listens to the earth only while subscribed, and keeps the state object until it changes', () => {
    const { earth, state } = setup()
    const navigation = new NavigationControl({ earth })
    const first = navigation.getState()

    earth.dispatchEvent({ type: 'rotate' } as never)
    expect(navigation.getState()).toBe(first)
    const listener = vi.fn()
    const unsubscribe = navigation.subscribe(listener)

    earth.dispatchEvent({ type: 'rotate' } as never)
    expect(listener).not.toHaveBeenCalled()
    expect(navigation.getState()).toBe(first)
    state.headingDegrees = 40
    earth.dispatchEvent({ type: 'rotate' } as never)
    expect(listener).toHaveBeenCalledOnce()
    unsubscribe()
    state.headingDegrees = 50
    earth.dispatchEvent({ type: 'rotate' } as never)
    expect(listener).toHaveBeenCalledOnce()
    expect(navigation.getState().headingDegrees).toBe(40)
  })
})

describe('NavigationControl', () => {
  it('zooms by one level a call and adds calls made during the ease', async () => {
    const { earth, camera, state } = setup()
    const navigation = new NavigationControl({ earth })

    expect(navigation.getState().zoomInLabel).toBe('Zoom in')
    navigation.zoomIn()
    expect(camera.zoomTo).toHaveBeenLastCalledWith(6, { durationSeconds: 0.3 })
    navigation.zoomIn()
    expect(camera.zoomTo).toHaveBeenLastCalledWith(7, { durationSeconds: 0.3 })
    navigation.zoomOut()
    expect(camera.zoomTo).toHaveBeenLastCalledWith(6, { durationSeconds: 0.3 })
    ;(camera.zoomTo as unknown as { finish: () => void }).finish()
    await Promise.resolve()
    state.animating = false
    navigation.zoomOut()
    expect(camera.zoomTo).toHaveBeenLastCalledWith(5, { durationSeconds: 0.3 })
  })

  it('turns the compass with the map and resets north', () => {
    const { earth, camera, state } = setup()
    const navigation = new NavigationControl({ earth })

    navigation.subscribe(() => {})
    state.headingDegrees = 40
    earth.dispatchEvent({ type: 'rotate' } as never)
    expect(navigation.getState()).toMatchObject({ compassTransform: 'rotate(-40deg)', compassRotateDegrees: -40, north: false })
    navigation.resetNorth()
    expect(camera.resetNorth).toHaveBeenCalledOnce()
    expect(camera.resetNorthPitch).not.toHaveBeenCalled()
  })

  it('also resets the pitch with visualizePitch, and takes translated labels', () => {
    const { earth, camera } = setup()
    const navigation = new NavigationControl({ earth, visualizePitch: true, locale: { zoomIn: 'Agrandir' } })

    navigation.resetNorth()
    expect(camera.resetNorthPitch).toHaveBeenCalledOnce()
    expect(navigation.getState()).toMatchObject({ zoomInLabel: 'Agrandir', compassLabel: 'Reset bearing to north and look straight down' })
  })
})

describe('ScaleControl', () => {
  it('gives a round scale for the centre of the screen and follows the camera', () => {
    const { earth } = setup()
    const scale = new ScaleControl({ earth, maximumWidthPixels: 100 })

    scale.subscribe(() => {})
    // 100 m a pixel, 100 pixels: 10 km exactly
    expect(scale.getState()).toMatchObject({ visible: true, label: '10 km', widthPixels: 100, accessibleLabel: 'Map scale: 10 km' })
    ;(earth.camera as unknown as { getGroundResolutionMetersPerPixel: () => number }).getGroundResolutionMetersPerPixel = () => 2.5
    earth.dispatchEvent({ type: 'zoom' } as never)
    expect(scale.getState().label).toBe('200 m')
    scale.setUnit('imperial')
    expect(scale.getState().label).toBe('500 ft')
  })
})

describe('ViewControl', () => {
  it('switches the view, says which one it switches to, and reports the call', () => {
    const { earth } = setup()
    const view = new ViewControl({ earth, transition: { durationSeconds: 1 } })

    view.subscribe(() => {})
    expect(view.getState()).toMatchObject({ mode: '3d', label: '2D', accessibleLabel: 'Switch to the flat map' })
    const changed = vi.fn()

    view.events.addEventListener('viewchange', event => {
      changed(event.mode)
    })
    view.toggle()
    expect(earth.setView).toHaveBeenCalledWith('2d', { durationSeconds: 1 })
    expect(changed).toHaveBeenCalledWith('2d')
    expect(view.getState()).toMatchObject({ mode: '2d', label: '3D', accessibleLabel: 'Switch to the globe' })
    // Other code changes the view: the state follows in the next update
    earth.view.mode = '3d'
    earth.dispatchEvent({ type: 'update' } as never)
    expect(view.getState().label).toBe('2D')
  })

  it('toggles from the view the earth shows, even without a listener', () => {
    const { earth } = setup()
    const view = new ViewControl({ earth })

    earth.view.mode = '2d'
    view.toggle()
    const lastCall = vi.mocked(earth.setView).mock.lastCall

    expect(lastCall?.[0]).toBe('3d')
    expect(lastCall?.[1]).toBeUndefined()
  })
})

describe('FullscreenControl', () => {
  it('covers the page with an inline style where the browser has no fullscreen for elements, and Escape leaves', () => {
    const { earth, container } = setup()

    container.style.width = '300px'
    const fullscreen = new FullscreenControl({ earth, container })

    fullscreen.subscribe(() => {})
    expect(fullscreen.getState()).toMatchObject({ active: false, available: true, label: 'Enter fullscreen' })
    fullscreen.toggle()
    expect(container.style.position).toBe('fixed')
    expect(fullscreen.getState()).toMatchObject({ active: true, label: 'Exit fullscreen' })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(container.style.position).toBe('')
    expect(container.style.width).toBe('300px')
    expect(fullscreen.getState().active).toBe(false)
  })

  it('puts back only the properties it covered, keeping changes made meanwhile', () => {
    const { earth, container } = setup()

    container.style.top = '5px'
    const fullscreen = new FullscreenControl({ earth, container })

    fullscreen.toggle()
    container.style.setProperty('color', 'red')
    fullscreen.toggle()
    expect(container.style.top).toBe('5px')
    expect(container.style.color).toBe('red')
    expect(container.style.position).toBe('')
  })

  it('reports itself unavailable with unsupported: hide, and leaves fullscreen when the last listener goes', () => {
    const { earth, container } = setup()

    expect(new FullscreenControl({ earth, container, unsupported: 'hide' }).getState().available).toBe(false)
    const fullscreen = new FullscreenControl({ earth, container })
    const unsubscribe = fullscreen.subscribe(() => {})

    fullscreen.toggle()
    unsubscribe()
    expect(container.style.position).toBe('')
  })

  it('uses the Fullscreen API where it exists', async () => {
    const { earth, container } = setup()

    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true })
    const request = vi.fn(() => Promise.resolve())

    container.requestFullscreen = request
    const fullscreen = new FullscreenControl({ earth, container })

    fullscreen.toggle()
    await Promise.resolve()
    expect(request).toHaveBeenCalledOnce()
    expect(container.style.position).toBe('')
    Reflect.deleteProperty(document, 'fullscreenEnabled')
  })
})
