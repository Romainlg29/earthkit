import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_QUALITY_LEVELS,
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
  /** Leaving the volume out shortened nothing: something else sets the frame rate, and it comes back. */
  withoutGain: boolean
}

/**
 * What the console says of a step.
 *
 * @internal
 */
export const cloudQualityMessage = (step: CloudQualityStep, quality: CloudQuality): string => {
  const milliseconds = `${step.medianMilliseconds.toFixed(1)} ms`
  const resolution = `at ${step.resolutionScale.toFixed(2)} of the screen's width and height`

  if (step.withoutGain) {
    return `Clouds: frames near the clouds stayed at ${milliseconds} without their volume, so something else sets the frame rate: 'auto' draws it again, ${resolution}.`
  }

  if (step.volume) {
    return `Clouds: 'auto' now draws the volumetric clouds ${resolution} (frames took ${milliseconds}); pass quality="${quality}" to keep ${CLOUD_QUALITY_LEVELS[quality].resolutionScale.toFixed(2)}.`
  }

  return `Clouds: frames near the volumetric clouds took ${milliseconds}, so 'auto' tries without their volume; pass quality="${quality}" to keep it.`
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
  /** The frames the round without the volume may still ask for: twice what it measures, as some are not counted. */
  comparingFrames = 0
  protected readonly samples: number[] = []
  protected scaleIndex = 0
  protected readonly scales: readonly number[]
  protected readonly giveUpSeconds: number
  /** The median at each resolution tried so far, seconds. */
  protected readonly medians: number[] = []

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

    this.medians.push(median)
    if (this.scaleIndex < this.scales.length - 1) this.scaleIndex++
    else {
      this.withoutVolume = true
      this.comparingFrames = CLOUD_FRAME_SAMPLES * 2
    }

    return this.step(median)
  }

  /** The volume is given up if frames are shorter without it and too slow with it; else it comes back, as fine as costs nothing. */
  protected judgeWithoutVolume(median: number): CloudQualityStep | null {
    const lowestMedian = this.medians.at(-1)!
    const withoutGain = median >= lowestMedian * GAIN_SHARE

    this.deciding = false
    this.comparingFrames = 0
    if (!withoutGain && lowestMedian > this.giveUpSeconds) return null

    this.withoutVolume = false
    // A finer resolution whose frames were no longer than the lowest's: lowering it had gained nothing.
    if (withoutGain) this.scaleIndex = this.medians.findIndex(tried => lowestMedian >= tried * GAIN_SHARE)

    return { ...this.step(median), withoutGain }
  }

  protected step(median: number): CloudQualityStep {
    return { resolutionScale: this.resolutionScale, volume: !this.withoutVolume, medianMilliseconds: median * 1000, withoutGain: false }
  }
}
