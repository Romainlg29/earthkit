import type { Earth } from '@earthkit/globe'

const DEGREES = Math.PI / 180

const wrapDegrees = (longitude: number): number => (Math.abs(longitude) <= 180 ? longitude : longitude - Math.round(longitude / 360) * 360)

/** How often heights are read again while terrain loads, at most. */
const CHECK_SECONDS = 0.5

/** Tells when the terrain changed enough for heights read from it to be read again. */
class GroundWatch {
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
}

/** Main-thread time a layer takes per frame to follow the ground: thousands of lines at once held a frame for over 30 ms. */
const FOLLOW_MILLISECONDS = 4

/**
 * Follows the terrain under a layer's items as it loads, a few milliseconds of them per frame. A change met on the way
 * waits for the end, so the last items get their turn too.
 *
 * @internal
 */
export class GroundFollower {
  protected readonly watch = new GroundWatch()
  /** The next item to place again; infinite between two passes. */
  protected next = Number.POSITIVE_INFINITY

  /** @param place Reads the ground under an item again, and places it there. */
  constructor(protected readonly place: (index: number) => void) {}

  /** Call it every frame. Asks for the next frame while items wait. @hot */
  update(earth: Earth, deltaSeconds: number, itemCount: number): void {
    if (this.next === Number.POSITIVE_INFINITY) {
      if (!this.watch.hasChanged(earth, deltaSeconds)) return

      this.next = 0
    }

    const endMilliseconds = performance.now() + FOLLOW_MILLISECONDS

    while (this.next < itemCount && performance.now() < endMilliseconds) this.place(this.next++)

    // After the last item too: that frame sees whether the ground changed on the way.
    earth.requestFrame()
    if (this.next >= itemCount) this.next = Number.POSITIVE_INFINITY
  }

  /** The items were all placed: those that waited have no need to. */
  placedAll(): void {
    this.next = Number.POSITIVE_INFINITY
  }
}

/**
 * The terrain's height at a position, or null where none is in view.
 *
 * @internal
 */
export const readGround = (earth: Earth | null, longitudeDegrees: number, latitudeDegrees: number): number | null =>
  earth?.terrain?.sampleElevation(wrapDegrees(longitudeDegrees) * DEGREES, latitudeDegrees * DEGREES) ?? null
