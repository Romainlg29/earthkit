/** What a `TrackClock` starts as. */
export interface TrackClockOptions {
  /**
   * Follows the real time, this many seconds behind it: objects are then drawn between two positions already received
   * instead of guessed ahead of the last. A little over the time between updates. Times are then seconds since 1970
   * (`Date.now() / 1000`). Null: a playback clock, moved by `rate`. Default: null.
   */
  liveDelaySeconds?: number | null
  /** The first and last time it plays, in seconds. Default: none (it runs on). */
  range?: readonly [startSeconds: number, endSeconds: number] | null
  /** Where it starts, kept within the range. Default: the range's start (its end when played backwards), or 0. */
  timeSeconds?: number
  /** Seconds of the tracks per real second; negative plays backwards. Default: 1. */
  rate?: number
  /** Starts again from the other end when it reaches the end of its range; else it stops there. Default: false. */
  loop?: boolean
  /** Default: true. */
  playing?: boolean
}

/** What a `TrackClock` reads now, as one immutable snapshot. */
export interface TrackClockState {
  readonly timeSeconds: number
  readonly playing: boolean
  readonly rate: number
  readonly range: readonly [startSeconds: number, endSeconds: number] | null
  readonly loop: boolean
  /** Seconds behind the real time, or null for a playback clock. */
  readonly liveDelaySeconds: number | null
}

/** How often listeners hear of the time passing, at most: ten times a second, enough for a time bar. */
/** A longer gap between two frames is one nobody watched (a hidden tab, a map at rest): the playback waited too. */
const LONGEST_TICK_MILLISECONDS = 1000

const withinRange = (timeSeconds: number, range: readonly [number, number] | null): number =>
  range === null ? timeSeconds : Math.min(Math.max(timeSeconds, range[0]), range[1])

const NOTIFICATION_MILLISECONDS = 100

const validateRange = (range: TrackClockState['range']): TrackClockState['range'] => {
  if (range !== null && !(Number.isFinite(range[0]) && range[1] > range[0])) {
    throw new Error(`TrackClock: range must be [startSeconds, endSeconds] with the end after the start, got [${range.join(', ')}].`)
  }

  return range
}

/**
 * The time a `Tracks` shows: played forwards, backwards or faster than life over a range, or following the real time a
 * little behind (`liveDelaySeconds`). Several `Tracks` can share one. Read it as a store: `getState` and `subscribe`,
 * which fires on every control and up to ten times a second while the time runs.
 *
 * @example
 * ```ts
 * import { TrackClock } from '@earthkit/tracks'
 *
 * // An hour of tracks in a minute, over and over.
 * const playback = new TrackClock({ range: [1_760_000_000, 1_760_003_600], rate: 60, loop: true })
 * playback.pause()
 * playback.seek(1_760_001_000)
 * // Ships that report every 10 seconds, drawn 12 seconds behind.
 * const live = new TrackClock({ liveDelaySeconds: 12 })
 * console.log(live.timeSeconds)
 * ```
 */
export class TrackClock {
  /** The time now. Read it every frame; `getState().timeSeconds` lags by up to a tenth of a second. */
  timeSeconds: number
  protected state: TrackClockState
  protected readonly listeners = new Set<(state: TrackClockState) => void>()
  protected lastTickMilliseconds: number | null = null
  protected lastNotificationMilliseconds = 0

  constructor({ liveDelaySeconds = null, range = null, timeSeconds, rate = 1, loop = false, playing = true }: TrackClockOptions = {}) {
    if (!Number.isFinite(rate)) throw new Error(`TrackClock: rate must be a finite number (1 is real time), got ${rate}.`)

    if (liveDelaySeconds !== null && !(liveDelaySeconds >= 0)) throw new Error(`TrackClock: liveDelaySeconds must be 0 or more, got ${liveDelaySeconds}.`)

    this.timeSeconds = liveDelaySeconds === null ? withinRange(timeSeconds ?? range?.[rate < 0 ? 1 : 0] ?? 0, range) : Date.now() / 1000 - liveDelaySeconds
    this.state = { timeSeconds: this.timeSeconds, playing, rate, range: validateRange(range), loop, liveDelaySeconds }
  }

  /** The current state: the same object until a listener would be told of a change. */
  getState = (): TrackClockState => this.state

  /** Calls `listener` on every control and up to ten times a second while the time runs. Returns the function that stops it. */
  subscribe = (listener: (state: TrackClockState) => void): (() => void) => {
    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }

  play(): void {
    const { range, rate, liveDelaySeconds } = this.state

    // At the end already: from the other end again.
    if (range !== null && liveDelaySeconds === null) {
      if (rate >= 0 && this.timeSeconds >= range[1]) this.timeSeconds = range[0]
      else if (rate < 0 && this.timeSeconds <= range[0]) this.timeSeconds = range[1]
    }

    // No time passed while it stood, whether frames were drawn or not.
    if (!this.state.playing) this.lastTickMilliseconds = null

    this.change({ playing: true })
  }

  pause(): void {
    this.change({ playing: false })
  }

  /** Goes to a time, kept within the range. A live clock leaves the real time and becomes a playback clock. */
  seek(timeSeconds: number): void {
    if (!Number.isFinite(timeSeconds)) throw new Error(`TrackClock.seek: pass a time in seconds, got ${timeSeconds}.`)

    this.timeSeconds = withinRange(timeSeconds, this.state.range)
    this.change({ liveDelaySeconds: null })
  }

  setRate(rate: number): void {
    if (!Number.isFinite(rate)) throw new Error(`TrackClock.setRate: pass a finite number (1 is real time), got ${rate}.`)

    this.change({ rate })
  }

  setLoop(loop: boolean): void {
    this.change({ loop })
  }

  /** Changes the range, bringing the time into it. */
  setRange(range: readonly [startSeconds: number, endSeconds: number] | null): void {
    validateRange(range)
    this.timeSeconds = withinRange(this.timeSeconds, range)
    this.change({ range })
  }

  /** Follows the real time, `delaySeconds` behind. */
  goLive(delaySeconds: number): void {
    if (!(delaySeconds >= 0)) throw new Error(`TrackClock.goLive: pass a delay of 0 seconds or more, got ${delaySeconds}.`)

    this.change({ liveDelaySeconds: delaySeconds, playing: true })
  }

  /**
   * Moves the time on. `Tracks` calls it every frame; calling it more than once in a frame changes nothing. True while
   * the time runs.
   *
   * @hot
   */
  tick(nowMilliseconds: number): boolean {
    const elapsedMilliseconds = this.lastTickMilliseconds === null ? 0 : nowMilliseconds - this.lastTickMilliseconds
    const elapsedSeconds = Math.min(Math.max(elapsedMilliseconds, 0), LONGEST_TICK_MILLISECONDS) / 1000

    this.lastTickMilliseconds = nowMilliseconds
    const { playing, rate, liveDelaySeconds } = this.state

    if (!playing) return false

    if (liveDelaySeconds !== null) this.timeSeconds = Date.now() / 1000 - liveDelaySeconds
    else if (!this.advance(elapsedSeconds * rate)) {
      this.pause()

      return false
    }

    if (nowMilliseconds - this.lastNotificationMilliseconds >= NOTIFICATION_MILLISECONDS) {
      this.lastNotificationMilliseconds = nowMilliseconds
      if (this.listeners.size > 0) this.notify()
    }

    return true
  }

  /** Moves a playback clock; false once it stopped at the end of its range. @hot */
  protected advance(seconds: number): boolean {
    const { range, loop } = this.state

    this.timeSeconds += seconds
    if (range === null || (this.timeSeconds >= range[0] && this.timeSeconds <= range[1])) return true

    const length = range[1] - range[0]
    const past = this.timeSeconds - range[0]

    this.timeSeconds = loop ? range[0] + (((past % length) + length) % length) : withinRange(this.timeSeconds, range)

    return loop
  }

  protected change(change: Partial<TrackClockState>): void {
    this.state = { ...this.state, ...change }
    this.notify()
  }

  protected notify(): void {
    this.state = { ...this.state, timeSeconds: this.timeSeconds }
    for (const listener of this.listeners) listener(this.state)
  }
}
