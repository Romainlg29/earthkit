import { createContext, use } from 'react'

import type { Weather, WeatherState } from '../Weather.js'

/** What `<WeatherProvider>` holds: the vanilla `Weather`, its resolved state, and the cloud layers it knows of. */
export interface WeatherContextValue {
  /** The vanilla `Weather`, which drives the clouds, the sea and the atmosphere it is given. */
  readonly weather: Weather
  /** The settings resolved against their preset. */
  readonly state: WeatherState
  /** Counts the `<WeatherClouds>` mounted: with none, the weather sets the atmosphere's `sunOcclusion` itself. Read through `subscribe`. */
  readonly cloudLayers: CloudLayerRegistry
}

/** The cloud layers driven by the weather, and a way to follow their number. */
export interface CloudLayerRegistry {
  /** Counts a layer in; returns a function that counts it out. */
  add(shadows: () => boolean): () => void
  /** Whether some layer counted in shades the ground (and so the sea). */
  shades(): boolean
  /** How many layers are counted in. */
  count(): number
  subscribe(listener: () => void): () => void
}

/** Internal: the enclosing `<WeatherProvider>`'s weather, or null outside one. */
export const WeatherContext = createContext<WeatherContextValue | null>(null)

/**
 * Internal: the weather around a component; throws, stating the fix, outside `<WeatherProvider>`. `part` names the caller
 * in the error.
 *
 * @example
 * // no-check
 * // Usage sketch: const { weather, state } = useWeatherContext('<WeatherClouds>')
 */
export const useWeatherContext = (part: string): WeatherContextValue => {
  const value = use(WeatherContext)

  if (value === null) throw new Error(`${part} must sit inside <WeatherProvider>.`)

  return value
}

/**
 * Internal: creates the registry `<WeatherProvider>` holds.
 *
 * @example
 * // no-check
 * // Usage sketch: const cloudLayers = useInstance(createCloudLayerRegistry, [])
 */
export const createCloudLayerRegistry = (): CloudLayerRegistry => {
  const layers = new Set<() => boolean>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())

  return {
    add: shadows => {
      layers.add(shadows)
      notify()

      return () => {
        layers.delete(shadows)
        notify()
      }
    },
    shades: () => {
      for (const shadows of layers) if (shadows()) return true

      return false
    },
    count: () => layers.size,
    subscribe: listener => {
      listeners.add(listener)

      return () => listeners.delete(listener)
    },
  }
}

/**
 * Internal: the weather around a component, or null outside a `<WeatherProvider>`: for a component that follows it when
 * there is one.
 *
 * @example
 * // no-check
 * // Usage sketch: const weather = useOptionalWeather() // null outside <WeatherProvider>
 */
export const useOptionalWeather = (): WeatherContextValue | null => use(WeatherContext)

/**
 * Internal: the props given, without those left undefined, so spreading them over the weather's settings keeps the
 * weather's where none was given.
 *
 * @example
 * // no-check
 * // Usage sketch: const followed = { ...settingsFromWeather, ...definedProps(props) }
 */
export const definedProps = <Props extends object>(props: Props): Partial<Props> =>
  Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined)) as Partial<Props>
