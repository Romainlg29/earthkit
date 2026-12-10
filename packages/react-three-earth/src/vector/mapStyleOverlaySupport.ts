import type { RenderTarget } from 'three'
import { type Material, Mesh, PlaneGeometry } from 'three'
import type { NodeMaterial } from 'three/webgpu'

import type { GeographicBounds } from '../core/camera.js'
import type { StyleLayerTypeDefinition } from '../plugins/styleLayerTypes.js'
import type { StyleSpecification } from './styleTypes.js'
import type { MapStyle } from './MapStyle.js'
import { extrusionTileKey } from './extrusions/Extrusions.js'
import { symbolTileKey } from './symbols/ScreenSymbols.js'
import type { BucketMeshes, FeatureColorTexture, ImageAtlasTexture } from './VectorTileMeshes.js'
import { createPatternShapeMaterial, createShapeMaterial, type ShapeMaterials } from './VectorTileMeshes.js'
import type { Box } from './worker/labels.js'
import { boundsToMercatorRectangles, tileOverlaps, type MercatorRectangle } from './worker/rectangles.js'
import type { MapStyleSourceSummary, MapStyleSummary, MercatorPoint, StyleImage, StyleUpdateResult, TileBucket, TileRequest } from './worker/types.js'

/**
 * Options of `MapStyleOverlay`: the style, its worker, and how labels and buildings are drawn.
 *
 * @example
 * ```ts
 * import type { MapStyleOverlayOptions } from '@earthkit/globe/vector'
 *
 * const options: MapStyleOverlayOptions = { style: 'https://example.com/style.json', opacity: 0.9, symbols: 'screen', extrusions: '3d' }
 * ```
 */
export interface MapStyleOverlayOptions {
  /** A style URL, the style document itself, or a `MapStyle` shared with other overlays (`MapStyleSource` passes its own). */
  style: string | StyleSpecification | MapStyle
  /** Base URL for relative URLs inside a style passed as an object. Default: the page's URL. */
  baseUrl?: string
  /** 0 to 1. Default: 1. */
  opacity?: number
  /** Headers for every request (style, TileJSON, tiles, glyphs). Default: none. */
  requestHeaders?: Record<string, string>
  /** CSS font family for glyphs drawn locally (no `glyphs` URL, or the server lacks a glyph). Default: 'sans-serif'. */
  localFontFamily?: string
  /** Deepest zoom terrain tiles are textured at; past the data's maximum zoom, tiles are overzoomed. Default: 20. */
  maximumZoom?: number
  /** Starts the worker. Default: the worker shipped with the library. Pass `null` to process on the main thread. Keep it stable (not an inline arrow in JSX), or the source reloads. */
  createWorker?: (() => Worker) | null
  /** Unused processed tiles kept for reuse, in bytes. Default: 32 MB. */
  retainedTileBytes?: number
  /** Sprite sheet to load: 2 for the `@2x` sheet. Default: 2 on high-density screens (`devicePixelRatio` > 1), else 1. */
  spritePixelRatio?: number
  /** Runtime images (`addImage`) known before the style loads. Later changes go through `setImage`. */
  images?: ReadonlyMap<string, StyleImage>
  /**
   * Where point-placed labels go. `'screen'`: they face the viewer at a constant size, collide across the whole screen
   * and fade, as in MapLibre (line-placed labels stay draped for now). `'draped'`: every label is drawn into the
   * terrain's textures, lying on the ground. Default: 'screen'.
   */
  symbols?: 'screen' | 'draped'
  /** Seconds labels facing the viewer take to fade in or out (MapLibre's `fadeDuration`). Default: 0.3. */
  symbolFadeDurationSeconds?: number
  /**
   * How `fill-extrusion` layers draw. `'3d'`: as buildings standing on the terrain, lit by the sun, as in MapLibre.
   * `'draped'`: their footprints drawn flat into the terrain's textures. Default: '3d'.
   */
  extrusions?: '3d' | 'draped'
  /** Called once the style is loaded and `summary` is set. */
  onLoad?: (summary: MapStyleSummary) => void
  /**
   * Called once per id when a tile asks for an image (a pattern) that neither the sprite nor the runtime
   * images have. Adding it then redraws the tiles that asked for it.
   */
  onStyleImageMissing?: (imageId: string) => void
  /** Called after the style loaded and each time a style change gave a new summary (sources, attributions…). */
  onSummaryChange?: (summary: MapStyleSummary) => void
}

/** Options of `queryRenderedFeatures`. */
export interface RenderedFeatureQueryOptions {
  /** Only features of these style layers. Default: every layer. */
  layers?: readonly string[]
  /** A MapLibre filter expression the features must also pass, as in a layer's `filter`. Default: none. */
  filter?: unknown
  /**
   * Extra distance within which a feature counts as under the pointer, in map pixels at the zoom the terrain is
   * textured at there (about screen pixels). Helps on touch screens. Default: 0, as MapLibre.
   */
  tolerancePixels?: number
}

/** Options of `querySourceFeatures`. */
export interface SourceFeatureQueryOptions {
  /** The source layer to read (MapLibre requires it for vector sources). Default: every source layer. */
  sourceLayer?: string
  /** A MapLibre filter expression the features must pass. Default: none. */
  filter?: unknown
  /**
   * Reads the source's tiles over these bounds instead of the tiles drawn now, fetching those not loaded yet, so a
   * place off screen can be read too. A style layer must read the source (one with `visibility: 'none'` is enough).
   * Waits for the style to load. Default: the tiles drawn now.
   */
  bounds?: GeographicBounds
  /**
   * With `bounds`, the tile zoom to read at, clamped to the source's zoom range; deeper is finer and more tiles. A query
   * reaching more than `MAXIMUM_SOURCE_QUERY_TILES` tiles throws. Default: the source's maximum zoom.
   */
  zoom?: number
}

/** The most tiles a `querySourceFeatures` with `bounds` reads: pass a lower `zoom` or smaller bounds beyond it. */
export const MAXIMUM_SOURCE_QUERY_TILES = 64

/** One vector tile a region draws. */
export interface RegionTile {
  key: string
  request: TileRequest
  /** Unwrapped column (may be outside 0 to 2^z - 1 next to the antimeridian), for placement. */
  column: number
  /** Ring tiles around the covered ones only contribute labels and custom layers with reach into the region. */
  textOnly: boolean
}

export interface LoadedBucket {
  key: string
  bucket: TileBucket
  meshes: BucketMeshes | null
}

/** A region load or redraw in flight. An invalidation that reaches it marks it stale: it redraws once more after. */
export interface RegionWork {
  stale: boolean
}

export interface Recomposition extends RegionWork {
  target: RenderTarget
  controller: AbortController
}

export const MEGABYTE_BYTES = 2 ** 20

/**
 * How far around a region elevation tiles are read, in tiles: the slopes at the region's edge need two of the
 * source's pixels beyond it (at most two strides of 256-pixel tiles).
 */
export const ELEVATION_RING_REACH_TILES = 0.02

/** A custom layer type's GPU side in this overlay, built on first use. */
export interface CustomLayerType {
  definition: StyleLayerTypeDefinition
  /** Null when `createMaterial` failed: its layers are skipped. */
  material: NodeMaterial | null
  composite: Mesh | null
  /** Built-in types only (`heatmap`): sets per-layer values on a placed mesh, then on the composite, before they draw. */
  prepareDraw?: (object: Mesh, layerId: string, zoom: number) => void
  prepareComposite?: (object: Mesh, layerId: string, zoom: number) => void
}

/** Meshes placed in a region scene, with what the offscreen passes need to sort them. */
export interface PlacedMesh {
  mesh: Mesh
  renderOrder: number
  /** The offscreen layer type it draws into, if any. */
  offscreen: CustomLayerType | null
  /** The style layer of an offscreen mesh. */
  layerId?: string
}

/** Shape materials by bucket kind: with or without patterns, with or without colour slots, sharp or blurred. */
export const createOverlayShapeMaterials = (featureColors: FeatureColorTexture, imageAtlas: ImageAtlasTexture): ShapeMaterials => ({
  plain: createShapeMaterial(),
  slotted: createShapeMaterial(featureColors),
  patterned: createPatternShapeMaterial(imageAtlas),
  slottedPatterned: createPatternShapeMaterial(imageAtlas, featureColors),
  blurred: {
    plain: createShapeMaterial(undefined, { blurred: true }),
    slotted: createShapeMaterial(featureColors, { blurred: true }),
    patterned: createPatternShapeMaterial(imageAtlas, undefined, { blurred: true }),
    slottedPatterned: createPatternShapeMaterial(imageAtlas, featureColors, { blurred: true }),
  },
})

/** A quad over the whole region (0 to 1), drawn before the tiles at `renderOrder`. */
export const createRegionQuad = (material: Material, renderOrder: number): Mesh => {
  const mesh = new Mesh(new PlaneGeometry(1, 1), material)

  mesh.position.set(0.5, 0.5, 0)
  mesh.renderOrder = renderOrder
  mesh.frustumCulled = false

  return mesh
}

/** The sources whose tiles a style change processes again: vector sources, and raster sources that changed. */
export const sourcesToRebuild = (result: StyleUpdateResult, previous: MapStyleSummary | null): Set<string> => {
  // A raster tile does not depend on the style's layers: their changes redraw it. It is fetched again only when
  // its source changed (`setStyle`, or removed and added back).
  const rasterSource = (id: string, summary: MapStyleSummary | null) =>
    summary?.sources.find(source => source.id === id && (source.type ?? 'vector') !== 'vector')

  return new Set(
    result.rebuiltSources.filter(id => {
      const before = rasterSource(id, previous)
      const after = rasterSource(id, result.summary)

      return (before === undefined && after === undefined) || JSON.stringify(before) !== JSON.stringify(after)
    }),
  )
}

/** The sources whose regions a style change redraws without processing their tiles again. */
export const sourcesToRedraw = (result: StyleUpdateResult, previous: MapStyleSummary | null, rebuilt: ReadonlySet<string>): Set<string> => {
  const redrawn = new Set(result.rebuiltSources.filter(id => !rebuilt.has(id)))
  // A raster layer added, removed, moved, hidden or repainted redraws only the regions drawing its source, before
  // or after the change.
  const rasterLayersBefore = new Map((previous?.rasterLayers ?? []).map(layer => [layer.id, layer]))
  const rasterLayersAfter = new Map((result.summary.rasterLayers ?? []).map(layer => [layer.id, layer]))

  for (const [id, layer] of [...rasterLayersBefore, ...rasterLayersAfter]) {
    if (JSON.stringify(rasterLayersBefore.get(id)) !== JSON.stringify(rasterLayersAfter.get(id))) redrawn.add(layer.source)
  }

  return redrawn
}

/** Whether every region draws differently after a style change: its background or its sources changed. */
export const everyRegionChanged = (previous: MapStyleSummary | null, summary: MapStyleSummary): boolean => {
  const changed = (pick: (summary: MapStyleSummary) => unknown) => previous === null || JSON.stringify(pick(previous)) !== JSON.stringify(pick(summary))

  return changed(value => value.backgroundByZoom) || changed(value => value.backgroundPatternByZoom) || changed(value => value.sources)
}

/** One region draw: what it places, and the count of skipped draws before its first compiled pass. */
/** What a region draws: its range and level, its tiles and their processed buckets, in the same order. */
export interface RegionContents {
  range: readonly number[]
  level: number
  tiles: readonly RegionTile[]
  buckets: readonly LoadedBucket[]
}

export interface RegionDraw extends RegionContents {
  placed: PlacedMesh[]
  skippedBefore: number
}

/** The tiles of one source a region reads, in tile columns and rows at the source's zoom `z`. */
export interface SourceTileWindow {
  source: MapStyleSourceSummary
  level: number
  z: number
  count: number
  fromColumn: number
  toColumn: number
  fromRow: number
  toRow: number
  /** The region's edges in tiles. */
  regionLeft: number
  regionRight: number
  regionTop: number
  regionBottom: number
  /** How far from the region ring tiles are read, in tiles; negative for none. */
  reach: number
  bounds: MercatorRectangle[] | null
}

/** Whether a tile is one the region covers, not one of its ring. */
const insideRegion = (tileWindow: SourceTileWindow, column: number, row: number): boolean => {
  return column >= tileWindow.fromColumn && column <= tileWindow.toColumn && row >= tileWindow.fromRow && row <= tileWindow.toRow
}

/** Whether a ring tile lies further from the region than the window's reach: it is skipped. */
const ringTileOutOfReach = (tileWindow: SourceTileWindow, column: number, row: number): boolean => {
  const gapX = Math.max(column - tileWindow.regionRight, tileWindow.regionLeft - (column + 1), 0)
  const gapY = Math.max(row - tileWindow.regionBottom, tileWindow.regionTop - (row + 1), 0)

  return gapX > tileWindow.reach || gapY > tileWindow.reach
}

/** Adds the window's tiles under the region, or the ring around it (`textOnly`), skipping those outside the source's bounds. */
export const addWindowTiles = (tiles: RegionTile[], tileWindow: SourceTileWindow, textOnly: boolean): void => {
  const { source, z, count, fromColumn, toColumn, fromRow, toRow, bounds } = tileWindow
  const type = source.type ?? 'vector'
  const ring = textOnly ? 1 : 0

  for (let column = fromColumn - ring; column <= toColumn + ring; column++) {
    for (let row = Math.max(0, fromRow - ring); row <= Math.min(count - 1, toRow + ring); row++) {
      if (textOnly && (insideRegion(tileWindow, column, row) || ringTileOutOfReach(tileWindow, column, row))) continue

      // Columns wrap at the antimeridian: the same tile can be placed at several columns (low zooms).
      const x = ((column % count) + count) % count

      if (bounds !== null && !tileOverlaps(x, row, z, bounds)) continue

      // A raster tile is the same image at every zoom it is drawn at: one bucket for all of them.
      const request: TileRequest = { sourceId: source.id, x, y: row, z, zoom: type === 'vector' ? tileWindow.level : z }

      tiles.push({ key: bucketKey(request), request, column, textOnly })
    }
  }
}

/** The bounds of a query's geometry. */
export const geometryBounds = (geometry: readonly MercatorPoint[]): Box => {
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (const { x, y } of geometry) {
    minimumX = Math.min(minimumX, x)
    minimumY = Math.min(minimumY, y)
    maximumX = Math.max(maximumX, x)
    maximumY = Math.max(maximumY, y)
  }

  return { minimumX, minimumY, maximumX, maximumY }
}

/** `@2x` sprites on high-density screens, as MapLibre does. */
export const defaultSpritePixelRatio = (): number => {
  return typeof devicePixelRatio === 'number' && devicePixelRatio > 1 ? 2 : 1
}

export const regionKey = (range: readonly number[], level: number): string => {
  return `${range.join('_')}_${level}`
}

export const parseRegionKey = (key: string): { range: number[]; level: number } => {
  const values = key.split('_').map(Number)

  return { range: values.slice(0, 4), level: values[4] ?? 0 }
}

/**
 * The key of one processed tile's bucket in the worker's retained cache.
 *
 * @internal
 */
export const bucketKey = (request: TileRequest): string => {
  const { sourceId, x, y, z, zoom } = request

  if (request.symbols === true) return symbolTileKey(request)

  if (request.extrusions === true) return extrusionTileKey(request)

  return `${zoom}/${z}/${x}/${y}/${sourceId}`
}

export const parseBucketKey = (key: string): TileRequest => {
  const symbols = key.startsWith('s:')
  const extrusions = key.startsWith('e:')
  const [zoom, z, x, y, ...source] = (symbols || extrusions ? key.slice(2) : key).split('/')

  return {
    sourceId: source.join('/'),
    x: Number(x),
    y: Number(y),
    z: Number(z),
    zoom: Number(zoom),
    ...(symbols ? { symbols } : {}),
    ...(extrusions ? { extrusions } : {}),
  }
}

/** Rejects with the signal's reason as soon as it aborts, without waiting for the promise. */
export const abortable = <Value>(promise: Promise<Value>, signal: AbortSignal): Promise<Value> => {
  if (signal.aborted) return Promise.reject(signal.reason as Error)

  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error)

    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * The tiles over bounds at a zoom (default: the source's maximum), clamped to the source's range once it is known:
 * checks the arguments now, so a wrong query throws before waiting for the style.
 *
 * @internal
 */
export const sourceQueryTiles = (
  bounds: GeographicBounds,
  zoom: number | undefined,
): ((minimumZoom: number, maximumZoom: number) => Array<{ x: number; y: number; z: number }>) => {
  for (const [name, value] of Object.entries(bounds)) {
    if (!Number.isFinite(value)) throw new Error(`MapStyleSource.querySourceFeatures: \`bounds.${name}\` is ${String(value)}; pass finite degrees.`)
  }

  if (bounds.southDegrees > bounds.northDegrees) {
    throw new Error(
      `MapStyleSource.querySourceFeatures: \`bounds.southDegrees\` (${bounds.southDegrees}) is north of \`northDegrees\` (${bounds.northDegrees}); swap them.`,
    )
  }

  if (zoom !== undefined && !(Number.isInteger(zoom) && zoom >= 0)) {
    throw new Error(`MapStyleSource.querySourceFeatures: \`zoom\` must be a whole number from 0, got ${String(zoom)}.`)
  }

  const rectangles = boundsToMercatorRectangles(bounds)

  return (minimumZoom, maximumZoom) => {
    const z = Math.min(maximumZoom, Math.max(minimumZoom, zoom ?? maximumZoom))
    const scale = 2 ** z
    const tiles = new Map<string, { x: number; y: number; z: number }>()

    for (const { minimumX, minimumY, maximumX, maximumY } of rectangles) {
      // Tile rows count from the north; Mercator y grows to it.
      const firstX = Math.max(0, Math.floor(minimumX * scale))
      const lastX = Math.min(scale - 1, Math.ceil(maximumX * scale) - 1)
      const firstY = Math.max(0, Math.floor((1 - maximumY) * scale))
      const lastY = Math.min(scale - 1, Math.ceil((1 - minimumY) * scale) - 1)

      for (let x = firstX; x <= lastX; x++) {
        for (let y = firstY; y <= lastY; y++) {
          tiles.set(`${x}/${y}`, { x, y, z })
          if (tiles.size > MAXIMUM_SOURCE_QUERY_TILES) {
            throw new Error(
              `MapStyleSource.querySourceFeatures: these bounds cover more than ${MAXIMUM_SOURCE_QUERY_TILES} tiles at zoom ${z}; pass a lower \`zoom\` or smaller bounds.`,
            )
          }
        }
      }
    }

    return [...tiles.values()]
  }
}
