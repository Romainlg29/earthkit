import { CLOUD_FRAME_SAMPLES, CLOUD_GIVE_UP_FRAME_SECONDS, CLOUD_QUALITY_LEVELS, CLOUD_ULTRA_RESOLUTION_SCALES, framesTooSlow } from './cloudSettings.js'

/** What slow frames near the volumetric clouds lead to: drawn at a lower resolution, or, at the lowest one, as at high. */
export interface CloudQualityStep {
  /** The resolution scale to draw at from now on, or null to give the volume up. */
  resolutionScale: number | null
  medianMilliseconds: number
}

/**
 * Decides, for `quality: 'auto'` at ultra, how the volumetric clouds are drawn on this GPU: it takes the times of frames
 * drawn near them, and after each `CLOUD_FRAME_SAMPLES` too slow by their median, a step down
 * (`CLOUD_ULTRA_RESOLUTION_SCALES`, then high past `CLOUD_GIVE_UP_FRAME_SECONDS`). Nothing goes back up.
 *
 * @internal
 */
export class AdaptiveCloudQuality {
  /** Whether frames are still to be measured. */
  deciding: boolean
  protected readonly samples: number[] = []
  protected scaleIndex = 0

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

    this.deciding = this.scaleIndex < CLOUD_ULTRA_RESOLUTION_SCALES.length - 1
    if (!this.deciding && median <= CLOUD_GIVE_UP_FRAME_SECONDS) return null

    this.scaleIndex++

    return { resolutionScale: this.deciding ? this.resolutionScale : null, medianMilliseconds: median * 1000 }
  }
}
