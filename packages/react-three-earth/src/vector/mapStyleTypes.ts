import type { StyleSpecification } from './styleTypes.js'
import type { ProtocolLoader, TransformRequest } from './styleRequests.js'
import type { StyleDocument } from './worker/styleDocument.js'
import type { FeatureState, GeoJsonSourceQuery, StyleCommand } from './worker/types.js'

/**
 * Options of `MapStyle`: the style, and how its resources are requested.
 *
 * @example
 * ```ts
 * import type { MapStyleOptions } from '@earthkit/globe/vector'
 *
 * const options: MapStyleOptions = { style: 'https://example.com/style.json', requestHeaders: { Authorization: 'Bearer token' } }
 * ```
 */
export interface MapStyleOptions {
  /** A style URL, or the style document itself. */
  style: string | StyleSpecification
  /** Base URL for relative URLs inside a style passed as an object. Default: the page's URL. */
  baseUrl?: string
  /** Headers for every request. Default: none. */
  requestHeaders?: Record<string, string>
  transformRequest?: TransformRequest
  /** Custom URL schemes and their loaders, by scheme (without `://`). More with `addProtocol`. */
  protocols?: Record<string, ProtocolLoader>
}

/**
 * Events of a style: `styledata` after it loaded or changed, `sourcedata` when a source was added, removed or replaced,
 * or its data (GeoJSON) changed, `error`.
 */
export interface MapStyleEventMap {
  styledata: object
  sourcedata: { sourceId: string; change: 'add' | 'remove' | 'data' }
  error: { error: Error }
}

/** One change, as the overlays drawing the style receive it. */
export type MapStyleChange =
  | { type: 'command'; command: StyleCommand }
  | { type: 'featureState'; key: string; state: FeatureState | null }
  /** The style changed in a way commands cannot express (new glyphs, sprite, base URL): start again from a snapshot. */
  | { type: 'reload' }

/**
 * One style change with its position in the stream, for a renderer that subscribes.
 *
 * @internal
 */
export interface SequencedStyleChange {
  /** Increases by one per change; compare with `sequence` at the time of a `snapshot`. */
  sequence: number
  change: MapStyleChange
}

/** Everything a renderer needs to start drawing the style as it is now. */
export interface StyleSnapshot {
  style: StyleDocument
  baseUrl: string
  featureStates: Array<[string, FeatureState]>
  globalState: Record<string, unknown>
  transformsRequests: boolean
}

/** A layer kept across `setStyle` (layers added by `StyleLayer`), with where to put it back. */
export interface ManagedStyleLayer {
  readonly id: string
  readonly beforeId: string | undefined
}

/** A source kept across `setStyle` (sources added by `GeoJsonSource`): it replaces a source of the same id. */
export interface ManagedStyleSource {
  readonly id: string
}

/** Answers source queries (cluster lookups) through a renderer's worker. */
export type SourceQueryHandler = (sourceId: string, query: GeoJsonSourceQuery) => Promise<unknown>
