// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'

const countFrameRequests = (earth: Earth) => {
  let count = 0

  earth.addEventListener('framerequest', () => count++)

  return () => count
}

describe('EarthViewControls frame requests', () => {
  it('asks for a frame on input over the map, so frameloop="demand" follows the pointer, the wheel and the keys', () => {
    const earth = new Earth()
    const controls = new EarthViewControls(earth)
    const element = document.createElement('div')

    document.body.append(element)
    controls.attach(element)
    const requests = countFrameRequests(earth)

    element.dispatchEvent(new PointerEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }))
    expect(requests()).toBeGreaterThan(0)

    const afterPress = requests()

    // A drag that leaves the element still asks for frames until the pointer is released.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 10 }))
    expect(requests()).toBeGreaterThan(afterPress)
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 400, clientY: 10 }))

    const afterRelease = requests()

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500, clientY: 10 }))
    expect(requests()).toBe(afterRelease)

    element.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true }))
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(requests()).toBeGreaterThanOrEqual(afterRelease + 2)

    controls.detach()
    const afterDetach = requests()

    element.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true }))
    expect(requests()).toBe(afterDetach)
    controls.dispose?.()
    element.remove()
  })
})
