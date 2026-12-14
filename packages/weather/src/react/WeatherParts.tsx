import { useCloudsInstance } from '@earthkit/clouds/react'
import { useWater } from '@earthkit/water/react'
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react'

import { useWeatherContext } from './context.js'

/**
 * Drives the enclosing `<Clouds>` with the weather's cover, density, heights and wind, over its other settings, while
 * mounted. While one is mounted the clouds set the atmosphere's `sunOcclusion`, so the provider leaves it alone.
 * @example
 * import { Clouds } from '@earthkit/clouds/react'
 * import { WeatherClouds, WeatherProvider } from '@earthkit/weather/react'
 *
 * const View = () => (
 *   <WeatherProvider preset="overcast">
 *     <Clouds><WeatherClouds /></Clouds>
 *   </WeatherProvider>
 * )
 */
export const WeatherClouds = (): null => {
  const { weather, cloudLayers } = useWeatherContext('<WeatherClouds>')
  const clouds = useCloudsInstance()

  // After the render, every render: `<Clouds>` and `<Water>` replace their settings in a layout effect that runs after their
  // children's, so a passive effect is what puts the weather back over them.
  useEffect(() => weather.driveClouds(clouds))
  useLayoutEffect(() => cloudLayers.add(() => clouds.state.shadows), [cloudLayers, clouds])

  return null
}

/**
 * Drives the enclosing `<Water>` with the weather's wind and cloud cover while mounted. A cloud layer that casts
 * shadows (`<CloudShadows>` in a `<WeatherClouds>`'s `<Clouds>`) already dims the sea under each cloud, so the sea then gets no cover of its
 * own; without one it gets the weather's cover everywhere.
 * @example
 * import { Water } from '@earthkit/water/react'
 * import { WeatherProvider, WeatherWater } from '@earthkit/weather/react'
 *
 * const View = () => (
 *   <WeatherProvider preset="storm">
 *     <Water preset="open-ocean"><WeatherWater /></Water>
 *   </WeatherProvider>
 * )
 */
export const WeatherWater = (): null => {
  const { weather, cloudLayers } = useWeatherContext('<WeatherWater>')
  const water = useWater()
  const cloudShadows = useSyncExternalStore(cloudLayers.subscribe, cloudLayers.shades)

  useEffect(() => weather.driveWater(water, { cloudShadows }))

  return null
}
