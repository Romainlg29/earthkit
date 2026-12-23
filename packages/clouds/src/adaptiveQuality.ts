import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_GIVE_UP_FRAME_SECONDS,
  CLOUD_LOW_RESOLUTION_SCALES,
  CLOUD_QUALITY_LEVELS,
  CLOUD_SLOWEST_FRAME_SECONDS,
  CLOUD_ULTRA_RESOLUTION_SCALES,
  type CloudQuality,
  framesTooSlow,
} from './cloudSettings.js'

/**
 * What slow frames near the volumetric clouds lead to: drawn at a lower resolution, or, at the lowest one, without the volume, or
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

/** The resolutions `'auto'` steps through at each quality it picks, and the frame time past which it gives the volume up at the last. */
const AUTO_STEPS: Readonly<Record<CloudQuality, { scales: readonly number[]; giveUpSeconds: number }>> = {
  ultra: { scales: CLOUD_ULTRA_RESOLUTION_SCALES, giveUpSeconds: CLOUD_GIVE_UP_FRAME_SECONDS },
  high: { scales: [CLOUD_QUALITY_LEVELS.high.resolutionScale], giveUpSeconds: CLOUD_GIVE_UP_FRAME_SECONDS },
  // A phone has less to give: it keeps the volume only where the frames stay quick.
  low: { scales: CLOUD_LOW_RESOLUTION_SCALES, giveUpSeconds: CLOUD_SLOWEST_FRAME_SECONDS },
}

/**
 * Decides, for `quality: 'auto'`, how the volumetric clouds are drawn on this GPU: it takes the times of frames
 * drawn near them, and after each `CLOUD_FRAME_SAMPLES` too slow by their median, a step down
 * (`AUTO_STEPS`, then no volume). When the lowest one gained nothing (a
 * display capped at 30 frames per second, a busy main thread), it tries the first again, and keeps it unless it is slower.
 *
 * @internal
 */
export class AdaptiveCloudQuality {
  /** Whether frames are still to be measured. */
  deciding: boolean
  protected readonly samples: number[] = []
  protected scaleIndex = 0
  protected readonly scales: readonly number[]
  protected readonly giveUpSeconds: number
  protected firstMedian = 0
  /** The median at the lowest resolution while the first is tried again; null before. */
  protected lowestMedian: number | null = null

  /** `automatic`: whether `'auto'` picked the quality; one the app asked for keeps its resolution. */
  constructor(quality: CloudQuality, automatic: boolean) {
    const { scales, giveUpSeconds } = AUTO_STEPS[quality]

    this.deciding = automatic
    this.scales = scales
    this.giveUpSeconds = giveUpSeconds
  }

  /** The share of the screen's width and height the volumetric clouds are drawn at. */
  get resolutionScale(): number {
    return this.scales[this.scaleIndex]!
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

    if (this.scaleIndex < this.scales.length - 1) {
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

    this.scaleIndex = this.scales.length - 1

    return this.stayLowest(lowestMedian) ?? this.step(median)
  }

  /** Ends at the lowest resolution, or gives the volume up when its frames are very slow. */
  protected stayLowest(median: number): CloudQualityStep | null {
    this.deciding = false

    if (median <= this.giveUpSeconds) return null

    // Without the volume the layer costs little: at the first resolution again.
    this.scaleIndex = 0

    return { ...this.step(median), resolutionScale: null }
  }

  protected step(median: number): CloudQualityStep {
    return { resolutionScale: this.resolutionScale, medianMilliseconds: median * 1000, withoutGain: false }
  }
}
