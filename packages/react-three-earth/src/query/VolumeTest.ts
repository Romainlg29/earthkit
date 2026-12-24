import { PreparedVolume, type GeographicVolume } from './queryVolume.js'

/**
 * Tests positions one at a time, for those the app does not hold in typed arrays; for arrays, `queryVolume` is faster. One test
 * can be set to one volume after another, and allocates nothing per position.
 *
 * @example
 * ```ts
 * import { VolumeTest } from '@earthkit/globe/query'
 *
 * const nearParis = new VolumeTest({ center: [2.35, 48.86], radiusMeters: 50_000 })
 *
 * console.log(nearParis.contains(2.55, 49.01, 1200)) // true
 * ```
 */
export class VolumeTest {
  protected readonly prepared = new PreparedVolume()

  constructor(volume?: GeographicVolume) {
    if (volume) this.set(volume)
  }

  /** The volume to test positions against from now on. Without one, none is inside. */
  set(volume: GeographicVolume): this {
    this.prepared.set(volume)

    return this
  }

  /** Whether a position is in the volume, its limits included. One with a NaN is in none. @hot */
  contains(longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): boolean {
    return this.prepared.contains(longitudeDegrees, latitudeDegrees, heightMeters)
  }
}
