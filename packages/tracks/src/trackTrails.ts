import { GeographicLines, type GeographicLine, type GeographicLineVertex, type GeographicLinesOptions } from '@earthkit/globe'
import type { PluginFrame } from '@earthkit/globe/plugin'
import { Color, type ColorRepresentation } from 'three'

import type { Track, TrackState } from './Track.js'

/** The trail each object leaves behind. */
export interface TrackTrailOptions {
  /** How far back it reaches, in seconds of the clock. */
  seconds: number
  /** Default: 2. */
  widthPixels?: number
  /** Default: the object's own colour. */
  color?: ColorRepresentation
  /** Default: 0.9. */
  opacity?: number
  /** Fades it out towards its old end. Default: true. */
  fade?: boolean
  /** How many pieces it is made of: more follow tight turns better, and cost more. Default: 48. */
  segments?: number
}

/** Seconds the values may drift from their base before they are taken from a new one: float32 holds 8 ms there. */
const MAXIMUM_OFFSET_SECONDS = 100_000

/** One object's trail: its line, and the times its vertices reach. @internal */
export interface Trail {
  line: GeographicLine
  /** The time of its last vertex, a little ahead of the clock; NaN before the first. */
  headSeconds: number
  /** Added to the track's heights. */
  heightMeters: number
}

const vertex: GeographicLineVertex = { longitudeDegrees: 0, latitudeDegrees: 0, heightMeters: 0, value: 0 }
const color = new Color()

/**
 * The trails of a `Tracks`: each a line of the track's own places at regular times, so it is right after a jump in time
 * and when playing backwards. The end lies ahead of the object, cut in the shader at the clock's time.
 *
 * @internal
 */
export class TrackTrails {
  readonly lines: GeographicLines
  protected readonly segments: number
  protected baseSeconds = Number.NaN
  /** The values start from a new base in this frame, so every trail is laid again. */
  protected rebased = false

  constructor(
    readonly options: TrackTrailOptions,
    lines: GeographicLinesOptions = {},
  ) {
    const { seconds, segments = 48 } = options

    if (!(seconds > 0)) throw new Error(`Tracks: trail.seconds must be more than 0, got ${seconds}.`)

    if (!Number.isInteger(segments) || segments < 2) throw new Error(`Tracks: trail.segments must be a whole number of 2 or more, got ${segments}.`)

    this.segments = segments
    this.lines = new GeographicLines({ opacity: options.opacity ?? 0.9, fadeWindow: options.fade ?? true, ...lines })
  }

  /** Seconds between two vertices. */
  get stepSeconds(): number {
    return this.options.seconds / this.segments
  }

  add(objectColor: ColorRepresentation): Trail {
    // The vertices ahead of the clock and just out of the window need room too.
    const line = this.lines.addLine(this.segments + 4)
    const trail = { line, headSeconds: Number.NaN, heightMeters: 0 }

    line.pen.widthPixels = this.options.widthPixels ?? 2
    this.setColor(trail, objectColor)

    return trail
  }

  /** The colour of the vertices to come; the trail is laid again. */
  setColor(trail: Trail, objectColor: ColorRepresentation): void {
    color.set(this.options.color ?? objectColor)
    trail.line.pen.color = [color.r, color.g, color.b]
    trail.headSeconds = Number.NaN
  }

  remove(trail: Trail): void {
    this.lines.removeLine(trail.line)
  }

  /** Moves the window to the clock's time: before the frame's `extend`s. @hot */
  begin(nowSeconds: number): void {
    this.rebased = !(Math.abs(nowSeconds - this.baseSeconds) <= MAXIMUM_OFFSET_SECONDS)

    if (this.rebased) this.baseSeconds = nowSeconds

    const offset = nowSeconds - this.baseSeconds

    this.lines.setValueWindow(offset - this.options.seconds, offset)
  }

  /** Lays the trail up to the clock's time. @hot */
  extend(trail: Trail, track: Track, state: TrackState, nowSeconds: number): void {
    const step = this.stepSeconds
    const jumped = !(nowSeconds >= trail.headSeconds - 2 * step && nowSeconds - trail.headSeconds < this.options.seconds)

    if (this.rebased || jumped) {
      const start = Math.max(nowSeconds - this.options.seconds, track.startSeconds)

      this.lines.clearLine(trail.line)
      trail.headSeconds = Number.NaN
      // Nothing of the track has passed yet.
      if (!(start <= nowSeconds)) return

      this.append(trail, track, state, start)
    }

    const endSeconds = track.endSeconds + track.extrapolateSeconds

    while (trail.headSeconds < nowSeconds) {
      const next = trail.headSeconds + step

      // A vertex where the track ends, so it is not drawn past it.
      this.append(trail, track, state, trail.headSeconds < endSeconds && next > endSeconds ? endSeconds : next)
    }
  }

  update(frame: PluginFrame): void {
    this.lines.update(frame)
  }

  dispose(): void {
    this.lines.dispose()
  }

  /** @hot */
  protected append(trail: Trail, track: Track, state: TrackState, timeSeconds: number): void {
    track.read(timeSeconds, state)
    vertex.longitudeDegrees = state.longitudeDegrees
    vertex.latitudeDegrees = state.latitudeDegrees
    vertex.heightMeters = state.heightMeters + trail.heightMeters
    vertex.value = timeSeconds - this.baseSeconds
    this.lines.append(trail.line, vertex)
    trail.headSeconds = timeSeconds
  }
}
