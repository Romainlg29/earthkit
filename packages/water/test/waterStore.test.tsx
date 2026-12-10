// @vitest-environment happy-dom
import type { Earth } from '@earthkit/globe'
import { EarthProvider, useEarth } from '@earthkit/globe/react'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { Water as WaterImpl } from '../src/Water.js'
import { useWater, Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '../src/react/index.js'

let root: Root | null = null

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

const mount = (node: ReactNode) => {
  root = createRoot(document.createElement('div'))
  act(() => root!.render(createElement(EarthProvider, null, node)))
}

const rerender = (node: ReactNode) => act(() => root!.render(createElement(EarthProvider, null, node)))

/** A child of `<Water>` that hands the water to `receive` on each render. */
const probeInto = (receive: (water: WaterImpl) => void) => () => {
  receive(useWater())

  return null
}

describe('the Water provider, mounting (1 of 2)', () => {
  it('draws no waves, mesh or seafloor until their parts mount', () => {
    let water: WaterImpl | null = null
    let earth: Earth | null = null
    const Probe = () => {
      water = useWater()
      earth = useEarth()

      return null
    }

    mount(createElement(Water, { preset: 'open-ocean' }, createElement(Probe)))
    expect(water!.state).toMatchObject({ waves: false, waveMesh: false, seafloorFromShore: false, depthFromElevation: false })
    expect(earth!.plugins.get(water!.name)).toBe(water)
  })

  it('switches a feature on while its part is mounted and back off when it unmounts', () => {
    const states: { waves: boolean; waveMesh: boolean; depthFromElevation: boolean }[] = []
    const Read = () => {
      const [waves, waveMesh, depthFromElevation] = useWater(state => [state.waves, state.waveMesh, state.depthFromElevation] as const)

      states.push({ waves, waveMesh, depthFromElevation })

      return null
    }
    const tree = (parts: boolean) =>
      createElement(
        Water,
        { preset: 'breeze' },
        createElement(Read),
        parts
          ? [
              createElement(WaterWaves, { key: 'waves' }),
              createElement(WaterWaveMesh, { key: 'mesh' }),
              createElement(WaterSeafloor, { key: 'floor', source: 'elevation' }),
            ]
          : null,
      )

    mount(tree(true))
    expect(states.at(-1)).toEqual({ waves: true, waveMesh: true, depthFromElevation: true })
    rerender(tree(false))
    expect(states.at(-1)).toEqual({ waves: false, waveMesh: false, depthFromElevation: false })
  })
})

describe('the Water provider, settings and parts (2 of 2)', () => {
  it('keeps a part on through a change of settings', () => {
    let water: WaterImpl | null = null
    const Probe = probeInto(found => (water = found))
    const tree = (windSpeedMetersPerSecond: number) =>
      createElement(Water, { preset: 'breeze', windSpeedMetersPerSecond }, createElement(Probe), createElement(WaterWaves))

    mount(tree(5))
    rerender(tree(12))
    expect(water!.state.windSpeedMetersPerSecond).toBe(12)
    expect(water!.state.waves).toBe(true)
  })

  it('does not rebuild the sea when an inline settings object keeps its data', () => {
    let water: WaterImpl | null = null
    let settingsApplied = 0
    const Probe = probeInto(found => (water = found))
    const tree = () => createElement(Water, { preset: 'breeze', swell: { heightMeters: 1 } }, createElement(Probe))

    mount(tree())
    const original = water!.setSettings.bind(water!)

    water!.setSettings = settings => {
      settingsApplied++
      original(settings)
    }
    rerender(tree())
    expect(settingsApplied).toBe(0)
  })

  it('throws, naming the fix, outside a Water', () => {
    const Lonely = () => {
      useWater()

      return null
    }

    expect(() => mount(createElement(Lonely))).toThrow(/<Water>/)
  })
})
