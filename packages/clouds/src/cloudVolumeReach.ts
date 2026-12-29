import type { UniformNode } from 'three/webgpu'

/** How long the volume's reach takes to shrink to nothing, or grow back, as `'auto'` gives it up or tries it again, seconds. */
const VOLUME_REACH_FADE_SECONDS = 4
/** The longest frame a fade moves by, seconds: a hitch or a pause does not end it at once. */
const LONGEST_FADE_FRAME_SECONDS = 0.1
/** Where a fade to nothing ends, or one from nothing starts, kilometres: the reach shrinks by a share each second down to it. */
const NEAREST_REACH_KILOMETERS = 0.5

/**
 * How far from the camera the clouds are volumetric (`CloudShading.volumeRangeKilometers`), set at once or faded towards: as
 * it shrinks, the band where the volume fades into the far layer comes towards the camera, by the same share each second,
 * so the near clouds, which show most, take as long to go as the far ones.
 *
 * @internal
 */
export class CloudVolumeReach {
  protected readonly range: UniformNode<'float', number>
  /** `CloudShading.volumeLookKilometers`: the larger of the reach and `keptKilometers`. */
  protected readonly look: UniformNode<'float', number>
  /** Where the reach is going, kilometres. */
  targetKilometers = 0
  /** How far the volume's look is kept without the volume, kilometres (`follow`). */
  keptKilometers = 0
  /** The share of the reach kept per second of a fade down, over `VOLUME_REACH_FADE_SECONDS` from the full reach to `NEAREST_REACH_KILOMETERS`. */
  protected sharePerSecond = 1

  constructor(range: UniformNode<'float', number>, look: UniformNode<'float', number>) {
    this.range = range
    this.look = look
  }

  /** Whether the reach is on its way to its target. */
  get fading(): boolean {
    return this.range.value !== this.targetKilometers
  }

  /**
   * Sets the reach to `kilometers`: over `VOLUME_REACH_FADE_SECONDS` for a reach of `fadeKilometers`, at once when that is 0
   * and no fade is under way (a fade goes on to the new target: a settings change does not end it with a jump). The volume's look is kept
   * to `keptKilometers` without it.
   */
  follow(kilometers: number, fadeKilometers: number, keptKilometers = 0): void {
    const fading = this.fading

    this.targetKilometers = kilometers
    this.keptKilometers = keptKilometers
    if (fadeKilometers > NEAREST_REACH_KILOMETERS) this.sharePerSecond = (NEAREST_REACH_KILOMETERS / fadeKilometers) ** (1 / VOLUME_REACH_FADE_SECONDS)
    else if (!fading || fadeKilometers > 0) this.range.value = kilometers

    this.look.value = Math.max(this.range.value, keptKilometers)
  }

  /** Moves the reach towards its target over a frame: 1 while it moves, else 0. @hot */
  advance(deltaSeconds: number): number {
    const target = this.targetKilometers
    const reach = this.range.value

    if (target === reach) return 0

    const share = this.sharePerSecond ** Math.min(Math.max(deltaSeconds, 0), LONGEST_FADE_FRAME_SECONDS)

    if (target < reach) {
      const shrunk = reach * share

      this.range.value = shrunk <= Math.max(target, NEAREST_REACH_KILOMETERS) ? target : shrunk
    } else {
      const grown = Math.max(reach, NEAREST_REACH_KILOMETERS * share) / share

      this.range.value = grown >= target ? target : grown
    }

    this.look.value = Math.max(this.range.value, this.keptKilometers)

    return 1
  }
}
