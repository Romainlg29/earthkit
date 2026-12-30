/** geojson-vt's stripe clipping of one ring or line (ISC, Mapbox): see THIRD_PARTY_NOTICES.md. */

import { KEEP } from './simplifyRing.js'

/** A clip's scratch is given back past this: one huge ring would otherwise hold it for the source's life. */
const MAXIMUM_KEPT_BYTES = 1 << 20
const INITIAL_VALUES = 768
const NO_VALUES = new Float64Array(0)

/** Clipped positions (x, y, weight), in slices: one per ring, one per piece of a line that leaves and returns. */
export class Slices {
  values = new Float64Array(INITIAL_VALUES)
  ends = new Uint32Array(16)
  /** Positions written, times three. */
  length = 0
  count = 0

  reset(): void {
    this.length = 0
    this.count = 0
  }

  /** Lets go of scratch grown past `MAXIMUM_KEPT_BYTES`. */
  release(): void {
    if (this.values.byteLength > MAXIMUM_KEPT_BYTES) this.values = new Float64Array(INITIAL_VALUES)
  }

  /** @hot */
  add(x: number, y: number, weight: number): void {
    const at = this.length

    if (at === this.values.length) this.grow()

    this.values[at] = x
    this.values[at + 1] = y
    this.values[at + 2] = weight
    this.length = at + 3
  }

  /** Grown as positions come: room for the whole ring up front would allocate for every tile of a long one. */
  protected grow(): void {
    const values = new Float64Array(this.values.length * 2)

    values.set(this.values)
    this.values = values
  }

  /** Points `into` at one slice, to read or clip again. */
  read(index: number, into: Span): Span {
    into.values = this.values
    into.start = index === 0 ? 0 : this.ends[index - 1]!
    into.end = this.ends[index]!
    into.shiftX = 0

    return into
  }

  /** Ends the current slice, unless it is empty. */
  close(): void {
    const start = this.count === 0 ? 0 : this.ends[this.count - 1]!

    if (this.length === start) return

    if (this.count === this.ends.length) {
      const ends = new Uint32Array(this.count * 2)

      ends.set(this.ends)
      this.ends = ends
    }

    this.ends[this.count++] = this.length
  }
}

/** One side of a tile: the band `[minimum, maximum]` on an axis (0 for x, 1 for y). */
export interface Band {
  axis: number
  minimum: number
  maximum: number
  isRounded: boolean
}

/** The positions from `start` to `end` (in triples) of `values`, shifted by `shiftX`. */
export interface Span {
  values: Int32Array | Float64Array
  start: number
  end: number
  shiftX: number
}

class RingClip {
  protected values: Span['values'] = NO_VALUES
  protected shiftX = 0
  protected band!: Band
  protected out!: Slices

  /** Appends the parts of the span inside the band to `out`: closed for a ring, split where a line leaves. */
  run(span: Span, band: Band, isPolygon: boolean, out: Slices): void {
    const { values, start, end, shiftX } = span

    this.values = values
    this.shiftX = shiftX
    this.band = band
    this.out = out
    const first = out.length

    for (let at = start; at < end - 3; at += 3) {
      if (this.segment(at) && !isPolygon) out.close()
    }

    const last = this.along(end - 3)

    if (last >= band.minimum && last <= band.maximum) out.add(this.x(end - 3), values[end - 2]!, values[end - 1]!)

    if (isPolygon) this.closeRing(first)

    out.close()
  }

  /** Lets go of the last ring read, which may be a scratch `Slices.release` means to free. */
  release(): void {
    this.values = NO_VALUES
  }

  protected x(at: number): number {
    return this.values[at]! + this.shiftX
  }

  protected along(at: number): number {
    return this.band.axis === 0 ? this.x(at) : this.values[at + 1]!
  }

  /**
   * Writes what one segment gives; true when it leaves the band.
   *
   * @hot
   */
  protected segment(at: number): boolean {
    const { minimum, maximum } = this.band
    const from = this.along(at)
    const to = this.along(at + 3)
    let left = false

    if (from < minimum) {
      if (to >= minimum) this.cross(at, minimum)
    } else if (from > maximum) {
      if (to <= maximum) this.cross(at, maximum)
    } else {
      this.out.add(this.x(at), this.values[at + 1]!, this.values[at + 2]!)
    }

    if (to < minimum && from >= minimum) {
      this.cross(at, minimum)
      left = true
    }

    if (to > maximum && from <= maximum) {
      this.cross(at, maximum)
      left = true
    }

    return left
  }

  /** The point where the segment at `at` meets the line `value` of the band's axis. */
  protected cross(at: number, value: number): void {
    const x = this.x(at)
    const y = this.values[at + 1]!
    const endX = this.x(at + 3)
    const endY = this.values[at + 4]!

    if (this.band.axis === 0) {
      const crossing = y + (endY - y) * ((value - x) / (endX - x))

      this.out.add(value, this.band.isRounded ? Math.floor(crossing + 0.5) : crossing, KEEP)
    } else {
      const crossing = x + (endX - x) * ((value - y) / (endY - y))

      this.out.add(this.band.isRounded ? Math.floor(crossing + 0.5) : crossing, value, KEEP)
    }
  }

  protected closeRing(first: number): void {
    const { values, length } = this.out

    if (length - first >= 6 && (values[length - 3] !== values[first] || values[length - 2] !== values[first + 1])) {
      this.out.add(values[first]!, values[first + 1]!, values[first + 2]!)
    }
  }
}

export const ringClip = new RingClip()
