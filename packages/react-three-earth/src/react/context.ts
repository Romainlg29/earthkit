import { useThree } from '@react-three/fiber/extension'
import { createContext, use, useLayoutEffect, useMemo, useRef } from 'react'

import type { Earth, EarthAtmosphereState, EarthControlsState, EarthState, EarthViewState } from '../core/Earth.js'
import type { CameraController } from '../core/CameraController.js'
import type { EarthViewControls } from '../core/EarthViewControls.js'
import { useStore } from './useStore.js'

/** @internal */
export const EarthContext = createContext<Earth | null>(null)

const useEarthInstance = (): Earth => {
  const earth = use(EarthContext)

  if (earth === null) throw new Error('useEarth: call it inside <EarthProvider>.')

  return earth
}

/**
 * Without a selector, the vanilla `Earth` of the nearest `<EarthProvider>` (reading it never causes a React render). With one,
 * a value of the Earth's state (`instance`, `loaded`, `idle`, `viewMode`, `viewMorph`, `viewTransitioning`) that renders
 * again only when that value changed, compared one level deep, so an inline tuple is fine. The state is written from the
 * frame loop and not at all while the map is idle.
 * @example
 * ```tsx
 * import { useEarth } from '@earthkit/globe/react'
 *
 * const earth = useEarth()
 * const loaded = useEarth(state => state.loaded)
 * const [mode, morph] = useEarth(state => [state.viewMode, state.viewMorph])
 * ```
 */
export function useEarth(): Earth
export function useEarth<Selected>(selector: (state: EarthState) => Selected): Selected
export function useEarth<Selected>(selector?: (state: EarthState) => Selected): Earth | Selected {
  const earth = useEarthInstance()

  // Always the same hook calls. Without a selector it picks the (never changing) instance, so nothing renders again.
  return useStore<EarthState, Earth | Selected>(earth.store, selector ?? selectInstance)
}

const selectInstance = (state: EarthState): Earth => state.instance

/**
 * A value of the camera's view (`center`, `zoom`, `headingDegrees`,
 * `pitchDegrees`, `distanceMeters`, and `ready`) for UI. It renders again only when the picked value changed, and the
 * store is written when the camera moves, never while it holds still. The values are read on the ellipsoid, without
 * terrain: `center[2]` is about 0 on the globe and `zoom` does not follow the ground; call `earth.camera.getView()` for
 * terrain-following values. Before the camera is placed (`ready` false) the
 * numbers are zeros. For per-frame work use `useEarthFrame` instead.
 * @example
 * ```tsx
 * import { useEarthView } from '@earthkit/globe/react'
 *
 * const zoom = useEarthView(view => view.zoom.toFixed(1))
 * const [longitude, latitude] = useEarthView(view => [view.center[0], view.center[1]])
 * ```
 */
export const useEarthView = <Selected>(selector: (view: EarthViewState) => Selected): Selected => {
  const earth = useEarthInstance()

  // The view store skips work while nobody listens, so ask for one frame on mount to catch up under frameloop="demand"
  useLayoutEffect(() => earth.requestFrame(), [earth])

  return useStore(earth.viewStore, selector)
}

/**
 * Which pointer and keyboard features the mounted `<EarthControls>` has on (`keyboard`, `boxZoom`, `doubleClickZoom`,
 * `cooperativeGestures`), and its vanilla `instance`, from anywhere under `<EarthProvider>`, such as a settings panel
 * outside the canvas. Read-only: a feature is on while its `EarthControls*` part is mounted. Renders again only when
 * the picked value changed. Before `<EarthControls>` mounts everything is false and `instance` null.
 * @example
 * ```tsx
 * import { useEarthControls } from '@earthkit/globe/react'
 *
 * const keyboard = useEarthControls(controls => controls.keyboard)
 * const [boxZoom, doubleClickZoom] = useEarthControls(controls => [controls.boxZoom, controls.doubleClickZoom])
 * ```
 */
export const useEarthControls = <Selected>(selector: (state: EarthControlsState) => Selected): Selected => {
  return useStore(useEarthInstance().controlsStore, selector)
}

/**
 * Which features of the atmosphere are on (`stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume`, `standInSky`), whether
 * what is on screen draws them yet (`lightShaftsReady`, `aerialPerspectiveVolumeReady`: false while the new shader compiles in the
 * background) and whether the real sky shows (`ready`), plus the vanilla `instance` and `setHaze`, from anywhere under
 * `<EarthProvider>`: a settings panel outside the canvas, or the weather. The flags are read-only: a feature is on while its
 * `Atmosphere*` part is mounted. Renders again only when the picked value changed. Before `<Atmosphere>` mounts every flag is
 * false and `instance` null.
 * @example
 * ```tsx
 * import { Atmosphere, useAtmosphere } from '@earthkit/globe/react'
 *
 * const ready = useAtmosphere(atmosphere => atmosphere.lightShaftsReady)
 * const setHaze = useAtmosphere(atmosphere => atmosphere.setHaze)
 * const atmosphere = useAtmosphere(state => state.instance) // the vanilla Atmosphere, or null before it mounts
 * ```
 */
export const useAtmosphere = <Selected>(selector: (state: EarthAtmosphereState) => Selected): Selected => {
  return useStore(useEarthInstance().atmosphereStore, selector)
}

/**
 * The vanilla controls of the nearest `<EarthControls>`, for its `EarthControls*` parts.
 * @internal
 */
export const EarthControlsContext = createContext<EarthViewControls<CameraController, CameraController> | null>(null)

/**
 * Lets a layer component collect the source components rendered inside it.
 * @internal
 */
export interface SourceRegistry<Source> {
  register(source: Source): () => void
}

/**
 * The `QuantizedMeshSource` of the nearest `<QuantizedMeshSource>`, for the parts it holds.
 * @internal
 */
export const QuantizedMeshSourceContext = createContext<import('../core/sources.js').QuantizedMeshSource | null>(null)

/** @internal */
export const TerrainSourceContext = createContext<SourceRegistry<import('../core/sources.js').TerrainSource> | null>(null)
/** @internal */
export const ImagerySourceContext = createContext<SourceRegistry<import('../core/sources.js').ImagerySource> | null>(null)
/**
 * The vanilla `MapStyleSource` of the nearest `<MapStyleSource>`, for `<StyleLayer>`.
 * @internal
 */
export const MapStyleSourceContext = createContext<import('../core/sources.js').MapStyleSource | null>(null)
/**
 * The id of the nearest `<GeoJsonSource>`: the default `source` of the `<StyleLayer>`s inside it.
 * @internal
 */
export const GeoJsonSourceContext = createContext<string | null>(null)

/**
 * A registry that also tells a layer component the sources registered so far, before React has rendered them.
 * @internal
 */
export interface SourceList<Source> extends SourceRegistry<Source> {
  /** The sources in mount order: a new array whenever one is added or removed, the same one otherwise. */
  current(): readonly Source[]
}

/**
 * A registry whose `onChange` receives the sources in mount order.
 * @internal
 */
export const useSourceRegistry = <Source>(onChange: (sources: Source[]) => void): SourceList<Source> => {
  const callback = useRef(onChange)

  useLayoutEffect(() => {
    callback.current = onChange
  })

  return useMemo(() => {
    let sources: readonly Source[] = []
    const change = (next: Source[]) => {
      sources = next
      callback.current([...next])
    }

    return {
      current: () => sources,
      register(source: Source) {
        change([...sources, source])

        return () => {
          const remaining = [...sources]

          remaining.splice(remaining.indexOf(source), 1)
          change(remaining)
        }
      },
    }
  }, [])
}

/**
 * Registers a source with the layer component around it.
 * @internal
 */
export const useRegisterSource = <Source>(registry: SourceRegistry<Source> | null, source: Source, componentName: string, layerName: string): void => {
  if (registry === null) throw new Error(`<${componentName}> must sit inside <${layerName}>.`)

  useLayoutEffect(() => registry.register(source), [registry, source])
}

/**
 * Registers a third-party terrain source with the `<Terrain>` around the calling component, for packages that
 * ship their own `<MySource>`. Pass a stable instance (memoise it on the props that change its tiles): a new
 * instance rebuilds the terrain, its tiles and their draped imagery. `componentName` names the component in the error thrown outside one:
 * `<componentName> must sit inside <Terrain>`.
 *
 * @example
 * ```tsx
 * import { useMemo } from 'react'
 * import { QuantizedMeshSource } from '@earthkit/globe'
 * import { useRegisterTerrainSource } from '@earthkit/globe/react'
 *
 * export const MyTerrain = ({ url }: { url: string }) => {
 *   const source = useMemo(() => new QuantizedMeshSource({ url }), [url])
 *   useRegisterTerrainSource(source, 'MyTerrain')
 *   return null
 * }
 * ```
 */
export const useRegisterTerrainSource = (source: import('../core/sources.js').TerrainSource, componentName: string): void => {
  useRegisterSource(use(TerrainSourceContext), source, componentName, 'Terrain')
}

/**
 * Registers a third-party imagery source with the `<Imagery>` around the calling component, stacked with the
 * built-in sources in the order they register (a source mounted later, or a new instance, goes on top). Pass a
 * stable instance (memoise it on the props that change its tiles): a new instance rebuilds the layer. `componentName` names the component in the error thrown outside one:
 * `<componentName> must sit inside <Imagery>`.
 *
 * @example
 * ```tsx
 * import { useMemo } from 'react'
 * import { RasterTileSource } from '@earthkit/globe'
 * import { useRegisterImagerySource } from '@earthkit/globe/react'
 *
 * export const MyTiles = ({ url }: { url: string }) => {
 *   const source = useMemo(() => new RasterTileSource({ url }), [url])
 *   useRegisterImagerySource(source, 'MyTiles')
 *   return null
 * }
 * ```
 */
export const useRegisterImagerySource = (source: import('../core/sources.js').ImagerySource, componentName: string): void => {
  useRegisterSource(use(ImagerySourceContext), source, componentName, 'Imagery')
}

/**
 * The vanilla `Controls` of the nearest `<Controls>`.
 * @internal
 */
export const ControlsContext = createContext<import('../controls/Controls.js').Controls | null>(null)

/**
 * The element that receives the pointer: the one R3F's events are connected to, else the canvas.
 * @internal
 */
export const usePointerElement = (): HTMLElement => {
  return useThree(state => (state.events.connected as HTMLElement | null | undefined) ?? (state.renderer.domElement as HTMLElement))
}

/**
 * Adds the space-separated `className` to `element` while mounted.
 * @internal
 */
export const useElementClassName = (element: HTMLElement, className: string | undefined): void => {
  useLayoutEffect(() => {
    const names = className?.split(/\s+/).filter(Boolean) ?? []

    element.classList.add(...names)

    return () => element.classList.remove(...names)
  }, [element, className])
}
