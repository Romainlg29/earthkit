import { use, useImperativeHandle, useLayoutEffect, useState, type ReactNode, type Ref } from 'react'

import {
  MapStyleSource as MapStyleSourceImpl,
  RasterDemSource as RasterDemSourceImpl,
  RasterTileSource as RasterTileSourceImpl,
  type RasterDemSourceOptions,
  type RasterTileSourceOptions,
  type MapStyleSourceOptions,
} from '../core/sources.js'
import { WmsSource as WmsSourceImpl, WmtsSource as WmtsSourceImpl, type WmsSourceOptions, type WmtsSourceOptions } from '../core/mapServices.js'
import type { AttributionTracker } from '../core/attribution.js'
import type { TransformRequest } from '../vector/MapStyle.js'
import { StyleLayer as StyleLayerImpl, type AnyStyleLayerOptions, type StyleLayerOptions } from '../vector/StyleLayer.js'
import { GeoJsonSourceContext, ImagerySourceContext, MapStyleSourceContext, TerrainSourceContext, useRegisterSource } from './context.js'
import { useStyleLayerEvents, type StyleLayerEventProps } from './styleLayerEvents.js'
import { mapStyleSourceOptions, useStyleUpdates, useWindowLights } from './mapStyleSourceSupport.js'
import { useInstance } from './useInstance.js'
import { useStableCallback } from './useStableCallback.js'
import { useWorkerFactory } from './workerFactory.js'

/**
 * Applies a changed `attribution` prop to the source without rebuilding it (which would reload tiles).
 * @internal
 */
export const useAttribution = (source: AttributionTracker, attribution: string | readonly string[] | undefined): void => {
  const key = typeof attribution === 'string' ? attribution : attribution?.join('\0')

  useLayoutEffect(() => source.setAttribution(attribution), [source, key])
}

/**
 * The props of `<RasterDemSource>`: the options of the vanilla `RasterDemSource`.
 */
export type RasterDemSourceProps = RasterDemSourceOptions

/**
 * Terrain from elevation tiles (Terrarium, Mapbox Terrain-RGB), MapLibre's `raster-dem`. Goes inside `<Terrain>`.
 * `createWorker` is read when a worker starts: a new function reloads nothing, switching between none, default and a function does.
 *
 * @example
 * ```tsx
 * import { RasterDemSource, Terrain } from '@earthkit/globe/react'
 *
 * export const Ground = () => (
 *   <Terrain>
 *     <RasterDemSource url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png" encoding="terrarium" />
 *   </Terrain>
 * )
 * ```
 */
export const RasterDemSource = ({
  url,
  tileJsonUrl,
  encoding,
  redFactor,
  greenFactor,
  blueFactor,
  baseShift,
  maximumZoom,
  createWorker,
  seaLevelMeters,
  flattenBelowSeaLevel,
  seafloorMaximumZoom,
  attribution,
}: RasterDemSourceProps) => {
  const { factory, way } = useWorkerFactory(createWorker)
  const source = useInstance(
    () =>
      new RasterDemSourceImpl({
        url,
        tileJsonUrl,
        encoding,
        redFactor,
        greenFactor,
        blueFactor,
        baseShift,
        maximumZoom,
        createWorker: factory,
        seaLevelMeters,
        flattenBelowSeaLevel,
        seafloorMaximumZoom,
        attribution,
      }),
    [url, tileJsonUrl, encoding, redFactor, greenFactor, blueFactor, baseShift, maximumZoom, way, seaLevelMeters, flattenBelowSeaLevel, seafloorMaximumZoom],
  )

  useAttribution(source, attribution)
  useRegisterSource(use(TerrainSourceContext), source, 'RasterDemSource', 'Terrain')

  return null
}

/**
 * The props of `<RasterTileSource>`: the options of the vanilla `RasterTileSource`.
 */
export type RasterTileSourceProps = RasterTileSourceOptions

/**
 * XYZ raster tiles, from a URL template or a TileJSON document. Goes inside `<Imagery>`.
 *
 * @example
 * ```tsx
 * import { Imagery, RasterTileSource } from '@earthkit/globe/react'
 *
 * export const Layer = () => (
 *   <Imagery>
 *     <RasterTileSource url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="© OpenStreetMap contributors" />
 *   </Imagery>
 * )
 * ```
 */
export const RasterTileSource = ({ url, tileJsonUrl, levels, tileDimensionPixels, projection, attribution }: RasterTileSourceProps) => {
  const source = useInstance(
    () => new RasterTileSourceImpl({ url, tileJsonUrl, levels, tileDimensionPixels, projection, attribution }),
    [url, tileJsonUrl, levels, tileDimensionPixels, projection],
  )

  useAttribution(source, attribution)
  useRegisterSource(use(ImagerySourceContext), source, 'RasterTileSource', 'Imagery')

  return null
}

/**
 * The props of `<WmsSource>`: the options of the vanilla `WmsSource`.
 */
export type WmsSourceProps = WmsSourceOptions

/**
 * Imagery from a Web Map Service (WMS). Goes inside `<Imagery>`. A new `parameters` value, such as another `TIME`, loads its
 * tiles again.
 *
 * @example
 * ```tsx
 * import { Imagery, WmsSource } from '@earthkit/globe/react'
 *
 * export const Radar = ({ time }: { time: string }) => (
 *   <Imagery opacity={0.7}>
 *     <WmsSource url="https://example.com/wms" layers="radar" parameters={{ TIME: time }} attribution="© Example weather service" />
 *   </Imagery>
 * )
 * ```
 */
export const WmsSource = (props: WmsSourceProps) => {
  const source = useInstance(() => new WmsSourceImpl(props), [tileOptionsKey(props)])

  useAttribution(source, props.attribution)
  useRegisterSource(use(ImagerySourceContext), source, 'WmsSource', 'Imagery')

  return null
}

/**
 * The props of `<WmtsSource>`: the options of the vanilla `WmtsSource`.
 */
export type WmtsSourceProps = WmtsSourceOptions

/**
 * Imagery from a Web Map Tile Service (WMTS). Goes inside `<Imagery>`. A new `dimensions` value, such as another day, loads its
 * tiles again.
 *
 * @example
 * ```tsx
 * import { Imagery, WmtsSource } from '@earthkit/globe/react'
 *
 * export const Orthophotos = () => (
 *   <Imagery>
 *     <WmtsSource url="https://example.com/wmts" layer="orthophotos" tileMatrixSet="PM" format="image/jpeg" levels={20} />
 *   </Imagery>
 * )
 * ```
 */
export const WmtsSource = (props: WmtsSourceProps) => {
  const source = useInstance(() => new WmtsSourceImpl(props), [tileOptionsKey(props)])

  useAttribution(source, props.attribution)
  useRegisterSource(use(ImagerySourceContext), source, 'WmtsSource', 'Imagery')

  return null
}

/** The options that change the tiles, as one string: lists and records are often written inline, new at every render. */
const tileOptionsKey = <Options extends { attribution?: unknown }>({ attribution: _credit, ...options }: Options): string => JSON.stringify(options)

/**
 * The props of `<MapStyleSource>`: the options of the vanilla `MapStyleSource`, a ref, and the `<StyleLayer>`s and sources inside it.
 */
export interface MapStyleSourceProps extends MapStyleSourceOptions {
  /** Receives the vanilla `MapStyleSource`: the runtime style API (`setFeatureState`, `setPaintProperty`…), `addImage` for patterns and `invalidate(bounds)`. */
  ref?: Ref<MapStyleSourceImpl>
  /** `<StyleLayer>` elements: layers the app adds to the style. */
  children?: ReactNode
}

/**
 * A MapLibre style (roads, water, labels…) from vector tiles or PMTiles, drawn on the terrain. Goes inside
 * `<Imagery>`. A new `url` or `style` is applied with `setStyle` (diffed: only what changed is processed again).
 * Keep `requestHeaders` and `protocols` stable (memoised): changing them reloads the source. `createWorker`, `transformRequest`
 * and `onStyleImageMissing` are read when used: a new function (an inline arrow) reloads nothing.
 * Holds `<StyleLayer>` children. The runtime style API is on its `ref`.
 *
 * @example
 * ```tsx
 * import { Imagery, MapStyleSource, StyleLayer } from '@earthkit/globe/react'
 *
 * export const Style = () => (
 *   <Imagery>
 *     <MapStyleSource url="https://demotiles.maplibre.org/style.json">
 *       <StyleLayer id="water-tint" type="fill" source="maplibre" sourceLayer="countries" paint={{ 'fill-color': '#2a6fdb' }} />
 *     </MapStyleSource>
 *   </Imagery>
 * )
 * ```
 */
export const MapStyleSource = ({ ref, createWorker, attribution, onStyleImageMissing, transformRequest, children, ...options }: MapStyleSourceProps) => {
  const { url, style, baseUrl, requestHeaders, localFontFamily, maximumZoom, protocols, spritePixelRatio, symbols, symbolFadeDurationSeconds, extrusions } =
    options
  const [retries, setRetries] = useState(0)
  const { factory, way } = useWorkerFactory(createWorker)
  const transform = useStableCallback<[string, Parameters<TransformRequest>[1]], ReturnType<TransformRequest>>((requestUrl, kind) =>
    transformRequest?.(requestUrl, kind),
  )
  const hasTransform = transformRequest !== undefined
  const styleImageMissing = useStableCallback((imageId: string) => onStyleImageMissing?.(imageId))
  const source = useInstance(
    () =>
      new MapStyleSourceImpl(
        mapStyleSourceOptions(
          { ...options, attribution },
          { createWorker: factory, transformRequest: hasTransform ? transform : undefined, onStyleImageMissing: styleImageMissing },
        ),
      ),
    // url and style are applied below with setStyle, windowLights by useWindowLights; attribution by useAttribution
    [
      baseUrl,
      requestHeaders,
      localFontFamily,
      maximumZoom,
      way,
      hasTransform,
      protocols,
      spritePixelRatio,
      symbols,
      symbolFadeDurationSeconds,
      extrusions,
      retries,
    ],
  )

  useStyleUpdates(source, url ?? style, setRetries)
  useWindowLights(source, options.windowLights)
  useAttribution(source, attribution)
  useImperativeHandle(ref, () => source, [source])
  useRegisterSource(use(ImagerySourceContext), source, 'MapStyleSource', 'Imagery')

  return <MapStyleSourceContext value={source}>{children}</MapStyleSourceContext>
}

/** The props of `<StyleLayer>`: `StyleLayerOptions`, a union on `type`, and the layer's pointer events (`StyleLayerEventProps`). */
export type StyleLayerProps<Custom extends string = never> = StyleLayerOptions<Custom> & StyleLayerEventProps

/**
 * A style layer the app adds to its `<MapStyleSource>`, MapLibre style: `<StyleLayer id="hover" type="fill" source="base"
 * sourceLayer="buildings" paint={{ 'fill-color': '#f80' }} />`. Prop changes send only what changed; `beforeId` places it
 * below another layer; inside a `<GeoJsonSource>`, `source` defaults to it. A custom layer type is the generic argument:
 * `<StyleLayer<'striped-fill'> type="striped-fill" … />`. `onClick`, `onDoubleClick`, `onContextMenu`, `onPointerMove`,
 * `onPointerEnter` and `onPointerLeave` run over its features (`event.features`), `cursor` sets a CSS cursor over them and
 * `hoverState` their `hover` feature-state.
 *
 * @example
 * ```tsx
 * import { StyleLayer } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <StyleLayer
 *     id="countries"
 *     type="fill"
 *     source="base"
 *     sourceLayer="countries"
 *     cursor="pointer"
 *     onClick={(event) => console.log(event.features[0]?.properties)}
 *   />
 * )
 * ```
 */
export const StyleLayer = <Custom extends string = never>({
  onClick,
  onDoubleClick,
  onContextMenu,
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  cursor,
  hoverState,
  tolerancePixels,
  ...layerProps
}: StyleLayerProps<NoInfer<Custom>>) => {
  const source = use(MapStyleSourceContext)

  if (source === null) throw new Error('<StyleLayer> must sit inside <MapStyleSource>.')

  // Inside <GeoJsonSource>, layers read it unless they name another source
  const geoJsonSourceId = use(GeoJsonSourceContext)
  const props: AnyStyleLayerOptions =
    layerProps.source === undefined && geoJsonSourceId !== null && layerProps.type !== 'background'
      ? ({ ...layerProps, source: geoJsonSourceId } as AnyStyleLayerOptions)
      : layerProps

  useStyleLayerEvents(props.id, { onClick, onDoubleClick, onContextMenu, onPointerMove, onPointerEnter, onPointerLeave, cursor, hoverState, tolerancePixels })
  const layer = useInstance(() => new StyleLayerImpl<string>(props as StyleLayerOptions<string>), [props.id])
  // A change that does not apply (a `beforeId` naming no layer, for example) is reported as an `error` event
  // on the source rather than thrown, so it cannot take the React tree down.
  const report = (error: unknown) => source.getMapStyle().reportError(error as Error)

  useLayoutEffect(() => {
    try {
      layer.addTo(source)
    } catch (error) {
      report(error)
    }

    return () => layer.remove()
  }, [layer, source])
  useLayoutEffect(() => {
    try {
      layer.update(props as StyleLayerOptions<string>)
    } catch (error) {
      report(error)
    }
  })

  return null
}
