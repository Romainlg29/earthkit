import { isMissingPicture } from './XYZImageryOverlay.js'

/** How long failed ground textures wait before each new try, all of them together. */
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
  setRegionVisible(range: number[], visible: boolean): void
  /** A promise, unless the texture is there already. */
  lockTexture(range: number[]): unknown
  releaseTexture(range: number[]): void
  /** Holds the source tiles that did not fail. Returns what lets go of them. */
  keepImages?(range: number[]): () => void
}

/** What `FailedTextureRetry` reads of upstream's `ImageOverlayPlugin`, whose private methods it calls. */
export interface FailedTextureHost {
  readonly overlays: readonly object[]
  readonly overlayInfo: ReadonlyMap<object, { tileInfo: ReadonlyMap<object, TileTexture> }>
  readonly tileControllers: ReadonlyMap<object, AbortController>
  readonly tiles: { readonly visibleTiles: ReadonlySet<object> } | null
  _fetchTileOverlayTexture(tile: object, overlay: object, info: object): Promise<void>
}

/** 3DTilesRenderer 0.5.4's `FAILED` loading state (`constants.js`). */
const TILE_FAILED = -1

interface TerrainTile {
  internal?: { loadingState: number }
}

interface FailedTexture {
  tile: object
  overlay: TextureOverlay & object
  info: TileTexture
  range: number[]
  /** Lets go of its source tiles that did not fail. */
  releaseKept: (() => void) | undefined
}

/**
 * Asks again for the ground textures whose download failed, which upstream leaves bare until their tile loads again. In
 * the background: a terrain tile that waited for its texture would hold one of the few places in which tiles load.
 *
 * All that failed are asked for together, as upstream's `resetFailedOverlays` does: the cache keeps a failed source tile
 * as long as one texture holds it. One that always fails therefore spaces out the tries of the others too.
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
  /** Textures over a tile the server does not have. */
  protected readonly missing = new WeakSet<object>()

  /** `show`: the texture of a terrain tile arrived. */
  constructor(
    protected readonly host: FailedTextureHost,
    protected readonly show: (tile: object) => void,
  ) {}

  /** Call it when the texture of an overlay on a terrain tile fails (`load-error`). */
  report(tile: object, overlay: object, error: unknown): void {
    if (isMissingPicture(error)) {
      const info = this.host.overlayInfo.get(overlay)?.tileInfo.get(tile)

      if (info !== undefined) this.missing.add(info)

      return
    }

    if (this.running) this.failedMeanwhile = true
    else this.schedule()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) clearTimeout(this.timer)
  }

  protected schedule(): void {
    if (this.timer !== null || this.disposed) return

    const delay = RETRY_DELAYS_MILLISECONDS[this.tries]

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

    const loads = textures.map(texture => this.load(texture))

    // The new tries hold them now.
    for (const { releaseKept } of textures) releaseKept?.()

    await Promise.allSettled(loads)
    this.running = false
    const givesUp = this.tries === RETRY_DELAYS_MILLISECONDS.length

    // After giving up, the next texture that fails starts the tries again, for all.
    if (!this.failedMeanwhile || givesUp) this.tries = 0

    if (this.failedMeanwhile && !givesUp) this.schedule()
  }

  /** Lets go of every texture that failed, or will not be drawn. Returns those to ask for again. */
  protected releaseFailed(): FailedTexture[] {
    const textures: FailedTexture[] = []

    for (const overlay of this.host.overlays as Array<TextureOverlay & object>) {
      for (const [tile, info] of this.host.overlayInfo.get(overlay)?.tileInfo ?? []) {
        const { range } = info
        // They would keep a failed source tile from the others.
        const unused = this.missing.has(info) || (tile as TerrainTile).internal?.loadingState === TILE_FAILED

        if (range === null || !(info.failed || unused)) continue

        if (unused && this.host.tiles?.visibleTiles.has(tile) === true) overlay.setRegionVisible(range, false)

        info.failed = false
        info.range = null
        if (!unused) textures.push({ tile, overlay, info, range, releaseKept: overlay.keepImages?.(range) })

        overlay.releaseTexture(range)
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
    if (!info.failed && !controller.signal.aborted) this.show(tile)
  }
}
