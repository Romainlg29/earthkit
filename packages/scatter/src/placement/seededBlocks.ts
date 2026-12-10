/**
 * Where objects stand, as pure functions of the position and a seed, so every terrain tile that covers a place puts the
 * same objects there, at any level of detail.
 *
 * The ground is cut into cells of `spacingMeters` along the meridians (a grid over longitude and latitude, each cell
 * the same angle on both axes). Each cell can hold one object, at a random point inside it. Cells are grouped into
 * blocks of 2 × 2, 4 × 4, 8 × 8…: a block of level L picks one of its four children at random (a child block, then
 * its child, down to one cell), so its chosen cell is also chosen by the block below it. A cell's `level` is the
 * highest block that chose it. About a quarter of the cells chosen at a level are chosen at the next, so keeping the
 * cells of level L or more keeps one in 4^L, spread like a jittered grid at that block size.
 *
 * That is what thins the objects with distance at a constant density on screen: an object of level L shows out to
 * `fullDensityDistanceMeters · 2^L`, so four times fewer objects show each time the distance doubles, while they cover
 * four times less of the screen. A coarse tile (far from the camera) walks only the blocks of a high level, so its
 * cost does not grow with its area.
 */

/** Mean radius of the Earth, in metres: what turns `spacingMeters` into an angle. */
export const EARTH_MEAN_RADIUS_METERS = 6_371_008.8
/** The highest block level: blocks 65,536 cells wide (650 km at a 10 m spacing). */
export const MAXIMUM_SCATTER_LEVEL = 16

/** One place an object may stand, before the terrain's rules are applied. */
export interface ScatterCandidate {
  longitudeRadians: number
  latitudeRadians: number
  /** The cell's column and row, which seed everything random about its object. */
  column: number
  row: number
  /** The highest block level that chose the cell (see the module comment): coarser levels show farther away. */
  level: number
}

/**
 * A 32-bit hash of up to four integers (a mix of murmur3's finaliser), as an unsigned integer.
 * @example
 * import { hashIntegers } from '@earthkit/scatter/placement'
 *
 * const hash = hashIntegers(12, -3, 1, 0)
 */
export const hashIntegers = (a: number, b: number, c: number, d: number): number => {
  let hash = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d) ^ Math.imul(d | 0, 0x27d4eb2f)

  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16

  return hash >>> 0
}

/**
 * A random number in [0, 1) seeded by a cell and a purpose (`salt`).
 * @example
 * import { cellRandom } from '@earthkit/scatter/placement'
 *
 * // The same cell, seed and salt always give the same number.
 * const jitter = cellRandom(120, 340, 1, 1)
 */
export const cellRandom = (column: number, row: number, seed: number, salt: number): number => {
  return hashIntegers(column, row, seed + Math.imul(salt, 0x632be5ab), salt ^ 0x5bd1e995) / 4_294_967_296
}

/** Which of its four children a block of `level` picks: bit 0 is the column, bit 1 the row. */
const chosenChild = (level: number, blockColumn: number, blockRow: number, seed: number): number => {
  return hashIntegers(blockColumn, blockRow, seed, level * 0x1000193) & 3
}

/**
 * The cell a block of `level` chose, as [column, row].
 * @example
 * import { chosenCell } from '@earthkit/scatter/placement'
 *
 * // The cell that the block of level 3 at column 5, row 2 chose, with seed 1.
 * const [column, row] = chosenCell(3, 5, 2, 1)
 */
export const chosenCell = (level: number, blockColumn: number, blockRow: number, seed: number): [number, number] => {
  let column = blockColumn
  let row = blockRow

  for (let current = level; current >= 1; current--) {
    const child = chosenChild(current, column, row, seed)

    column = column * 2 + (child & 1)
    row = row * 2 + (child >> 1)
  }

  return [column, row]
}

/**
 * The highest level, from `knownLevel` up to `MAXIMUM_SCATTER_LEVEL`, whose block chose the cell, given that the block
 * of `knownLevel` did. Columns and rows may be negative: `>>` floors.
 * @example
 * import { cellLevel } from '@earthkit/scatter/placement'
 *
 * const level = cellLevel(120, 340, 0, 1)
 */
export const cellLevel = (column: number, row: number, knownLevel: number, seed: number): number => {
  let level = knownLevel

  for (let next = knownLevel + 1; next <= MAXIMUM_SCATTER_LEVEL; next++) {
    const shift = next - 1
    const expected = ((column >> shift) & 1) | (((row >> shift) & 1) << 1)

    if (chosenChild(next, column >> next, row >> next, seed) !== expected) break

    level = next
  }

  return level
}

/**
 * A cell's size, as an angle in radians, for a spacing between objects in metres.
 * @example
 * import { cellSizeRadians } from '@earthkit/scatter/placement'
 *
 * const cell = cellSizeRadians(7) // the angle of a 7 m grid cell
 */
export const cellSizeRadians = (spacingMeters: number): number => {
  return spacingMeters / EARTH_MEAN_RADIUS_METERS
}

/**
 * The lowest block level at which a region holds at most `maximumCount` cells: the level a tile walks so its cost stays
 * bounded. Regions are in radians (west, south, east, north).
 * @example
 * import { startLevelForRegion } from '@earthkit/scatter/placement'
 *
 * const degrees = Math.PI / 180
 * const level = startLevelForRegion(10 * degrees, 50 * degrees, 11 * degrees, 51 * degrees, 7, 16_384)
 */
export const startLevelForRegion = (west: number, south: number, east: number, north: number, spacingMeters: number, maximumCount: number): number => {
  const cell = cellSizeRadians(spacingMeters)
  const cells = ((east - west) / cell) * ((north - south) / cell)

  if (!(cells > maximumCount)) return 0

  return Math.min(MAXIMUM_SCATTER_LEVEL, Math.ceil(Math.log(cells / Math.max(1, maximumCount)) / Math.log(4)))
}

/**
 * Every candidate of a region (radians, west and south inclusive, east and north exclusive) at block `level` and
 * above, in no particular order. Cells across the region's edge belong to the region holding their point, so
 * neighbouring tiles never both place an object. Cells shrink east to west towards the poles (the grid is over
 * longitude): some are dropped there, by the cosine of their latitude, to keep the density per square metre.
 * @example
 * import { regionCandidates } from '@earthkit/scatter/placement'
 *
 * const degrees = Math.PI / 180
 * for (const candidate of regionCandidates(10 * degrees, 50 * degrees, 10.01 * degrees, 50.01 * degrees, 7, 0, 1)) {
 *   console.log(candidate.longitudeRadians, candidate.latitudeRadians, candidate.level)
 * }
 */
// oxlint-disable-next-line func-style -- generators cannot be arrows
export function* regionCandidates(
  west: number,
  south: number,
  east: number,
  north: number,
  spacingMeters: number,
  level: number,
  seed: number,
): Generator<ScatterCandidate, void, undefined> {
  const cell = cellSizeRadians(spacingMeters)
  const block = cell * 2 ** level
  const firstColumn = Math.floor(west / block)
  const lastColumn = Math.ceil(east / block) - 1
  const firstRow = Math.floor(south / block)
  const lastRow = Math.ceil(north / block) - 1
  const candidate: ScatterCandidate = { longitudeRadians: 0, latitudeRadians: 0, column: 0, row: 0, level: 0 }

  for (let blockRow = firstRow; blockRow <= lastRow; blockRow++) {
    for (let blockColumn = firstColumn; blockColumn <= lastColumn; blockColumn++) {
      const [column, row] = chosenCell(level, blockColumn, blockRow, seed)
      const longitude = (column + cellRandom(column, row, seed, 1)) * cell
      const latitude = (row + cellRandom(column, row, seed, 2)) * cell

      if (longitude < west || longitude >= east || latitude < south || latitude >= north) continue

      if (Math.cos(latitude) <= cellRandom(column, row, seed, 3)) continue

      candidate.longitudeRadians = longitude
      candidate.latitudeRadians = latitude
      candidate.column = column
      candidate.row = row
      candidate.level = cellLevel(column, row, level, seed)
      yield candidate
    }
  }
}

/**
 * Smooth value noise at a point (in noise cells), in [0, 1].
 * @example
 * import { valueNoise } from '@earthkit/scatter/placement'
 *
 * const noise = valueNoise(12.5, 3.25, 1)
 */
export const valueNoise = (x: number, y: number, seed: number): number => {
  const column = Math.floor(x)
  const row = Math.floor(y)
  const fractionX = x - column
  const fractionY = y - row
  const smoothX = fractionX * fractionX * (3 - 2 * fractionX)
  const smoothY = fractionY * fractionY * (3 - 2 * fractionY)
  const v00 = cellRandom(column, row, seed, 11)
  const v10 = cellRandom(column + 1, row, seed, 11)
  const v01 = cellRandom(column, row + 1, seed, 11)
  const v11 = cellRandom(column + 1, row + 1, seed, 11)
  const bottom = v00 + (v10 - v00) * smoothX
  const top = v01 + (v11 - v01) * smoothX

  return bottom + (top - bottom) * smoothY
}

/**
 * Patches of ground that hold objects (woods, scree), from three octaves of value noise about `patchSizeMeters` across:
 * 1 inside a patch, 0 outside, with a short soft edge. `coverage` is about the share of the ground inside patches;
 * at 1 everything is.
 * @example
 * import { patchWeight } from '@earthkit/scatter/placement'
 *
 * const degrees = Math.PI / 180
 * const weight = patchWeight(10 * degrees, 50 * degrees, 0.5, 700, 1) // 1 inside a patch, 0 outside
 */
export const patchWeight = (longitudeRadians: number, latitudeRadians: number, coverage: number, patchSizeMeters: number, seed: number): number => {
  if (coverage >= 1) return 1

  if (coverage <= 0) return 0

  // A value noise feature (a bump or a dip) is about half a cell across: cells twice the patch size.
  const metersPerNoiseCell = Math.max(1, patchSizeMeters * 2)
  const x = (longitudeRadians * Math.cos(latitudeRadians) * EARTH_MEAN_RADIUS_METERS) / metersPerNoiseCell
  const y = (latitudeRadians * EARTH_MEAN_RADIUS_METERS) / metersPerNoiseCell
  // Mostly the first octave, so patches are whole, with ragged edges from the others.
  const noise = valueNoise(x, y, seed) * 0.7 + valueNoise(x * 2.03 + 17.1, y * 2.03 - 5.3, seed) * 0.2 + valueNoise(x * 4.11 - 3.7, y * 4.11 + 9.2, seed) * 0.1
  // Three octaves bunch around 0.5 (a spread of about ±0.25 holds most of the ground): map the coverage onto that.
  const threshold = 0.5 + (0.5 - coverage) * 0.5

  return smoothstep(threshold - 0.02, threshold + 0.02, noise)
}

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)))

  return t * t * (3 - 2 * t)
}

/**
 * The share of a tile's objects (sorted by `rank` from high to low) that show at a distance, as a count: those whose rank
 * is at least log2(distance / fullDensityDistance). `ranks` must be sorted in decreasing order.
 * @example
 * import { visibleCount } from '@earthkit/scatter/placement'
 *
 * // Ranks sorted from high to low: at 800 m with full density to 400 m, the objects of rank 1 or more show.
 * const ranks = new Float32Array([4, 3, 2, 1.5, 1, 0.5, 0])
 * const shown = visibleCount(ranks, ranks.length, 800, 400) // 5
 */
export const visibleCount = (ranks: Float32Array, count: number, distanceMeters: number, fullDensityDistanceMeters: number): number => {
  if (distanceMeters <= fullDensityDistanceMeters) return count

  const minimumRank = Math.log2(distanceMeters / fullDensityDistanceMeters)
  // The first index whose rank falls below the minimum.
  let low = 0
  let high = count

  while (low < high) {
    const middle = (low + high) >>> 1

    if (ranks[middle]! >= minimumRank) low = middle + 1
    else high = middle
  }

  return low
}
