import earcut from 'earcut'

import { Growable } from './Growable.js'
import { cumulativeDistances, flattenPolygon, removeDuplicatePoints, segmentNormals, splitIntoDashes, subdivideLine } from './lineGeometry.js'
import { SolidStroker } from './SolidStroker.js'
import type { Rgba } from './styleLayers.js'
import type { DrawGroup, PatternRectangle, ShapeMesh } from './types.js'

export interface Point {
  x: number
  y: number
}

export type LineCap = 'butt' | 'round' | 'square'
/** Which edges of a stroked band fade with `line-blur`: both, or only the outer one of a casing's side. */
type FadingEdges = 'both' | 'left' | 'right'
export type LineJoin = 'miter' | 'bevel' | 'round'

export interface LineStyle {
  /** Full width, in tile units. */
  width: number
  /** Signed offset of the line's centre to the right of its direction, in tile units. Default: 0. */
  offset?: number
  /** Gap in the middle of the line (two lines of `width` either side), in tile units. Default: 0. */
  gapWidth?: number
  cap?: LineCap
  join?: LineJoin
  /** Miter length limit, in multiples of the width, beyond which a miter becomes a bevel. Default: 2. */
  miterLimit?: number
  /** Width of the fade at each edge (`line-blur`), in tile units. Default: 0 (sharp). */
  blurWidth?: number
  /** Alternating dash and gap lengths in tile units. Empty or undefined: solid. */
  dashes?: readonly number[]
  /**
   * Colours the line along its length (`line-gradient`) instead of with the current colour: the line is split into
   * pieces at most `stepUnits` long, and each vertex takes the colour at its distance from the line's start.
   */
  gradient?: LineGradient
}

/** A colour along a line, by distance from its start in tile units. */
export interface LineGradient {
  colorAt(distance: number): Rgba
  /** The longest piece between two colour samples, in tile units. */
  stepUnits: number
}

/**
 * How shapes added after `setPattern` map onto the repeated image, in image pixels. `plane`: fills, at a fixed
 * scale in tile space, with the image pixel at the tile's top-left corner given (for seamless tiles). `line`:
 * along the line and across its width, the image stretched so its height spans the line's width.
 */
export type PatternMapping = { kind: 'plane'; imagePixelsPerUnit: number; originX: number; originY: number } | { kind: 'line' }

/** What `addStroke` carries from one point of the line to the next. */
interface StrokeState {
  leftEdge: number
  rightEdge: number
  join: LineJoin
  miterLimit: number
  cap: LineCap
  /** Distance along the line at each point, for a line pattern; null without one. */
  distances: number[] | null
  previousLeft: number
  previousRight: number
}

const LINE_PATTERN_MAPPING: PatternMapping = { kind: 'line' }

/** Bevelled and round joins still mitre a turn this slight, where the mitre is no longer than this. */
const BEVELLED_MITRE_LIMIT = 1.05
/** Segments per half turn for round caps, joins and circles. */
const ROUND_SEGMENTS = 8
/** Cosines and sines of the rim points of a circle (`addCircle`), counter-clockwise from +x. */
const CIRCLE_SEGMENTS = ROUND_SEGMENTS * 2
const CIRCLE_COSINES = new Float64Array(CIRCLE_SEGMENTS)
const CIRCLE_SINES = new Float64Array(CIRCLE_SEGMENTS)

for (let index = 0; index < CIRCLE_SEGMENTS; index++) {
  const angle = (index / CIRCLE_SEGMENTS) * Math.PI * 2

  CIRCLE_COSINES[index] = Math.cos(angle)
  CIRCLE_SINES[index] = Math.sin(angle)
}

/**
 * Accumulates the fill, line and circle triangles of one tile, in draw order, with one colour per vertex.
 * Draw groups record which index ranges belong to which group of style layers.
 */
export class ShapeBuilder {
  protected readonly positions = new Growable(size => new Float32Array(size))
  protected readonly colors = new Growable(size => new Uint8Array(size))
  protected readonly indices = new Growable(size => new Uint32Array(size))
  protected readonly solidStroker = new SolidStroker(this.positions, this.indices)
  protected readonly groups: DrawGroup[] = []
  protected color: Rgba = [0, 0, 0, 0]
  /** Created by the first non-zero colour slot; earlier vertices get slot 0. */
  protected colorSlots: Growable<Float32Array> | null = null
  protected colorSlot = 0
  /** Created on the first pattern, then filled for every vertex (zero rectangle: coloured, not patterned). */
  protected patternRectangles: Growable<Uint16Array> | null = null
  protected patternCoordinates: Growable<Float32Array> | null = null
  protected pattern: { rectangle: PatternRectangle; mapping: PatternMapping } | null = null
  /**
   * Created by the first blurred shape, then filled for every vertex: where the vertex sits across its shape (-1 and 1
   * at a line band's edges, 0 at its middle; 0 at a circle's centre, 1 on its rim) and the blur as a share of the
   * shape's half width (0: sharp).
   */
  protected edges: Growable<Float32Array> | null = null
  protected blurShare = 0
  /** The band being stroked: signed distances of its edges right of the line, and which of them fade. */
  protected band: { left: number; right: number; fadingEdges: FadingEdges } = { left: -1, right: 1, fadingEdges: 'both' }
  /** The local frame of the line being stroked with a pattern: image coordinates follow it. */
  protected lineFrame = { originX: 0, originY: 0, directionX: 1, directionY: 0, distance: 0, left: 0, right: 1, acrossScale: 1 }
  /** The stroke being added: its edges' across positions, its joins, and the last pair of band vertices (-1: none). */
  protected stroke: StrokeState = {
    leftEdge: 0,
    rightEdge: 0,
    join: 'miter',
    miterLimit: 2,
    cap: 'butt',
    distances: null,
    previousLeft: -1,
    previousRight: -1,
  }

  get vertexCount(): number {
    return this.positions.length / 2
  }

  /** Starts or continues the draw group of the layers about to be added. */
  setGroup(group: number): void {
    const last = this.groups.at(-1)

    if (last?.group === group) return

    if (last !== undefined) last.count = this.indices.length - last.start

    this.groups.push({ group, start: this.indices.length, count: 0 })
  }

  /** The colour of the vertices about to be added; resets the colour slot to none. */
  setColor(color: Rgba): void {
    this.color = color
    this.colorSlot = 0
  }

  /**
   * A feature colour slot for the vertices about to be added (after `setColor`, whose colour stays as a fallback):
   * the shader reads the colour from the slot table, so a feature-state change only redraws.
   */
  setColorSlot(slot: number): void {
    this.colorSlot = slot
    if (slot !== 0 && this.colorSlots === null) {
      this.colorSlots = new Growable(size => new Float32Array(size))
      this.colorSlots.reserve(this.vertexCount)
      this.colorSlots.length = this.vertexCount
    }
  }

  /**
   * Draws the shapes added next with a pattern image (null: with the colour again). The colour's alpha stays
   * the pattern's opacity.
   */
  setPattern(rectangle: PatternRectangle | null, mapping: PatternMapping = LINE_PATTERN_MAPPING): void {
    if (rectangle === null) {
      this.pattern = null

      return
    }

    if (this.patternRectangles === null) {
      const count = this.vertexCount

      this.patternRectangles = new Growable(size => new Uint16Array(size))
      this.patternCoordinates = new Growable(size => new Float32Array(size))
      this.patternRectangles.reserve(count * 4)
      this.patternCoordinates!.reserve(count * 2)
      this.patternRectangles.length = count * 4 // zero-filled: coloured
      this.patternCoordinates!.length = count * 2
    }

    this.pattern = { rectangle, mapping }
  }

  /** Adds polygons: each is an outer ring followed by its holes. */
  addPolygons(polygons: readonly (readonly (readonly Point[])[])[]): void {
    for (const polygon of polygons) {
      const coordinates: number[] = []
      const holes: number[] = []

      flattenPolygon(polygon, coordinates, holes)
      if (coordinates.length < 6) continue

      const first = this.vertexCount

      for (let index = 0; index < coordinates.length; index += 2) this.addVertex(coordinates[index]!, coordinates[index + 1]!)

      const triangles = earcut(coordinates, holes)

      for (let index = 0; index < triangles.length; index += 3) {
        this.indices.push3(first + triangles[index]!, first + triangles[index + 1]!, first + triangles[index + 2]!)
      }
    }
  }

  /** Adds a filled circle, fading over `blurShare` of its radius towards the rim (`circle-blur`). */
  addCircle(center: Point, radius: number, blurShare = 0): void {
    this.useBlur(blurShare)
    const segments = CIRCLE_SEGMENTS
    const first = this.addVertex(center.x, center.y, 0)

    for (let index = 0; index < segments; index++) this.addVertex(center.x + CIRCLE_COSINES[index]! * radius, center.y + CIRCLE_SINES[index]! * radius, 1)

    for (let index = 0; index < segments; index++) this.indices.push3(first, first + 1 + index, first + 1 + ((index + 1) % segments))

    this.useBlur(0)
  }

  /**
   * The across position of a point this far right of the line, in the band being stroked: -1 and 1 at fading edges, 0
   * at a sharp edge (or at the middle when both fade).
   */
  protected edgeAt(distance: number): number {
    const { left, right, fadingEdges } = this.band

    if (fadingEdges === 'right') return (distance - left) / (right - left)

    if (fadingEdges === 'left') return (distance - right) / (right - left)

    return (distance - (left + right) / 2) / ((right - left) / 2)
  }

  /** The blur of the vertices about to be added, as a share of their shape's half width; creates the edges on first use. */
  protected useBlur(share: number): void {
    this.blurShare = share > 0 && Number.isFinite(share) ? share : 0
    if (this.blurShare > 0 && this.edges === null) {
      this.edges = new Growable(size => new Float32Array(size))
      this.edges.reserve(this.vertexCount * 2)
      this.edges.length = this.vertexCount * 2 // zero-filled: sharp
    }
  }

  /** Adds a stroked polyline. Closed rings repeat their first point at the end. */
  addLine(points: readonly Point[], style: LineStyle): void {
    if (this.isSolidStroke(style)) {
      this.addSolidLine(points, style)

      return
    }

    let line = removeDuplicatePoints(points)

    if (line.length < 2 || style.width <= 0) return

    if (style.gradient !== undefined) line = subdivideLine(line, style.gradient.stepUnits)

    const pieces = style.dashes !== undefined && style.dashes.length >= 2 && style.gradient === undefined ? splitIntoDashes(line, style.dashes) : [line]

    for (const dash of pieces) {
      // The undashed line is free of repeated points already (a gradient's subdivision may add some).
      this.addDash(dash, dash === line && style.gradient === undefined ? line : removeDuplicatePoints(dash), style)
    }
  }

  /** Whether a line is one the solid stroker draws, in a tile without patterns or blurred shapes so far. */
  protected isSolidStroke({ gradient, dashes, offset = 0, gapWidth = 0, blurWidth = 0, cap = 'butt', join }: LineStyle): boolean {
    if (this.patternRectangles !== null || this.edges !== null || gradient !== undefined || (dashes !== undefined && dashes.length >= 2)) return false

    return offset === 0 && gapWidth <= 0 && blurWidth <= 0 && cap === 'butt' && join !== 'round'
  }

  protected addSolidLine(points: readonly Point[], { width, join = 'miter', miterLimit = 2 }: LineStyle): void {
    if (points.length < 2 || width <= 0) return

    const first = this.vertexCount

    this.solidStroker.stroke(points, width, join === 'miter' ? miterLimit : BEVELLED_MITRE_LIMIT)
    this.colorFrom(first)
  }

  /** Gives the current colour and slot to the vertices from this one on, whose positions are already in. */
  protected colorFrom(first: number): void {
    const [red, green, blue, alpha] = this.color
    const { colorSlots, colorSlot, vertexCount } = this

    this.colors.reserve((vertexCount - first) * 4)
    for (let vertex = first; vertex < vertexCount; vertex++) this.colors.push4(red, green, blue, alpha)

    if (colorSlots === null) return

    for (let vertex = first; vertex < vertexCount; vertex++) colorSlots.push1(colorSlot)
  }

  /** Strokes one dash (`piece`: the dash without repeated points), or draws it as a dot when it has no length. */
  protected addDash(dash: readonly Point[], piece: readonly Point[], style: LineStyle): void {
    const offset = style.offset ?? 0
    const gap = style.gapWidth ?? 0

    if (piece.length < 2) {
      // A zero-length dash (`line-dasharray: [0, 2]` with round caps) is a dot.
      if (piece.length === 1 && dash.length >= 2 && style.cap === 'round') {
        this.addCircle(piece[0]!, style.width / 2, ((style.blurWidth ?? 0) * 2) / style.width)
      }

      return
    }

    if (gap > 0) {
      // A casing's two sides fade only at their outer edges; the edges along the gap stay sharp.
      this.setBand(offset + gap / 2, offset + gap / 2 + style.width, 'right')
      this.addStroke(piece, style)
      this.setBand(offset - gap / 2 - style.width, offset - gap / 2, 'left')
    } else {
      this.setBand(offset - style.width / 2, offset + style.width / 2, 'both')
    }

    this.addStroke(piece, style)
  }

  /** The band `addStroke` strokes next: signed distances right of the line (`left < right`), and which edges fade. */
  protected setBand(left: number, right: number, fadingEdges: FadingEdges): void {
    this.band.left = left
    this.band.right = right
    this.band.fadingEdges = fadingEdges
  }

  build(): ShapeMesh | null {
    if (this.indices.length === 0) return null

    const last = this.groups.at(-1)

    if (last !== undefined) last.count = this.indices.length - last.start

    return {
      positions: this.positions.toArray(),
      colors: this.colors.toArray(),
      colorSlots: this.colorSlots?.toArray() ?? null,
      indices: this.indices.toArray(),
      groups: this.groups.filter(group => group.count > 0),
      patterns: this.patternRectangles?.toArray() ?? null,
      patternCoordinates: this.patternCoordinates?.toArray() ?? null,
      edges: this.edges?.toArray() ?? null,
    }
  }

  /** Adds a vertex; `edge` is where it sits across its shape (see `edges`), read only by blurred shapes. */
  protected addVertex(x: number, y: number, edge = 0): number {
    const color = this.color

    this.positions.push2(x, y)
    this.colors.push4(color[0], color[1], color[2], color[3])
    this.colorSlots?.push1(this.colorSlot)
    this.edges?.push2(edge, this.blurShare)
    if (this.patternRectangles !== null) this.addPatternVertex(x, y)

    return this.vertexCount - 1
  }

  protected addPatternVertex(x: number, y: number): void {
    const pattern = this.pattern

    if (pattern === null) {
      this.patternRectangles!.push4(0, 0, 0, 0)
      this.patternCoordinates!.push2(0, 0)

      return
    }

    const { rectangle, mapping } = pattern

    this.patternRectangles!.push4(rectangle.x, rectangle.y, rectangle.width, rectangle.height)
    if (mapping.kind === 'plane') {
      this.patternCoordinates!.push2(mapping.originX + x * mapping.imagePixelsPerUnit, mapping.originY + y * mapping.imagePixelsPerUnit)

      return
    }

    // Along the line from its start, and across from its left edge, in image pixels (height = line width).
    const frame = this.lineFrame
    const dx = x - frame.originX
    const dy = y - frame.originY
    const along = frame.distance + dx * frame.directionX + dy * frame.directionY
    const across = (dx * -frame.directionY + dy * frame.directionX) / frame.acrossScale
    const imagePixelsPerUnit = rectangle.height / (frame.right - frame.left)

    this.patternCoordinates!.push2(along * imagePixelsPerUnit, (across - frame.left) * imagePixelsPerUnit)
  }

  /**
   * Sets the frame line vertices added next map through, for a line pattern: an origin on the line, its normal there,
   * and the distance so far (`index` into the stroke's distances). Nothing without a line pattern.
   */
  protected setLineFrame(origin: Point, normalX: number, normalY: number, index: number): void {
    const distances = this.stroke.distances

    if (distances === null) return

    const frame = this.lineFrame

    frame.originX = origin.x
    frame.originY = origin.y
    // Normals point right of the direction in y-down space: direction = (normal.y, -normal.x).
    frame.directionX = normalY
    frame.directionY = -normalX
    frame.distance = distances[index]!
    frame.acrossScale = 1
  }

  /**
   * Strokes the band set by `setBand` along the line. Joins are mitred where the miter stays within the limit,
   * beveled or rounded otherwise.
   */
  protected addStroke(line: readonly Point[], style: LineStyle): void {
    const along = this.beginStroke(line, style)
    const gradient = style.gradient
    const closed = line.length > 2 && line[0]!.x === line.at(-1)!.x && line[0]!.y === line.at(-1)!.y
    const count = line.length
    const normals = segmentNormals(line)

    for (let index = 0; index < count; index++) {
      if (gradient !== undefined) this.color = gradient.colorAt(along![index]!)

      this.addStrokePoint(line, normals, index, closed)
    }

    this.useBlur(0)
  }

  /** The stroke at a point of the line: a cap at an open end, a join elsewhere. */
  protected addStrokePoint(line: readonly Point[], normals: readonly Point[], index: number, closed: boolean): void {
    const count = line.length
    const incoming = index > 0 ? normals[index - 1]! : closed ? normals[count - 2]! : null
    const outgoing = index < count - 1 ? normals[index]! : closed ? normals[0]! : null

    if (incoming === null || outgoing === null) this.addStrokeEnd(line[index]!, index, (incoming ?? outgoing)!, incoming === null)
    else this.addStrokeJoin(line[index]!, index, incoming, outgoing)
  }

  /** Readies the stroke state for a line; answers the distance along it at each point when a pattern or gradient needs it. */
  protected beginStroke(line: readonly Point[], style: LineStyle): number[] | null {
    const { left, right, fadingEdges } = this.band
    const stroke = this.stroke

    // One fading edge: the across position runs over the whole width, so the blur is a share of it.
    this.useBlur((style.blurWidth ?? 0) / (fadingEdges === 'both' ? (right - left) / 2 : right - left))
    stroke.leftEdge = this.edgeAt(left)
    stroke.rightEdge = this.edgeAt(right)
    stroke.join = style.join ?? 'miter'
    stroke.miterLimit = style.miterLimit ?? 2
    stroke.cap = style.cap ?? 'butt'
    stroke.previousLeft = -1
    stroke.previousRight = -1

    // Distance along the line at each point, for patterns and gradients.
    const patterned = this.pattern?.mapping.kind === 'line'
    const along = patterned || style.gradient !== undefined ? cumulativeDistances(line) : null

    stroke.distances = patterned ? along : null
    if (patterned) {
      this.lineFrame.left = left
      this.lineFrame.right = right
    }

    return along
  }

  /** The band's two vertices at `point`, along (directionX, directionY), joined to the pair before when `connect`. */
  protected addBandPair(point: Point, directionX: number, directionY: number, connect: boolean): void {
    const { left, right } = this.band
    const stroke = this.stroke
    const leftVertex = this.addVertex(point.x + directionX * left, point.y + directionY * left, stroke.leftEdge)
    const rightVertex = this.addVertex(point.x + directionX * right, point.y + directionY * right, stroke.rightEdge)

    if (connect && stroke.previousLeft !== -1) this.addQuad(stroke.previousLeft, stroke.previousRight, leftVertex, rightVertex)

    stroke.previousLeft = leftVertex
    stroke.previousRight = rightVertex
  }

  protected addStrokeEnd(point: Point, index: number, normal: Point, isStart: boolean): void {
    this.setLineFrame(point, normal.x, normal.y, index)
    this.addBandPair(point, normal.x, normal.y, true)
    this.addCap(point, normal, this.stroke.cap, isStart)
  }

  protected addStrokeJoin(point: Point, index: number, incoming: Point, outgoing: Point): void {
    const { join, miterLimit } = this.stroke
    // Miter direction: the bisector of the two normals, scaled so the band keeps its width.
    const bisectorX = incoming.x + outgoing.x
    const bisectorY = incoming.y + outgoing.y
    const bisectorLength = Math.sqrt(bisectorX * bisectorX + bisectorY * bisectorY)
    const cosine = bisectorLength / 2 // cos of half the turn angle
    const miterScale = bisectorLength > 1e-6 ? 1 / cosine : Infinity

    if (join === 'miter' ? miterScale <= miterLimit : miterScale <= BEVELLED_MITRE_LIMIT) {
      // The mitre points along the normals' bisector: the frame of the mean direction, stretched by the mitre.
      this.setLineFrame(point, bisectorX / bisectorLength, bisectorY / bisectorLength, index)
      this.lineFrame.acrossScale = miterScale
      this.addBandPair(point, (bisectorX / bisectorLength) * miterScale, (bisectorY / bisectorLength) * miterScale, true)

      return
    }

    // Bevel or round: end the incoming segment, start the outgoing one, and fill the wedge between them on
    // the outer side only (the inner side is covered by both segments), around the line's own vertex.
    this.setLineFrame(point, incoming.x, incoming.y, index)
    this.addBandPair(point, incoming.x, incoming.y, true)
    this.setLineFrame(point, outgoing.x, outgoing.y, index)
    this.addBandPair(point, outgoing.x, outgoing.y, false)
    this.addJoinWedge(point, incoming, outgoing, join === 'round')
  }

  protected addQuad(fromLeft: number, fromRight: number, toLeft: number, toRight: number): void {
    this.indices.push3(fromLeft, fromRight, toRight)
    this.indices.push3(fromLeft, toRight, toLeft)
  }

  /** A round or square cap at a line end of the band being stroked; `isStart` caps point backwards. */
  protected addCap(point: Point, normal: Point, cap: LineCap, isStart: boolean): void {
    if (cap === 'butt') return

    const center = (this.band.left + this.band.right) / 2
    const halfWidth = (this.band.right - this.band.left) / 2

    const direction = isStart ? { x: -normal.y, y: normal.x } : { x: normal.y, y: -normal.x } // along the line, outwards
    const base = { x: point.x + normal.x * center, y: point.y + normal.y * center }

    if (cap === 'square') {
      const leftEdge = this.edgeAt(center - halfWidth)
      const rightEdge = this.edgeAt(center + halfWidth)
      const baseLeft = this.addVertex(base.x - normal.x * halfWidth, base.y - normal.y * halfWidth, leftEdge)
      const baseRight = this.addVertex(base.x + normal.x * halfWidth, base.y + normal.y * halfWidth, rightEdge)
      const tipRight = this.addVertex(
        base.x + normal.x * halfWidth + direction.x * halfWidth,
        base.y + normal.y * halfWidth + direction.y * halfWidth,
        rightEdge,
      )
      const tipLeft = this.addVertex(base.x - normal.x * halfWidth + direction.x * halfWidth, base.y - normal.y * halfWidth + direction.y * halfWidth, leftEdge)

      this.indices.push3(baseLeft, baseRight, tipRight)
      this.indices.push3(baseLeft, tipRight, tipLeft)

      return
    }

    // Fades radially from the band's middle (a casing side's round cap fades all round, as its outer edge does).
    const pivot = this.addVertex(base.x, base.y, this.edgeAt(center))
    const start = Math.atan2(normal.y, normal.x)
    const sweep = isStart ? Math.PI : -Math.PI
    let previous = this.addVertex(base.x + normal.x * halfWidth, base.y + normal.y * halfWidth, 1)

    for (let step = 1; step <= ROUND_SEGMENTS; step++) {
      const angle = start + (sweep * step) / ROUND_SEGMENTS
      const next = this.addVertex(base.x + Math.cos(angle) * halfWidth, base.y + Math.sin(angle) * halfWidth, 1)

      this.indices.push3(pivot, previous, next)
      previous = next
    }
  }

  /**
   * Fills a join's outer wedge: the part of the band [left, right] on the side away from the turn, swept from
   * the incoming normal to the outgoing one around the vertex, as a bevel (one quad) or round (an arc).
   */
  protected addJoinWedge(point: Point, incoming: Point, outgoing: Point, round: boolean): void {
    const { left, right } = this.band
    // The line turns towards +normal when the outgoing direction leans that way; the outer side is then -normal.
    const outgoingDirection = { x: outgoing.y, y: -outgoing.x }
    const side = outgoingDirection.x * incoming.x + outgoingDirection.y * incoming.y > 0 ? -1 : 1
    const outerRadius = Math.max(side * left, side * right)

    if (outerRadius <= 0) return

    const innerRadius = Math.max(0, Math.min(side * left, side * right))
    const from = Math.atan2(incoming.y * side, incoming.x * side)
    let turn = Math.atan2(outgoing.y * side, outgoing.x * side) - from

    if (turn > Math.PI) turn -= Math.PI * 2

    if (turn < -Math.PI) turn += Math.PI * 2

    const steps = round ? Math.max(1, Math.ceil((Math.abs(turn) / Math.PI) * ROUND_SEGMENTS)) : 1
    let previousInner = this.addRingVertex(point, side * innerRadius, from)
    let previousOuter = this.addRingVertex(point, side * outerRadius, from)

    for (let step = 1; step <= steps; step++) {
      const angle = from + (turn * step) / steps
      const inner = this.addRingVertex(point, side * innerRadius, angle)
      const outer = this.addRingVertex(point, side * outerRadius, angle)

      this.indices.push3(previousInner, previousOuter, outer)
      if (innerRadius > 0) this.indices.push3(previousInner, outer, inner)

      previousInner = inner
      previousOuter = outer
    }
  }

  /** A vertex of a join's wedge: `distance` right of the line (signed), at `angle` around its vertex. */
  protected addRingVertex(point: Point, distance: number, angle: number): number {
    const radius = Math.abs(distance)

    return this.addVertex(point.x + Math.cos(angle) * radius, point.y + Math.sin(angle) * radius, this.edgeAt(distance))
  }
}

export { splitIntoDashes } from './lineGeometry.js'
