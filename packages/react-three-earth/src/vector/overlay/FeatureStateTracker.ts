import type { LoadedBucket } from '../mapStyleOverlaySupport.js'
import type { TileBucket } from '../worker/types.js'

/**
 * Feature-state changes a `MapStyleOverlay` sent to its backend, and the loaded buckets each feature is drawn in: a
 * change redraws the buckets drawing it with colour slots and processes again those that bake it.
 *
 * @internal
 */
export class FeatureStateTracker {
  /** Feature-state messages sent to the backend so far. */
  version = 0

  /** When each feature last changed, in `version` counts. */
  readonly changedAt = new Map<string, number>()

  /** Tile requests in flight, by the version they were sent at (to prune `changedAt`). */
  protected readonly inFlight = new Map<number, number>()

  /** Loaded buckets drawing each feature with colour slots (redraw on a change). */
  protected readonly colors = new Map<string, Set<LoadedBucket>>()

  /** Loaded buckets baking each feature (process again on a change). */
  protected readonly rebuild = new Map<string, Set<LoadedBucket>>()

  /** Counts a tile request in flight from now; pass the returned version to `endRequest`. */
  beginRequest(): number {
    this.count(this.version, 1)

    return this.version
  }

  endRequest(version: number): void {
    this.count(version, -1)
  }

  protected count(version: number, change: 1 | -1): void {
    const count = (this.inFlight.get(version) ?? 0) + change

    if (count === 0) this.inFlight.delete(version)
    else this.inFlight.set(version, count)
  }

  /** Whether a bucket bakes a feature whose state changed after the bucket's request was sent. */
  isStale(bucket: TileBucket): boolean {
    return bucket.rebuildFeatureKeys.some(feature => (this.changedAt.get(feature) ?? 0) > bucket.featureStateVersion)
  }

  /** Records a change of these features: a new version, returned. */
  record(keys: Iterable<string>): number {
    const version = ++this.version

    for (const key of keys) this.changedAt.set(key, version)

    this.prune()

    return version
  }

  /**
   * Forgets changes no tile in flight can have missed: a bucket is stale only for changes made after its request was
   * sent, and later requests reach the backend after the change.
   */
  protected prune(): void {
    let oldest = this.version

    for (const version of this.inFlight.keys()) oldest = Math.min(oldest, version)

    for (const [key, version] of this.changedAt) if (version <= oldest) this.changedAt.delete(key)
  }

  /** Adds a loaded bucket's features to the index, or removes them. */
  index(loaded: LoadedBucket, add: boolean): void {
    indexKeys(this.colors, loaded.bucket.featureStateKeys, loaded, add)
    indexKeys(this.rebuild, loaded.bucket.rebuildFeatureKeys, loaded, add)
  }

  /** Adds the keys of the buckets drawing these features with colour slots to `redraw`, of those baking them to `rebuild`. */
  collectBuckets(features: Iterable<string>, redraw: Set<string>, rebuild: Set<string>): void {
    for (const feature of features) {
      for (const loaded of this.colors.get(feature) ?? []) redraw.add(loaded.key)

      for (const loaded of this.rebuild.get(feature) ?? []) rebuild.add(loaded.key)
    }
  }
}

const indexKeys = (index: Map<string, Set<LoadedBucket>>, keys: readonly string[], loaded: LoadedBucket, add: boolean): void => {
  for (const key of keys) {
    let set = index.get(key)

    if (add) {
      if (set === undefined) index.set(key, (set = new Set()))

      set.add(loaded)
    } else if (set !== undefined) {
      set.delete(loaded)
      if (set.size === 0) index.delete(key)
    }
  }
}
