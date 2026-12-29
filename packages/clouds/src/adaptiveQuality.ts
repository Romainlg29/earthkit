import {
  CLOUD_FAST_FRAME_SECONDS,
  CLOUD_FRAME_SAMPLES,
  CLOUD_QUALITY_LEVELS,
  CLOUD_GIVE_UP_FRAME_SECONDS,
  CLOUD_LOW_RESOLUTION_SCALES,
  CLOUD_RETRY_WINDOWS,
  CLOUD_SLOWEST_FRAME_SECONDS,
  CLOUD_TRY_SAMPLES,
  CLOUD_ULTRA_RESOLUTION_SCALES,
  type CloudQuality,
  framesTooSlow,
  typicalFrameTime,
} from './cloudSettings.js'

const QUALITY_ORDER: readonly CloudQuality[] = ['low', 'high', 'ultra']

/**
 * The lower of two qualities.
 *
 * @internal
 */
export const lowerCloudQuality = (first: CloudQuality, second: CloudQuality): CloudQuality =>
  QUALITY_ORDER.indexOf(first) < QUALITY_ORDER.indexOf(second) ? first : second

/** What frames near the volumetric clouds lead to: another resolution, or the layer without its volume, or the volume back. */
export interface CloudQualityStep {
  /** The resolution scale to draw at from now on. */
  resolutionScale: number
  /** Whether to draw the volume from now on. */
  volume: boolean
  frameMilliseconds: number
  /** Leaving the volume out shortened nothing: something else sets the frame rate, and it comes back. */
  withoutGain: boolean
  /** A lower resolution shortened nothing, so this finer one comes back. */
  finerAgain: boolean
  /** Frames were quick enough to try a finer resolution, or the volume again. */
  finer: boolean
}

/**
 * What the console says of a step.
 *
 * @internal
 */
export const cloudQualityMessage = (step: CloudQualityStep, quality: CloudQuality): string => {
  const milliseconds = `${step.frameMilliseconds.toFixed(1)} ms`
  const resolution = `at ${step.resolutionScale.toFixed(2)} of the screen's width and height`

  if (step.withoutGain) {
    return `Clouds: frames near the clouds stayed at ${milliseconds} without their volume, so something else sets the frame rate: 'auto' draws it again, ${resolution}.`
  }

  if (step.finerAgain) {
    return `Clouds: a lower resolution did not shorten the frames any further (${milliseconds}), so 'auto' draws the volumetric clouds ${resolution}.`
  }

  if (step.finer) {
    return `Clouds: frames took ${milliseconds}, so 'auto' tries the volumetric clouds ${resolution}.`
  }

  if (step.volume) {
    return `Clouds: 'auto' now draws the volumetric clouds ${resolution} (frames took ${milliseconds}); pass quality="${quality}" to keep ${CLOUD_QUALITY_LEVELS[quality].resolutionScale.toFixed(2)}.`
  }

  return `Clouds: frames near the volumetric clouds took ${milliseconds}, so 'auto' tries without their volume; pass quality="${quality}" to keep it.`
}

/** A change gains something when its frame time (`typicalFrameTime`) is under this share of the other's. */
const GAIN_SHARE = 0.85
/** Windows in a row that are not slow before a frame time that lowering the resolution did not shorten is forgotten. */
const QUICK_WINDOWS_UNCAPPED = 3
/** A lone slow window steps down only past this frame time: under it, noise from other work can tip one window over the line. */
const CLEARLY_SLOW_FRAME_SECONDS = 1 / 40
/** The longest wait before trying again what proved too slow, in windows of `CLOUD_FRAME_SAMPLES` frames. */
const LONGEST_RETRY_WINDOWS = CLOUD_RETRY_WINDOWS * 32

/** The resolutions `'auto'` steps through at each quality it picks, and the frame time past which it gives the volume up at the last. */
const AUTO_STEPS: Readonly<Record<CloudQuality, { scales: readonly number[]; giveUpSeconds: number }>> = {
  ultra: { scales: CLOUD_ULTRA_RESOLUTION_SCALES, giveUpSeconds: CLOUD_GIVE_UP_FRAME_SECONDS },
  high: { scales: CLOUD_LOW_RESOLUTION_SCALES, giveUpSeconds: CLOUD_GIVE_UP_FRAME_SECONDS },
  // A phone has less to give: it keeps the volume only where the frames stay quick.
  low: { scales: CLOUD_LOW_RESOLUTION_SCALES, giveUpSeconds: CLOUD_SLOWEST_FRAME_SECONDS },
}

/**
 * Decides, for `quality: 'auto'`, how the volumetric clouds are drawn on this GPU, from the times of frames drawn near them,
 * for as long as they show. Slow windows of `CLOUD_FRAME_SAMPLES` frames lower the resolution (`AUTO_STEPS`); slow enough at the
 * lowest, it draws a round without the volume, the only way to tell a slow GPU from a capped display or a busy main thread. Quick
 * windows try one step finer, and a try that proves slow waits twice as long before the next (`CLOUD_RETRY_WINDOWS`).
 *
 * @internal
 */
export class AdaptiveCloudQuality {
  /** Whether frames are measured: for as long as the clouds show, when `'auto'` picked the quality. */
  readonly deciding: boolean
  /** Whether the volume is off, tried or given up. */
  withoutVolume = false
  /** The frames the round without the volume may still ask for: twice what it measures, as some are not counted. */
  comparingFrames = 0
  protected readonly samples: number[] = []
  protected scaleIndex = 0
  protected readonly scales: readonly number[]
  protected readonly giveUpSeconds: number
  /**
   * Per resolution, the frame time of the slow window that last left it, seconds (NaN for none): kept through a descent, even one
   * a few quick windows break, and forgotten after `QUICK_WINDOWS_UNCAPPED` quick windows in a row or a settle.
   */
  protected readonly slowFrameSeconds: number[]
  /** Whether the next window judges the round without the volume. */
  protected judgingVolume = false
  /** What the last window tried, judged by the next: a finer resolution, or the volume back. */
  protected trying: 'finer' | 'volume' | null = null
  /** The resolution to climb back to, a step a window, where lowering it gained nothing. */
  protected climbTo = 0
  /**
   * The frame time of slow windows that lowering the resolution did not shorten, seconds (a display's refresh, a busy main thread),
   * 0 for none: windows as slow do not step down again, until a window is not slow.
   */
  protected cappedSeconds = 0
  /** Quick windows in a row: `QUICK_WINDOWS_UNCAPPED` of them clear `cappedSeconds`. */
  protected quickWindows = 0
  /** Slow windows in a row, up to this one. */
  protected slowWindows = 0
  /** The windows measured so far. */
  protected windows = 0
  /** Per resolution, the window before which no quick window steps up to it again, and how often it proved slow. */
  protected readonly finerRetry: Retry[]
  /** The same for the volume's return, once given up. */
  protected readonly volumeRetry: Retry = { at: 0, failures: 0 }
  /** The same for stepping down, once a descent gained nothing. */
  protected readonly descentRetry: Retry = { at: 0, failures: 0 }

  /** `automatic`: whether `'auto'` picked the quality; one the app asked for keeps its resolution and its volume. */
  constructor(quality: CloudQuality, automatic: boolean) {
    const { scales, giveUpSeconds } = AUTO_STEPS[quality]

    this.deciding = automatic
    this.scales = scales
    this.giveUpSeconds = giveUpSeconds
    this.finerRetry = scales.map(() => ({ at: 0, failures: 0 }))
    this.slowFrameSeconds = scales.map(() => Number.NaN)
  }

  /** The share of the screen's width and height the clouds are drawn at. */
  get resolutionScale(): number {
    return this.scales[this.scaleIndex]!
  }

  /** Takes a frame's time, seconds; returns the step to take now, or null for none. */
  measure(deltaSeconds: number): CloudQualityStep | null {
    const { samples } = this

    samples.push(deltaSeconds)
    // A try is judged on fewer frames: on a display that frame times cannot see past, a slow try shows for a second or so.
    if (samples.length < (this.trying === null ? CLOUD_FRAME_SAMPLES : CLOUD_TRY_SAMPLES)) return null

    const slow = framesTooSlow(samples)
    const frameSeconds = typicalFrameTime(samples.sort((first, second) => first - second))

    samples.length = 0
    this.windows++
    if (this.trying !== null) return this.judgeTry(frameSeconds, slow)

    if (this.judgingVolume) return this.judgeWithoutVolume(frameSeconds)

    if (this.scaleIndex > this.climbTo) return this.climb(frameSeconds)

    this.slowWindows = slow ? this.slowWindows + 1 : 0
    // Quick windows in a row: noise around the line makes one quick now and then, rarely three.
    this.quickWindows = frameSeconds <= CLOUD_FAST_FRAME_SECONDS ? this.quickWindows + 1 : 0

    if (this.quickWindows >= QUICK_WINDOWS_UNCAPPED) {
      this.cappedSeconds = 0
      this.slowFrameSeconds.fill(Number.NaN)
    }

    if (slow && this.mayStepDown(frameSeconds)) return this.stepDown(frameSeconds)

    return frameSeconds <= CLOUD_FAST_FRAME_SECONDS ? this.tryFiner(frameSeconds) : null
  }

  /** Whether a slow window steps down: not without the volume, nor soon after a descent that gained nothing, nor at its frame time. */
  protected mayStepDown(frameSeconds: number): boolean {
    if (this.slowWindows < 2 && frameSeconds <= CLEARLY_SLOW_FRAME_SECONDS) return false

    return !this.withoutVolume && this.windows >= this.descentRetry.at && !(frameSeconds <= this.cappedSeconds / GAIN_SHARE)
  }

  /** One step lower, or the round without the volume at the lowest, or settles where lower gained nothing. */
  protected stepDown(frameSeconds: number): CloudQualityStep | null {
    this.slowFrameSeconds[this.scaleIndex] = frameSeconds
    if (this.scaleIndex < this.scales.length - 1) {
      // Left as too slow: no quick window comes back to it soon, or a scene that costs more one way than the other would
      // switch back and forth.
      const left = this.finerRetry[this.scaleIndex]!

      left.at = Math.max(left.at, this.windows + CLOUD_RETRY_WINDOWS)
      this.scaleIndex++
      this.climbTo = this.scaleIndex
    } else if (frameSeconds <= this.giveUpSeconds) return this.settleOnFinest(frameSeconds)
    else {
      this.withoutVolume = true
      this.judgingVolume = true
      this.comparingFrames = CLOUD_FRAME_SAMPLES * 2
    }

    return this.step(frameSeconds)
  }

  /** The volume is given up if frames are shorter without it; else it comes back, and climbs to the finest resolution as fast. */
  protected judgeWithoutVolume(frameSeconds: number): CloudQualityStep | null {
    const withoutGain = frameSeconds >= this.slowFrameSeconds[this.scaleIndex]! * GAIN_SHARE

    this.comparingFrames = 0
    this.judgingVolume = false
    if (!withoutGain) {
      this.slowFrameSeconds.fill(Number.NaN)
      delay(this.volumeRetry, this.windows)

      return null
    }

    this.withoutVolume = false

    return { ...this.settle(frameSeconds), withoutGain: true }
  }

  /**
   * Too quick to give the volume up: it stays on screen, climbing back to the finest resolution that was as fast. Where the
   * display's refresh hides what a lower resolution saves, that may leave the GPU little to spare.
   */
  protected settleOnFinest(frameSeconds: number): CloudQualityStep | null {
    if (this.finestAsFast() === this.scaleIndex) {
      // A descent of several steps that each gained: stepping down works here again.
      if (this.slowFrameSeconds.filter(tried => !Number.isNaN(tried)).length > 1) this.descentRetry.failures = 0

      this.slowFrameSeconds.fill(Number.NaN)

      return null
    }

    return { ...this.settle(frameSeconds), finerAgain: true }
  }

  /** Climbs back towards the finest resolution as fast as the lowest, from now on a step a window, and steps down no more at that frame time. */
  protected settle(frameSeconds: number): CloudQualityStep {
    this.climbTo = this.finestAsFast()
    // The slowest window of the steps that gained nothing (with the volume, too), so one window's noise does not walk it down.
    this.cappedSeconds = frameSeconds
    for (let index = this.climbTo; index <= this.scaleIndex; index++) {
      const seconds = this.slowFrameSeconds[index]!

      if (seconds > this.cappedSeconds) this.cappedSeconds = seconds
    }

    this.slowFrameSeconds.fill(Number.NaN)
    delay(this.descentRetry, this.windows)
    if (this.scaleIndex > this.climbTo) this.scaleIndex--

    return this.step(frameSeconds)
  }

  /** One step back up to `climbTo`: a step a window, so the clouds sharpen gradually. */
  protected climb(frameSeconds: number): CloudQualityStep {
    this.scaleIndex--

    return { ...this.step(frameSeconds), finerAgain: true }
  }

  /** The finest resolution this descent left whose frames were no longer than the lowest's: lowering it had gained nothing. */
  protected finestAsFast(): number {
    const lowestSeconds = this.slowFrameSeconds[this.scaleIndex]!

    for (let index = 0; index < this.scaleIndex; index++) {
      if (lowestSeconds >= this.slowFrameSeconds[index]! * GAIN_SHARE) return index
    }

    return this.scaleIndex
  }

  /** Quick frames: the volume back at the lowest resolution, or one resolution finer, unless that proved slow lately. */
  protected tryFiner(frameSeconds: number): CloudQualityStep | null {
    if (this.withoutVolume && this.windows >= this.volumeRetry.at) {
      this.withoutVolume = false
      this.scaleIndex = this.scales.length - 1
      this.climbTo = this.scaleIndex
      this.trying = 'volume'

      return { ...this.step(frameSeconds), finer: true }
    }

    // Without the volume, no finer than a step above the lowest: its try drops back there.
    if (this.withoutVolume && this.scaleIndex < this.scales.length - 1) return null

    if (this.scaleIndex === 0 || this.windows < this.finerRetry[this.scaleIndex - 1]!.at) return null

    this.scaleIndex--
    this.climbTo = this.scaleIndex
    this.trying = 'finer'

    return { ...this.step(frameSeconds), finer: true }
  }

  /** The window after a try: slow, it goes back and waits twice as long before the next. */
  protected judgeTry(frameSeconds: number, slow: boolean): CloudQualityStep | null {
    const tried = this.trying

    this.trying = null
    // No slower than the frames that lowering the resolution did not shorten: the slowness is not the clouds'.
    if (!slow || (tried === 'finer' && frameSeconds <= this.cappedSeconds / GAIN_SHARE)) {
      const passed = tried === 'volume' ? this.volumeRetry : this.finerRetry[this.scaleIndex]!

      passed.failures = Math.max(passed.failures - 1, 0)
      // Back where frames were slow, and nearly as slow now: that slowness does not come from this resolution.
      const left = this.slowFrameSeconds[this.scaleIndex]!

      if (tried === 'finer' && frameSeconds >= left * GAIN_SHARE && left > this.cappedSeconds) this.cappedSeconds = left

      return null
    }

    if (tried === 'volume') {
      delay(this.volumeRetry, this.windows)
      this.withoutVolume = true
    } else {
      delay(this.finerRetry[this.scaleIndex]!, this.windows)
      this.scaleIndex++
      this.climbTo = this.scaleIndex
    }

    return this.step(frameSeconds)
  }

  protected step(frameSeconds: number): CloudQualityStep {
    return {
      resolutionScale: this.resolutionScale,
      volume: !this.withoutVolume,
      frameMilliseconds: frameSeconds * 1000,
      withoutGain: false,
      finerAgain: false,
      finer: false,
    }
  }
}

/** When a step that proved slow, or gained nothing, may be taken again. */
interface Retry {
  /** The window before which it is not taken. */
  at: number
  /** How often it proved slow in a row. */
  failures: number
}

/** Waits twice as long as last time before taking the step again: twice `CLOUD_RETRY_WINDOWS`, the wait after leaving it, the first time. */
const delay = (retry: Retry, windows: number): void => {
  retry.failures++
  retry.at = windows + Math.min(CLOUD_RETRY_WINDOWS * 2 ** retry.failures, LONGEST_RETRY_WINDOWS)
}
