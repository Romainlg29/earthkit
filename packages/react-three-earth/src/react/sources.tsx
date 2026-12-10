import { use, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'

import {
  ImageSource as ImageSourceImpl,
  MapStyleSource as MapStyleSourceImpl,
  RasterDemSource as RasterDemSourceImpl,
  RasterTileSource as RasterTileSourceImpl,
  VideoSource as VideoSourceImpl,
  type ImageSourceOptions,
  type VideoSourceOptions,
  type RasterDemSourceOptions,
  type RasterTileSourceOptions,
  type MapStyleSourceOptions,
} from '../core/sources.js'
import type { AttributionTracker } from '../core/attribution.js'
import type { TransformRequest } from '../vector/MapStyle.js'
import { StyleLayer as StyleLayerImpl, type AnyStyleLayerOptions, type StyleLayerOptions } from '../vector/StyleLayer.js'
import { GeoJsonSourceContext, ImagerySourceContext, MapStyleSourceContext, TerrainSourceContext, useRegisterSource } from './context.js'
import { useStyleLayerEvents, type StyleLayerEventProps } from './styleLayerEvents.js'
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
export const MapStyleSource = ({
  ref,
  url,
  style,
  baseUrl,
  requestHeaders,
  localFontFamily,
  maximumZoom,
  createWorker,
  attribution,
  spritePixelRatio,
  symbols,
  symbolFadeDurationSeconds,
  extrusions,
  onStyleImageMissing,
  transformRequest,
  protocols,
  children,
}: MapStyleSourceProps) => {
  const styleInput = url ?? style
  const [retries, setRetries] = useState(0)
  const { factory, way } = useWorkerFactory(createWorker)
  const transform = useStableCallback<[string, Parameters<TransformRequest>[1]], ReturnType<TransformRequest>>((requestUrl, kind) =>
    transformRequest?.(requestUrl, kind),
  )
  const hasTransform = transformRequest !== undefined
  const styleImageMissing = useStableCallback((imageId: string) => onStyleImageMissing?.(imageId))
  const source = useInstance(
    () => {
      return new MapStyleSourceImpl({
        ...(url !== undefined ? { url } : {}),
        ...(style !== undefined ? { style } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(requestHeaders !== undefined ? { requestHeaders } : {}),
        ...(localFontFamily !== undefined ? { localFontFamily } : {}),
        ...(maximumZoom !== undefined ? { maximumZoom } : {}),
        ...(factory !== undefined ? { createWorker: factory } : {}),
        ...(attribution !== undefined ? { attribution } : {}),
        ...(hasTransform ? { transformRequest: transform } : {}),
        ...(protocols !== undefined ? { protocols } : {}),
        ...(spritePixelRatio !== undefined ? { spritePixelRatio } : {}),
        ...(symbols !== undefined ? { symbols } : {}),
        ...(symbolFadeDurationSeconds !== undefined ? { symbolFadeDurationSeconds } : {}),
        ...(extrusions !== undefined ? { extrusions } : {}),
        onStyleImageMissing: styleImageMissing,
      })
    },
    // url and style are applied below with setStyle; attribution by useAttribution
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
  const applied = useRef<{ source: MapStyleSourceImpl; style: unknown } | null>(null)

  useEffect(() => {
    const previous = applied.current

    applied.current = { source, style: styleInput }
    if (previous === null || previous.source !== source || previous.style === styleInput || styleInput === undefined) return

    // The first style never loaded (a wrong URL, say): start over with the new one.
    if (source.getMapStyle().loadFailed) {
      setRetries(count => count + 1)

      return
    }

    source.setStyle(styleInput).catch((error: unknown) => {
      if (applied.current?.source !== source) return // a newer source took over meanwhile

      // The first style failed while this one waited for it: start over with this one.
      if (source.getMapStyle().loadFailed) {
        setRetries(count => count + 1)

        return
      }

      console.warn(`MapStyleSource: the new style could not be applied. ${(error as Error).message}`)
    })
  }, [source, styleInput])
  useAttribution(source, attribution)
  useImperativeHandle(ref, () => source, [source])
  useRegisterSource(use(ImagerySourceContext), source, 'MapStyleSource', 'Imagery')

  return <MapStyleSourceContext value={source}>{children}</MapStyleSourceContext>
}

/** The props of `<StyleLayer>`: `StyleLayerOptions`, a union on `type`, and the layer's pointer events (`StyleLayerEventProps`). */
export type StyleLayerProps<Custom extends string = never> = StyleLayerOptions<Custom> & StyleLayerEventProps

/**
 * A style layer the app adds to its `<MapStyleSource>`, MapLibre style: `<StyleLayer id="hover" type="fill"
 * source="base" sourceLayer="buildings" paint={{ 'fill-color': '#f80' }} />`. Prop changes send only what changed;
 * `beforeId` places it below another layer. Inside a `<GeoJsonSource>`, `source` defaults to it. Wraps the vanilla
 * `StyleLayer`. A custom layer type is named as the generic argument:
 * `<StyleLayer<'striped-fill'> id="lake" type="striped-fill" source="base" paint={{ 'striped-fill-color': '#2f7fd8' }} />`.
 *
 * `onClick`, `onDoubleClick`, `onContextMenu`, `onPointerMove`, `onPointerEnter` and `onPointerLeave` run over this layer's
 * features (in `event.features`), `cursor` shows a CSS cursor over them and `hoverState` sets their `hover` feature-state.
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

/**
 * The props of `<ImageSource>`: the options of the vanilla `ImageSource`.
 */
export type ImageSourceProps = ImageSourceOptions

/**
 * A picture stretched over four geographic `coordinates` (top-left, top-right, bottom-right, bottom-left), draped
 * on the terrain. New `coordinates` move it and a new `url` swaps it, both redrawing only the terrain they touch.
 * Goes inside `<Imagery>`. Wraps the vanilla `ImageSource`.
 *
 * @example
 * ```tsx
 * import { Imagery, ImageSource } from '@earthkit/globe/react'
 *
 * export const Survey = () => (
 *   <Imagery>
 *     <ImageSource
 *       url="https://example.com/survey.png"
 *       coordinates={[
 *         [-80.425, 46.437],
 *         [-71.516, 46.437],
 *         [-71.516, 37.936],
 *         [-80.425, 37.936],
 *       ]}
 *     />
 *   </Imagery>
 * )
 * ```
 */
export const ImageSource = ({ url, coordinates, attribution }: ImageSourceProps) => {
  // The corners are applied below without rebuilding; the key is by value, so an inline array does not rebuild.
  const source = useInstance(() => new ImageSourceImpl({ url, coordinates, attribution }), [])
  const cornersKey = JSON.stringify(coordinates)

  useLayoutEffect(() => {
    source.setUrl(url)
  }, [source, url])
  useLayoutEffect(() => source.setCoordinates(coordinates), [source, cornersKey])
  useAttribution(source, attribution)
  useRegisterSource(use(ImagerySourceContext), source, 'ImageSource', 'Imagery')

  return null
}

/**
 * The props of `<VideoSource>`: the options of the vanilla `VideoSource`, and a ref to it.
 */
export interface VideoSourceProps extends VideoSourceOptions {
  /** Receives the vanilla `VideoSource`: `play()`, `pause()` and its `video` element. */
  ref?: Ref<VideoSourceImpl>
}

/**
 * A video stretched over four geographic `coordinates`, draped on the terrain; only the terrain it covers is
 * redrawn, per decoded frame. Goes inside `<Imagery>`. Wraps the vanilla `VideoSource`.
 *
 * @example
 * ```tsx
 * import { Imagery, VideoSource } from '@earthkit/globe/react'
 *
 * export const Loop = () => (
 *   <Imagery>
 *     <VideoSource
 *       urls={['https://example.com/loop.mp4']}
 *       coordinates={[
 *         [-122.51, 37.77],
 *         [-122.51, 37.7],
 *         [-122.38, 37.7],
 *         [-122.38, 37.77],
 *       ]}
 *     />
 *   </Imagery>
 * )
 * ```
 */
export const VideoSource = ({ ref, urls, coordinates, autoplay, loop, attribution }: VideoSourceProps) => {
  const urlsKey = Array.isArray(urls) ? urls.join('\0') : ''
  const source = useInstance(
    () => new VideoSourceImpl({ urls, coordinates, ...(autoplay !== undefined ? { autoplay } : {}), ...(loop !== undefined ? { loop } : {}), attribution }),
    [urlsKey, autoplay, loop],
  )
  const cornersKey = JSON.stringify(coordinates)

  useLayoutEffect(() => source.setCoordinates(coordinates), [source, cornersKey])
  useAttribution(source, attribution)
  useImperativeHandle(ref, () => source, [source])
  useRegisterSource(use(ImagerySourceContext), source, 'VideoSource', 'Imagery')

  return null
}
