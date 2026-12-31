import type { LoadedBucket, RegionContents, RegionTile } from '../mapStyleOverlaySupport.js'

/** What changed under a region since it was drawn: some of its tiles, by key, or anything ('everything'). */
export type Staleness = ReadonlySet<string> | 'everything'

export const mergeStaleness = (first: Staleness | null | undefined, second: Staleness): Staleness => {
  if (first == null) return second

  return first === 'everything' || second === 'everything' ? 'everything' : new Set([...first, ...second])
}

/** Whether a tile puts anything in a region. A ring tile's shapes and images never reach it; its heights shade the edges. */
const drawsSomething = ({ textOnly }: RegionTile, { bucket }: LoadedBucket): boolean =>
  bucket.text !== null || bucket.layers.length > 0 || bucket.raster?.kind === 'dem' || (!textOnly && (bucket.shapes !== null || bucket.raster != null))

/** The keys of the tiles that put something in the region. */
export const drawnTileKeys = ({ tiles, buckets }: RegionContents): Set<string> =>
  new Set(tiles.filter((tile, index) => drawsSomething(tile, buckets[index]!)).map(tile => tile.key))

/**
 * Whether a region looks the same after a change: the same tiles draw in it (a style without labels no longer reads
 * the ring's), and none of them changed.
 */
export const looksTheSame = (staleness: Staleness, before: ReadonlySet<string> | undefined, now: ReadonlySet<string>): boolean => {
  if (staleness === 'everything' || before?.size !== now.size) return false

  for (const key of now) if (!before.has(key) || staleness.has(key)) return false

  return true
}
