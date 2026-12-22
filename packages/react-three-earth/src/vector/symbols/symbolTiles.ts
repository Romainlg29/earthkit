import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Vector3, type Mesh } from 'three'

import { tileRowToLatitude } from '../CameraTilePyramid.js'
import type { Lease } from '../RefCountedCache.js'
import { SYMBOL_ALLOW_OVERLAP, SYMBOL_ICON, SYMBOL_ICON_ONLY, SYMBOL_IGNORE_PLACEMENT, SYMBOL_LINE } from '../worker/symbols.js'
import { TILE_EXTENT, type MapStyleSummary, type SymbolMesh, type TileBucket, type TileRequest } from '../worker/types.js'
import type { PlacementCandidate, SymbolFade } from './SymbolPlacement.js'

/**
 * One symbol tile of `ScreenSymbols`: its labels, GPU mesh and per-frame screen state.
 *
 * @internal
 */
export interface SymbolTile {
  key: string
  request: TileRequest
  /** Normalised Web Mercator range of the data tile (x east, y south, 0 to 1), for overlap tests. */
  left: number
  top: number
  right: number
  bottom: number
  lease: Lease<{ bucket: TileBucket }>
  /** A fresher copy being processed after a style or data change; replaces this one when it arrives. */
  refresh: Lease<{ bucket: TileBucket }> | null
  loaded: boolean
  symbols: SymbolMesh | null
  mesh: Mesh | null
  longitudes: Float64Array
  latitudes: Float64Array
  /** Surface point and up direction per label, ECEF. */
  surface: Float64Array
  up: Float64Array
  /** Terrain height per label (NaN until read), and when it was read. */
  heights: Float64Array
  heightReadAt: Float64Array
  /** This frame: how far above that height each label stands (`symbol-height-offset`), in metres. */
  raises: Float32Array
  /** The label's fade state from the last placement (null: not placed, duplicate, or not seen yet). */
  fades: Array<SymbolFade | null>
  candidates: LabelCandidate[]
  /** This frame: projected (1) or culled (0), and where. */
  projected: Uint8Array
  screen: Float32Array
  /** This frame: an icon's scale relative to its label's (icon-size against text-size at the camera's zoom), else 1. */
  iconScales: Float32Array
  slotBase: number
  /** Line labels: ECEF surface point and up per path point (`SymbolMesh.linePoints`), geographic too for the map. */
  pathSurface: Float64Array
  pathUp: Float64Array
  pathLongitudes: Float64Array
  pathLatitudes: Float64Array
  /** Line label glyphs this frame: screen position (CSS pixels) and angle (radians, y down), three per glyph. */
  glyphScreen: Float32Array
  /** First slot of the tile's glyphs in the glyph state texture; -1 when it has none. */
  glyphSlotBase: number
  /** Line labels, per label: 1 while turned around to read left to right (kept near vertical, so it does not flip back and forth). */
  lineFlipped: Uint8Array
  /** Per label, from the last placement: 1 where terrain stands between the camera and the label. */
  occluded: Uint8Array
  /** Per label: 1 once occlusion read it (labels never read go first). */
  occlusionRead: Uint8Array
  /** Per label, this frame: 1 where a road name's road on the screen no longer fits it. */
  layoutFailed: Uint8Array
  /** Per label: `projected` of the previous pass, so a road name whose layout fails keeps its glyphs only if it showed then. */
  projectedBefore: Uint8Array
  drawn: boolean
}

/**
 * A placement candidate with the label it stands for.
 *
 * @internal
 */
export interface LabelCandidate extends PlacementCandidate {
  tile: SymbolTile
  index: number
}

/** What a tile whose labels came back the same (a refresh) keeps from before. */
interface KeptTileState {
  heights: Float64Array
  heightReadAt: Float64Array
  fades: Array<SymbolFade | null>
  projected: Uint8Array
  occluded: Uint8Array
  occlusionRead: Uint8Array
  screen: Float32Array
  glyphScreen: Float32Array
  lineFlipped: Uint8Array
  projectedBefore: Uint8Array
  candidates: LabelCandidate[]
}

const surfacePoint = new Vector3()

/**
 * A tile with no labels yet, waiting for `lease`.
 *
 * @internal
 */
export const createSymbolTile = (key: string, request: TileRequest, lease: Lease<{ bucket: TileBucket }>): SymbolTile => {
  const count = 2 ** request.z

  return {
    key,
    request,
    left: request.x / count,
    top: request.y / count,
    right: (request.x + 1) / count,
    bottom: (request.y + 1) / count,
    lease,
    refresh: null,
    loaded: false,
    symbols: null,
    mesh: null,
    longitudes: new Float64Array(0),
    latitudes: new Float64Array(0),
    surface: new Float64Array(0),
    up: new Float64Array(0),
    heights: new Float64Array(0),
    heightReadAt: new Float64Array(0),
    raises: new Float32Array(0),
    fades: [],
    candidates: [],
    projected: new Uint8Array(0),
    screen: new Float32Array(0),
    iconScales: new Float32Array(0),
    slotBase: -1,
    pathSurface: new Float64Array(0),
    pathUp: new Float64Array(0),
    pathLongitudes: new Float64Array(0),
    pathLatitudes: new Float64Array(0),
    glyphScreen: new Float32Array(0),
    glyphSlotBase: -1,
    lineFlipped: new Uint8Array(0),
    projectedBefore: new Uint8Array(0),
    occluded: new Uint8Array(0),
    occlusionRead: new Uint8Array(0),
    layoutFailed: new Uint8Array(0),
    drawn: false,
  }
}

/** Same labels at the same anchors, in the same order. */
const sameLabels = (first: SymbolMesh, second: SymbolMesh): boolean => {
  if (first.keys.length !== second.keys.length) return false

  for (let index = 0; index < first.keys.length; index++) if (first.keys[index] !== second.keys[index]) return false

  for (let index = 0; index < first.anchors.length; index++) if (first.anchors[index] !== second.anchors[index]) return false

  return true
}

/** Whether two labels' variable anchor shifts are the same (both without, or equal values). */
const sameShifts = (first: Float32Array | null, second: Float32Array | null): boolean => {
  if (first === null || second === null) return first === second

  if (first.length !== second.length) return false

  for (let index = 0; index < first.length; index++) if (first[index] !== second[index]) return false

  return true
}

/**
 * Whether two tiles' ranges overlap (a parent and its children do).
 *
 * @internal
 */
export const overlaps = (first: SymbolTile, second: SymbolTile): boolean => {
  return first.left < second.right && second.left < first.right && first.top < second.bottom && second.top < first.bottom
}

/**
 * Cache key of a symbol tile in the overlay's tile cache (apart from draped tiles of the same coordinates).
 *
 * @internal
 */
export const symbolTileKey = ({ sourceId, x, y, z, zoom }: TileRequest): string => {
  return `s:${zoom}/${z}/${x}/${y}/${sourceId}`
}

/**
 * The symbol tiles of every vector source of `summary` for the camera's `pyramid` tiles, by key, in the order they
 * are first asked for.
 *
 * @internal
 */
export const symbolTileRequests = (pyramid: ReadonlyArray<{ x: number; y: number; z: number }>, summary: MapStyleSummary): Map<string, TileRequest> => {
  const requests = new Map<string, TileRequest>()

  for (const source of summary.sources) {
    // Raster and elevation tiles hold no labels.
    if (source.type !== undefined && source.type !== 'vector') continue

    for (const tile of pyramid) {
      if (tile.z < source.minimumZoom) continue

      const z = Math.min(tile.z, source.maximumZoom)
      const shift = tile.z - z
      const request: TileRequest = { sourceId: source.id, x: tile.x >> shift, y: tile.y >> shift, z, zoom: tile.z, symbols: true }
      const key = symbolTileKey(request)

      if (!requests.has(key)) requests.set(key, request)
    }
  }

  return requests
}

/**
 * The same labels again (a refresh after a feature-state or paint change): they keep their height, fade and place
 * on the screen, so they neither blink nor stop answering feature queries until the next placement. Else null.
 */
const keepTileState = (tile: SymbolTile, symbols: SymbolMesh | null): KeptTileState | null => {
  const previous = tile.symbols

  if (previous === null || symbols === null || !sameLabels(previous, symbols)) return null

  return {
    heights: tile.heights,
    heightReadAt: tile.heightReadAt,
    fades: tile.fades,
    projected: tile.projected,
    occluded: tile.occluded,
    occlusionRead: tile.occlusionRead,
    screen: tile.screen,
    glyphScreen: tile.glyphScreen,
    lineFlipped: tile.lineFlipped,
    projectedBefore: tile.projectedBefore,
    candidates: tile.candidates,
  }
}

/** Fresh per-label and per-path-point arrays for the tile's labels. */
const resetTileArrays = (tile: SymbolTile, symbols: SymbolMesh | null): void => {
  const count = symbols?.keys.length ?? 0

  tile.longitudes = new Float64Array(count)
  tile.latitudes = new Float64Array(count)
  tile.surface = new Float64Array(count * 3)
  tile.up = new Float64Array(count * 3)
  tile.heights = new Float64Array(count).fill(Number.NaN)
  tile.heightReadAt = new Float64Array(count).fill(-Infinity)
  tile.raises = new Float32Array(count)
  tile.fades = new Array<SymbolFade | null>(count).fill(null)
  tile.projected = new Uint8Array(count)
  tile.screen = new Float32Array(count * 3)
  tile.iconScales = new Float32Array(count).fill(1)
  tile.candidates = []
  const pathPointCount = (symbols?.linePoints.length ?? 0) / 2

  tile.pathSurface = new Float64Array(pathPointCount * 3)
  tile.pathUp = new Float64Array(pathPointCount * 3)
  tile.pathLongitudes = new Float64Array(pathPointCount)
  tile.pathLatitudes = new Float64Array(pathPointCount)
  tile.glyphScreen = new Float32Array((symbols?.glyphOffsets.length ?? 0) * 3)
  tile.lineFlipped = new Uint8Array(count)
  tile.projectedBefore = new Uint8Array(count)
  tile.occluded = new Uint8Array(count)
  tile.occlusionRead = new Uint8Array(count)
  tile.layoutFailed = new Uint8Array(count)
}

/** Writes the ellipsoid point and up direction at each longitude and latitude (radians) into `surface` and `up`. */
const writeSurfaces = (longitudes: Float64Array, latitudes: Float64Array, surface: Float64Array, up: Float64Array): void => {
  for (let index = 0; index < longitudes.length; index++) {
    const longitude = longitudes[index]!
    const latitude = latitudes[index]!
    const offset = index * 3

    WGS84_ELLIPSOID.getCartographicToPosition(latitude, longitude, 0, surfacePoint)
    surface[offset] = surfacePoint.x
    surface[offset + 1] = surfacePoint.y
    surface[offset + 2] = surfacePoint.z
    const cosine = Math.cos(latitude)

    up[offset] = cosine * Math.cos(longitude)
    up[offset + 1] = cosine * Math.sin(longitude)
    up[offset + 2] = Math.sin(latitude)
  }
}

/** Geographic and ECEF positions of the tile's line label paths. */
const placePathPoints = (tile: SymbolTile, symbols: SymbolMesh): void => {
  const pathPointCount = symbols.linePoints.length / 2

  for (let pathPoint = 0; pathPoint < pathPointCount; pathPoint++) {
    const longitude = ((tile.request.x + symbols.linePoints[pathPoint * 2]! / TILE_EXTENT) / 2 ** tile.request.z) * 2 * Math.PI - Math.PI
    const latitude = tileRowToLatitude(tile.request.y + symbols.linePoints[pathPoint * 2 + 1]! / TILE_EXTENT, tile.request.z)

    tile.pathLongitudes[pathPoint] = longitude
    tile.pathLatitudes[pathPoint] = latitude
  }

  writeSurfaces(tile.pathLongitudes, tile.pathLatitudes, tile.pathSurface, tile.pathUp)
}

/** The placement candidate of label `index`; `order` ranks the tile among equals. */
const createCandidate = (tile: SymbolTile, symbols: SymbolMesh, index: number, order: number): LabelCandidate => {
  const flags = symbols.flags[index]!
  const shiftStart = symbols.anchorShiftStarts[index]!
  const shiftCount = symbols.anchorShiftCounts[index]!

  return {
    key: symbols.keys[index]!,
    xPixels: 0,
    yPixels: 0,
    minimumXPixels: 0,
    minimumYPixels: 0,
    maximumXPixels: 0,
    maximumYPixels: 0,
    // Per-glyph boxes along a line; an icon's box and its text's beside it.
    boxes: (flags & SYMBOL_LINE) !== 0 || (flags & (SYMBOL_ICON | SYMBOL_ICON_ONLY)) === SYMBOL_ICON ? [] : null,
    anchorBoxStart: 4,
    hidden: false,
    anchorShifts: shiftCount > 0 ? symbols.anchorShifts.subarray(shiftStart * 2, (shiftStart + shiftCount) * 2) : null,
    anchorScale: 1,
    anchorIndex: 0,
    layerIndex: symbols.layerIndices[index]!,
    sortKey: symbols.sortKeys[index]!,
    allowOverlap: (flags & SYMBOL_ALLOW_OVERLAP) !== 0,
    ignorePlacement: (flags & SYMBOL_IGNORE_PLACEMENT) !== 0,
    // Deeper tiles first among equals: their positions are the most precise.
    order: -order + index,
    fade: null,
    placed: false,
    match: null,
    tile,
    index,
  }
}

/** Geographic and ECEF anchors of the tile's labels, and their placement candidates. */
const placeAnchors = (tile: SymbolTile, symbols: SymbolMesh): void => {
  const { x, y, z } = tile.request
  const tilesAcross = 2 ** z
  const order = (tile.request.zoom * 2 ** 22 + ((y * tilesAcross + x) % 2 ** 20)) * 2 ** 10

  for (let index = 0; index < symbols.keys.length; index++) {
    const longitude = ((x + symbols.anchors[index * 2]! / TILE_EXTENT) / tilesAcross) * 2 * Math.PI - Math.PI
    const latitude = tileRowToLatitude(y + symbols.anchors[index * 2 + 1]! / TILE_EXTENT, z)

    tile.longitudes[index] = longitude
    tile.latitudes[index] = latitude
    tile.candidates.push(createCandidate(tile, symbols, index, order))
  }

  writeSurfaces(tile.longitudes, tile.latitudes, tile.surface, tile.up)
}

/** Carries a kept label's screen state over to its new candidate. */
const copyCandidateState = (from: LabelCandidate, to: LabelCandidate): void => {
  to.xPixels = from.xPixels
  to.yPixels = from.yPixels
  to.minimumXPixels = from.minimumXPixels
  to.minimumYPixels = from.minimumYPixels
  to.maximumXPixels = from.maximumXPixels
  to.maximumYPixels = from.maximumYPixels
  if (from.boxes !== null && to.boxes !== null) to.boxes.push(...from.boxes)

  to.fade = from.fade
  to.placed = from.placed
  // The same anchors (a style change may have changed them): keep the one it showed with.
  if (sameShifts(from.anchorShifts, to.anchorShifts)) {
    to.anchorIndex = from.anchorIndex
    to.anchorScale = from.anchorScale
  } else {
    to.minimumXPixels = to.maximumXPixels = to.xPixels
    to.minimumYPixels = to.maximumYPixels = to.yPixels
  }
}

/** Puts back what a refreshed tile kept from its previous labels. */
const restoreTileState = (tile: SymbolTile, kept: KeptTileState): void => {
  const count = tile.candidates.length

  tile.heights = kept.heights
  tile.heightReadAt = kept.heightReadAt
  tile.fades = kept.fades
  tile.projected = kept.projected
  tile.screen = kept.screen
  tile.occluded = kept.occluded
  tile.occlusionRead = kept.occlusionRead
  if (kept.glyphScreen.length === tile.glyphScreen.length) {
    tile.glyphScreen = kept.glyphScreen
    tile.lineFlipped = kept.lineFlipped
    tile.projectedBefore = kept.projectedBefore
  } else {
    // New glyphs: none laid out yet, so no road name may keep (shift) its glyphs before it fits once.
    tile.projected = new Uint8Array(count)
  }

  for (let index = 0; index < count; index++) copyCandidateState(kept.candidates[index]!, tile.candidates[index]!)
}

/**
 * Gives a tile its (new) labels: geographic and ECEF anchors, line paths, candidates, and the screen state of the
 * same labels before a refresh. Returns false when it has none to draw.
 *
 * @internal
 */
export const fillTileSymbols = (tile: SymbolTile, symbols: SymbolMesh | null): boolean => {
  const kept = keepTileState(tile, symbols)

  tile.symbols = symbols
  tile.loaded = true
  resetTileArrays(tile, symbols)
  if (symbols === null || symbols.keys.length === 0) return false

  placePathPoints(tile, symbols)
  placeAnchors(tile, symbols)
  if (kept !== null) restoreTileState(tile, kept)

  return true
}
