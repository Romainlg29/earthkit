/**
 * The resolution scales `resolutionScale: 'auto'` steps through, from the canvas's full width and height down: each step
 * draws about 70 to 75 % of the pixels of the one before.
 */
export const AUTO_RESOLUTION_SCALES: readonly number[] = [1, 0.85, 0.7, 0.6]

/** Frames measured before each decision: about a second at 60 frames per second. */
const WINDOW_FRAMES = 60
/** Frames a try of a finer scale is judged on: a slow try shows in half a second. */
const TRY_FRAMES = 30
/** The frame time held: 60 frames per second, also on a display that refreshes faster. */
const TARGET_FRAME_SECONDS = 1 / 60
/** A window is slow past this share of the target: 50 frames per second at 60. */
const SLOW_SHARE = 1.2
/** A window is quick up to this share of the display's refresh (or the target, if longer): 55 frames per second at 60. */
const QUICK_SHARE = 1.1
/** A finer scale a try reached is kept up to this share of the refresh (or the target, if longer), on average: about 55 frames per second, as each window leaves its slowest frames out. */
const KEEP_SHARE = 1.05
/** Windows a finer scale a try reached is averaged over before it is kept or left. */
const KEEP_WINDOWS = 5
/** A lone slow window steps down only past this frame time; under it, two slow windows in a row are needed. */
const CLEARLY_SLOW_FRAME_SECONDS = 1 / 40
/** A step gains something when its frame time is under this share of the other's. */
const GAIN_SHARE = 0.85
/** Quick windows in a row, clearly under the frame time a descent did not shorten, before that time is forgotten. */
const QUICK_WINDOWS_UNCAPPED = 3
/** Quick windows in a row before a finer scale is tried. */
const QUICK_WINDOWS_TO_TRY = 2
/** Windows to wait before trying a scale left as too slow, twice as long after each try that proved slow. */
const RETRY_WINDOWS = 20
/** The longest wait before a try, in windows: about ten minutes at 60 frames per second. */
const LONGEST_RETRY_WINDOWS = RETRY_WINDOWS * 32

/** Longer gaps between frames, seconds, are pauses (a hidden tab, a stalled main thread), not frame times. */
const MEASURED_FRAME_LONGEST_SECONDS = 1

/** The mean of a sorted window past its slowest twentieth: dropped frames raise it in step with their share, a hitch does not. */
const typicalSeconds = (sorted: Float64Array): number => {
  const kept = sorted.length - Math.floor(sorted.length / 20)
  let sum = 0

  for (let index = 0; index < kept; index++) sum += sorted[index]!

  return sum / kept
}

/**
 * Picks the render scale of `resolutionScale: 'auto'` from frame times: windows slower than the display can show step down
 * (`AUTO_RESOLUTION_SCALES`), quick windows try one step finer, and a try that proves slow waits twice as long before the
 * next. A descent to the lowest scale that did not shorten the frames (a busy main thread, a display capped at 30 frames per
 * second) goes back to where it started and does not step down again at that frame time. See "Automatic render scale" in SPIKE.md.
 *
 * @internal
 */
export class AdaptiveResolutionScale {
  /** The frame time of the last window, seconds, for the message that tells of a step. */
  frameSeconds = 0
  protected readonly windowSamples = new Float64Array(WINDOW_FRAMES)
  protected readonly trySamples = new Float64Array(TRY_FRAMES)
  protected sampleCount = 0
  protected scaleIndex = 0
  /** Windows measured so far. */
  protected windows = 0
  /** The display's refresh interval as frames have shown it, seconds: the shortest tenth-fastest frame of any window. */
  protected refreshSeconds = Number.POSITIVE_INFINITY
  /** Whether the current window judges a finer scale just tried. */
  protected trying = false
  /** The coarsest scale the last descent settled at: finer ones, reached by tries, must hold about 55 frames per second. */
  protected settledIndex = 0
  /** Windows a scale a try reached has held, and the sum of their frame times over the current `KEEP_WINDOWS`. */
  protected heldWindows = 0
  protected heldSeconds = 0
  protected slowWindows = 0
  protected quickWindows = 0
  /** Quick windows in a row clearly under `cappedSeconds`. */
  protected uncappedWindows = 0
  /** The scale a run of slow windows started from, -1 outside one, and its frame time. */
  protected descentStart = -1
  protected descentStartSeconds = 0
  /** The frame time a descent did not shorten, seconds, 0 for none: windows as slow do not step down. */
  protected cappedSeconds = 0
  /** Per scale, the window before which no quick window tries it again, and how often a try of it proved slow. */
  protected readonly retryAt: number[] = AUTO_RESOLUTION_SCALES.map(() => 0)
  protected readonly failures: number[] = AUTO_RESOLUTION_SCALES.map(() => 0)

  /** The share of the canvas's width and height to draw at. */
  get resolutionScale(): number {
    return AUTO_RESOLUTION_SCALES[this.scaleIndex]!
  }

  /** Takes a frame's time, seconds; true when the scale changed. Times out of range (a pause) are left out. @hot */
  measure(deltaSeconds: number): boolean {
    if (!(deltaSeconds > 0 && deltaSeconds < MEASURED_FRAME_LONGEST_SECONDS)) return false

    const samples = this.trying ? this.trySamples : this.windowSamples

    samples[this.sampleCount++] = deltaSeconds
    if (this.sampleCount < samples.length) return false

    this.sampleCount = 0
    samples.sort()
    const frameSeconds = typicalSeconds(samples)
    const tenthFastest = samples[Math.floor(samples.length / 10)]!

    if (tenthFastest < this.refreshSeconds) this.refreshSeconds = tenthFastest

    this.frameSeconds = frameSeconds
    this.windows++

    return this.judge(frameSeconds)
  }

  /** The decision a window leads to. @hot */
  protected judge(frameSeconds: number): boolean {
    const slow = frameSeconds > TARGET_FRAME_SECONDS * SLOW_SHARE && !(frameSeconds <= this.cappedSeconds / GAIN_SHARE)

    if (this.trying) return this.judgeTry(slow)

    this.uncappedWindows = this.cappedSeconds > 0 && frameSeconds < this.cappedSeconds * GAIN_SHARE ? this.uncappedWindows + 1 : 0
    if (this.uncappedWindows >= QUICK_WINDOWS_UNCAPPED) this.cappedSeconds = 0

    if (slow) {
      this.quickWindows = 0
      this.slowWindows++
      this.heldWindows = this.heldSeconds = 0

      return this.slowWindows >= 2 || frameSeconds > CLEARLY_SLOW_FRAME_SECONDS ? this.stepDown(frameSeconds) : false
    }

    this.slowWindows = 0
    this.descentStart = -1
    if (this.scaleIndex < this.settledIndex && this.judgeHeld(frameSeconds)) return true

    const quick = frameSeconds <= QUICK_SHARE * Math.max(TARGET_FRAME_SECONDS, this.refreshSeconds)

    this.quickWindows = quick ? this.quickWindows + 1 : 0

    return this.quickWindows >= QUICK_WINDOWS_TO_TRY && this.tryFiner()
  }

  /** One step lower; at the lowest, back to where the descent started if it shortened nothing. @hot */
  protected stepDown(frameSeconds: number): boolean {
    this.slowWindows = 0
    if (this.descentStart < 0) {
      this.descentStart = this.scaleIndex
      this.descentStartSeconds = frameSeconds
    }

    if (this.scaleIndex < AUTO_RESOLUTION_SCALES.length - 1) {
      // Left as too slow: no quick window comes back to it soon, or a scene that costs more one way would switch back and forth.
      this.retryAt[this.scaleIndex] = Math.max(this.retryAt[this.scaleIndex]!, this.windows + RETRY_WINDOWS)
      // A tried scale just past the slow line counts as a failed try, so its tries do not come back every 20 windows.
      if (this.scaleIndex < this.settledIndex && frameSeconds <= CLEARLY_SLOW_FRAME_SECONDS) this.countFailedTry(this.scaleIndex)

      this.scaleIndex++
      this.settledIndex = this.scaleIndex

      return true
    }

    const start = this.descentStart

    this.descentStart = -1
    // Lower gained something: this GPU needs the lowest scale, slow as it still is.
    if (frameSeconds < this.descentStartSeconds * GAIN_SHARE || start === this.scaleIndex) return false

    // Something else sets the frame rate: the scale goes back, and frames as slow do not step down again.
    this.cappedSeconds = Math.max(frameSeconds, this.descentStartSeconds)
    this.uncappedWindows = 0
    this.retryAt.fill(0)
    this.scaleIndex = start
    this.settledIndex = start

    return true
  }

  /** One step finer, unless that scale proved slow lately. @hot */
  protected tryFiner(): boolean {
    if (this.scaleIndex === 0 || this.windows < this.retryAt[this.scaleIndex - 1]!) return false

    this.quickWindows = 0
    this.heldWindows = this.heldSeconds = 0
    this.scaleIndex--
    this.trying = true

    return true
  }

  /** The window after a try: slow, it goes back and waits twice as long before the next. @hot */
  protected judgeTry(slow: boolean): boolean {
    this.trying = false

    return slow && this.leaveFinerScale()
  }

  /** Averages a scale a try reached over `KEEP_WINDOWS`: leaves it under about 55 frames per second, settles there once it held long. @hot */
  protected judgeHeld(frameSeconds: number): boolean {
    this.heldSeconds += frameSeconds
    if (++this.heldWindows % KEEP_WINDOWS !== 0) return false

    const meanSeconds = this.heldSeconds / KEEP_WINDOWS

    this.heldSeconds = 0
    // A finer scale at 54 frames per second, under the slow line, costs more than the coarser one it left at 60.
    if (meanSeconds > KEEP_SHARE * Math.max(TARGET_FRAME_SECONDS, this.refreshSeconds) && !(meanSeconds <= this.cappedSeconds / GAIN_SHARE)) {
      return this.leaveFinerScale()
    }

    if (this.heldWindows < RETRY_WINDOWS) return false

    this.failures[this.scaleIndex] = Math.max(this.failures[this.scaleIndex]! - 1, 0)
    this.settledIndex = this.scaleIndex

    return false
  }

  /** Back one step from a finer scale that proved slow, waiting twice as long as last time before trying it again. @hot */
  protected leaveFinerScale(): boolean {
    this.heldWindows = this.heldSeconds = 0
    this.countFailedTry(this.scaleIndex)
    this.scaleIndex++

    return true
  }

  /** Waits twice as long as after the last failed try before trying `index` again. @hot */
  protected countFailedTry(index: number): void {
    this.failures[index]!++
    this.retryAt[index] = this.windows + Math.min(RETRY_WINDOWS * 2 ** this.failures[index]!, LONGEST_RETRY_WINDOWS)
  }
}
