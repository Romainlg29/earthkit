/** geojson-vt's stripe clipping of one ring or line (ISC, Mapbox): see THIRD_PARTY_NOTICES.md. */

import { isChordEnough, RUN_VALUES, type Runs } from './runBoxes.js'
import { KEEP } from './simplifyRing.js'

/** A clip's scratch is given back past this: one huge ring would otherwise hold it for the source's life. */
const MAXIMUM_KEPT_BYTES = 1 << 20
const INITIAL_VALUES = 768
const NO_VALUES = new Float64Array(0)

/** Clipped positions (x, y, weight), in slices: one per ring, one per piece of a line that leaves and returns. */
export class Slices {
  values = new Float64Array(INITIAL_VALUES)
  ends = new Uint32Array(16)
  /** Where each slice starts and ends along its line, when measured: a pair per slice. */
  metrics = new Float64Array(32)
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
    into.runs = null
    into.metricStart = this.metrics[index * 2]!
    into.metricEnd = this.metrics[index * 2 + 1]!

    return into
  }

  /** Ends the current slice, unless it is empty. */
  close(metricStart = 0, metricEnd = 0): void {
    const start = this.count === 0 ? 0 : this.ends[this.count - 1]!

    if (this.length === start) return

    if (this.count === this.ends.length) this.growSlices()

    this.metrics[this.count * 2] = metricStart
    this.metrics[this.count * 2 + 1] = metricEnd

    this.ends[this.count++] = this.length
  }

  protected growSlices(): void {
    const ends = new Uint32Array(this.count * 2)
    const metrics = new Float64Array(this.count * 4)

    ends.set(this.ends)
    metrics.set(this.metrics)
    this.ends = ends
    this.metrics = metrics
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
  /** Boxes over runs of a long ring's positions, so those a tile cannot see are passed over; null to read every one. */
  runs: Runs | null
  /** Whether the lengths along the line are kept, for line metrics. */
  isMeasured: boolean
  /** Where the span starts and ends along its line. */
  metricStart: number
  metricEnd: number
}

class RingClip {
  protected values: Span['values'] = NO_VALUES
  protected shiftX = 0
  protected band!: Band
  protected out!: Slices
  protected isMeasured = false
  /** Along the line: up to the current segment, its length, and where the current slice starts. */
  protected travelled = 0
  protected length = 0
  protected sliceStart = 0
  /** How far along the current segment the last crossing lies. */
  protected fraction = 0

  /** Appends the parts of the span inside the band to `out`: closed for a ring, split where a line leaves. */
  run(span: Span, band: Band, isPolygon: boolean, out: Slices): void {
    const { values, start, end, shiftX } = span

    this.values = values
    this.shiftX = shiftX
    this.band = band
    this.out = out
    this.isMeasured = span.isMeasured
    this.travelled = span.metricStart
    this.sliceStart = span.metricStart
    const first = out.length

    this.segments(span, isPolygon)

    if (isPolygon && (values[start] !== values[end - 3] || values[start + 1] !== values[end - 2])) {
      // Files leave rings open: without its closing segment, the clip would cut the corner between its ends
      this.segment(end - 3, start)
    } else {
      const last = this.along(end - 3)

      if (last >= band.minimum && last <= band.maximum) out.add(this.x(end - 3), values[end - 2]!, values[end - 1]!)
    }

    if (isPolygon) this.closeRing(first)

    out.close(this.sliceStart, this.travelled)
  }

  /** @hot */
  protected segments({ start, end, runs }: Span, isPolygon: boolean): void {
    let at = start

    while (at < end - 3) {
      const isSkipped = runs !== null && (at - start) % RUN_VALUES === 0 && isChordEnough(runs, (at - start) / RUN_VALUES)
      const next = isSkipped ? Math.min(at + RUN_VALUES, end - 3) : at + 3

      if (this.isMeasured) this.measure(at, next)

      if (this.segment(at, next) && !isPolygon) this.out.close(this.sliceStart, this.travelled + this.length * this.fraction)

      this.travelled += this.length
      at = next
    }
  }

  /** @hot */
  protected measure(at: number, next: number): void {
    const x = this.values[next]! - this.values[at]!
    const y = this.values[next + 1]! - this.values[at + 1]!

    this.length = Math.sqrt(x * x + y * y)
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
  protected segment(at: number, next: number): boolean {
    const { minimum, maximum } = this.band
    const from = this.along(at)
    const to = this.along(next)
    let left = false

    if (from < minimum) {
      if (to >= minimum) this.enter(at, next, minimum)
    } else if (from > maximum) {
      if (to <= maximum) this.enter(at, next, maximum)
    } else {
      this.out.add(this.x(at), this.values[at + 1]!, this.values[at + 2]!)
    }

    if (to < minimum && from >= minimum) {
      this.cross(at, next, minimum)
      left = true
    }

    if (to > maximum && from <= maximum) {
      this.cross(at, next, maximum)
      left = true
    }

    return left
  }

  protected enter(at: number, next: number, value: number): void {
    this.cross(at, next, value)
    this.sliceStart = this.travelled + this.length * this.fraction
  }

  /** The point where the segment from `at` to `next` meets the line `value` of the band's axis. */
  protected cross(at: number, next: number, value: number): void {
    const x = this.x(at)
    const y = this.values[at + 1]!
    const endX = this.x(next)
    const endY = this.values[next + 1]!

    if (this.band.axis === 0) {
      this.fraction = (value - x) / (endX - x)

      const crossing = y + (endY - y) * this.fraction

      this.out.add(value, this.band.isRounded ? Math.floor(crossing + 0.5) : crossing, KEEP)
    } else {
      this.fraction = (value - y) / (endY - y)

      const crossing = x + (endX - x) * this.fraction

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
