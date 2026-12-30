import { HEATMAP_LAYER_TYPE, summarizeHeatmapLayer } from '../heatmap/heatmapLayerType.js'
import { patternName } from './layerProperties.js'
import type { StyleState } from './styleState.js'
import { summarizeRasterLayers } from '../raster/rasterLayers.js'
import type { StyleSources } from './styleSources.js'
import { isRasterTileProvider, type VectorTileProvider } from './tileProviders.js'
import type { VectorSourceSpecification } from './tileSources.js'
import type { BackgroundPattern, MapStyleSourceSummary, MapStyleSummary } from './types.js'

const MAXIMUM_ZOOM = 24

/** Layer types MapLibre defines; a style layer of another type needs a plugin. */
const MAPLIBRE_LAYER_TYPES = new Set(['background', 'fill', 'line', 'symbol', 'circle', 'fill-extrusion', 'raster', 'hillshade', 'heatmap', 'color-relief'])

/** A summary with nothing in it, until the style has loaded. */
export const emptySummary = (): MapStyleSummary => ({
  sources: [],
  backgroundByZoom: [],
  skippedLayers: [],
  attributions: [],
  backgroundPatternByZoom: [],
  missingBackgroundImages: [],
  spriteImageIds: [],
  customLayerTypes: [],
  missingLayerTypes: [],
  rasterLayers: [],
  heatmapLayers: [],
})

/**
 * The colour of the top-most background layer that draws at this zoom with a colour. Patterned layers draw
 * over it (`backgroundPatterns`).
 */
const backgroundAt = (style: StyleState, zoom: number): [number, number, number, number] | null => {
  let color: [number, number, number, number] | null = null

  for (const layer of style.layers) {
    if (layer.type !== 'background' || !layer.isVisibleAtZoom(zoom)) continue

    if (patternName(layer, 'background-pattern', { zoom }) !== null) continue

    const opacity = layer.evaluate<number>('paint', 'background-opacity', { zoom })
    const next = layer.evaluateColor('background-color', { zoom }, opacity)

    if (next[3] > 0) color = next
  }

  return color
}

/** The pattern of the backgrounds at one zoom; `missing` receives the images that do not exist. */
const backgroundPatternAt = (style: StyleState, zoom: number, missing: Set<string>): BackgroundPattern | null => {
  let pattern: BackgroundPattern | null = null

  for (const layer of style.layers) {
    if (layer.type !== 'background' || !layer.isVisibleAtZoom(zoom)) continue

    const opacity = layer.evaluate<number>('paint', 'background-opacity', { zoom })
    const name = patternName(layer, 'background-pattern', { zoom })

    if (name === null) {
      if (layer.evaluateColor('background-color', { zoom }, opacity)[3] === 255) pattern = null

      continue
    }

    if (opacity <= 0) continue

    const rectangle = style.images.getPattern(name)

    if (rectangle === null) {
      if (style.images.isMissing(name)) missing.add(name)

      continue
    }

    pattern = { imageId: name, rectangle, opacity }
  }

  return pattern
}

/**
 * `background-pattern` per zoom: the top-most patterned background layer that draws, unless an opaque
 * colour layer above it covers it. Transparent layers and missing images are skipped (a missing image draws
 * nothing, as in MapLibre, and is listed). A translucent colour layer above a pattern draws under it: one
 * colour and one pattern per zoom is the limit.
 */
export const backgroundPatterns = (style: StyleState): Pick<MapStyleSummary, 'backgroundPatternByZoom' | 'missingBackgroundImages'> => {
  const missing = new Set<string>()
  const backgroundPatternByZoom = Array.from({ length: MAXIMUM_ZOOM + 1 }, (_entry, zoom) => backgroundPatternAt(style, zoom, missing))

  return { backgroundPatternByZoom, missingBackgroundImages: [...missing] }
}

const summarizeSource = (style: StyleState, id: string, fetcher: VectorTileProvider): MapStyleSourceSummary => {
  const type = style.source(id)?.type

  if ((type !== 'raster' && type !== 'raster-dem') || !isRasterTileProvider(fetcher)) {
    return { id, minimumZoom: fetcher.minimumZoom, maximumZoom: fetcher.maximumZoom }
  }

  const { url, tiles, scheme, encoding, redFactor, greenFactor, blueFactor, baseShift } = style.document.sources[id] as VectorSourceSpecification &
    Record<string, unknown>
  const contentKey = JSON.stringify([url, tiles, scheme, encoding ?? fetcher.encoding, redFactor, greenFactor, blueFactor, baseShift])

  return {
    id,
    type,
    minimumZoom: fetcher.minimumZoom,
    maximumZoom: fetcher.maximumZoom,
    tileSizePixels: fetcher.tileSize ?? 512,
    bounds: fetcher.bounds ?? null,
    contentKey,
  }
}

/** The layers drawn as nothing, and those of types no plugin registered, as `[id, type]`. */
const skippedLayers = (style: StyleState, sources: StyleSources, registeredLayerTypes: ReadonlySet<string>) => {
  const compiled = new Set(style.layers.map(layer => layer.id))
  const missingLayerTypes: Array<[string, string]> = []
  const skipped = style.document.layers.flatMap(layer => {
    if (!compiled.has(layer.id) && !MAPLIBRE_LAYER_TYPES.has(layer.type) && !style.layerTypes.has(layer.type)) {
      // A registered type whose worker module failed was already reported, naming its URL.
      if (!registeredLayerTypes.has(layer.type)) missingLayerTypes.push([layer.id, layer.type])

      return []
    }

    if (!compiled.has(layer.id)) return [layer.id]

    return layer.type !== 'background' && layer.source !== undefined && !sources.readsRightSourceType(layer.type, layer.source) ? [layer.id] : []
  })

  return { skipped, missingLayerTypes }
}

/** The sources a drawn layer uses, summarized, and their credits, in the style's source order. */
const sourceSummaries = (style: StyleState, sources: StyleSources) => {
  const specifications = style.document.sources as Record<string, VectorSourceSpecification>
  const used = sources.usedSources()
  // In the style's source order, not in the order the requests finished, and only for sources a drawn layer uses
  const attributions = Object.entries(specifications).flatMap(([id, source]) => {
    const fetcher = style.fetchers.get(id)

    if (fetcher === undefined || !used.has(id)) return []

    const attribution = source.attribution ?? fetcher.attribution

    return typeof attribution === 'string' ? [attribution] : []
  })
  const summaries = Object.keys(specifications).flatMap(id => {
    const fetcher = style.fetchers.get(id)

    return fetcher !== undefined && used.has(id) ? [summarizeSource(style, id, fetcher)] : []
  })

  return { summaries, attributions }
}

/** The `fill-extrusion` layers standing in 3D, with the zooms they draw at. */
const extrusionLayers = (style: StyleState): MapStyleSummary['extrusionLayers'] => {
  return style.layers.flatMap(layer =>
    layer.type === 'fill-extrusion' && layer.custom === null && layer.source !== undefined && style.fetchers.has(layer.source)
      ? [
          {
            id: layer.id,
            source: layer.source,
            minimumZoom: layer.layerSpecification.minzoom ?? 0,
            maximumZoom: layer.layerSpecification.maxzoom ?? MAXIMUM_ZOOM + 1,
          },
        ]
      : [],
  )
}

/** The sources of symbol layers drawn into the ground: none when labels face the viewer. */
const drapedLabelSources = (style: StyleState): string[] => {
  if (style.options.screenSymbols === true) return []

  return [...new Set(style.layers.flatMap(layer => (layer.type === 'symbol' && layer.custom === null && layer.source !== undefined ? [layer.source] : [])))]
}

/** What the main thread needs to know about the loaded style. */
export const computeSummary = (style: StyleState, sources: StyleSources, registeredLayerTypes: ReadonlySet<string>): MapStyleSummary => {
  const { skipped, missingLayerTypes } = skippedLayers(style, sources, registeredLayerTypes)
  const { summaries, attributions } = sourceSummaries(style, sources)

  return {
    sources: summaries,
    backgroundByZoom: Array.from({ length: MAXIMUM_ZOOM + 1 }, (_entry, zoom) => backgroundAt(style, zoom)),
    skippedLayers: skipped,
    attributions,
    ...backgroundPatterns(style),
    spriteImageIds: style.images.spriteImageIds(),
    drapedLabelSources: drapedLabelSources(style),
    customLayerTypes: [...new Set(style.layers.flatMap(layer => (layer.custom !== null ? [layer.type] : [])))],
    missingLayerTypes,
    rasterLayers: summarizeRasterLayers(
      style.layers.filter(layer => layer.source !== undefined && style.fetchers.has(layer.source)),
      style.document.sources as Record<string, VectorSourceSpecification>,
    ),
    extrusionLayers: extrusionLayers(style),
    heatmapLayers: style.layers.flatMap(layer =>
      layer.type === HEATMAP_LAYER_TYPE && layer.custom !== null ? [summarizeHeatmapLayer(layer, MAXIMUM_ZOOM)] : [],
    ),
  }
}
