import { GLYPH_BUFFER, GLYPH_EDGE, type AtlasGlyph } from './glyphs.js'
import type { ShapedText, TextAnchor } from './labelTypes.js'
import type { Point } from './ShapeBuilder.js'
import type { Rgba } from './styleLayers.js'
import type { TextMesh } from './types.js'

/** An axis-aligned box in tile units. */
export interface Box {
  minimumX: number
  minimumY: number
  maximumX: number
  maximumY: number
}

/** Label boxes already placed in a tile, bucketed in a grid for fast overlap tests. */
export class CollisionGrid {
  protected readonly cells = new Map<number, Box[]>()
  protected readonly cellSize: number

  constructor(cellSize = 512) {
    this.cellSize = cellSize
  }

  overlaps(boxes: readonly Box[]): boolean {
    const { cells, cellSize } = this

    for (const box of boxes) {
      const fromX = Math.floor(box.minimumX / cellSize)
      const toX = Math.floor(box.maximumX / cellSize)
      const fromY = Math.floor(box.minimumY / cellSize)
      const toY = Math.floor(box.maximumY / cellSize)

      for (let x = fromX; x <= toX; x++) {
        for (let y = fromY; y <= toY; y++) {
          const cell = cells.get(cellKey(x, y))

          if (cell !== undefined && overlapsAny(box, cell)) return true
        }
      }
    }

    return false
  }

  insert(boxes: readonly Box[]): void {
    const { cells, cellSize } = this

    for (const box of boxes) {
      const fromX = Math.floor(box.minimumX / cellSize)
      const toX = Math.floor(box.maximumX / cellSize)
      const fromY = Math.floor(box.minimumY / cellSize)
      const toY = Math.floor(box.maximumY / cellSize)

      for (let x = fromX; x <= toX; x++) {
        for (let y = fromY; y <= toY; y++) {
          const key = cellKey(x, y)
          const cell = cells.get(key)

          if (cell === undefined) cells.set(key, [box])
          else cell.push(box)
        }
      }
    }
  }
}

/** The grid key of a cell: columns and rows from -1024. */
const cellKey = (x: number, y: number): number => {
  return (x + 1024) * 4096 + (y + 1024)
}

const intersects = (first: Box, second: Box): boolean => {
  return first.minimumX < second.maximumX && second.minimumX < first.maximumX && first.minimumY < second.maximumY && second.minimumY < first.maximumY
}

const overlapsAny = (box: Box, cell: readonly Box[]): boolean => {
  for (const other of cell) if (intersects(box, other)) return true

  return false
}

/** Colours of a label. */
export interface LabelPaint {
  color: Rgba
  haloColor: Rgba
  /** Halo width in pixels. */
  haloWidthPixels: number
}

/** A glyph quad ready to emit: four corners in tile units and its atlas rectangle. */
interface GlyphQuad {
  corners: [Point, Point, Point, Point]
  glyph: AtlasGlyph
}

/**
 * Places a shaped label at a point. `pixelsToUnits` converts 24 px font pixels (times the text scale) to
 * tile units. Returns the glyph quads and collision boxes, or null for an empty label.
 */
export const layoutPointLabel = (
  shaped: ShapedText,
  anchor: Point,
  pixelsToUnits: number,
  offset: Point,
  rotationRadians: number,
  paddingUnits: number,
): { quads: GlyphQuad[]; boxes: Box[] } => {
  const cosine = Math.cos(rotationRadians)
  const sine = Math.sin(rotationRadians)
  const transform = (x: number, y: number): Point => {
    const px = (x + offset.x) * pixelsToUnits
    const py = (y + offset.y) * pixelsToUnits

    return { x: anchor.x + px * cosine - py * sine, y: anchor.y + px * sine + py * cosine }
  }
  const quads = shaped.glyphs.map(({ glyph, x, y, scale, rotated }) => {
    const width = (glyph.width + GLYPH_BUFFER * 2) * scale
    const height = (glyph.height + GLYPH_BUFFER * 2) * scale
    // Corners in the bitmap's order (top-left, top-right, bottom-right, bottom-left); turned clockwise when rotated.
    const corners: GlyphQuad['corners'] =
      rotated === true
        ? [transform(x, y), transform(x, y + width), transform(x - height, y + width), transform(x - height, y)]
        : [transform(x, y), transform(x + width, y), transform(x + width, y + height), transform(x, y + height)]

    return { glyph, corners }
  })
  const corners = [
    transform(shaped.left, shaped.top),
    transform(shaped.right, shaped.top),
    transform(shaped.right, shaped.bottom),
    transform(shaped.left, shaped.bottom),
  ]
  const box = boundsOf(corners, paddingUnits)

  return { quads, boxes: [box] }
}

/** The glyph quads and collision boxes of one placement of a label. */
interface LabelPlacement {
  quads: GlyphQuad[]
  boxes: Box[]
}

/** The angle between two directions (radians), from 0 to π. */
const turnBetween = (angle: number, previousAngle: number): number => {
  const turn = Math.abs(angle - previousAngle)

  return turn > Math.PI ? Math.PI * 2 - turn : turn
}

/** Whether a label of `labelLength` centred at `anchorDistance` runs off a line of length `total`. */
const runsOffLine = (anchorDistance: number, labelLength: number, total: number): boolean => {
  return anchorDistance - labelLength / 2 < 0 || anchorDistance + labelLength / 2 > total
}

/** Whether an anchor lies outside the tile's square: neighbouring tiles would repeat its label. */
const outsideExtent = (anchor: Point, extent: number): boolean => {
  return anchor.x < 0 || anchor.y < 0 || anchor.x >= extent || anchor.y >= extent
}

/** Distance along a polyline and the points it passes. */
class Polyline {
  readonly points: readonly Point[]
  readonly distances: number[] = [0]
  constructor(points: readonly Point[]) {
    this.points = points
    for (let index = 1; index < points.length; index++) {
      const start = points[index - 1]!
      const end = points[index]!

      this.distances.push(this.distances[index - 1]! + Math.hypot(end.x - start.x, end.y - start.y))
    }
  }

  get length(): number {
    return this.distances.at(-1)!
  }

  /** Point and direction (radians) at a distance along the line. */
  at(distance: number): { point: Point; angle: number } {
    // The first segment ending at or past the distance (the last one past the end): a lower bound on the distances.
    const { distances } = this
    let index = 1
    let end = distances.length - 1

    while (index < end) {
      const middle = (index + end) >>> 1

      if (distances[middle]! < distance) index = middle + 1
      else end = middle
    }

    const segmentStart = this.points[index - 1]!
    const segmentEnd = this.points[index]!
    const segment = this.distances[index]! - this.distances[index - 1]!
    const fraction = segment > 0 ? (distance - this.distances[index - 1]!) / segment : 0

    return {
      point: { x: segmentStart.x + (segmentEnd.x - segmentStart.x) * fraction, y: segmentStart.y + (segmentEnd.y - segmentStart.y) * fraction },
      angle: Math.atan2(segmentEnd.y - segmentStart.y, segmentEnd.x - segmentStart.x),
    }
  }

  /** The stretch of the line within `windowUnits` of an anchor, with the anchor among its points. */
  windowAround(anchorDistance: number, windowUnits: number, anchor: Point): LineLabelPath {
    const line = this.points
    const from = Math.max(0, anchorDistance - windowUnits)
    const to = Math.min(this.length, anchorDistance + windowUnits)
    const points: Point[] = [this.at(from).point]

    for (let vertex = 1; vertex < line.length - 1; vertex++) {
      const distance = this.distances[vertex]!

      if (distance > from && distance < anchorDistance) points.push(line[vertex]!)
    }

    const anchorIndex = points.length

    points.push(anchor)
    for (let vertex = 1; vertex < line.length - 1; vertex++) {
      const distance = this.distances[vertex]!

      if (distance > anchorDistance && distance < to) points.push(line[vertex]!)
    }

    points.push(this.at(to).point)

    return { points, anchorIndex }
  }

  /** The glyph quads of a label centred at `center` along the line, or null where the line turns too sharply under it. */
  placeGlyphs(shaped: ShapedText, center: number, middle: number, options: LineLabelOptions): LabelPlacement | null {
    const { pixelsToUnits } = options
    const quads: GlyphQuad[] = []
    const boxes: Box[] = []
    let previousAngle: number | null = null

    for (const shapedGlyph of shaped.glyphs) {
      const { glyph, x, y, scale, centerX } = shapedGlyph
      const { point, angle } = this.at(center + (centerX - middle) * pixelsToUnits)

      if (previousAngle !== null && turnBetween(angle, previousAngle) > options.maximumAngleRadians) return null

      previousAngle = angle
      const cosine = Math.cos(angle)
      const sine = Math.sin(angle)
      const width = (glyph.width + GLYPH_BUFFER * 2) * scale
      const height = (glyph.height + GLYPH_BUFFER * 2) * scale
      // Glyph corners relative to its own advance centre on the baseline row, rotated onto the line.
      const transform = (glyphX: number, glyphY: number): Point => {
        const px = (glyphX - centerX) * pixelsToUnits
        const py = glyphY * pixelsToUnits

        return { x: point.x + px * cosine - py * sine, y: point.y + px * sine + py * cosine }
      }
      const corners: GlyphQuad['corners'] = [transform(x, y), transform(x + width, y), transform(x + width, y + height), transform(x, y + height)]

      quads.push({ glyph, corners })
      boxes.push(boundsOf(corners, options.paddingUnits))
    }

    return quads.length > 0 ? { quads, boxes } : null
  }
}

export interface LineLabelOptions {
  pixelsToUnits: number
  spacingUnits: number
  maximumAngleRadians: number
  keepUpright: boolean
  paddingUnits: number
  /** One label at the middle of the line instead of one every `spacingUnits`. */
  center: boolean
  /** Only anchors inside this square (tile units) are kept, so neighbouring tiles do not repeat labels. */
  extent: number
}

/** The stretch of a line a label facing the viewer is laid along: tile units, with the label's anchor among the points. */
export interface LineLabelPath {
  points: Point[]
  anchorIndex: number
}

export interface LineLabelPathOptions {
  spacingUnits: number
  /** One label at the middle of the line instead of one every `spacingUnits`. */
  center: boolean
  /** Only anchors inside this square (tile units) are kept, so neighbouring tiles do not repeat labels. */
  extent: number
  /** Line kept on each side of the anchor, in tile units: enough for the label at its largest. */
  windowUnits: number
}

/**
 * Where a line label goes along a line (the same anchors as `layoutLineLabels`), each with the stretch of line
 * around it: the main thread projects that stretch and lays the glyphs along it on the screen every frame.
 */
export const lineLabelPaths = (line: readonly Point[], labelLengthUnits: number, options: LineLabelPathOptions): LineLabelPath[] => {
  const path = new Polyline(line)
  const total = path.length

  if (labelLengthUnits <= 0 || total < labelLengthUnits) return []

  const count = options.center ? 1 : Math.max(1, Math.floor(total / Math.max(options.spacingUnits, labelLengthUnits)))
  const paths: LineLabelPath[] = []

  for (let index = 0; index < count; index++) {
    const anchorDistance = ((index + 0.5) * total) / count

    if (runsOffLine(anchorDistance, labelLengthUnits, total)) continue

    const anchor = path.at(anchorDistance).point

    if (outsideExtent(anchor, options.extent)) continue

    paths.push(path.windowAround(anchorDistance, options.windowUnits, anchor))
  }

  return paths
}

/** Candidate placements of a single-line label along a line, each a set of glyph quads and boxes. */
export const layoutLineLabels = (shaped: ShapedText, line: readonly Point[], options: LineLabelOptions): Array<{ quads: GlyphQuad[]; boxes: Box[] }> => {
  const forward = new Polyline(line)
  const total = forward.length
  const { pixelsToUnits } = options
  const labelLength = (shaped.right - shaped.left) * pixelsToUnits

  if (labelLength <= 0 || total < labelLength) return []

  const count = options.center ? 1 : Math.max(1, Math.floor(total / Math.max(options.spacingUnits, labelLength)))
  const results: Array<{ quads: GlyphQuad[]; boxes: Box[] }> = []
  // Built on the first label that would read upside down.
  let backward: Polyline | null = null
  const middle = (shaped.left + shaped.right) / 2

  for (let index = 0; index < count; index++) {
    const anchorDistance = ((index + 0.5) * total) / count

    if (runsOffLine(anchorDistance, labelLength, total)) continue

    const { point: anchor, angle: anchorAngle } = forward.at(anchorDistance)

    if (outsideExtent(anchor, options.extent)) continue

    const upsideDown = options.keepUpright && Math.cos(anchorAngle) < 0
    const path = upsideDown ? (backward ??= new Polyline([...line].reverse())) : forward
    const center = upsideDown ? total - anchorDistance : anchorDistance
    const placed = path.placeGlyphs(shaped, center, middle, options)

    if (placed !== null) results.push(placed)
  }

  return results
}

const boundsOf = (points: readonly Point[], padding: number): Box => {
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (const { x, y } of points) {
    minimumX = Math.min(minimumX, x)
    minimumY = Math.min(minimumY, y)
    maximumX = Math.max(maximumX, x)
    maximumY = Math.max(maximumY, y)
  }

  return { minimumX: minimumX - padding, minimumY: minimumY - padding, maximumX: maximumX + padding, maximumY: maximumY + padding }
}

/** Accumulates the text quads of one tile. */
export class TextBuilder {
  protected positions: number[] = []
  protected uvs: number[] = []
  protected colors: number[] = []
  protected haloColors: number[] = []
  protected haloEdges: number[] = []
  protected indices: number[] = []

  addLabel(quads: readonly GlyphQuad[], paint: LabelPaint, textScale: number): void {
    const haloEdge = paint.haloWidthPixels > 0 && paint.haloColor[3] > 0 ? Math.max(0.05, GLYPH_EDGE - paint.haloWidthPixels / (textScale * 8)) : GLYPH_EDGE
    const { positions, uvs, colors, haloColors, haloEdges } = this
    const [red, green, blue, alpha] = paint.color
    const [haloRed, haloGreen, haloBlue, haloAlpha] = paint.haloColor

    for (const { corners, glyph } of quads) {
      const first = positions.length / 2
      const left = glyph.x
      const top = glyph.y
      const right = left + (glyph.width + GLYPH_BUFFER * 2)
      const bottom = top + (glyph.height + GLYPH_BUFFER * 2)
      const [topLeft, topRight, bottomRight, bottomLeft] = corners

      positions.push(topLeft.x, topLeft.y, topRight.x, topRight.y, bottomRight.x, bottomRight.y, bottomLeft.x, bottomLeft.y)
      uvs.push(left, top, right, top, right, bottom, left, bottom)
      for (let corner = 0; corner < 4; corner++) {
        colors.push(red, green, blue, alpha)
        haloColors.push(haloRed, haloGreen, haloBlue, haloAlpha)
        haloEdges.push(haloEdge)
      }

      this.indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
    }
  }

  build(): TextMesh | null {
    if (this.indices.length === 0) return null

    return {
      positions: new Float32Array(this.positions),
      uvs: new Float32Array(this.uvs),
      colors: new Uint8Array(this.colors),
      haloColors: new Uint8Array(this.haloColors),
      haloEdges: new Float32Array(this.haloEdges),
      indices: new Uint32Array(this.indices),
    }
  }
}

/**
 * Where a label's box goes for each of its `text-variable-anchor` anchors, as (x, y) shifts from the box centred
 * on its anchor point, in the box's units: the anchor names the side of the text that touches the point ('left':
 * the text to its right), then moved by the anchor's offset. `box` is centred on the point.
 */
export const variableAnchorShifts = (box: Box, anchors: readonly TextAnchor[], offsetFor: (anchor: TextAnchor) => Point): number[] => {
  const shifts: number[] = []

  for (const anchor of anchors) {
    const x = anchor.endsWith('left') ? -box.minimumX : anchor.endsWith('right') ? -box.maximumX : -(box.minimumX + box.maximumX) / 2
    const y = anchor.startsWith('top') ? -box.minimumY : anchor.startsWith('bottom') ? -box.maximumY : -(box.minimumY + box.maximumY) / 2
    const offset = offsetFor(anchor)

    shifts.push(x + offset.x, y + offset.y)
  }

  return shifts
}

/** MapLibre's `text-radial-offset` for one anchor: the radius away from the point, split on a diagonal. */
export const radialAnchorOffset = (anchor: TextAnchor, radius: number): Point => {
  const diagonal = radius / Math.SQRT2
  let x = 0
  let y = 0

  if (anchor === 'top-left' || anchor === 'top-right') y = diagonal
  else if (anchor === 'bottom-left' || anchor === 'bottom-right') y = -diagonal
  else if (anchor === 'top') y = radius
  else if (anchor === 'bottom') y = -radius

  if (anchor === 'top-left' || anchor === 'bottom-left') x = diagonal
  else if (anchor === 'top-right' || anchor === 'bottom-right') x = -diagonal
  else if (anchor === 'left') x = radius
  else if (anchor === 'right') x = -radius

  return { x, y }
}

/** MapLibre's `text-offset` with variable anchors: its size, pointed away from the point along each anchor's sides. */
export const textOffsetForAnchor = (anchor: TextAnchor, offset: Point): Point => {
  const x = Math.abs(offset.x)
  const y = Math.abs(offset.y)

  return {
    x: anchor.endsWith('left') ? x : anchor.endsWith('right') ? -x : 0,
    y: anchor.startsWith('top') ? y : anchor.startsWith('bottom') ? -y : 0,
  }
}
