import { EARTH_MEAN_RADIUS_METERS } from '@earthkit/globe/geodesy'

const DEGREES = Math.PI / 180
/** Numbers held per sample: the time, the direction of its place on Earth (a unit vector), its height, heading, pitch and roll. */
const STRIDE = 8
const TIME = 0
const HEIGHT = 4
const HEADING = 5
const PITCH = 6
const ROLL = 7
/** How many samples back and ahead a standing object looks for a move to face along. */
const LONGEST_STAND_SAMPLES = 64
/** Under this speed an object has no direction of its own: it keeps the last. */
const STANDING_METERS_PER_SECOND = 0.05

/** Where an object was at a time. */
export interface TrackSample {
  /** Seconds, on the same scale as the clock: since 1970 for a live one. */
  timeSeconds: number
  /** `[longitudeDegrees, latitudeDegrees, heightMeters]`; the height above the WGS84 ellipsoid, or above the terrain (`heightReference`). Default height: 0. */
  position: readonly [longitudeDegrees: number, latitudeDegrees: number, heightMeters?: number]
  /** Clockwise from north. Default: the way it moves. */
  headingDegrees?: number
  /** Nose up. Default: 0. */
  pitchDegrees?: number
  /** Right side down. Default: 0. */
  rollDegrees?: number
}

/** How a track passes from sample to sample: `'smooth'` curves through them, `'linear'` runs straight between them. */
export type TrackInterpolation = 'smooth' | 'linear'

/** Where a track is at a time, written by `Track.read`. */
export interface TrackState {
  longitudeDegrees: number
  latitudeDegrees: number
  heightMeters: number
  headingDegrees: number
  pitchDegrees: number
  rollDegrees: number
  speedMetersPerSecond: number
}

/** The options of a `Track`. */
export interface TrackOptions {
  /** Default: `'smooth'`. */
  interpolation?: TrackInterpolation
  /** How long past its last sample an object keeps going as it was, in seconds; then it holds still. Default: 0. */
  extrapolateSeconds?: number
  /** Samples older than this before the newest are dropped, so a live track does not grow forever. Default: Infinity. */
  historySeconds?: number
}

/** Place (unit vector and height) and velocity at the time asked for. */
const place = new Float64Array(4)
const velocity = new Float64Array(4)
const tangentFrom = new Float64Array(4)
const tangentTo = new Float64Array(4)

/**
 * Whatever holds a time, such as a `TrackClock`.
 *
 * @internal
 */
export interface TimeHolder {
  readonly timeSeconds: number
}

/** Scratch: the time `Track.read` was asked for. */
const askedTime = { timeSeconds: 0 }

/** The angle from `from` to `to` the short way round, in degrees. @hot */
const turnDegrees = (from: number, to: number): number => ((((to - from) % 360) + 540) % 360) - 180

/**
 * One object's timed positions, and where it is at any time between them. Samples may come out of order (a late network
 * packet is put in its place); one at a time already held replaces it.
 *
 * @example
 * ```ts
 * import { Track, type TrackState } from '@earthkit/tracks'
 *
 * const track = new Track({ interpolation: 'smooth' })
 * track.add({ timeSeconds: 0, position: [2.35, 48.86, 10_000] })
 * track.add({ timeSeconds: 600, position: [3.6, 48.1, 10_600] })
 * const state: TrackState = { longitudeDegrees: 0, latitudeDegrees: 0, heightMeters: 0, headingDegrees: 0, pitchDegrees: 0, rollDegrees: 0, speedMetersPerSecond: 0 }
 * if (track.read(300, state)) console.log(state.longitudeDegrees, state.speedMetersPerSecond)
 * ```
 */
export class Track {
  readonly interpolation: TrackInterpolation
  readonly extrapolateSeconds: number
  readonly historySeconds: number
  protected data = new Float64Array(STRIDE * 8)
  /** The first sample held, in samples: old ones are dropped by moving it. */
  protected first = 0
  protected count = 0
  /** The interval read last: the next read is usually in it, or the one after. */
  protected hint = 0
  /** The half of an interval the object last stood in (twice its sample, plus one in the second), and the heading found there; -1 after the samples changed. */
  protected facedHalf = -1
  protected facedDegrees = Number.NaN

  constructor({ interpolation = 'smooth', extrapolateSeconds = 0, historySeconds = Infinity }: TrackOptions = {}) {
    if (!(extrapolateSeconds >= 0)) throw new Error(`Track: extrapolateSeconds must be 0 or more, got ${extrapolateSeconds}.`)

    if (!(historySeconds > 0)) throw new Error(`Track: historySeconds must be more than 0, got ${historySeconds}.`)

    this.interpolation = interpolation
    this.extrapolateSeconds = extrapolateSeconds
    this.historySeconds = historySeconds
  }

  /** Samples held. */
  get sampleCount(): number {
    return this.count
  }

  /** The time of the first sample held, or NaN without samples. */
  get startSeconds(): number {
    return this.count === 0 ? Number.NaN : this.timeAt(0)
  }

  /** The time of the last sample, or NaN without samples. */
  get endSeconds(): number {
    return this.count === 0 ? Number.NaN : this.timeAt(this.count - 1)
  }

  /** Up to when the way is known: a new sample at the end bends the smooth curve from the sample before the last. */
  get settledSeconds(): number {
    return this.interpolation === 'linear' || this.count < 2 ? this.endSeconds : this.timeAt(this.count - 2)
  }

  /**
   * Writes the first sample's time and when the object stops (`extrapolateSeconds` past the last one) into `target`; NaN
   * without samples. For each frame: V8 allocates the fractions `startSeconds` and `endSeconds` return.
   *
   * @internal
   * @hot
   */
  readSpan(target: Float64Array): void {
    const { data, first, count } = this

    target[0] = count === 0 ? Number.NaN : data[first * STRIDE + TIME]!
    target[1] = count === 0 ? Number.NaN : data[(first + count - 1) * STRIDE + TIME]! + this.extrapolateSeconds
  }

  /** The time of sample `index`, counted from the oldest held. */
  timeAt(index: number): number {
    return this.data[(this.first + index) * STRIDE + TIME]!
  }

  /** Adds a sample, in its place by time. */
  add(sample: TrackSample): void {
    const { timeSeconds, position } = sample
    const [longitudeDegrees, latitudeDegrees, heightMeters = 0] = position

    if (!Number.isFinite(timeSeconds) || !Number.isFinite(longitudeDegrees) || !Number.isFinite(latitudeDegrees) || !Number.isFinite(heightMeters)) {
      throw new Error(`Track.add: timeSeconds and position must be finite numbers, got ${timeSeconds} and [${position.join(', ')}].`)
    }

    const index = this.makePlace(timeSeconds)

    this.facedHalf = -1
    const at = (this.first + index) * STRIDE
    const latitude = latitudeDegrees * DEGREES
    const longitude = longitudeDegrees * DEGREES

    this.data[at + TIME] = timeSeconds
    this.data[at + 1] = Math.cos(latitude) * Math.cos(longitude)
    this.data[at + 2] = Math.cos(latitude) * Math.sin(longitude)
    this.data[at + 3] = Math.sin(latitude)
    this.data[at + HEIGHT] = heightMeters
    this.data[at + HEADING] = sample.headingDegrees ?? Number.NaN
    this.data[at + PITCH] = sample.pitchDegrees ?? 0
    this.data[at + ROLL] = sample.rollDegrees ?? 0
    this.dropOld()
  }

  clear(): void {
    this.first = 0
    this.count = 0
    this.hint = 0
    this.facedHalf = -1
  }

  /**
   * Writes where the object is at a time into `target`. Before the first sample and after the last (past
   * `extrapolateSeconds`), it stands at it. False without samples, leaving `target` as it was.
   *
   * @hot
   */
  read(timeSeconds: number, target: TrackState): boolean {
    askedTime.timeSeconds = timeSeconds

    return this.readAt(askedTime, target)
  }

  /**
   * `read` at the time an object holds (a clock): V8 allocates a fraction passed as an argument, one per object and frame.
   *
   * @internal
   * @hot
   */
  readAt(time: TimeHolder, target: TrackState): boolean {
    if (this.count === 0) return false

    const index = this.intervalAt(time)

    if (index < 0) this.standAt(0)
    else if (index >= this.count - 1) this.runOn(time)
    else this.passBetween(index, time)

    this.writeState(target)
    if (target.speedMetersPerSecond <= STANDING_METERS_PER_SECOND) this.faceLastMove(Math.max(index, 0), time, target)

    this.writeAttitude(Math.max(index, 0), time, target)

    return true
  }

  /** The room for a sample at a time: its index, with later ones moved up. */
  protected makePlace(timeSeconds: number): number {
    let index = this.count

    while (index > 0 && this.timeAt(index - 1) >= timeSeconds) index--

    if (index < this.count && this.timeAt(index) === timeSeconds) return index

    this.reserve()
    const from = (this.first + index) * STRIDE

    this.data.copyWithin(from + STRIDE, from, (this.first + this.count) * STRIDE)
    this.count++

    return index
  }

  /** Room for one more sample at the end, moving the samples back over dropped ones when there are many. */
  protected reserve(): void {
    if ((this.first + this.count + 1) * STRIDE <= this.data.length) return

    const kept = this.data.subarray(this.first * STRIDE, (this.first + this.count) * STRIDE)

    if (this.first > this.count) this.data.copyWithin(0, this.first * STRIDE, (this.first + this.count) * STRIDE)
    else {
      const grown = new Float64Array(this.data.length * 2)

      grown.set(kept)
      this.data = grown
    }

    this.first = 0
  }

  protected dropOld(): void {
    const oldest = this.endSeconds - this.historySeconds

    // The sample just before the limit stays: the track still passes from it.
    while (this.count > 2 && this.timeAt(1) < oldest) {
      this.first++
      this.count--
    }
  }

  /** The last sample at or before a time: -1 before the first. @hot */
  protected intervalAt({ timeSeconds }: TimeHolder): number {
    const { hint, data } = this
    // Read from the data, not `timeAt`: V8 allocates the fraction it returns, several per object and frame.
    const firstTime = this.first * STRIDE + TIME

    if (hint < this.count && data[firstTime + hint * STRIDE]! <= timeSeconds) {
      if (hint + 1 >= this.count || timeSeconds < data[firstTime + (hint + 1) * STRIDE]!) return hint

      if (hint + 2 >= this.count || timeSeconds < data[firstTime + (hint + 2) * STRIDE]!) return (this.hint = hint + 1)
    }

    let low = 0
    let high = this.count

    while (low < high) {
      const middle = (low + high) >> 1

      if (data[firstTime + middle * STRIDE]! <= timeSeconds) low = middle + 1
      else high = middle
    }

    this.hint = Math.max(0, low - 1)

    return low - 1
  }

  /** @hot */
  protected standAt(index: number): void {
    const at = (this.first + index) * STRIDE

    for (let axis = 0; axis < 4; axis++) {
      place[axis] = this.data[at + 1 + axis]!
      velocity[axis] = 0
    }
  }

  /** Past the last sample: on as it went, for `extrapolateSeconds`. @hot */
  protected runOn({ timeSeconds }: TimeHolder): void {
    const last = this.count - 1

    this.standAt(last)
    const lastSeconds = this.data[(this.first + last) * STRIDE + TIME]!
    const past = Math.min(timeSeconds - lastSeconds, this.extrapolateSeconds)

    if (last === 0 || past <= 0) return

    const moving = timeSeconds - lastSeconds < this.extrapolateSeconds

    this.chord(last - 1, tangentFrom)
    for (let axis = 0; axis < 4; axis++) {
      place[axis] = place[axis]! + tangentFrom[axis]! * past
      velocity[axis] = moving ? tangentFrom[axis]! : 0
    }
  }

  /** Between sample `index` and the next. @hot */
  protected passBetween(index: number, { timeSeconds }: TimeHolder): void {
    const from = (this.first + index) * STRIDE
    const to = from + STRIDE
    const { data } = this
    const duration = data[to]! - data[from]!
    const share = (timeSeconds - data[from]!) / duration

    if (this.interpolation === 'linear') {
      this.chord(index, tangentFrom)
      for (let axis = 0; axis < 4; axis++) {
        place[axis] = data[from + 1 + axis]! + (data[to + 1 + axis]! - data[from + 1 + axis]!) * share
        velocity[axis] = tangentFrom[axis]!
      }

      return
    }

    this.tangent(index, tangentFrom)
    this.tangent(index + 1, tangentTo)
    const square = share * share
    const cube = square * share
    // The cubic Hermite basis, and its slope over the time.
    const start = 2 * cube - 3 * square + 1
    const startSlope = (cube - 2 * square + share) * duration
    const endSlope = (cube - square) * duration
    const startRate = (6 * square - 6 * share) / duration

    for (let axis = 0; axis < 4; axis++) {
      const first = data[from + 1 + axis]!
      const second = data[to + 1 + axis]!

      place[axis] = first * start + second * (1 - start) + tangentFrom[axis]! * startSlope + tangentTo[axis]! * endSlope
      velocity[axis] = (first - second) * startRate + tangentFrom[axis]! * (3 * square - 4 * share + 1) + tangentTo[axis]! * (3 * square - 2 * share)
    }
  }

  /** The mean velocity between sample `index` and the next. @hot */
  protected chord(index: number, target: Float64Array): void {
    const from = (this.first + index) * STRIDE
    const to = from + STRIDE
    const duration = this.data[to]! - this.data[from]!

    for (let axis = 0; axis < 4; axis++) target[axis] = (this.data[to + 1 + axis]! - this.data[from + 1 + axis]!) / duration
  }

  /**
   * The velocity at a sample: between those of its two sides, the shorter one weighing more. None where the object stood
   * still on one side, so it does not overshoot where it stopped.
   *
   * @hot
   */
  protected tangent(index: number, target: Float64Array): void {
    const at = (this.first + index) * STRIDE
    const { data } = this

    if (index === 0) return this.chord(0, target)

    if (index === this.count - 1) return this.chord(index - 1, target)

    const before = data[at]! - data[at - STRIDE]!
    const after = data[at + STRIDE]! - data[at]!

    for (let axis = 0; axis < 4; axis++) {
      const incoming = (data[at + 1 + axis]! - data[at - STRIDE + 1 + axis]!) / before
      const outgoing = (data[at + STRIDE + 1 + axis]! - data[at + 1 + axis]!) / after

      target[axis] = incoming === 0 || outgoing === 0 ? 0 : (incoming * after + outgoing * before) / (before + after)
    }
  }

  /** The place and velocity just worked out, as degrees, metres and a heading. @hot */
  protected writeState(target: TrackState): void {
    const length = Math.sqrt(place[0]! * place[0]! + place[1]! * place[1]! + place[2]! * place[2]!)
    const x = place[0]! / length
    const y = place[1]! / length
    const z = place[2]! / length
    const across = Math.sqrt(x * x + y * y)

    target.longitudeDegrees = Math.atan2(y, x) / DEGREES
    target.latitudeDegrees = Math.atan2(z, across) / DEGREES
    target.heightMeters = place[3]!
    // The velocity along east and north there.
    const cosine = across < 1e-12 ? 1 : x / across
    const sine = across < 1e-12 ? 0 : y / across
    const east = (-sine * velocity[0]! + cosine * velocity[1]!) / length
    const north = (-z * cosine * velocity[0]! - z * sine * velocity[1]! + across * velocity[2]!) / length

    target.speedMetersPerSecond = Math.sqrt(east * east + north * north) * (EARTH_MEAN_RADIUS_METERS + place[3]!)
    if (target.speedMetersPerSecond > STANDING_METERS_PER_SECOND) target.headingDegrees = (Math.atan2(east, north) / DEGREES + 360) % 360
  }

  /** Standing still: the way it came, or else the way it will go. @hot */
  protected faceLastMove(index: number, { timeSeconds }: TimeHolder, target: TrackState): void {
    // A heading given with the sample goes before any other.
    if (!Number.isNaN(this.data[(this.first + index) * STRIDE + HEADING]!)) return

    // About to leave, or arriving: on a long way the heading at its start is not the one at its end.
    const end = index < this.count - 1 && timeSeconds * 2 < this.timeAt(index) + this.timeAt(index + 1) ? 0 : 1
    const half = index * 2 + end

    if (this.facedHalf !== half) {
      this.facedHalf = half
      this.facedDegrees = this.findMoveDegrees(index, end, target)
    }

    if (!Number.isNaN(this.facedDegrees)) target.headingDegrees = this.facedDegrees
  }

  /** The heading of the move nearest a sample: from it, before it, then after it. NaN for none. @hot */
  protected findMoveDegrees(index: number, end: number, target: TrackState): number {
    if (this.isMove(index)) return this.moveDegrees(index, end, target)

    for (let step = 1; step < LONGEST_STAND_SAMPLES; step++) if (this.isMove(index - step)) return this.moveDegrees(index - step, 1, target)

    for (let step = 1; step < LONGEST_STAND_SAMPLES; step++) if (this.isMove(index + step)) return this.moveDegrees(index + step, 0, target)

    return Number.NaN
  }

  /** Whether the object moves between sample `index` and the next. @hot */
  protected isMove(index: number): boolean {
    if (index < 0 || index >= this.count - 1) return false

    this.chord(index, velocity)

    const speed = Math.sqrt(velocity[0]! * velocity[0]! + velocity[1]! * velocity[1]! + velocity[2]! * velocity[2]!)

    return speed * EARTH_MEAN_RADIUS_METERS > STANDING_METERS_PER_SECOND
  }

  /** The heading between sample `index` and the next, at its start (0) or end (1); `target` keeps its place. @hot */
  protected moveDegrees(index: number, end: number, target: TrackState): number {
    const { longitudeDegrees, latitudeDegrees, heightMeters, speedMetersPerSecond, headingDegrees } = target

    this.standAt(index + end)
    this.chord(index, velocity)
    this.writeState(target)
    const degrees = target.headingDegrees

    target.longitudeDegrees = longitudeDegrees
    target.latitudeDegrees = latitudeDegrees
    target.heightMeters = heightMeters
    target.speedMetersPerSecond = speedMetersPerSecond
    target.headingDegrees = headingDegrees

    return degrees
  }

  /** The heading given with the samples (over the one it moves along), the pitch and the roll. @hot */
  protected writeAttitude(index: number, { timeSeconds }: TimeHolder, target: TrackState): void {
    const from = (this.first + index) * STRIDE
    const to = index + 1 < this.count ? from + STRIDE : from
    const { data } = this
    const duration = data[to]! - data[from]!
    const share = duration > 0 ? Math.min(Math.max((timeSeconds - data[from]!) / duration, 0), 1) : 0
    const heading = data[from + HEADING]!

    target.pitchDegrees = data[from + PITCH]! + (data[to + PITCH]! - data[from + PITCH]!) * share
    target.rollDegrees = data[from + ROLL]! + turnDegrees(data[from + ROLL]!, data[to + ROLL]!) * share
    if (Number.isNaN(heading)) return

    const next = data[to + HEADING]!

    target.headingDegrees = Number.isNaN(next) ? heading : (heading + turnDegrees(heading, next) * share + 360) % 360
  }
}
