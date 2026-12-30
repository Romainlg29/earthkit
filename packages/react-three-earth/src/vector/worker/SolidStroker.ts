import type { Growable } from './Growable.js'
import type { FlatCoordinates } from './flatRings.js'

/** The most a point can add: the pair ending a segment, the pair starting the next one and a wedge's centre. */
const MAXIMUM_VERTICES_PER_POINT = 5
const NO_COORDINATES = new Float64Array(0)
/** Two triangles for a segment and one for a wedge. */
const MAXIMUM_INDICES_PER_POINT = 9

/**
 * Strokes solid lines with butt ends and mitred or bevelled corners: fill outlines and plain lines. It covers what
 * `ShapeBuilder.addStroke` covers, with no object per point and no trigonometry, and a ring closes onto its first pair.
 */
export class SolidStroker {
  protected readonly positions: Growable<Float32Array>
  protected readonly indices: Growable<Uint32Array>
  /** The x, y values to stroke; a point is named by the index of its x. Set it before `stroke`. */
  coordinates: FlatCoordinates = NO_COORDINATES
  protected halfWidth = 0
  /** A corner whose mitre is longer than this, in half widths, is bevelled. */
  protected longestMitre = 0
  /** Unit normals of the segments before and after the corner being added. */
  protected incomingX = 0
  protected incomingY = 0
  protected outgoingX = 0
  protected outgoingY = 0
  /** Set by `isMitred`: from the corner to the right end of its mitre, in half widths. */
  protected mitreX = 0
  protected mitreY = 0

  constructor(positions: Growable<Float32Array>, indices: Growable<Uint32Array>) {
    this.positions = positions
    this.indices = indices
  }

  /**
   * Strokes the line whose values run from `start` to `end` (after its last) in `coordinates`. Repeated points are skipped; a
   * closed ring repeats its first point at the end.
   * @hot
   */
  stroke(start: number, end: number, width: number, longestMitre: number): void {
    const { coordinates } = this
    const last = end - 2
    const second = this.distinctFrom(start, 2, end)

    if (second === -1) return

    const points = (end - start) / 2

    this.halfWidth = width / 2
    this.longestMitre = longestMitre
    this.positions.reserve(points * MAXIMUM_VERTICES_PER_POINT * 2)
    this.indices.reserve(points * MAXIMUM_INDICES_PER_POINT)
    this.turnTo(start, second)

    const startX = this.outgoingX
    const startY = this.outgoingY
    const isClosed = coordinates[start] === coordinates[last] && coordinates[start + 1] === coordinates[last + 1]

    if (isClosed) {
      this.turnTo(this.distinctFrom(last, -2, start - 2), last)
      this.turn(startX, startY)
    }

    const isMitredRing = isClosed && this.isMitred()
    const first = isMitredRing ? this.addPair(start, this.mitreX, this.mitreY) : this.addPair(start, startX, startY)
    const lastPair = this.strokeCorners(second, end, first)

    if (isMitredRing) {
      this.addQuad(lastPair, first)

      return
    }

    const ended = this.addPair(last, this.outgoingX, this.outgoingY)

    this.addQuad(lastPair, ended)
    if (!isClosed) return

    this.turn(startX, startY)
    this.addWedge(last, ended, first)
  }

  /**
   * Strokes up to the last corner, and answers the pair the last segment starts from; its normal stays the outgoing one.
   * @hot
   */
  protected strokeCorners(second: number, end: number, first: number): number {
    const { coordinates } = this
    let corner = second
    let pair = first

    for (let next = second + 2; next < end; next += 2) {
      if (coordinates[next] === coordinates[corner] && coordinates[next + 1] === coordinates[corner + 1]) continue

      this.turnTo(corner, next)
      pair = this.addCorner(corner, pair)
      corner = next
    }

    return pair
  }

  /**
   * The nearest point that differs from `from`, walking by `step` until `limit`; -1 without one.
   * @hot
   */
  protected distinctFrom(from: number, step: number, limit: number): number {
    const { coordinates } = this

    for (let other = from + step; other !== limit; other += step) {
      if (coordinates[other] !== coordinates[from] || coordinates[other + 1] !== coordinates[from + 1]) return other
    }

    return -1
  }

  /**
   * Makes the outgoing normal the incoming one, and the segment's the outgoing one (to its right in y-down tile space).
   * @hot
   */
  protected turnTo(from: number, to: number): void {
    const { coordinates } = this
    const dx = coordinates[to]! - coordinates[from]!
    const dy = coordinates[to + 1]! - coordinates[from + 1]!
    const length = Math.sqrt(dx * dx + dy * dy)

    this.turn(-dy / length, dx / length)
  }

  /** @hot */
  protected turn(normalX: number, normalY: number): void {
    this.incomingX = this.outgoingX
    this.incomingY = this.outgoingY
    this.outgoingX = normalX
    this.outgoingY = normalY
  }

  /**
   * Whether the corner between the two normals is mitred, setting its mitre when it is.
   * @hot
   */
  protected isMitred(): boolean {
    const bisectorX = this.incomingX + this.outgoingX
    const bisectorY = this.incomingY + this.outgoingY
    const bisectorLength = Math.sqrt(bisectorX * bisectorX + bisectorY * bisectorY)

    if (bisectorLength <= 1e-6) return false

    // Half the bisector is the cosine of half the turn: the mitre is that much longer than the band is wide.
    const length = 1 / (bisectorLength / 2)

    this.mitreX = (bisectorX / bisectorLength) * length
    this.mitreY = (bisectorY / bisectorLength) * length

    return length <= this.longestMitre
  }

  /**
   * Ends the segment arriving at a corner, and answers the pair the next one starts from.
   * @hot
   */
  protected addCorner(point: number, previous: number): number {
    if (this.isMitred()) {
      const mitred = this.addPair(point, this.mitreX, this.mitreY)

      this.addQuad(previous, mitred)

      return mitred
    }

    const ended = this.addPair(point, this.incomingX, this.incomingY)
    const started = this.addPair(point, this.outgoingX, this.outgoingY)

    this.addQuad(previous, ended)
    this.addWedge(point, ended, started)

    return started
  }

  /**
   * Fills a bevelled corner on its outer side, around the line's own point; the inner side is covered by both segments.
   * @hot
   */
  protected addWedge(point: number, ended: number, started: number): void {
    // The left of the band is outside when the line turns right
    const outer = this.outgoingY * this.incomingX - this.outgoingX * this.incomingY > 0 ? 0 : 1
    const center = this.positions.length / 2

    this.positions.push2(this.coordinates[point]!, this.coordinates[point + 1]!)
    this.indices.push3(center, ended + outer, started + outer)
  }

  /**
   * The band's left and right vertices at a point, along a direction in half widths; answers the left one's index.
   * @hot
   */
  protected addPair(point: number, directionX: number, directionY: number): number {
    const first = this.positions.length / 2
    const x = this.coordinates[point]!
    const y = this.coordinates[point + 1]!
    const acrossX = directionX * this.halfWidth
    const acrossY = directionY * this.halfWidth

    this.positions.push4(x - acrossX, y - acrossY, x + acrossX, y + acrossY)

    return first
  }

  /** @hot */
  protected addQuad(from: number, to: number): void {
    this.indices.push3(from, from + 1, to + 1)
    this.indices.push3(from, to + 1, to)
  }
}
