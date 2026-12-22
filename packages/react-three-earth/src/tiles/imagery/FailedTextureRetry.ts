/** How long failed ground textures wait before each new try, all of them together. The last one also spaces the tries after it. */
const RETRY_DELAYS_MILLISECONDS = [500, 2000, 5000, 15_000, 30_000, 60_000]
/** Promise turns after which 3DTilesRenderer's cache has let go of what was released: the region, then its source tiles. */
const RELEASE_TURNS = 20

/** Upstream's state of one overlay on one terrain tile. */
interface TileTexture {
  /** The part of the overlay it locks; null while it locks none. */
  range: number[] | null
  failed: boolean
}

/** The part of an overlay that locks textures. */
interface TextureOverlay {
  /** A promise, unless the texture is there already. */
  lockTexture(range: number[]): unknown
  releaseTexture(range: number[]): void
}

/** What `FailedTextureRetry` reads of upstream's `ImageOverlayPlugin`, whose private methods it calls. */
export interface FailedTextureHost {
  readonly overlays: readonly object[]
  readonly overlayInfo: ReadonlyMap<object, { tileInfo: ReadonlyMap<object, TileTexture> }>
  readonly tileControllers: ReadonlyMap<object, AbortController>
  _fetchTileOverlayTexture(tile: object, overlay: object, info: object): Promise<void>
  _updateLayers(tile: object): void
}

interface FailedTexture {
  tile: object
  overlay: TextureOverlay & object
  info: TileTexture
  range: number[]
}

/**
 * Asks again for the ground textures whose download failed, which upstream leaves bare until their tile loads again. In
 * the background: a terrain tile that waited for its texture would hold one of the few places in which tiles load.
 *
 * All that failed are asked for together, as upstream's `resetFailedOverlays` does: the cache keeps a failed source tile
 * as long as one texture holds it.
 *
 * @internal
 */
export class FailedTextureRetry {
  protected timer: ReturnType<typeof setTimeout> | null = null
  /** Tries since all textures were last whole. */
  protected tries = 0
  protected running = false
  protected failedMeanwhile = false
  protected disposed = false

  /** `onRestored`: a texture arrived, and its tile shows it from the next frame on. */
  constructor(
    protected readonly host: FailedTextureHost,
    protected readonly onRestored: () => void,
  ) {}

  /** Call it when a texture fails (`load-error`). */
  report(error: unknown): void {
    // The answer was no picture: a tile the server does not have (404).
    if ((error as Error | undefined)?.name === 'InvalidStateError') return

    if (this.running) this.failedMeanwhile = true
    else this.schedule()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) clearTimeout(this.timer)
  }

  protected schedule(): void {
    if (this.timer !== null || this.disposed) return

    const delay = RETRY_DELAYS_MILLISECONDS[Math.min(this.tries, RETRY_DELAYS_MILLISECONDS.length - 1)]

    this.timer = setTimeout(() => {
      this.timer = null
      void this.run()
    }, delay)
  }

  protected async run(): Promise<void> {
    this.running = true
    this.failedMeanwhile = false
    this.tries++
    const textures = this.releaseFailed()

    // No frame runs meanwhile, so no tile is shown, hidden or let go while it locks nothing.
    for (let turn = 0; turn < RELEASE_TURNS; turn++) await Promise.resolve()

    await Promise.all(textures.map(texture => this.load(texture)))
    this.running = false
    if (!this.failedMeanwhile) this.tries = 0
    // Past the last delay the next texture that fails starts the tries again.
    else if (this.tries < RETRY_DELAYS_MILLISECONDS.length) this.schedule()
  }

  protected releaseFailed(): FailedTexture[] {
    const textures: FailedTexture[] = []

    for (const overlay of this.host.overlays as Array<TextureOverlay & object>) {
      for (const [tile, info] of this.host.overlayInfo.get(overlay)?.tileInfo ?? []) {
        const { range } = info

        if (!info.failed || range === null) continue

        info.failed = false
        info.range = null
        overlay.releaseTexture(range)
        textures.push({ tile, overlay, info, range })
      }
    }

    return textures
  }

  protected async load({ tile, overlay, info, range }: FailedTexture): Promise<void> {
    const { overlayInfo, tileControllers } = this.host
    const controller = tileControllers.get(tile)

    if (controller === undefined || controller.signal.aborted || overlayInfo.get(overlay)?.tileInfo.get(tile) !== info) return

    info.range = range
    // A failure is reported by the fetch below.
    void Promise.resolve(overlay.lockTexture(range)).catch(() => {})
    await this.host._fetchTileOverlayTexture(tile, overlay, info)
    if (info.failed || controller.signal.aborted) return

    this.host._updateLayers(tile)
    this.onRestored()
  }
}
