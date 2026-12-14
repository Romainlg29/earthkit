import { Vector3 } from 'three'

import type { ViewMorph } from '../../view/ViewMorph.js'
import { toScenePosition, type ScenePlace } from '../CameraTilePyramid.js'
import type { SymbolTile } from './symbolTiles.js'

const point = new Vector3()
/** Scratch: the geographic point `toScenePosition` places. */
const scenePlace: ScenePlace = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0, referenceLongitudeRadians: 0 }

/**
 * Where a line label's path points stand: the anchor's height (glyphs away from it do not follow the terrain's
 * slope) and, on the flat map, the anchor's longitude, whose world copy they are placed in.
 *
 * @internal
 */
export interface PathAnchor {
  heightMeters: number
  referenceLongitudeRadians: number
}

/**
 * The ECEF point at `offset` in `surface`, lifted `heightMeters` along `up`, in the shared vector.
 *
 * @hot
 */
const liftedPoint = (surface: Float64Array, up: Float64Array, offset: number, heightMeters: number): Vector3 => {
  return point.set(
    surface[offset]! + up[offset]! * heightMeters,
    surface[offset + 1]! + up[offset + 1]! * heightMeters,
    surface[offset + 2]! + up[offset + 2]! * heightMeters,
  )
}

/**
 * The scene position of label `index` at `heightMeters`: on the flat map of `flatView`, or on the globe when it is
 * null. Returns a shared vector, overwritten by the next call.
 *
 * @internal
 * @hot
 */
export const labelPosition = (tile: SymbolTile, index: number, flatView: ViewMorph | null, heightMeters: number): Vector3 => {
  if (flatView !== null) {
    scenePlace.longitudeRadians = tile.longitudes[index]!
    scenePlace.latitudeRadians = tile.latitudes[index]!
    scenePlace.heightMeters = heightMeters
    scenePlace.referenceLongitudeRadians = scenePlace.longitudeRadians

    return toScenePosition(flatView, true, scenePlace, point)
  }

  return liftedPoint(tile.surface, tile.up, index * 3, heightMeters)
}

/**
 * The scene position of path point `pathPoint` of a tile's line labels, standing as `anchor` says: on the flat map
 * of `flatView` (a label across ±180° stays whole), or on the globe when it is null. Returns the shared vector.
 *
 * @internal
 * @hot
 */
export const pathPosition = (tile: SymbolTile, pathPoint: number, flatView: ViewMorph | null, anchor: PathAnchor): Vector3 => {
  const heightMeters = anchor.heightMeters

  if (flatView !== null) {
    scenePlace.longitudeRadians = tile.pathLongitudes[pathPoint]!
    scenePlace.latitudeRadians = tile.pathLatitudes[pathPoint]!
    scenePlace.heightMeters = heightMeters
    scenePlace.referenceLongitudeRadians = anchor.referenceLongitudeRadians

    return toScenePosition(flatView, true, scenePlace, point)
  }

  return liftedPoint(tile.pathSurface, tile.pathUp, pathPoint * 3, heightMeters)
}
