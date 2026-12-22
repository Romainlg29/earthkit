import { useFrame } from '@react-three/fiber/extension'
import { use, useCallback, useEffect, useEffectEvent, useLayoutEffect, useSyncExternalStore } from 'react'

import type { Earth } from '../core/Earth.js'
import type { EarthCamera } from '../core/EarthCamera.js'
import type { EarthEventMap, EarthEventType } from '../core/events.js'
import type { EarthPlugin } from '../plugins/plugin.js'
import { useEarth } from './context.js'
import { useStableCallback } from './useStableCallback.js'

/**
 * Runs every frame with the vanilla `Earth`. Never causes a React render.
 *
 * @example
 * ```tsx
 * import { useEarthFrame } from '@earthkit/globe/react'
 *
 * export const Spinner = () => {
 *   useEarthFrame((earth, deltaSeconds) => {
 *     // Never renders React. The earth itself stays at the origin: move a child, not the earth
 *     console.log(earth.camera.getView().zoom, deltaSeconds)
 *   })
 *   return null
 * }
 * ```
 */
export const useEarthFrame = (callback: (earth: Earth, deltaSeconds: number) => void): void => {
  const earth = useEarth()
  const onFrame = useStableCallback((deltaSeconds: number) => callback(earth, deltaSeconds))

  useFrame((_state, deltaSeconds) => onFrame(deltaSeconds), { phase: 'update', after: 'earth:update' })
}

/** Options of `useEarthLoaded`. */
export interface UseEarthLoadedOptions {
  /**
   * Suspend the component until the first view has loaded, so the nearest `<Suspense>` shows its fallback meanwhile.
   * That `<Suspense>` must sit inside `<Earth>`, around this component only: without one there, the `<Canvas>`'s own
   * boundary catches it, `<Earth>` never mounts and never loads. Default false: the hook returns false, then true.
   */
  suspend?: boolean
}

/**
 * Whether the first view of the nearest `<EarthProvider>` has finished loading (the `load` event): terrain and imagery, the
 * atmosphere, the plugins' own loading and the shaders compiling in the background. Renders once more when it has.
 * With `{ suspend: true }` the component suspends until then instead (in a `<Suspense>` inside `<Earth>`), and the hook
 * returns true. It works outside the canvas too, anywhere under `<EarthProvider>`.
 *
 * @example
 * ```tsx
 * import { useEarthLoaded } from '@earthkit/globe/react'
 *
 * export const Loader = () => {
 *   const loaded = useEarthLoaded()
 *   return loaded ? null : <progress />
 * }
 * ```
 */
export const useEarthLoaded = (options: UseEarthLoadedOptions = {}): boolean => {
  const earth = useEarth()
  const subscribe = useCallback(
    (onChange: () => void) => {
      earth.addEventListener('load', onChange)

      return () => earth.removeEventListener('load', onChange)
    },
    [earth],
  )
  const loaded = useSyncExternalStore(subscribe, () => earth.loaded)

  if (options.suspend === true && !loaded) use(earth.whenLoaded())

  return loaded
}

/**
 * The vanilla `EarthCamera` of the nearest `<EarthProvider>`: `getView()`, `jumpTo()`, `easeTo()`, `flyTo()`,
 * `fitBounds()`, `getBounds()`, `project()`, `unproject()`. Reading it never causes a React render; call its
 * methods in handlers or `useEarthFrame`.
 *
 * @example
 * ```tsx
 * import { useEarthCamera } from '@earthkit/globe/react'
 *
 * export const FlyHome = () => {
 *   const camera = useEarthCamera()
 *   return <button onClick={() => void camera.flyTo({ center: [2.35, 48.86], zoom: 10 })}>Paris</button>
 * }
 * ```
 */
export const useEarthCamera = (): EarthCamera => {
  return useEarth().camera
}

/**
 * Listens to an `Earth` event (`load`, `idle`, `movestart`, `move`, `moveend`, `zoom`, `rotate`, `pitch`,
 * `click`, `doubleclick`, `contextmenu`, `pointermove`, …) while the component is mounted. The handler may
 * change between renders without re-subscribing. Never causes a React render. For events over one style layer's
 * features, give `<StyleLayer>` an `onClick`, `onPointerEnter` or `cursor`.
 * @example
 * ```tsx
 * import { useEarthEvent } from '@earthkit/globe/react'
 *
 * export const ClickLogger = () => {
 *   useEarthEvent('click', (event) => console.log(event.geographic))
 *   return null
 * }
 * ```
 */
export const useEarthEvent = <Type extends EarthEventType>(type: Type, handler: (event: EarthEventMap[Type] & { type: Type; target: Earth }) => void): void => {
  const earth = useEarth()
  const onEvent = useEffectEvent(handler)

  useEffect(() => {
    const listener = (event: unknown) => onEvent(event as never)

    earth.addEventListener(type, listener as never)

    return () => earth.removeEventListener(type, listener as never)
  }, [earth, type])
}

/**
 * Installs a plugin on the nearest `<EarthProvider>`'s Earth while the component is mounted, and removes it on unmount.
 * Pass the same plugin object across renders. It is the building block of a plugin package's own components (a `<Water>`
 * that makes its plugin); an app installs a plugin through its provider, made with `createPluginStore`.
 * @example
 * ```tsx
 * import { useInstallPlugin, useInstance } from '@earthkit/globe/react'
 * import { PLUGIN_API_VERSION, type EarthPlugin } from '@earthkit/globe/plugin'
 *
 * const createPlugin = (): EarthPlugin => ({ name: 'my-plugin', apiVersion: PLUGIN_API_VERSION, install() {} })
 *
 * export const MyPlugin = () => {
 *   const plugin = useInstance(createPlugin, [])
 *   useInstallPlugin(plugin)
 *   return null
 * }
 * ```
 */
export const useInstallPlugin = (plugin: EarthPlugin): void => {
  const earth = useEarth()

  useLayoutEffect(() => {
    earth.addPlugin(plugin)

    return () => earth.removePlugin(plugin)
  }, [earth, plugin])
}

/**
 * Hands a component's props to a plugin of your own as settings, when their value changes: an object or array written in the
 * JSX is new on every render, but sets nothing again. A prop left out, or set back to undefined, is the default again.
 * The settings must survive `JSON.stringify` (numbers, strings, arrays, dates).
 *
 * @example
 * ```tsx
 * import { useInstallPlugin, useInstance, usePluginSettings } from '@earthkit/globe/react'
 * import type { EarthPlugin } from '@earthkit/globe/plugin'
 *
 * interface RadarSettings { opacity?: number; colors?: string[] }
 * declare class RadarPlugin implements EarthPlugin {
 *   readonly name: string
 *   readonly apiVersion: 1
 *   install(): void
 *   setSettings(settings: RadarSettings): void
 * }
 *
 * const DEFAULTS = { opacity: 0.8, colors: ['blue', 'red'] }
 *
 * export const Radar = (settings: RadarSettings) => {
 *   const radar = useInstance(() => new RadarPlugin(), [])
 *
 *   useInstallPlugin(radar)
 *   usePluginSettings(radar, DEFAULTS, settings)
 *
 *   return null
 * }
 * ```
 */
export const usePluginSettings = <Settings extends object>(plugin: { setSettings(settings: Settings): void }, defaults: Settings, settings: Settings): void => {
  const key = JSON.stringify(settings)

  useLayoutEffect(() => {
    const given = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<Settings>

    plugin.setSettings({ ...defaults, ...given })
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the settings' value
  }, [plugin, key])
}
