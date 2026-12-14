// @vitest-environment happy-dom
import { act, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

import { WeatherClouds, WeatherProvider, WeatherWater, useWeather } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  atmosphereState: null as unknown,
  clouds: null as unknown,
  water: null as unknown,
}))

vi.mock('@earthkit/globe/react', async importOriginal => ({
  ...(await importOriginal<object>()),
  useAtmosphere: (selector: (state: unknown) => unknown) => selector(mocks.atmosphereState),
}))
vi.mock('@react-three/fiber', () => ({ useThree: (selector: (state: unknown) => unknown) => selector({ invalidate: () => {} }) }))
vi.mock('@earthkit/clouds/react', () => ({ useCloudsInstance: () => mocks.clouds }))
vi.mock('@earthkit/water/react', () => ({ useWater: () => mocks.water }))

/** A settings holder, as `Clouds` and `Water` are. */
const holder = (settings: object, state: object = {}) => ({
  settings,
  state,
  setSettings: vi.fn(function (this: { settings: object }, next: object) {
    this.settings = next
  }),
})

const setup = () => {
  const atmosphere = { sunOcclusion: 0, heightFog: { set: vi.fn() }, parameters: {}, setParameters: vi.fn() }

  mocks.atmosphereState = { setHaze: vi.fn(), instance: atmosphere }
  mocks.clouds = holder({}, { shadows: true })
  mocks.water = holder({})

  return {
    atmosphere,
    clouds: mocks.clouds as ReturnType<typeof holder>,
    water: mocks.water as ReturnType<typeof holder>,
    setHaze: (mocks.atmosphereState as { setHaze: ReturnType<typeof vi.fn> }).setHaze,
  }
}

/** A host that replaces its settings in a layout effect after its children's, as `<Clouds>` does. */
const ReplacingHost = ({ children }: { children: ReactNode }) => {
  useLayoutEffect(() => (mocks.clouds as ReturnType<typeof holder>).setSettings({}))

  return children
}

describe('<WeatherProvider>', () => {
  it('puts the weather back over a host that replaces its settings after its children', () => {
    const { clouds } = setup()
    const root = createRoot(document.createElement('div'))
    const render = () =>
      act(() =>
        root.render(
          <WeatherProvider preset="storm">
            <ReplacingHost>
              <WeatherClouds />
            </ReplacingHost>
          </WeatherProvider>,
        ),
      )

    render()
    expect((clouds.settings as { coverage: number }).coverage).toBeGreaterThan(0.5)
    render()
    expect((clouds.settings as { coverage: number }).coverage).toBeGreaterThan(0.5)
    act(() => root.unmount())
  })

  it('drives the clouds, the sea, the haze and the fog, and follows its props', () => {
    const { atmosphere, clouds, water, setHaze } = setup()
    const root = createRoot(document.createElement('div'))
    const render = (cloudCover: number) =>
      act(() =>
        root.render(
          <WeatherProvider preset="fair" cloudCover={cloudCover}>
            <WeatherClouds />
            <WeatherWater />
          </WeatherProvider>,
        ),
      )

    render(0.3)
    expect((clouds.settings as { coverage: number }).coverage).toBe(0.3)
    expect(setHaze).toHaveBeenCalled()
    expect(atmosphere.heightFog.set).toHaveBeenCalled()
    expect(water.setSettings).toHaveBeenCalled()
    render(0.8)
    expect((clouds.settings as { coverage: number }).coverage).toBe(0.8)
    // A cloud layer sets sunOcclusion: the weather leaves it alone.
    expect(atmosphere.sunOcclusion).toBe(0)
    act(() => root.unmount())
  })
})

describe('<WeatherProvider>, the sun and the sea', () => {
  it('sets the sun occlusion itself while no cloud layer is mounted, and clears it on unmount', () => {
    const { atmosphere } = setup()
    const root = createRoot(document.createElement('div'))

    act(() => root.render(<WeatherProvider preset="overcast" />))
    expect(atmosphere.sunOcclusion).toBe(0.9)
    act(() => root.unmount())
    expect(atmosphere.sunOcclusion).toBe(0)
  })

  it("gives the sea the weather's cloud cover unless the clouds shade it", () => {
    const { water } = setup()

    ;(mocks.clouds as { state: { shadows: boolean } }).state.shadows = false
    const root = createRoot(document.createElement('div'))

    act(() =>
      root.render(
        <WeatherProvider preset="storm">
          <WeatherClouds />
          <WeatherWater />
        </WeatherProvider>,
      ),
    )
    expect((water.settings as { cloudCover: number }).cloudCover).toBeGreaterThan(0.5)
    act(() => root.unmount())
  })

  it('reads the weather with useWeather, and throws, stating the fix, outside the provider', () => {
    setup()
    let seen: number | undefined
    const Probe = () => {
      const cloudCover = useWeather(weather => weather.state.cloudCover)

      useEffect(() => {
        seen = cloudCover
      })

      return null
    }
    const root = createRoot(document.createElement('div'))

    act(() =>
      root.render(
        <WeatherProvider preset="storm">
          <Probe />
        </WeatherProvider>,
      ),
    )
    expect(seen).toBeGreaterThan(0.5)
    act(() => root.unmount())
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(() => act(() => createRoot(document.createElement('div')).render(<Probe />))).toThrow('useWeather must sit inside <WeatherProvider>.')
    error.mockRestore()
  })
})
