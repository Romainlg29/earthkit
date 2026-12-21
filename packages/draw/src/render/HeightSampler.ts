import { type Earth } from '@earthkit/globe'

/** New terrain heights sampled per frame (each is a raycast); the rest wait for the next frames. */
const HEIGHT_SAMPLES_PER_FRAME = 24
/** Positions this close share a remembered height: about a centimetre. */
const HEIGHT_KEY_DEGREES = 1e-7

/**
 * Terrain heights of positions, for drawing over the map where the ground is: raycasts are cached by position and
 * limited per frame.
 *
 * @example
 * ```ts
 * import { HeightSampler } from '@earthkit/draw'
 * const heights = new HeightSampler(earth)
 * ```
 */
export class HeightSampler {
  /** By longitude, then latitude, in steps of `HEIGHT_KEY_DEGREES`: number keys, as a text one would be written per lookup. */
  protected readonly heights = new Map<number, Map<number, number>>()
  protected rememberedCount = 0
  protected samplesLeft = HEIGHT_SAMPLES_PER_FRAME
  /** True when a height was left unsampled this frame: draw again next frame. */
  pending = false

  constructor(protected readonly earth: Earth) {}

  /** @hot */
  protected remembered(longitude: number, latitude: number): number | undefined {
    return this.heights.get(Math.round(longitude / HEIGHT_KEY_DEGREES))?.get(Math.round(latitude / HEIGHT_KEY_DEGREES))
  }

  /** Records a height known from elsewhere (the ground under a tap). */
  remember(longitude: number, latitude: number, heightMeters: number): void {
    if (this.rememberedCount > 4096) this.clear()

    const longitudeKey = Math.round(longitude / HEIGHT_KEY_DEGREES)
    const latitudeKey = Math.round(latitude / HEIGHT_KEY_DEGREES)
    let alongMeridian = this.heights.get(longitudeKey)

    if (alongMeridian === undefined) this.heights.set(longitudeKey, (alongMeridian = new Map<number, number>()))

    if (!alongMeridian.has(latitudeKey)) this.rememberedCount++

    alongMeridian.set(latitudeKey, heightMeters)
  }

  /**
   * The terrain height at a position: the remembered one (sampled before, or a tap's), else sampled now within the
   * per-frame budget, else `fallback` (and `pending` turns true, so the overlay draws again). With `immediate` (for
   * one-off uses, such as the base of a solid being created), it samples the terrain now, as loaded now, whatever the
   * budget and whatever was remembered (a tap's height may come from coarser tiles), falling back to the remembered
   * height, then to `fallback`.
   */
  heightAt(longitude: number, latitude: number, fallback = 0, { immediate = false }: { immediate?: boolean } = {}): number {
    const known = this.remembered(longitude, latitude)

    if (immediate) {
      const height = this.earth.queryTerrainElevation([longitude, latitude])

      if (height === null) return known ?? fallback

      this.remember(longitude, latitude, height)

      return height
    }

    if (known !== undefined) return known

    if (this.samplesLeft <= 0) {
      this.pending = true

      return fallback
    }

    this.samplesLeft--
    const height = this.earth.queryTerrainElevation([longitude, latitude])

    // Not loaded yet: try again later rather than remembering sea level.
    if (height === null) {
      this.pending = true

      return fallback
    }

    this.remember(longitude, latitude, height)

    return height
  }

  /** Call once per frame, before sampling. */
  startFrame(): void {
    this.samplesLeft = HEIGHT_SAMPLES_PER_FRAME
    this.pending = false
  }

  /** Forgets every height: the terrain changed. */
  clear(): void {
    this.heights.clear()
    this.rememberedCount = 0
  }
}
