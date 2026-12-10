import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'

import type { WeatherSettings } from '../src/index.js'
import { useWeather, type UseWeatherOptions, type WeatherProps } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Renders `useWeather` with each settings in turn, returning what it gave each time. */
const renderWeather = (steps: Array<[WeatherSettings, UseWeatherOptions?]>): WeatherProps[] => {
  const results: WeatherProps[] = []
  const Probe = ({ settings, options }: { settings: WeatherSettings; options?: UseWeatherOptions }) => {
    results.push(useWeather(settings, options))
    return null
  }
  const root = createRoot(document.createElement('div'))
  for (const [settings, options] of steps) act(() => root.render(<Probe settings={settings} options={options} />))
  act(() => root.unmount())
  return results
}

describe('useWeather', () => {
  it('keeps the state for equal settings, and the parameters until the haze changes, with no new key', () => {
    const [first, same, windier, hazier] = renderWeather([[{ preset: 'fair' }], [{ preset: 'fair' }], [{ preset: 'fair', windSpeedMetersPerSecond: 12, cloudCover: 0.8 }], [{ preset: 'fair', windSpeedMetersPerSecond: 12, cloudCover: 0.8, visibilityMeters: 15_000 }]])
    expect(same!.state).toBe(first!.state)
    expect(windier!.state).not.toBe(first!.state)
    expect(windier!.clouds.coverage).toBe(0.8)
    expect(windier!.water.windSpeedMetersPerSecond).toBe(12)
    expect(windier!.atmosphereParameters).toBe(first!.atmosphereParameters)
    expect(windier!.atmosphereKey).toBe(first!.atmosphereKey)
    expect(hazier!.atmosphereParameters).not.toBe(first!.atmosphereParameters)
    // The haze applies live through the new parameters: the key stays.
    expect(hazier!.atmosphereKey).toBe(first!.atmosphereKey)
  })

  it('remakes the atmosphere when its overrides change, and passes the cloud cover to a sea with no cloud shadows', () => {
    const [plain, overridden, again] = renderWeather([[{ preset: 'storm' }], [{ preset: 'storm' }, { atmosphereOverrides: { scatteringOrders: 2 }, cloudShadows: false }], [{ preset: 'storm' }, { atmosphereOverrides: { scatteringOrders: 2 }, cloudShadows: false }]])
    expect(overridden!.atmosphereKey).not.toBe(plain!.atmosphereKey)
    expect(overridden!.atmosphereParameters.scatteringOrders).toBe(2)
    expect(again!.atmosphereParameters).toBe(overridden!.atmosphereParameters)
    expect(plain!.water.cloudCover).toBe(0)
    expect(overridden!.water.cloudCover).toBe(0.95)
    expect(plain!.sunOcclusion).toBeUndefined()
  })

  it('gives the atmosphere the cloud cover as sun occlusion when no cloud layer is drawn', () => {
    const [noLayer] = renderWeather([[{ preset: 'overcast' }, { cloudLayer: false }]])
    expect(noLayer!.sunOcclusion).toBe(0.9)
  })
})
