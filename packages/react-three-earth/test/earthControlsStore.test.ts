import { describe, expect, it } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'

/** Marks the controls attached without a DOM: the store mirrors what `attach` and `detach` set. */
const attachedWithoutDom = (controls: EarthViewControls) => {
  const internals = controls as unknown as { domElement: object | null; syncStore(): void }

  return {
    attach: () => {
      internals.domElement = {}
      internals.syncStore()
    },
    detach: () => {
      internals.domElement = null
      internals.syncStore()
    },
  }
}

describe('Earth.controlsStore', () => {
  it('is empty until controls attach, mirrors their features while attached, and clears on detach', () => {
    const earth = new Earth()
    const controls = new EarthViewControls(earth)
    const fake = attachedWithoutDom(controls)

    expect(earth.controlsStore.getState()).toMatchObject({ instance: null, keyboard: false })
    controls.cooperativeGestures.enabled = false
    expect(earth.controlsStore.getState().instance).toBeNull()

    fake.attach()
    expect(earth.controlsStore.getState()).toMatchObject({
      instance: controls,
      keyboard: true,
      boxZoom: true,
      doubleClickZoom: true,
      cooperativeGestures: false,
    })

    controls.keyboard.enabled = false
    controls.boxZoom.enabled = false
    controls.doubleClickZoom = false
    controls.cooperativeGestures.enabled = true
    expect(earth.controlsStore.getState()).toMatchObject({ keyboard: false, boxZoom: false, doubleClickZoom: false, cooperativeGestures: true })

    fake.detach()
    expect(earth.controlsStore.getState()).toMatchObject({ instance: null, keyboard: false, cooperativeGestures: false })
  })

  it('does not wipe the controls attached after it when an old one detaches', () => {
    const earth = new Earth()
    const first = new EarthViewControls(earth)
    const second = new EarthViewControls(earth)
    const firstFake = attachedWithoutDom(first)
    const secondFake = attachedWithoutDom(second)

    firstFake.attach()
    secondFake.attach()
    firstFake.detach()
    expect(earth.controlsStore.getState().instance).toBe(second)
  })
})
