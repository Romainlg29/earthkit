import { createPluginStore, useStableCallback, useStableValue, valuesEqual, type PluginState } from '@earthkit/globe/react'
import { useLayoutEffect, type ReactNode } from 'react'

import { Water as WaterImpl } from '../Water.js'
import { type WaterFeature, type WaterOptions, type WaterQuality, type WaterSettings } from '../waterSettings.js'

/** What `<Water>` leaves off: each part (`<WaterWaves>`, `<WaterWaveMesh>`, `<WaterSeafloor>`) switches its feature on while mounted. */
const FEATURES_OFF: Record<WaterFeature, false> = { waves: false, waveMesh: false, seafloorFromShore: false, depthFromElevation: false }

/** The functions the store holds beside the state: the `Water`'s setters, bound so they can be picked and passed around. */
const createWaterActions = (water: WaterImpl) => ({
  setQuality: (quality: WaterQuality) => water.setQuality(quality),
})

/**
 * What `useWater` selects from: the sea's resolved settings (`preset`, `windSpeedMetersPerSecond`, `albedo`, …), which
 * parts are on (`waves`, `waveMesh`, `seafloorFromShore`, `depthFromElevation`, read-only: mount the part to change
 * them), the `quality` it draws at, the action `setQuality`, and `instance`, the `Water` itself.
 *
 * @example
 * ```ts
 * import type { WaterStoreState } from '@earthkit/water/react'
 *
 * const pick = (state: WaterStoreState) => state.significantWaveHeightMeters
 * ```
 */
export type WaterStoreState = PluginState<WaterImpl, ReturnType<typeof createWaterActions>>

/**
 * The props of `<Water>`: its settings, `name`, `quality` and `adaptiveQuality`, and the children. The sea's parts are
 * children (`<WaterWaves>`, `<WaterWaveMesh>`, `<WaterSeafloor>`), not props, so `waves`, `waveMesh`, `depthFromElevation`
 * and `seafloorFromShore` are not settings here.
 *
 * @example
 * ```ts
 * import type { WaterProps } from '@earthkit/water/react'
 *
 * const props: WaterProps = { preset: 'open-ocean', windSpeedMetersPerSecond: 9 }
 * ```
 */
export type WaterProps = Omit<WaterOptions, WaterFeature> & { children?: ReactNode }

type WaterCreation = Pick<WaterOptions, 'name' | 'quality' | 'adaptiveQuality'>

const waterStore = createPluginStore({
  name: 'Water',
  providerName: 'Water',
  hookName: 'useWater',
  create: (options: WaterCreation) => new WaterImpl({ ...options, ...FEATURES_OFF }),
  actions: createWaterActions,
})

/**
 * Without a selector, the `Water` of the nearest `<Water>` (reading it never renders). With one, a value of its store
 * (settings, parts, `quality`, actions and `instance`) that renders again only when that value changed, compared one
 * level deep, so an inline tuple is fine. Works anywhere under `<Water>`, inside or outside the canvas.
 *
 * @example
 * ```tsx
 * import { useWater } from '@earthkit/water/react'
 *
 * const QualityLabel = () => {
 *   const waves = useWater(state => state.waves)
 *   const [quality, setQuality] = useWater(state => [state.quality, state.setQuality] as const)
 *   return <button onClick={() => setQuality('low')}>{waves ? 'waves' : 'flat'} ({quality})</button>
 * }
 * ```
 */
export const useWater: {
  (): WaterImpl
  <Selected>(selector: (state: WaterStoreState) => Selected): Selected
} = waterStore.usePluginStore

/** Applies the settings as they change, by value, so an inline object or a new function costs nothing. */
const WaterSettingsSync = ({ settings }: { settings: WaterSettings }) => {
  const water = useWater()
  // A worker factory has no data to compare: the sea reads the latest one when a worker starts.
  const createWorker = useStableCallback((): Worker => settings.bathymetry!.createWorker!())
  const bathymetry = settings.bathymetry
  const next = useStableValue({
    ...settings,
    bathymetry: typeof bathymetry?.createWorker === 'function' ? { ...bathymetry, createWorker } : bathymetry,
    ...FEATURES_OFF,
  })

  // Before the plugin is installed: this component sits below the provider, so its effect runs first.
  useLayoutEffect(() => {
    if (!valuesEqual(water.settings, next)) water.setSettings(next)
  }, [water, next])

  return null
}

/**
 * A physically based sea on the terrain, inside `<Earth>`: makes a `Water` plugin, installs it while mounted and applies
 * its props as they change (uniforms only, no reload). `name`, `quality` and `adaptiveQuality` are read once. Everything
 * under it, inside or outside `<Canvas>`, reads it with `useWater`; `<Boat>` and the wave hooks need it. It draws the
 * sea's colour and gloss alone: its parts switch on the rest while mounted (`<WaterWaves>`, `<WaterWaveMesh>`,
 * `<WaterSeafloor>`). It shades where the terrain's `terrainWaterMask` says water (`<QuantizedMeshWaterMask>`).
 *
 * @example
 * ```tsx
 * import { Atmosphere, Earth, QuantizedMeshSource, QuantizedMeshWaterMask, RenderPipeline, Terrain } from '@earthkit/globe/react'
 * import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
 *
 * const Sea = ({ url }: { url: string }) => (
 *   <Earth>
 *     <Terrain>
 *       <QuantizedMeshSource url={url}><QuantizedMeshWaterMask /></QuantizedMeshSource>
 *     </Terrain>
 *     <RenderPipeline>
 *       <Atmosphere />
 *     </RenderPipeline>
 *     <Water preset="open-ocean">
 *       <WaterWaves />
 *       <WaterWaveMesh />
 *     </Water>
 *   </Earth>
 * )
 * ```
 */
export const Water = ({ children, name, quality, adaptiveQuality, ...settings }: WaterProps): ReactNode => (
  <waterStore.Provider name={name} quality={quality} adaptiveQuality={adaptiveQuality}>
    <WaterSettingsSync settings={settings} />
    {children}
  </waterStore.Provider>
)
