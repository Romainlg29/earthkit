import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_GIVE_UP_FRAME_SECONDS,
  CLOUD_LOW_RESOLUTION_SCALES,
  CLOUD_SLOWEST_FRAME_SECONDS,
  CLOUD_ULTRA_RESOLUTION_SCALES,
  type CloudQuality,
  framesTooSlow,
} from './cloudSettings.js'

const QUALITY_ORDER: readonly CloudQuality[] = ['low', 'high', 'ultra']

/**
 * The lower of two qualities.
 *
 * @internal
 */
export const lowerCloudQuality = (first: CloudQuality, second: CloudQuality): CloudQuality =>
  QUALITY_ORDER.indexOf(first) < QUALITY_ORDER.indexOf(second) ? first : second

/** What slow frames near the volumetric clouds lead to: a lower resolution, then the layer without its volume. */
export interface CloudQualityStep {
  /** The resolution scale to draw at from now on. */
  resolutionScale: number
  /** Whether to draw the volume from now on. */
  volume: boolean
  medianMilliseconds: number
  /** What was tried last shortened nothing: something else sets the frame rate, and the clouds get it all back. */
  withoutGain: boolean
}

/** A change gains something when its median frame time is under this share of the other's. */
const GAIN_SHARE = 0.9

/** The resolutions `'auto'` steps through at each quality it picks, and the frame time past which it gives the volume up at the last. */
const AUTO_STEPS: Readonly<Record<CloudQuality, { scales: readonly number[]; giveUpSeconds: number }>> = {
  ultra: { scales: CLOUD_ULTRA_RESOLUTION_SCALES, giveUpSeconds: CLOUD_GIVE_UP_FRAME_SECONDS },
  high: { scales: CLOUD_LOW_RESOLUTION_SCALES, giveUpSeconds: CLOUD_GIVE_UP_FRAME_SECONDS },
  // A phone has less to give: it keeps the volume only where the frames stay quick.
  low: { scales: CLOUD_LOW_RESOLUTION_SCALES, giveUpSeconds: CLOUD_SLOWEST_FRAME_SECONDS },
}

/**
 * Decides, for `quality: 'auto'`, how the volumetric clouds are drawn on this GPU, from the times of frames drawn near them.
 * Each `CLOUD_FRAME_SAMPLES` too slow by their median lower the resolution (`AUTO_STEPS`). Still slow at the lowest, it
 * draws a round without the volume, the only way to tell a slow GPU from a capped display or a busy main thread: frame
 * times step by a display's refresh, so a lower resolution may show no gain on a GPU that the volume does slow.
 *
 * @internal
 */
export class AdaptiveCloudQuality {
  /** Whether frames are still to be measured. */
  deciding: boolean
  /** Whether the volume is off, tried or given up. */
  withoutVolume = false
  protected readonly samples: number[] = []
  protected scaleIndex = 0
  protected readonly scales: readonly number[]
  protected readonly giveUpSeconds: number
  /** The median at the lowest resolution, seconds, once the volume is off to compare. */
  protected lowestMedian = 0

  /** `automatic`: whether `'auto'` picked the quality; one the app asked for keeps its resolution and its volume. */
  constructor(quality: CloudQuality, automatic: boolean) {
    const { scales, giveUpSeconds } = AUTO_STEPS[quality]

    this.deciding = automatic
    this.scales = scales
    this.giveUpSeconds = giveUpSeconds
  }

  /** The share of the screen's width and height the clouds are drawn at. */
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
    if (this.withoutVolume) return this.judgeWithoutVolume(median)

    if (!slow) {
      this.deciding = false

      return null
    }

    if (this.scaleIndex < this.scales.length - 1) {
      this.scaleIndex++

      return this.step(median)
    }

    this.lowestMedian = median

    return this.setVolume(false, 0, median)
  }

  /** The volume is given up if frames are shorter without it and too slow with it; else it comes back. */
  protected judgeWithoutVolume(median: number): CloudQualityStep | null {
    this.deciding = false
    if (median >= this.lowestMedian * GAIN_SHARE) return { ...this.setVolume(true, 0, median), withoutGain: true }

    return this.lowestMedian > this.giveUpSeconds ? null : this.setVolume(true, this.scales.length - 1, median)
  }

  protected setVolume(shown: boolean, scaleIndex: number, median: number): CloudQualityStep {
    this.withoutVolume = !shown
    this.scaleIndex = scaleIndex

    return this.step(median)
  }

  protected step(median: number): CloudQualityStep {
    return { resolutionScale: this.resolutionScale, volume: !this.withoutVolume, medianMilliseconds: median * 1000, withoutGain: false }
  }
}
