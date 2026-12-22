import type { GeographicBounds } from '@earthkit/globe'

import type { GeoTiffHeader } from './readerMessages.js'
import type { GeoTiffProjection } from './projections.js'

const DEGREES = 180 / Math.PI
const EARTH_CIRCUMFERENCE_METERS = 40_075_016.686
const TILE_PIXELS = 256
/** Points across a tile that are projected exactly, positions between them being interpolated. Far out, a tile bends more. */
const FINE_GRID_SIZE = 17
const COARSE_GRID_SIZE = 65
const COARSE_GRID_LAST_LEVEL = 5
const MAXIMUM_LEVELS = 25
const EDGE_SAMPLES = 16
/** Where the file's pixels are measured, as shares of its width and height. */
const LEVEL_SAMPLES = [0.1, 0.5, 0.9]
/** The map ends there, and its pixels are not measured closer to a pole. */
const MAXIMUM_LATITUDE_DEGREES = 85

/** Where a tile's pixels come from: a square grid of positions in the file, in pixels of its full-size image. */
export interface TilePlan {
  gridSize: number
  /** x then y of each point, row by row from the north-west; NaN where the projection does not reach. */
  positions: Float64Array
  /** Columns of the file for a whole turn of the Earth, when the tile may show it from both ends; 0 otherwise. */
  turnColumns: number
}

/** What the overlay needs to know of a file before its tiles load. */
export interface GeoTiffFootprint {
  bounds: GeographicBounds
  /** Levels to the one as fine as the file's own pixels. */
  levels: number
}

const mercatorLatitudeDegrees = (fraction: number): number => Math.atan(Math.sinh(Math.PI * (1 - 2 * fraction))) * DEGREES

const wrapDegrees = (longitude: number): number => ((((longitude + 180) % 360) + 360) % 360) - 180

/**
 * Projects Web Mercator tiles onto the pixels of one file.
 *
 * @internal
 */
export class TilePlanner {
  protected readonly inverseTransform: readonly number[]

  constructor(
    protected readonly header: GeoTiffHeader,
    protected readonly projection: GeoTiffProjection,
    /** The file's own x is a longitude, so a turn of 360° is the same place. */
    protected readonly isGeographic: boolean,
  ) {
    const [xPerColumn, xPerRow, , yPerColumn, yPerRow] = header.transform
    const determinant = xPerColumn * yPerRow - xPerRow * yPerColumn

    this.inverseTransform = [yPerRow / determinant, -xPerRow / determinant, -yPerColumn / determinant, xPerColumn / determinant]
  }

  /** The positions in the file of a tile's points, its row counted from the north. */
  plan(x: number, y: number, level: number): TilePlan {
    const gridSize = level <= COARSE_GRID_LAST_LEVEL ? COARSE_GRID_SIZE : FINE_GRID_SIZE
    const positions = new Float64Array(gridSize * gridSize * 2)
    const count = 2 ** level
    const turn = this.isGeographic ? this.turnTowardsFile(((x + 0.5) / count) * 360 - 180) : 0
    let index = 0

    for (let row = 0; row < gridSize; row++) {
      const latitude = mercatorLatitudeDegrees((y + row / (gridSize - 1)) / count)

      for (let column = 0; column < gridSize; column++) {
        const longitude = ((x + column / (gridSize - 1)) / count) * 360 - 180 + turn
        const [pixelX, pixelY] = this.toPixel(this.projection.forward([longitude, latitude]))

        positions[index++] = pixelX
        positions[index++] = pixelY
      }
    }

    return { gridSize, positions, turnColumns: level <= COARSE_GRID_LAST_LEVEL ? this.turnColumns() : 0 }
  }

  footprint(): GeoTiffFootprint {
    const { width, height } = this.header
    const [middleLongitude] = this.toGeographic(width / 2, height / 2)
    const centreLongitude = Number.isFinite(middleLongitude) ? middleLongitude : 0
    const longitudes: number[] = []
    const latitudes: number[] = []

    for (let step = 0; step <= EDGE_SAMPLES; step++) {
      const alongX = (step / EDGE_SAMPLES) * width
      const alongY = (step / EDGE_SAMPLES) * height

      for (const [pixelX, pixelY] of [
        [alongX, 0],
        [alongX, height],
        [0, alongY],
        [width, alongY],
      ] as const) {
        const [longitude, latitude] = this.toGeographic(pixelX, pixelY)

        // The projection does not reach every corner of some files.
        if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue

        // Beside the centre, so a file across the antimeridian keeps its two sides together.
        longitudes.push(this.isGeographic ? longitude : centreLongitude + wrapDegrees(longitude - centreLongitude))
        latitudes.push(latitude)
      }
    }

    if (latitudes.length === 0) throw new Error('its edges are nowhere on Earth: check its georeference and `projection`.')

    const poles = [-90, 90].filter(latitude => this.holdsPole(latitude))
    const west = Math.min(...longitudes)
    const east = Math.max(...longitudes)
    const isWholeTurn = poles.length > 0 || east - west >= 360

    return {
      bounds: {
        westDegrees: isWholeTurn ? -180 : wrapDegrees(west),
        southDegrees: Math.min(...latitudes, ...poles),
        eastDegrees: isWholeTurn ? 180 : wrapDegrees(west) + (east - west),
        northDegrees: Math.max(...latitudes, ...poles),
      },
      levels: this.countLevels(),
    }
  }

  /** Whether a pole lies inside the picture: its edges then go all around it, and none is the furthest north or south. */
  protected holdsPole(latitude: number): boolean {
    // In degrees a pole is a whole edge, already counted.
    if (this.isGeographic) return false

    const { width, height } = this.header
    const [pixelX, pixelY] = this.toPixel(this.projection.forward([0, latitude]))

    return pixelX > 1 && pixelX < width - 1 && pixelY > 1 && pixelY < height - 1
  }

  /** The file's columns for 360° of longitude, or 0 when its x is not a longitude. */
  protected turnColumns(): number {
    const [xPerColumn, xPerRow, , yPerColumn] = this.header.transform

    return this.isGeographic && xPerRow === 0 && yPerColumn === 0 ? 360 / Math.abs(xPerColumn) : 0
  }

  /** Levels until a tile's pixel is no larger than the file's, where the map shows them the finest. */
  protected countLevels(): number {
    const { width, height } = this.header
    let levels = 1

    for (const alongY of LEVEL_SAMPLES) for (const alongX of LEVEL_SAMPLES) levels = Math.max(levels, this.levelsAt(alongX * width, alongY * height))

    return levels
  }

  protected levelsAt(pixelX: number, pixelY: number): number {
    const [longitude, latitude] = this.toGeographic(pixelX, pixelY)
    const [nextLongitude, nextLatitude] = this.toGeographic(pixelX + 1, pixelY)

    if (!Number.isFinite(longitude + latitude + nextLongitude + nextLatitude)) return 1

    const cosine = Math.cos(Math.min(Math.abs(latitude), MAXIMUM_LATITUDE_DEGREES) / DEGREES)
    const pixelDegrees = Math.hypot(wrapDegrees(nextLongitude - longitude) * Math.cos(latitude / DEGREES), nextLatitude - latitude)
    const pixelMeters = (pixelDegrees / 360) * EARTH_CIRCUMFERENCE_METERS
    const level = Math.ceil(Math.log2((EARTH_CIRCUMFERENCE_METERS * cosine) / (TILE_PIXELS * pixelMeters)) - 0.1)

    return Math.min(Math.max(level, 0) + 1, MAXIMUM_LEVELS)
  }

  /** The multiple of 360° that brings a longitude beside the file's centre: some files count from 0 to 360. */
  protected turnTowardsFile(longitude: number): number {
    const { width, height, transform } = this.header
    const centre = transform[0] * (width / 2) + transform[1] * (height / 2) + transform[2]

    return 360 * Math.round((centre - longitude) / 360)
  }

  protected toPixel([x = Number.NaN, y = Number.NaN]: number[]): [number, number] {
    const [columnPerX, columnPerY, rowPerX, rowPerY] = this.inverseTransform as [number, number, number, number]
    const deltaX = x - this.header.transform[2]
    const deltaY = y - this.header.transform[5]

    return [columnPerX * deltaX + columnPerY * deltaY, rowPerX * deltaX + rowPerY * deltaY]
  }

  protected toGeographic(pixelX: number, pixelY: number): [number, number] {
    const [xPerColumn, xPerRow, originX, yPerColumn, yPerRow, originY] = this.header.transform
    const x = xPerColumn * pixelX + xPerRow * pixelY + originX
    const y = yPerColumn * pixelX + yPerRow * pixelY + originY
    const [longitude = Number.NaN, latitude = Number.NaN] = this.projection.inverse([x, y])

    return [longitude, latitude]
  }
}
