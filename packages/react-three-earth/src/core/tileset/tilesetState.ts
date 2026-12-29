import type { Object3D } from 'three'
import { Vector3 } from 'three'

const TILE_STATE = Symbol('TILESET_TILE_STATE')

/** What the shaders of a tileset's materials read, shared by its tiles. `Tileset.update` writes it each frame. */
export class TilesetDrawState {
  /** `ViewMorph.flatMapLuminance`: how bright unlit colour is drawn on the flat map. */
  flatMapLuminance = 1
  /** Without an atmosphere, tiles authored unlit (photogrammetry, points, splats) keep their own colour. */
  hasAtmosphere = false
  /** The light a matte white surface facing up sends back at the tileset: for points and splats, which no light reaches. */
  readonly illumination = new Vector3(1, 1, 1)
  /** Towards the flat map's lamp, in the scene. */
  readonly flatLightDirection = new Vector3(0, 0, 1)
  /** Diameter of a point of a point cloud, in CSS pixels. */
  pointSizePixels = 3
}

/** What shaders and rays read about the tile an object belongs to. */
export interface TileDrawState {
  readonly tileset: TilesetDrawState
  /** 0 on the globe, 1 on the flat map: how far the unroll has reached the tile. */
  morph: number
  /** Not drawn on the flat map: too wide to lie on it. Rays pass through it too. */
  hidden: boolean
  /** In Earth metres, independent of the scene parent and the flat map's scale. */
  readonly geometricErrorMeters: number | null
}

/** The draw state of the tile this object belongs to (`setTileDrawState`). */
export const tileDrawStateOf = (object: Object3D | null): TileDrawState | undefined => {
  return (object as { [TILE_STATE]?: TileDrawState } | null)?.[TILE_STATE]
}

/** Gives an object the state shared by all the objects loaded with its tile. */
export const setTileDrawState = (object: Object3D, state: TileDrawState): void => {
  ;(object as { [TILE_STATE]?: TileDrawState })[TILE_STATE] = state
}
