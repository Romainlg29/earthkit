import type { StyleImage } from '../worker/types.js'

/**
 * The runtime images of a `MapStyleOverlay` (`addImage`), the tiles that used each, and the missing ones already
 * reported.
 *
 * @internal
 */
export class StyleImageRegistry {
  /** Runtime images as last set; the worker's copy follows through `set`. */
  readonly images: Map<string, StyleImage>

  /** Whether a snapshot handed `images` to the backend: later changes are sent as messages. */
  sent = false

  /** Settles when the backend is ready (or failed): image changes queue behind it, in order. */
  protected queue: Promise<unknown>

  /**
   * Bucket keys that used each image id, recorded when buckets load and kept after they leave the cache, so an image
   * change still finds regions whose buckets were evicted. Pruned to tiles of held regions.
   */
  protected readonly users = new Map<string, Set<string>>()

  /** Missing image ids already reported, so each is reported once until it is added. */
  protected readonly reportedMissing = new Set<string>()

  constructor(
    images: ReadonlyMap<string, StyleImage> | undefined,
    backendReady: Promise<unknown>,
    protected readonly onMissing: ((imageId: string) => void) | undefined,
  ) {
    this.images = new Map(images)
    this.queue = backendReady
  }

  /**
   * Adds (`image`) or removes (`null`) an image, then, once the backend has the images, runs `send` after the changes
   * before it. Resolves once `send` did.
   */
  set(id: string, image: StyleImage | null, send: () => Promise<void>): Promise<void> {
    if (image === null) this.images.delete(id)
    else this.images.set(id, image)

    this.reportedMissing.delete(id)
    if (!this.sent) return Promise.resolve() // the first snapshot sends the current images

    const run = this.queue.then(send)

    this.queue = run.catch(() => {})

    return run
  }

  /** Records the images a bucket used, in place of those it used before. */
  recordUsers(bucketKey: string, ids: readonly string[]): void {
    for (const users of this.users.values()) users.delete(bucketKey)

    for (const id of ids) {
      let users = this.users.get(id)

      if (users === undefined) this.users.set(id, (users = new Set()))

      users.add(bucketKey)
    }
  }

  /** The buckets recorded using an image. */
  usersOf(id: string): ReadonlySet<string> | undefined {
    return this.users.get(id)
  }

  /** Forgets users that are not `drawn`, so the record stays the size of the view. */
  pruneUsers(drawn: ReadonlySet<string>): void {
    for (const [id, users] of this.users) {
      for (const key of users) if (!drawn.has(key)) users.delete(key)

      if (users.size === 0) this.users.delete(id)
    }
  }

  /** Reports image ids not reported since they were last added. */
  reportMissing(ids: readonly string[]): void {
    for (const id of ids) {
      if (this.reportedMissing.has(id) || this.images.has(id)) continue

      this.reportedMissing.add(id)
      try {
        this.onMissing?.(id)
      } catch (error) {
        console.error(error)
      }
    }
  }
}
