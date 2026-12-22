import { heightsDiffer, samplePatch, type GroundPatch } from './GroundPatch.js'
import type { GroundPhysics } from './groundPhysics.js'
import type { GroundSampler } from './GroundSampler.js'

/** A change of the ground smaller than this keeps the collider, metres: rebuilding it would wake every body for nothing. */
const HEIGHT_CHANGE_METERS = 0.005
/**
 * How far the grid's lines lie from the origin's, in cells. Rapier's rays miss a heightfield they meet exactly on a line
 * of its grid (half of them, measured), and apps place bodies at round numbers: this keeps the lines off those.
 */
const GRID_OFFSET_CELLS = 0.3717
/** Columns and rows are packed in one number: this many of each, centred on the origin. */
const KEY_SIDE = 2 ** 21

/** A patch bodies are near: its ground once loaded, and its collider. */
interface PatchEntry<Collider> {
  /** How many bodies are near it. */
  users: number
  /** The heights `physics` has; null until the ground first loaded. */
  patch: GroundPatch | null
  collider: Collider | null
  /** Whether the terrain changed since it was last read. */
  stale: boolean
  readonly westMeters: number
  readonly southMeters: number
}

/** Columns and rows of patches, both ends included. */
export interface PatchRange {
  firstColumn: number
  lastColumn: number
  firstRow: number
  lastRow: number
}

/**
 * The patches of ground near the bodies, on a fixed grid, each one collider however many bodies share it.
 *
 * @internal
 */
export class PatchGrid<Collider> {
  readonly patchSizeMeters: number
  /** Called when a patch's ground changed under the bodies, with the heights before. */
  onPatchChanged: ((before: GroundPatch, after: GroundPatch) => void) | null = null
  protected readonly entries = new Map<number, PatchEntry<Collider>>()
  protected readonly offsetMeters: number
  protected scratchHeights: Float32Array
  protected staleCount = 0

  constructor(
    protected readonly physics: GroundPhysics<Collider>,
    protected readonly cellSizeMeters: number,
    protected readonly cells: number,
  ) {
    this.patchSizeMeters = cellSizeMeters * cells
    this.offsetMeters = cellSizeMeters * GRID_OFFSET_CELLS
    this.scratchHeights = new Float32Array((cells + 1) ** 2)
  }

  /** Whether some patch waits for `refresh`. */
  get hasStale(): boolean {
    return this.staleCount > 0
  }

  /** The number of patches whose ground is loaded. */
  get loadedCount(): number {
    let count = 0

    for (const entry of this.entries.values()) if (entry.patch !== null) count++

    return count
  }

  /** The ground of the patch over a point, or null while it is not loaded. @hot */
  patchAt(eastMeters: number, northMeters: number): GroundPatch | null {
    return this.entries.get(this.keyAt(eastMeters, northMeters))?.patch ?? null
  }

  /** The patches a square of `reachMeters` around a point touches. */
  rangeAround(eastMeters: number, northMeters: number, reachMeters: number): PatchRange {
    return {
      firstColumn: this.lineAt(eastMeters - reachMeters),
      lastColumn: this.lineAt(eastMeters + reachMeters),
      firstRow: this.lineAt(northMeters - reachMeters),
      lastRow: this.lineAt(northMeters + reachMeters),
    }
  }

  /** Counts a body near every patch of the range, adding those not there yet. */
  acquire(range: Readonly<PatchRange>): void {
    for (let row = range.firstRow; row <= range.lastRow; row++) {
      for (let column = range.firstColumn; column <= range.lastColumn; column++) {
        const key = keyOf(column, row)
        const entry = this.entries.get(key)

        if (entry !== undefined) {
          entry.users++
          continue
        }

        this.entries.set(key, {
          users: 1,
          patch: null,
          collider: null,
          stale: true,
          westMeters: column * this.patchSizeMeters + this.offsetMeters,
          southMeters: row * this.patchSizeMeters + this.offsetMeters,
        })
        this.staleCount++
      }
    }
  }

  /** Undoes `acquire`, removing the patches no body is near any more. */
  release(range: Readonly<PatchRange>): void {
    for (let row = range.firstRow; row <= range.lastRow; row++) {
      for (let column = range.firstColumn; column <= range.lastColumn; column++) {
        const key = keyOf(column, row)
        const entry = this.entries.get(key)

        if (entry === undefined || --entry.users > 0) continue

        this.entries.delete(key)
        if (entry.stale) this.staleCount--

        if (entry.patch !== null) this.physics.removePatch(entry.collider as Collider)
      }
    }
  }

  /** Every patch reads its ground again: the terrain changed. @hot */
  markStale(): void {
    for (const entry of this.entries.values()) entry.stale = true

    this.staleCount = this.entries.size
  }

  /** Reads the patch over a point now, if its ground was never loaded. @hot */
  loadAt(ground: GroundSampler, eastMeters: number, northMeters: number): void {
    const entry = this.entries.get(this.keyAt(eastMeters, northMeters))

    if (entry?.stale === true && entry.patch === null) this.read(ground, entry)
  }

  /**
   * Reads waiting patches, those with no ground first, until `deadlineMilliseconds` (`performance.now()`). At least one with
   * ground and one without, so patches at the edge of the loaded terrain never keep the others on old ground.
   */
  refresh(ground: GroundSampler, deadlineMilliseconds: number): void {
    this.refreshWhere(ground, deadlineMilliseconds, true)
    this.refreshWhere(ground, deadlineMilliseconds, false)
  }

  /** Removes every collider. */
  clear(): void {
    for (const entry of this.entries.values()) if (entry.patch !== null) this.physics.removePatch(entry.collider as Collider)

    this.entries.clear()
    this.staleCount = 0
  }

  /** Reads the waiting patches that have (or lack) ground, one at least. */
  protected refreshWhere(ground: GroundSampler, deadlineMilliseconds: number, missing: boolean): void {
    for (const [key, entry] of this.entries) {
      if (!entry.stale || (entry.patch === null) !== missing) continue

      this.read(ground, entry)
      // Last in turn now: while tiles keep loading, every patch goes stale each frame and the budget reads only a few.
      this.entries.delete(key)
      this.entries.set(key, entry)
      if (performance.now() >= deadlineMilliseconds) return
    }
  }

  protected read(ground: GroundSampler, entry: PatchEntry<Collider>): void {
    entry.stale = false
    this.staleCount--
    const { cellSizeMeters, cells, physics } = this
    const heightsMeters = this.scratchHeights
    const patch: GroundPatch = { westMeters: entry.westMeters, southMeters: entry.southMeters, cellSizeMeters, cells, heightsMeters }

    // Partly loaded ground waits for the terrain's next change, on the heights it had.
    if (!samplePatch(ground, patch, heightsMeters)) return

    const before = entry.patch

    if (before !== null && !heightsDiffer(before.heightsMeters, heightsMeters, HEIGHT_CHANGE_METERS)) return

    // The new collider first: an engine never sees the bodies without ground.
    const collider = physics.addPatch(patch)

    if (before !== null) physics.removePatch(entry.collider as Collider)

    entry.collider = collider
    entry.patch = patch
    this.scratchHeights = before?.heightsMeters ?? new Float32Array(heightsMeters.length)
    if (before !== null) this.onPatchChanged?.(before, patch)
  }

  /** The column (or row) of patches a point's east (or north) falls in. @hot */
  protected lineAt(meters: number): number {
    return Math.floor((meters - this.offsetMeters) / this.patchSizeMeters)
  }

  /** @hot */
  protected keyAt(eastMeters: number, northMeters: number): number {
    return keyOf(this.lineAt(eastMeters), this.lineAt(northMeters))
  }
}

/** @hot */
const keyOf = (column: number, row: number): number => (row + KEY_SIDE / 2) * KEY_SIDE + column + KEY_SIDE / 2
