import { createPluginStore, type PluginState } from '@earthkit/globe/react'
import { createContext, use, useEffect, useEffectEvent, useId, type ReactNode } from 'react'

import { Geocoder, type GeocoderEventMap, type GeocoderOptions } from '../Geocoder.js'

/** The functions the store holds beside the state: the `Geocoder`'s actions, bound so they can be picked and passed around. */
const createGeocoderActions = (geocoder: Geocoder) => ({
  setQuery: (query: string) => geocoder.setQuery(query),
  search: (query?: string) => geocoder.search(query),
  select: (target?: Parameters<Geocoder['select']>[0]) => geocoder.select(target),
  flyTo: (result: Parameters<Geocoder['flyTo']>[0], options?: Parameters<Geocoder['flyTo']>[1]) => geocoder.flyTo(result, options),
  setActiveIndex: (index: number) => geocoder.setActiveIndex(index),
  moveActive: (step: number) => geocoder.moveActive(step),
  openList: () => geocoder.open(),
  closeList: () => geocoder.close(),
  clear: () => geocoder.clear(),
})

/**
 * What `useGeocoder` selects from: the `Geocoder`'s state (`query`, `results`, `status`, `selected`, `reverse`, …), its
 * actions (`setQuery`, `select`, `openList`, `clear`, …) and `instance`, the `Geocoder` itself.
 * @example
 * ```ts
 * import { type GeocoderStoreState } from '@earthkit/geocoder/react'
 * const pick = (state: GeocoderStoreState) => state.results
 * ```
 */
export type GeocoderStoreState = PluginState<Geocoder, ReturnType<typeof createGeocoderActions>>

/**
 * The props of `<GeocoderProvider>`: the `Geocoder`'s options (`provider` is required), read once at mount, and the children.
 * @example
 * ```ts
 * import { type GeocoderProviderProps } from '@earthkit/geocoder/react'
 * import { PhotonProvider } from '@earthkit/geocoder'
 * const props: GeocoderProviderProps = { provider: new PhotonProvider({ url: 'https://photon.komoot.io' }) }
 * ```
 */
export type GeocoderProviderProps = GeocoderOptions & { children?: ReactNode }

const geocoderStore = createPluginStore({
  name: 'Geocoder',
  hookName: 'useGeocoder',
  create: (options: GeocoderOptions) => new Geocoder(options),
  actions: createGeocoderActions,
})

/** The id the input and the list share, so `aria-controls` and `aria-activedescendant` point at each other. */
const GeocoderIdContext = createContext<string | null>(null)

/**
 * Reads the ids the nearest `<GeocoderProvider>` made.
 *
 * @internal
 */
export const useGeocoderIds = (part: string): { inputId: string; listboxId: string; optionId: (index: number) => string } => {
  const baseId = use(GeocoderIdContext)

  if (baseId === null) throw new Error(`${part}: put it inside <GeocoderProvider>, which sits inside <EarthProvider>.`)

  return { inputId: `${baseId}-input`, listboxId: `${baseId}-listbox`, optionId: (index: number) => `${baseId}-option-${index}` }
}

/**
 * Makes a `Geocoder`, installs it on the nearest `<EarthProvider>` and disposes it at unmount. Its props are the
 * `Geocoder`'s options, read once at mount. Everything under it, inside or outside `<Canvas>`, reads it with `useGeocoder`.
 * @example
 * ```tsx
 * import { PhotonProvider } from '@earthkit/geocoder'
 * import { EarthProvider, Earth } from '@earthkit/globe/react'
 * import { GeocoderProvider, GeocoderInput, GeocoderResults } from '@earthkit/geocoder/react'
 * import { Canvas } from '@react-three/fiber'
 * const provider = new PhotonProvider({ url: 'https://photon.komoot.io' })
 *
 * const App = () => (
 *   <EarthProvider>
 *     <GeocoderProvider provider={provider}>
 *       <GeocoderInput placeholder="Search places" />
 *       <GeocoderResults>{result => result.name}</GeocoderResults>
 *       <Canvas><Earth>…</Earth></Canvas>
 *     </GeocoderProvider>
 *   </EarthProvider>
 * )
 * ```
 */
export const GeocoderProvider = ({ children, ...options }: GeocoderProviderProps): ReactNode => {
  const baseId = useId()

  return (
    <geocoderStore.Provider {...options}>
      <GeocoderIdContext value={baseId}>{children}</GeocoderIdContext>
    </geocoderStore.Provider>
  )
}

/**
 * Without a selector, the `Geocoder` of the nearest `<GeocoderProvider>` (reading it never renders). With one, a value of
 * its store (state, actions and `instance`) that renders again only when that value changed, compared one level deep, so
 * an inline tuple is fine. Works anywhere under the provider, inside or outside the canvas.
 * @example
 * ```tsx
 * import { useGeocoder } from '@earthkit/geocoder/react'
 * const Title = () => {
 *   const selected = useGeocoder(state => state.selected)
 *   const [query, setQuery] = useGeocoder(state => [state.query, state.setQuery])
 *   return <button onClick={() => setQuery('')}>{selected?.name ?? query}</button>
 * }
 * ```
 */
export const useGeocoder: {
  (): Geocoder
  <Selected>(selector: (state: GeocoderStoreState) => Selected): Selected
} = geocoderStore.usePluginStore

/**
 * Listens to an event of the nearest `<GeocoderProvider>`'s `Geocoder` (`results`, `select`, `clear`, `error`, `reverse`)
 * while mounted. The latest handler is called, so an inline function is free.
 * @example
 * ```tsx
 * import { useGeocoderEvent } from '@earthkit/geocoder/react'
 * const Logger = () => {
 *   useGeocoderEvent('select', ({ result }) => console.log(result.name))
 *   return null
 * }
 * ```
 */
export const useGeocoderEvent = <EventName extends keyof GeocoderEventMap>(
  type: EventName,
  handler: (event: GeocoderEventMap[EventName] & { type: EventName; target: Geocoder }) => void,
): void => {
  const geocoder = useGeocoder()
  const onEvent = useEffectEvent(handler)

  useEffect(() => {
    const listener = (event: GeocoderEventMap[EventName] & { type: EventName; target: Geocoder }) => onEvent(event)

    geocoder.addEventListener(type, listener as never)

    return () => geocoder.removeEventListener(type, listener as never)
  }, [geocoder, type])
}
