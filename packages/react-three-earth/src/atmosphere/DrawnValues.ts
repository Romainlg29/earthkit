/** Frames a map may keep its content at most, whatever its values say: a change nobody counted shows within half a second. */
const LONGEST_REST_FRAMES = 30

const INITIAL_VALUES = 64

/**
 * The numbers a texture was drawn from, so that it is drawn again only when one has moved from what it holds by more
 * than its tolerance. Each frame: `begin`, `follow` each value in the same order, then draw if `stale` and call `drawn`.
 *
 * @internal
 */
export class DrawnValues {
  /** What the texture holds (NaN before the first draw: any value then differs). Typed: V8 may box each fraction in a plain array. */
  protected held = new Float64Array(INITIAL_VALUES).fill(Number.NaN)
  protected current = new Float64Array(INITIAL_VALUES)
  protected index = 0
  /** How far each number of a place (`followPlace`) may move before the texture is drawn again. */
  placeToleranceMeters = 0
  protected framesAtRest = 0
  protected staleValue = true

  /** @param longestRestFrames Frames the texture may keep its content whatever its values; Infinity when nothing goes uncounted. */
  constructor(protected readonly longestRestFrames = LONGEST_REST_FRAMES) {}

  /** Whether the texture must be drawn again. */
  get stale(): boolean {
    return this.staleValue
  }

  /** @hot */
  begin(): void {
    this.index = 0
    this.framesAtRest++
    this.staleValue = this.framesAtRest >= this.longestRestFrames
  }

  /** @hot */
  follow(value: number, tolerance = 0): void {
    if (this.index === this.held.length) this.grow()

    const held = this.held[this.index]!

    this.current[this.index++] = value
    // Not `>`: a NaN on either side counts as a change.
    if (!(Math.abs(value - held) <= tolerance)) this.staleValue = true
  }

  /** Follows a place, metres, within `placeToleranceMeters`. In an array: V8 allocates each fraction handed to a function it does not inline. @hot */
  followPlace(values: Float64Array): void {
    const tolerance = this.placeToleranceMeters

    for (let index = 0; index < values.length; index++) {
      if (this.index === this.held.length) this.grow()

      const value = values[index]!
      const held = this.held[this.index]!

      this.current[this.index++] = value
      if (!(Math.abs(value - held) <= tolerance)) this.staleValue = true
    }
  }

  /** The texture now holds the values followed since `begin`. @hot */
  drawn(): void {
    for (let index = 0; index < this.index; index++) this.held[index] = this.current[index]!

    this.framesAtRest = 0
    this.staleValue = false
  }

  /** Draws again next time, whatever the values. */
  invalidate(): void {
    this.held.fill(Number.NaN)
    this.staleValue = true
  }

  /** Room for twice as many values, those not drawn yet NaN. */
  protected grow(): void {
    const { held, current } = this

    this.held = new Float64Array(held.length * 2).fill(Number.NaN)
    this.held.set(held)
    this.current = new Float64Array(held.length * 2)
    this.current.set(current)
  }
}

/** A definition's `revision`, read now; NaN (never equal: drawn every frame) without one. @internal */
export const readRevision = (revision: number | (() => number) | undefined): number => {
  if (revision === undefined) return Number.NaN

  return typeof revision === 'function' ? revision() : revision
}
