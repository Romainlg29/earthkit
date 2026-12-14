import type { LineGradient, Point } from './ShapeBuilder.js'
import type { Rgba } from './styleLayers.js'
import type { VectorTileFeatureLike } from './tileProviders.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type PatternRectangle } from './types.js'

/** A line with a gradient is split so that each piece spans at most this much of its progress. */
const LINE_GRADIENT_STEP = 1 / 128

/** Where a tile sits in the world, for patterns that continue seamlessly across tiles. */
export interface TilePlacement {
  x: number
  y: number
  /** Map pixels per tile at the evaluated zoom. */
  tileSizePixels: number
}

/** Tile units per map pixel for a tile of level `z` drawn at `zoom`. */
export const tileUnitsPerPixel = (zoom: number, z: number): number => {
  return TILE_EXTENT / (TILE_SIZE_PIXELS * 2 ** (zoom - z))
}

export const scaleGeometry = (geometry: Point[][], factor: number): Point[][] => {
  if (factor === 1) return geometry

  return geometry.map(ring => ring.map(point => ({ x: point.x * factor, y: point.y * factor })))
}

const positiveModulo = (value: number, modulus: number): number => {
  return ((value % modulus) + modulus) % modulus
}

/**
 * A fill pattern's mapping for one tile: `pixelRatio` image pixels per map pixel, anchored to the world's
 * top-left corner so patterns continue across tiles. The tile's offset into the repeating image is reduced
 * here, in 64-bit, so 32-bit vertex coordinates stay small at any zoom.
 */
export const planePatternMapping = (rectangle: PatternRectangle, placement: TilePlacement, unitsPerPixel: number) => {
  const imagePixelsPerMapPixel = rectangle.pixelRatio
  const originX = positiveModulo(placement.x * placement.tileSizePixels * imagePixelsPerMapPixel, rectangle.width)
  const originY = positiveModulo(placement.y * placement.tileSizePixels * imagePixelsPerMapPixel, rectangle.height)

  return { kind: 'plane' as const, imagePixelsPerUnit: imagePixelsPerMapPixel / unitsPerPixel, originX, originY }
}

/** The length of a line, in its own units. */
const lineLength = (line: readonly Point[]): number => {
  let length = 0

  for (let index = 1; index < line.length; index++) length += Math.hypot(line[index]!.x - line[index - 1]!.x, line[index]!.y - line[index - 1]!.y)

  return length
}

/** The part of a gradient that one line of a tile draws: the whole feature's progress from `start` to `end`. */
export interface GradientSpan {
  start: number
  end: number
  ramp: readonly Rgba[]
  opacity: number
}

/**
 * A gradient along one line of a tile: the line runs from progress `start` to `end` of the whole feature (geojson-vt's
 * clip metrics), so its colours continue across tiles.
 */
export const lineGradientAlong = (line: readonly Point[], { start, end, ramp, opacity }: GradientSpan): LineGradient => {
  const length = lineLength(line)
  const span = end - start
  const last = ramp.length - 1

  return {
    colorAt: distance => {
      const progress = Math.min(Math.max(start + (length > 0 ? (span * distance) / length : 0), 0), 1)
      const [red, green, blue, alpha] = ramp[Math.round(progress * last)]!

      return [red, green, blue, Math.round(alpha * opacity)]
    },
    stepUnits: length / Math.max(1, Math.ceil(Math.abs(span) / LINE_GRADIENT_STEP)),
  }
}

/** The point halfway along a line. */
const lineMiddle = (line: readonly Point[]): Point => {
  let remaining = lineLength(line) / 2

  for (let index = 1; index < line.length; index++) {
    const start = line[index - 1]!
    const end = line[index]!
    const length = Math.hypot(end.x - start.x, end.y - start.y)

    if (remaining <= length && length > 0) {
      return { x: start.x + ((end.x - start.x) * remaining) / length, y: start.y + ((end.y - start.y) * remaining) / length }
    }

    remaining -= length
  }

  return line.at(-1)!
}

/** The centre of a ring's bounding box. */
const boxCentre = (ring: readonly Point[]): Point => {
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (const { x, y } of ring) {
    minimumX = Math.min(minimumX, x)
    minimumY = Math.min(minimumY, y)
    maximumX = Math.max(maximumX, x)
    maximumY = Math.max(maximumY, y)
  }

  return { x: (minimumX + maximumX) / 2, y: (minimumY + maximumY) / 2 }
}

/** Where a point-placed label goes: the point itself, the middle of a line, the centre of a polygon's box. */
export const representativePoint = (type: VectorTileFeatureLike['type'], geometry: Point[][]): Point | null => {
  const first = geometry[0]

  if (first === undefined || first.length === 0) return null

  if (type === 1) return first[0]!

  return type === 2 ? lineMiddle(first) : boxCentre(first)
}

/** Whether a point-placed label's anchor lies inside the tile: labels outside belong to a neighbouring tile. */
export const isInsideTile = (anchor: Point | null): anchor is Point => {
  return !(anchor === null || anchor.x < 0 || anchor.y < 0 || anchor.x >= TILE_EXTENT || anchor.y >= TILE_EXTENT)
}
