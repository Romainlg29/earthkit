/** Vertices each step of a fill works through before it gives way. */
const POINTS_PER_STEP = 1000
/** Scanlines a texel is sampled with; along them its share is exact. */
const SCANLINES_PER_TEXEL = 4
/** Crossings sorted by insertion, faster than the array's own sort up to about here. */
const INSERTION_SORT_LIMIT = 24

/**
 * Fills polygons on a square map of texels. Each edge is met once, on the scanlines it crosses: a lake's shore can have
 * tens of thousands of them. The buffers are kept, and grow to the largest polygon.
 *
 * @internal
 */
export class PolygonFill {
  /** The crossings of scanline `line` are in `columns` from `starts[line]` to `starts[line + 1]`. */
  protected readonly starts: Uint32Array
  protected columns = new Float64Array(1024)
  /** Where the next crossing of each scanline goes. */
  protected readonly next: Uint32Array
  /** The share of a row's texels inside, summed over its scanlines. */
  protected readonly shares: Float32Array
  protected readonly size: number
  protected firstLine = 0
  protected lastLine = -1
  /** Vertices worked through since the last pause. */
  protected points = 0

  constructor(size: number) {
    this.size = size
    this.starts = new Uint32Array(size * SCANLINES_PER_TEXEL + 1)
    this.next = new Uint32Array(size * SCANLINES_PER_TEXEL)
    this.shares = new Float32Array(size)
  }

  /** Raises each texel of `coverage` to the share of it the polygons cover. Overlapping ones (a river cut into map tiles) join without a seam. */
  *cover(polygons: readonly (readonly Float64Array[])[], coverage: Float32Array): Generator<void, void, void> {
    for (const rings of polygons) {
      const [lowest, highest] = this.rowsReached(rings)

      if (lowest > highest) continue

      this.firstLine = lowest * SCANLINES_PER_TEXEL
      this.lastLine = (highest + 1) * SCANLINES_PER_TEXEL - 1
      this.starts.fill(0, this.firstLine, this.lastLine + 2)

      yield* this.addRings(rings, true)
      this.makeRoom()
      yield* this.addRings(rings, false)

      for (let row = lowest; row <= highest; row++) {
        this.coverRow(row, coverage)
        if (this.isStepOver(this.size / 8 + this.crossingsIn(row) / 8)) yield
      }
    }
  }

  protected isStepOver(points: number): boolean {
    this.points += points
    if (this.points < POINTS_PER_STEP) return false

    this.points = 0

    return true
  }

  /** The first and last rows the rings reach, the first past the last when none. */
  protected rowsReached(rings: readonly Float64Array[]): [number, number] {
    let lowest = Infinity
    let highest = -Infinity

    for (const ring of rings) {
      for (let index = 1; index < ring.length; index += 2) {
        lowest = Math.min(lowest, ring[index]!)
        highest = Math.max(highest, ring[index]!)
      }
    }

    return [Math.max(0, Math.floor(lowest)), Math.min(this.size - 1, Math.floor(highest))]
  }

  /** Counts the crossings of the rings' edges, or once there is room writes them. */
  protected *addRings(rings: readonly Float64Array[], isCounting: boolean): Generator<void, void, void> {
    for (const ring of rings) {
      for (let start = 0; start < ring.length; start += POINTS_PER_STEP * 2) {
        const end = Math.min(ring.length, start + POINTS_PER_STEP * 2)

        this.addEdges(ring, start, end, isCounting)
        if (this.isStepOver((end - start) / 2)) yield
      }
    }
  }

  /** Adds the edges that end at the vertices from `start` to `end`. */
  protected addEdges(ring: Float64Array, start: number, end: number, isCounting: boolean): void {
    let from = start === 0 ? ring.length - 2 : start - 2

    for (let to = start; to < end; to += 2) {
      this.addEdge(ring, from, to, isCounting)
      from = to
    }
  }

  protected addEdge(ring: Float64Array, from: number, to: number, isCounting: boolean): void {
    const { starts, next, columns, lastLine } = this
    const fromX = ring[from]!
    const fromY = ring[from + 1]!
    const toX = ring[to]!
    const toY = ring[to + 1]!
    const lowest = Math.min(fromY, toY)
    const highest = Math.max(fromY, toY)

    // From a scanline early, so rounding cannot leave one out
    for (let line = Math.max(this.firstLine, Math.floor(lowest * SCANLINES_PER_TEXEL - 0.5)); line <= lastLine; line++) {
      const y = (line + 0.5) / SCANLINES_PER_TEXEL

      if (y >= highest) return

      // Half-open, so a vertex on the scanline counts once
      if (y < lowest) continue

      if (isCounting) starts[line + 1]!++
      else columns[next[line]!++] = fromX + ((y - fromY) / (toY - fromY)) * (toX - fromX)
    }
  }

  /** Turns the counts, each kept one scanline ahead, into where every scanline starts. */
  protected makeRoom(): void {
    const { starts, next } = this
    let count = 0

    for (let line = this.firstLine; line <= this.lastLine; line++) {
      next[line] = count
      count += starts[line + 1]!
      starts[line + 1] = count
    }

    if (count > this.columns.length) this.columns = new Float64Array(count * 2)
  }

  protected coverRow(row: number, coverage: Float32Array): void {
    const { starts, columns, shares, size } = this

    shares.fill(0)
    for (let line = row * SCANLINES_PER_TEXEL; line < (row + 1) * SCANLINES_PER_TEXEL; line++) {
      const end = starts[line + 1]!

      this.sortCrossings(starts[line]!, end)
      for (let at = starts[line]!; at + 1 < end; at += 2) this.addSpan(columns[at]!, columns[at + 1]!)
    }

    for (let column = 0; column < size; column++) {
      const share = shares[column]! / SCANLINES_PER_TEXEL

      if (share > coverage[row * size + column]!) coverage[row * size + column] = Math.min(share, 1)
    }
  }

  protected crossingsIn(row: number): number {
    return this.starts[(row + 1) * SCANLINES_PER_TEXEL]! - this.starts[row * SCANLINES_PER_TEXEL]!
  }

  protected sortCrossings(start: number, end: number): void {
    const { columns } = this

    if (end - start > INSERTION_SORT_LIMIT) {
      columns.subarray(start, end).sort()

      return
    }

    for (let index = start + 1; index < end; index++) {
      const column = columns[index]!
      let at = index

      for (; at > start && columns[at - 1]! > column; at--) columns[at] = columns[at - 1]!

      columns[at] = column
    }
  }

  /** Adds a scanline's span to the texels it covers, the first and last by their share. */
  protected addSpan(from: number, to: number): void {
    const { shares, size } = this
    const start = Math.max(from, 0)
    const end = Math.min(to, size)

    if (end <= start) return

    const first = Math.floor(start)
    const last = Math.min(Math.floor(end), size - 1)

    if (first === last) {
      shares[first]! += end - start

      return
    }

    shares[first]! += first + 1 - start
    for (let column = first + 1; column < last; column++) shares[column]! += 1

    shares[last]! += end - last
  }
}
