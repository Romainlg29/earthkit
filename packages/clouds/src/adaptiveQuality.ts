import { CLOUD_FRAME_SAMPLES, CLOUD_GIVE_UP_FRAME_SECONDS, CLOUD_QUALITY_LEVELS, CLOUD_ULTRA_RESOLUTION_SCALES, framesTooSlow } from './cloudSettings.js'

/**
 * What slow frames near the volumetric clouds lead to: drawn at a lower resolution, or, at the lowest one, as at high, or
 * at the first resolution again when lower ones did not shorten the frames.
 */
export interface CloudQualityStep {
  /** The resolution scale to draw at from now on, or null to give the volume up. */
  resolutionScale: number | null
  medianMilliseconds: number
  /** The lower resolutions seemed to gain nothing: the first is tried again. */
  withoutGain: boolean
}

/** A resolution gains something when its median frame time is under this share of the other's. */
const GAIN_SHARE = 0.9
const LOWEST_SCALE_INDEX = CLOUD_ULTRA_RESOLUTION_SCALES.length - 1

/**
 * Decides, for `quality: 'auto'` at ultra, how the volumetric clouds are drawn on this GPU: it takes the times of frames
 * drawn near them, and after each `CLOUD_FRAME_SAMPLES` too slow by their median, a step down
 * (`CLOUD_ULTRA_RESOLUTION_SCALES`, then high past `CLOUD_GIVE_UP_FRAME_SECONDS`). When the lowest one gained nothing (a
 * display capped at 30 frames per second, a busy main thread), it tries the first again, and keeps it unless it is slower.
 *
 * @internal
 */
export class AdaptiveCloudQuality {
  /** Whether frames are still to be measured. */
  deciding: boolean
  protected readonly samples: number[] = []
  protected scaleIndex = 0
  protected firstMedian = 0
  /** The median at the lowest resolution while the first is tried again; null before. */
  protected lowestMedian: number | null = null

  constructor(deciding: boolean) {
    this.deciding = deciding
  }

  /** The share of the screen's width and height the volumetric clouds are drawn at. */
  get resolutionScale(): number {
    return CLOUD_ULTRA_RESOLUTION_SCALES[this.scaleIndex] ?? CLOUD_QUALITY_LEVELS.ultra.resolutionScale
  }

  /** Takes a frame's time, seconds; returns the step to take now, or null for none. */
  measure(deltaSeconds: number): CloudQualityStep | null {
    const { samples } = this

    samples.push(deltaSeconds)
    if (samples.length < CLOUD_FRAME_SAMPLES) return null

    const slow = framesTooSlow(samples)
    const median = samples.sort((first, second) => first - second)[samples.length >> 1]!

    samples.length = 0
    if (this.lowestMedian !== null) return this.judgeReturn(median, this.lowestMedian)

    this.deciding = slow
    if (!slow) return null

    if (this.scaleIndex === 0) this.firstMedian = median

    if (this.scaleIndex < LOWEST_SCALE_INDEX) {
      this.scaleIndex++

      return this.step(median)
    }

    if (median < this.firstMedian * GAIN_SHARE) return this.stayLowest(median)

    // Measured once more there: the view may have grown heavier meanwhile, hiding the gain.
    this.lowestMedian = median
    this.scaleIndex = 0

    return { ...this.step(median), withoutGain: true }
  }

  /** The first resolution again, after the lowest one seemed to gain nothing: kept unless its frames are longer. */
  protected judgeReturn(median: number, lowestMedian: number): CloudQualityStep | null {
    this.deciding = false
    if (median * GAIN_SHARE <= lowestMedian) return null

    this.scaleIndex = LOWEST_SCALE_INDEX

    return this.stayLowest(lowestMedian) ?? this.step(median)
  }

  /** Ends at the lowest resolution, or gives the volume up when its frames are very slow. */
  protected stayLowest(median: number): CloudQualityStep | null {
    this.deciding = false

    return median > CLOUD_GIVE_UP_FRAME_SECONDS ? { ...this.step(median), resolutionScale: null } : null
  }

  protected step(median: number): CloudQualityStep {
    return { resolutionScale: this.resolutionScale, medianMilliseconds: median * 1000, withoutGain: false }
  }
}
