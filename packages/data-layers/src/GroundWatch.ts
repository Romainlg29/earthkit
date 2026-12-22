import type { Earth } from '@earthkit/globe'

const DEGREES = Math.PI / 180

const wrapDegrees = (longitude: number): number => (Math.abs(longitude) <= 180 ? longitude : longitude - Math.round(longitude / 360) * 360)

/** How often heights are read again while terrain loads, at most. */
const CHECK_SECONDS = 0.5

/**
 * Tells when the terrain changed enough for heights read from it to be read again.
 *
 * @internal
 */
export class GroundWatch {
  protected version = -1
  protected elapsedSeconds = 0

  /** @hot */
  hasChanged(earth: Earth, deltaSeconds: number): boolean {
    const version = earth.terrain?.visibleTilesVersion ?? -1

    this.elapsedSeconds += deltaSeconds
    if (version === this.version) return false

    if (this.elapsedSeconds < CHECK_SECONDS) {
      // On a host that renders on demand, the check that follows needs a frame.
      earth.requestFrame()

      return false
    }

    this.version = version
    this.elapsedSeconds = 0

    return true
  }

  /** Has the next check answer true. */
  reset(): void {
    this.version = -1
    this.elapsedSeconds = CHECK_SECONDS
  }
}

/**
 * The terrain's height at a position, or null where none is in view.
 *
 * @internal
 */
export const readGround = (earth: Earth | null, longitudeDegrees: number, latitudeDegrees: number): number | null =>
  earth?.terrain?.sampleElevation(wrapDegrees(longitudeDegrees) * DEGREES, latitudeDegrees * DEGREES) ?? null
