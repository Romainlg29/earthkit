import type { GeographicTuple } from '../core/geographicTuple.js'
import { latitudeDegreesToNormalizedMercatorY, mercatorRowToLatitude, wrapLongitudeDegrees } from '../view/webMercatorShared.js'

/** Width of the world at zoom 0, in CSS pixels, as MapLibre counts zooms. */
const WORLD_PIXELS = 512

/** Levels above a missing tile searched for one to stretch in its place. */
export const MAXIMUM_ANCESTOR_LEVELS = 4

/** The overview's place and scale: a Web Mercator map, north up. */
export interface MinimapView {
  longitudeDegrees: number
  latitudeDegrees: number
  zoom: number
  widthPixels: number
  heightPixels: number
}

/** A tile to draw and where, in CSS pixels. */
export interface MinimapTile {
  x: number
  y: number
  level: number
  left: number
  top: number
  size: number
}

const worldSize = (zoom: number): number => WORLD_PIXELS * 2 ** zoom

/** The view, zoomed in until the world fills the height, and moved off the poles so no empty band shows. */
export const fitMinimapView = (view: MinimapView): MinimapView => {
  const zoom = Math.max(view.zoom, Math.log2(Math.max(view.heightPixels, 1) / WORLD_PIXELS))
  const margin = view.heightPixels / 2 / worldSize(zoom)
  const row = Math.min(Math.max(1 - latitudeDegreesToNormalizedMercatorY(view.latitudeDegrees), margin), 1 - margin)

  return { ...view, zoom, latitudeDegrees: (mercatorRowToLatitude(row) * 180) / Math.PI }
}

/** Where a position is on the overview, in CSS pixels; `longitude` may run past ±180. */
export const projectOnMinimap = (view: MinimapView, longitude: number, latitude: number): [x: number, y: number] => {
  const size = worldSize(view.zoom)
  const rowDifference = latitudeDegreesToNormalizedMercatorY(view.latitudeDegrees) - latitudeDegreesToNormalizedMercatorY(latitude)

  return [view.widthPixels / 2 + ((longitude - view.longitudeDegrees) / 360) * size, view.heightPixels / 2 + rowDifference * size]
}

/** The position under a point of the overview. */
export const unprojectOnMinimap = (view: MinimapView, x: number, y: number): [longitudeDegrees: number, latitudeDegrees: number] => {
  const size = worldSize(view.zoom)
  const row = 1 - latitudeDegreesToNormalizedMercatorY(view.latitudeDegrees) + (y - view.heightPixels / 2) / size

  return [
    wrapLongitudeDegrees(view.longitudeDegrees + ((x - view.widthPixels / 2) / size) * 360),
    (mercatorRowToLatitude(Math.min(Math.max(row, 0), 1)) * 180) / Math.PI,
  ]
}

/** The tiles that cover the overview, at the level whose pixels fit the screen's. `x` is wrapped, `left` is not. */
export const minimapTiles = (view: MinimapView, tilePixels: number, pixelRatio: number, maximumLevel: number): MinimapTile[] => {
  const size = worldSize(view.zoom)
  const level = Math.min(Math.max(Math.round(Math.log2((size * pixelRatio) / tilePixels)), 0), maximumLevel)
  const count = 2 ** level
  const tileSize = size / count
  const west = ((view.longitudeDegrees + 180) / 360) * size - view.widthPixels / 2
  const north = (1 - latitudeDegreesToNormalizedMercatorY(view.latitudeDegrees)) * size - view.heightPixels / 2
  const tiles: MinimapTile[] = []

  for (let column = Math.floor(west / tileSize); column * tileSize < west + view.widthPixels; column++) {
    for (let y = Math.max(Math.floor(north / tileSize), 0); y < count && y * tileSize < north + view.heightPixels; y++) {
      tiles.push({ x: ((column % count) + count) % count, y, level, left: column * tileSize - west, top: y * tileSize - north, size: tileSize })
    }
  }

  return tiles
}

/**
 * What the camera shows as a polygon on the overview, in CSS pixels: longitudes follow on from one point to the next, and an
 * outline that goes around a pole is closed along the map's edge.
 */
export const footprintPolygon = (view: MinimapView, outline: readonly GeographicTuple[]): Array<[x: number, y: number]> => {
  const first = outline[0]

  if (first === undefined || outline.length < 3) return []

  let longitude = view.longitudeDegrees + wrapLongitudeDegrees(first[0] - view.longitudeDegrees)
  const start = longitude
  const points = outline.map(([next, latitude]) => {
    longitude += wrapLongitudeDegrees(next - longitude)

    return projectOnMinimap(view, longitude, latitude)
  })
  const end = longitude + wrapLongitudeDegrees(first[0] - longitude)

  if (Math.abs(end - start) < 180) return points

  const poleDegrees = view.latitudeDegrees < 0 ? -90 : 90

  return [...points, projectOnMinimap(view, end, first[1]), projectOnMinimap(view, end, poleDegrees), projectOnMinimap(view, start, poleDegrees)]
}
