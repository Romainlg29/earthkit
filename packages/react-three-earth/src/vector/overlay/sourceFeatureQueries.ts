import type { GeographicBounds } from '../../core/camera.js'
import type { MapStyle } from '../MapStyle.js'
import type { MapStyleBackend } from '../MapStyleBackend.js'
import type { MapStyleSummary, SourceFeature } from '../worker/types.js'
import { sourceQueryTiles, type SourceFeatureQueryOptions } from '../mapStyleOverlaySupport.js'

/** The error, stating the fix, when the style has no source of this id; null when it has one. */
export const unknownSourceError = (mapStyle: MapStyle, sourceId: string): Error | null => {
  if (mapStyle.hasSource(sourceId)) return null

  return new Error(
    `MapStyleSource.querySourceFeatures: the style has no source "${sourceId}"; pass one of ${JSON.stringify(mapStyle.readDocument(style => Object.keys(style.sources)) ?? [])}.`,
  )
}

/** A `querySourceFeatures` over bounds, on a `MapStyleOverlay`. */
export interface SourceFeatureQueryInBounds {
  overlay: { readonly summary: MapStyleSummary | null; readonly isDisposed: boolean; readonly mapStyle: MapStyle; whenBackendReady(): Promise<void> }
  /** The overlay's backend once it is ready. */
  backend: () => MapStyleBackend | null
  sourceId: string
  bounds: GeographicBounds
  options: SourceFeatureQueryOptions
}

/**
 * `querySourceFeatures` over bounds: the source's tiles there at one zoom, loaded or not. Checks the bounds before it
 * waits for the style.
 *
 * @internal
 */
export const querySourceFeaturesInBounds = async (query: SourceFeatureQueryInBounds): Promise<SourceFeature[]> => {
  const { overlay, sourceId, options } = query
  const tilesAt = sourceQueryTiles(query.bounds, options.zoom)

  await overlay.whenBackendReady()
  const backend = query.backend()
  const summary = overlay.summary

  if (overlay.isDisposed || backend === null || summary === null) return []

  const unknownSource = unknownSourceError(overlay.mapStyle, sourceId)

  if (unknownSource !== null) throw unknownSource

  const source = summary.sources.find(candidate => candidate.id === sourceId)
  const styleType = overlay.mapStyle.readDocument(style => (style.sources[sourceId] as { type?: string } | undefined)?.type)

  if (source === undefined && (styleType === 'vector' || styleType === 'geojson')) {
    throw new Error(
      `MapStyleSource.querySourceFeatures: no style layer reads source "${sourceId}", so its tiles are not loaded; add a layer reading it (one with \`layout: { visibility: 'none' }\` is enough).`,
    )
  }

  if (source === undefined || (source.type ?? 'vector') !== 'vector') return [] // raster tiles hold no features

  const tiles = tilesAt(source.minimumZoom, source.maximumZoom)

  return tiles.length === 0 ? [] : backend.querySourceFeatures({ sourceId, sourceLayer: options.sourceLayer ?? null, filter: options.filter ?? null, tiles })
}
