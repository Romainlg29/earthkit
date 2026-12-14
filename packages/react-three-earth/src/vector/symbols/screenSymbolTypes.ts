import type { Camera, Vector3 } from 'three'

import type { ViewMorph } from '../../view/ViewMorph.js'
import type { Lease } from '../RefCountedCache.js'
import type { GlyphAtlasTexture, ImageAtlasTexture } from '../VectorTileMeshes.js'
import type { MapStyleSummary, TileBucket, TileRequest } from '../worker/types.js'

/** What labels facing the viewer need from the earth in a frame. `Earth.update` builds it once for every source. */
export interface SymbolFrame {
  camera: Camera
  widthPixels: number
  heightPixels: number
  /** The camera's continuous zoom at the screen centre (`earth.camera`), for `text-size` between zooms. */
  zoom: number
  /** Distance from the camera to the screen centre, in scene metres: labels further away shrink a little (MapLibre). */
  centerDistanceMeters: number
  /** Height of the terrain at the screen centre, in metres (0 without terrain): the camera's tiles are chosen at it. */
  centerHeightMeters: number
  view: ViewMorph
  /** Height of the terrain as drawn (radians in), or null where no tile is loaded. Null without terrain. */
  sampleTerrainElevation: ((longitudeRadians: number, latitudeRadians: number) => number | null) | null
  /** The terrain's exaggeration (`Terrain.exaggeration`): drawn summits reach this many times Everest. Default: 1. */
  terrainExaggeration?: number
  /** Terrain height reads left this frame, and milliseconds of reading, shared by every source. */
  elevationBudget: { remaining: number; milliseconds: number }
  timeMilliseconds: number
  deltaSeconds: number
  /** Asks for another frame (a tile arrived between frames). */
  requestFrame: () => void
}

/** What `ScreenSymbols` needs from its map style overlay. */
export interface ScreenSymbolsHost {
  readonly summary: MapStyleSummary | null
  readonly glyphAtlas: GlyphAtlasTexture
  /** The style's image atlas: icons read it. */
  readonly imageAtlas: ImageAtlasTexture
  /** Deepest zoom labels are laid out at (the overlay's `maximumZoom`). */
  readonly maximumZoom: number
  /** The imagery layer's opacity: labels fade with it. */
  readonly opacity: number
  /** The part of the canvas the imagery layer keeps (`Imagery.screenClip`): labels are clipped with it. Default: all of it. */
  readonly screenClipPlane?: Vector3
  /** Locks a processed symbol tile in the overlay's tile cache. */
  acquireSymbolTile(request: TileRequest): Lease<{ bucket: TileBucket }>
  /** The style's layers by id, for the symbol effect a layer names in its metadata. */
  readonly mapStyle?: { getLayerMetadata(layerId: string): unknown }
}

/** What `ScreenSymbols.inspect` reports. */
export interface ScreenSymbolsInspection {
  /** Symbol tiles the camera asks for, and those drawn (loaded ones, plus older ones standing in for tiles still loading). */
  tilesRequested: number
  tilesDrawn: number
  /** Labels in drawn tiles, labels on the screen (fading in or shown), and labels hidden by collisions. */
  labels: number
  labelsShown: number
  labelsCollided: number
  /** Labels hidden behind terrain at the last placement. */
  labelsOccluded: number
  /** Main-thread time of the last placement (projection, collision), in milliseconds. */
  placementMilliseconds: number
  /** Terrain height reads waiting for a frame's budget. */
  elevationsPending: number
}
