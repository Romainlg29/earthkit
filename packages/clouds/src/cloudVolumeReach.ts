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
  /** Where the reach is going, kilometres. */
  targetKilometers = 0
  /** The share of the reach kept per second of a fade down, over `VOLUME_REACH_FADE_SECONDS` from the full reach to `NEAREST_REACH_KILOMETERS`. */
  protected sharePerSecond = 1

  constructor(range: UniformNode<'float', number>) {
    this.range = range
  }

  /** Whether the reach is on its way to its target. */
  get fading(): boolean {
    return this.range.value !== this.targetKilometers
  }

  /**
   * Sets the reach to `kilometers`: over `VOLUME_REACH_FADE_SECONDS` for a reach of `fadeKilometers`, at once when that is 0
   * and no fade is under way (a fade goes on to the new target: a settings change does not end it with a jump).
   */
  follow(kilometers: number, fadeKilometers: number): void {
    const fading = this.fading

    this.targetKilometers = kilometers
    if (fadeKilometers > NEAREST_REACH_KILOMETERS) this.sharePerSecond = (NEAREST_REACH_KILOMETERS / fadeKilometers) ** (1 / VOLUME_REACH_FADE_SECONDS)
    else if (!fading || fadeKilometers > 0) this.range.value = kilometers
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

    return 1
  }
}
