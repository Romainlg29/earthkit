import { CLOUD_FRAME_SAMPLES, CLOUD_GIVE_UP_FRAME_SECONDS, CLOUD_QUALITY_LEVELS, CLOUD_ULTRA_RESOLUTION_SCALES, framesTooSlow } from './cloudSettings.js'

/**
 * What slow frames near the volumetric clouds lead to: drawn at a lower resolution, or, at the lowest one, as at high, or
 * at the first resolution again when lower ones did not shorten the frames.
 */
export interface CloudQualityStep {
  /** The resolution scale to draw at from now on, or null to give the volume up. */
  resolutionScale: number | null
  medianMilliseconds: number
  /** The lower resolutions gained nothing: something else sets the frame rate. */
  withoutGain: boolean
}

/** The lowest resolution must bring the median frame time under this share of what it was at first, or it gained nothing. */
const GAIN_SHARE = 0.9

/**
 * Decides, for `quality: 'auto'` at ultra, how the volumetric clouds are drawn on this GPU: it takes the times of frames
 * drawn near them, and after each `CLOUD_FRAME_SAMPLES` too slow by their median, a step down
 * (`CLOUD_ULTRA_RESOLUTION_SCALES`, then high past `CLOUD_GIVE_UP_FRAME_SECONDS`). It goes back up only once, to the first
 * resolution, when the lowest one gained nothing: a display capped at 30 frames per second, or a busy main thread.
 *
 * @internal
 */
export class AdaptiveCloudQuality {
  /** Whether frames are still to be measured. */
  deciding: boolean
  protected readonly samples: number[] = []
  protected scaleIndex = 0
  protected firstMedian = 0

  constructor(deciding: boolean) {
    this.deciding = deciding
  }

  /** The share of the screen's width and height the volumetric clouds are drawn at. */
  get resolutionScale(): number {
    return CLOUD_ULTRA_RESOLUTION_SCALES[this.scaleIndex] ?? CLOUD_QUALITY_LEVELS.ultra.resolutionScale
  }

  /** Takes a frame's time, seconds; returns the step down to take now, or null for none. */
  measure(deltaSeconds: number): CloudQualityStep | null {
    const { samples } = this

    samples.push(deltaSeconds)
    if (samples.length < CLOUD_FRAME_SAMPLES) return null

    this.deciding = framesTooSlow(samples)
    const median = samples.sort((first, second) => first - second)[samples.length >> 1]!

    samples.length = 0
    if (!this.deciding) return null

    if (this.scaleIndex === 0) this.firstMedian = median

    this.deciding = this.scaleIndex < CLOUD_ULTRA_RESOLUTION_SCALES.length - 1
    if (!this.deciding && median <= CLOUD_GIVE_UP_FRAME_SECONDS) {
      if (median < this.firstMedian * GAIN_SHARE) return null

      this.scaleIndex = 0

      return { resolutionScale: this.resolutionScale, medianMilliseconds: median * 1000, withoutGain: true }
    }

    this.scaleIndex++

    return { resolutionScale: this.deciding ? this.resolutionScale : null, medianMilliseconds: median * 1000, withoutGain: false }
  }
}
