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

/** Where a tile's pixels come from: a square grid of positions in the file, in pixels of its full-size image. */
export interface TilePlan {
  gridSize: number
  /** x then y of each point, row by row from the north-west; NaN where the projection does not reach. */
  positions: Float64Array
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

    return { gridSize, positions }
  }

  footprint(): GeoTiffFootprint {
    const { width, height } = this.header
    const [centreLongitude, centreLatitude] = this.toGeographic(width / 2, height / 2)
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

        // Beside the centre, so a file across the antimeridian keeps its two sides together.
        longitudes.push(this.isGeographic ? longitude : centreLongitude + wrapDegrees(longitude - centreLongitude))
        latitudes.push(latitude)
      }
    }

    const west = Math.min(...longitudes)
    const east = Math.max(...longitudes)
    const isWholeTurn = east - west >= 360

    return {
      bounds: {
        westDegrees: isWholeTurn ? -180 : wrapDegrees(west),
        southDegrees: Math.min(...latitudes),
        eastDegrees: isWholeTurn ? 180 : wrapDegrees(west) + (east - west),
        northDegrees: Math.max(...latitudes),
      },
      levels: this.levelsAt(centreLongitude, centreLatitude),
    }
  }

  /** Levels until a tile's pixel is no larger than the file's, measured at its centre. */
  protected levelsAt(longitude: number, latitude: number): number {
    const { width, height } = this.header
    const [nextLongitude, nextLatitude] = this.toGeographic(width / 2 + 1, height / 2)
    const cosine = Math.cos(latitude / DEGREES)
    const pixelDegrees = Math.hypot((nextLongitude - longitude) * cosine, nextLatitude - latitude)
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
