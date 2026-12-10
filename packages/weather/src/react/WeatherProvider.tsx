import { useAtmosphere, useInstance, useStableValue } from '@earthkit/globe/react'
import { useThree } from '@react-three/fiber'
import type { AtmosphereParametersOverrides } from '@earthkit/globe/atmosphere'
import { useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'

import { atmosphereKeyForWeather, atmosphereParametersForWeather, resolveWeatherState, Weather, type WeatherSettings, type WeatherState } from '../Weather.js'
import { createCloudLayerRegistry, WeatherContext, useWeatherContext, type WeatherContextValue } from './context.js'

/** The props of `<WeatherProvider>`: the weather's settings (a preset, then any setting over it), and what to give the atmosphere. */
export interface WeatherProviderProps extends WeatherSettings {
  /**
   * Other atmosphere fields, as for `AtmosphereParameters.fromAerosol`. Only those that apply live (the haze's own) follow a
   * change; fields compiled into the shaders (`scatteringOrders`, `groundAlbedo`…) belong on `<Atmosphere initialParameters>`.
   */
  atmosphereOverrides?: AtmosphereParametersOverrides
  children?: ReactNode
}

/**
 * One weather for the clouds, the sea, the atmosphere and the rain or snow. Put it inside `<Earth>` (or around it, under
 * `<EarthProvider>`), with `<WeatherClouds>` inside `<Clouds>`, `<WeatherWater>` inside `<Water>`, and `<Precipitation>`,
 * `<Lightning>` and `<LensDroplets>` (`@earthkit/weather/effects/react`) anywhere below: they follow it, and a prop of their own
 * wins. The provider itself sets the atmosphere's haze live (the lookup textures load aside and swap in, no shader compiles, so change
 * `visibilityMeters` and `aerosol` on a slider's release, not on every step), its height fog, and its `sunOcclusion` while no
 * `<WeatherClouds>` is mounted, so an overcast darkens the sky. Cloud cover and wind change live (uniforms only). Throws, stating
 * the fix, on a setting out of range. Read it with `useWeather`.
 *
 * @example
 * import { CloudShadows, Clouds } from '@earthkit/clouds/react'
 * import { Atmosphere, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
 * import { Water } from '@earthkit/water/react'
 * import { Precipitation } from '@earthkit/weather/effects/react'
 * import { WeatherClouds, WeatherProvider, WeatherWater } from '@earthkit/weather/react'
 * import { Canvas } from '@react-three/fiber'
 *
 * const View = () => (
 *   <EarthProvider>
 *     <Canvas>
 *       <Earth>
 *         <WeatherProvider preset="storm" visibilityMeters={8000}>
 *           <RenderPipeline>
 *             <Atmosphere />
 *             <Precipitation />
 *           </RenderPipeline>
 *           <Clouds>
 *             <CloudShadows />
 *             <WeatherClouds />
 *           </Clouds>
 *           <Water preset="open-ocean">
 *             <WeatherWater />
 *           </Water>
 *         </WeatherProvider>
 *       </Earth>
 *     </Canvas>
 *   </EarthProvider>
 * )
 */
export const WeatherProvider = ({ atmosphereOverrides, children, ...settings }: WeatherProviderProps) => {
  const stableSettings = useStableValue<WeatherSettings>(settings)
  const weather = useInstance(() => new Weather(stableSettings), [])
  const cloudLayers = useInstance(createCloudLayerRegistry, [])
  // Resolved here too, so a setting out of range throws in render, with the fix, rather than in an effect.
  const state = useMemo(() => resolveWeatherState(stableSettings), [stableSettings])
  useLayoutEffect(() => weather.setSettings(stableSettings), [weather, stableSettings])
  const value = useMemo<WeatherContextValue>(() => ({ weather, state, cloudLayers }), [weather, state, cloudLayers])
  return (
    <WeatherContext value={value}>
      <WeatherAtmosphere atmosphereOverrides={atmosphereOverrides} />
      {children}
    </WeatherContext>
  )
}

/** The haze, the height fog and the sun occlusion, set on the earth's atmosphere live. */
const WeatherAtmosphere = ({ atmosphereOverrides }: { atmosphereOverrides: AtmosphereParametersOverrides | undefined }) => {
  const { weather, state, cloudLayers } = useWeatherContext('<WeatherProvider>')
  const [setHaze, atmosphere] = useAtmosphere(atmosphereState => [atmosphereState.setHaze, atmosphereState.instance] as const)
  const overrides = useStableValue(atmosphereOverrides)
  const hazeKey = atmosphereKeyForWeather(state)
  // Remade only when the haze or the overrides change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const parameters = useMemo(() => atmosphereParametersForWeather(state, overrides), [hazeKey, overrides])
  useLayoutEffect(() => setHaze(parameters), [setHaze, parameters])
  const invalidate = useThree(threeState => threeState.invalidate)
  useLayoutEffect(() => {
    if (atmosphere === null) return undefined
    const stop = weather.driveHeightFog(atmosphere)
    invalidate()
    return () => {
      stop()
      atmosphere.heightFog.set({})
      invalidate()
    }
  }, [weather, atmosphere, invalidate])
  // A new weather redraws a demand-driven canvas.
  useLayoutEffect(() => invalidate(), [state, invalidate])
  // A cloud layer sets `sunOcclusion` itself.
  const layers = useSyncExternalStore(cloudLayers.subscribe, cloudLayers.count)
  useLayoutEffect(() => {
    if (atmosphere === null || layers > 0) return undefined
    const stop = weather.driveAtmosphere(atmosphere)
    return () => {
      stop()
      atmosphere.sunOcclusion = 0
      invalidate()
    }
  }, [weather, atmosphere, layers, invalidate])
  return null
}

/** What `useWeather` selects from: the resolved `state`, and `instance`, the vanilla `Weather` (read-only: change the provider's props). */
export interface WeatherStoreState {
  /** The settings resolved against their preset. */
  state: WeatherState
  /** The vanilla `Weather`. */
  instance: Weather
}

/**
 * The weather of the nearest `<WeatherProvider>`: with a selector, a value of `{ state, instance }` that renders again when the
 * weather changes; without one, the vanilla `Weather`. Change the weather through the provider's props.
 * @example
 * import { useWeather } from '@earthkit/weather/react'
 *
 * const VisibilityLabel = () => {
 *   const visibilityMeters = useWeather(weather => weather.state.visibilityMeters)
 *   return <span>{visibilityMeters} metres</span>
 * }
 */
export const useWeather: {
  (): Weather
  <Selected>(selector: (weather: WeatherStoreState) => Selected): Selected
} = <Selected,>(selector?: (weather: WeatherStoreState) => Selected): Weather | Selected => {
  const { weather, state } = useWeatherContext('useWeather')
  return selector === undefined ? weather : selector({ state, instance: weather })
}
