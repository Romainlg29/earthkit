// Elevation rasters (decoded raster-dem tiles): bilinear sampling and the seafloor that fills a filled sea.

/** Elevations of a raster tile, metres, one per pixel, rows from the top (north). */
export interface ElevationRaster {
  width: number
  height: number
  elevations: Float32Array
}

/**
 * Bilinear elevation at a point of the raster, `east` and `down` from the top-left corner, 0 to 1. Pixels are
 * sampled at their centres; points within half a pixel of the edge take the edge pixels' values.
 */
export const sampleRaster = ({ width, height, elevations }: ElevationRaster, east: number, down: number): number => {
  const fx = Math.min(Math.max(east * width - 0.5, 0), width - 1)
  const fy = Math.min(Math.max(down * height - 0.5, 0), height - 1)
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const x1 = Math.min(x0 + 1, width - 1)
  const y1 = Math.min(y0 + 1, height - 1)
  const tx = fx - x0
  const ty = fy - y0
  const top = elevations[y0 * width + x0]! * (1 - tx) + elevations[y0 * width + x1]! * tx
  const bottom = elevations[y1 * width + x0]! * (1 - tx) + elevations[y1 * width + x1]! * tx

  return top * (1 - ty) + bottom * ty
}

/** Heights within this of the floor are the sea filled with sea level, holding no seafloor (Terrarium's 0 exactly). */
const FILLED_SEA_TOLERANCE_METERS = 0.01

/** Whether a raster holds the sea filled at the floor anywhere within `subview`: only then is a seafloor worth decoding. */
export const holdsFilledSea = (
  { width, height, elevations }: ElevationRaster,
  subview: readonly [number, number, number, number],
  floorHeightMeters: number,
): boolean => {
  const [west, top, east, bottom] = subview
  const x0 = Math.max(0, Math.floor(west * width) - 1)
  const x1 = Math.min(width - 1, Math.ceil(east * width))
  const y0 = Math.max(0, Math.floor(top * height) - 1)
  const y1 = Math.min(height - 1, Math.ceil(bottom * height))

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) if (Math.abs(elevations[y * width + x]! - floorHeightMeters) <= FILLED_SEA_TOLERANCE_METERS) return true
  }

  return false
}

/** What `fillSeafloor` reads: the seafloor raster and the part of it the grid covers. */
interface SeafloorFill {
  /** Vertices along each side of the grid. */
  size: number
  seafloor: ElevationRaster
  subview: readonly [number, number, number, number]
  floorHeightMeters: number
  /** The heights one vertex past the grid's edges (column or row -1 or `size`). */
  heightOutside: (column: number, row: number) => number
}

/**
 * Gives the grid's filled sea (heights at the floor, `FILLED_SEA_TOLERANCE_METERS`) the seafloor's heights below the
 * floor, sampled from `seafloor` over `subview`: the true heights only, as the ground is drawn at the floor there either
 * way. A vertex next to one above the floor (the coast) keeps the floor, so the coastline stays this tile's.
 */
export const fillSeafloor = (heights: Float32Array, fill: SeafloorFill): void => {
  const { size, seafloor, subview, floorHeightMeters } = fill
  const [west, top, east, bottom] = subview
  const segments = size - 1
  const source = heights.slice()

  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const vertex = row * size + column

      if (Math.abs(source[vertex]! - floorHeightMeters) > FILLED_SEA_TOLERANCE_METERS || isNearLand(source, fill, column, row)) continue

      // Rows run south to north, as the grid's.
      const height = sampleRaster(seafloor, west + (east - west) * (column / segments), bottom + (top - bottom) * (row / segments))

      if (height < floorHeightMeters) heights[vertex] = height
    }
  }
}

/** Whether a vertex of the grid has a neighbour above the floor (the coast). */
const isNearLand = (source: Float32Array, { size, floorHeightMeters, heightOutside }: SeafloorFill, column: number, row: number): boolean => {
  for (let dy = -1; dy <= 1; dy++) {
    const neighbourRow = row + dy

    for (let dx = -1; dx <= 1; dx++) {
      const neighbourColumn = column + dx
      // Past the tile's edge, the neighbour tile's side: both tiles judge an edge vertex alike, so no depth step.
      const inside = neighbourRow >= 0 && neighbourRow < size && neighbourColumn >= 0 && neighbourColumn < size
      const height = inside ? source[neighbourRow * size + neighbourColumn]! : heightOutside(neighbourColumn, neighbourRow)

      if (height > floorHeightMeters + FILLED_SEA_TOLERANCE_METERS) return true
    }
  }

  return false
}
