import { toGeodetic } from './placementGeometry.js'

const GRID_SIZE = 16
const WALL_SHAPE = 1e-3
const NEAREST_TOLERANCE = 1e-4

/**
 * Internal: triangles bucketed in a grid over longitude and latitude, skirts left out (as the terrain's own height
 * sampler). Cell `c` holds the triangles `cellTriangles[cellStarts[c]]` to `cellTriangles[cellStarts[c + 1] - 1]`.
 */
export interface TriangleGrid {
  longitudes: Float64Array
  latitudes: Float64Array
  west: number
  south: number
  cellWidth: number
  cellHeight: number
  minimumDeterminant: number
  /** Per cell, where its triangles start in `cellTriangles` (one more entry than there are cells). */
  cellStarts: Uint32Array
  /** The first index of each triangle, cell after cell, in the order of the mesh's index. */
  cellTriangles: Uint32Array
}

/** Internal: a mesh's positions and world matrix, to stand on the highest of the triangles that overlap at a point. */
export interface HighestSurface {
  positions: Float32Array
  /** The mesh's world matrix, column-major. */
  matrix: number[]
}

const geodetic = [0, 0]
const cellRange = new Int32Array(4)

/** Each vertex's longitude and latitude, and their bounds, into the grid (its cells left empty). */
const projectVertices = (positions: Float32Array, matrix: number[], west: number, east: number): TriangleGrid => {
  const count = positions.length / 3
  const longitudes = new Float64Array(count)
  const latitudes = new Float64Array(count)
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (let vertex = 0; vertex < count; vertex++) {
    const x = positions[vertex * 3]!
    const y = positions[vertex * 3 + 1]!
    const z = positions[vertex * 3 + 2]!

    toGeodetic(
      matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
      matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
      matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
      geodetic,
    )
    let longitude = geodetic[0]!

    // A vertex on the antimeridian may come back on the other side of it.
    if (longitude < west - Math.PI) longitude += 2 * Math.PI
    else if (longitude > east + Math.PI) longitude -= 2 * Math.PI

    longitudes[vertex] = longitude
    latitudes[vertex] = geodetic[1]!
    minimumX = Math.min(minimumX, longitude)
    maximumX = Math.max(maximumX, longitude)
    minimumY = Math.min(minimumY, geodetic[1]!)
    maximumY = Math.max(maximumY, geodetic[1]!)
  }

  const cellWidth = Math.max((maximumX - minimumX) / GRID_SIZE, 1e-12)
  const cellHeight = Math.max((maximumY - minimumY) / GRID_SIZE, 1e-12)
  const minimumDeterminant = cellWidth * cellHeight * 1e-9
  const empty = new Uint32Array(0)

  return { longitudes, latitudes, west: minimumX, south: minimumY, cellWidth, cellHeight, minimumDeterminant, cellStarts: empty, cellTriangles: empty }
}

/** The cells a triangle covers (first and last column, first and last row) into `cellRange`; false for a skirt's wall. */
const triangleCells = (grid: TriangleGrid, index: Uint16Array | Uint32Array, first: number): boolean => {
  const { longitudes, latitudes } = grid
  const x0 = longitudes[index[first]!]!
  const x1 = longitudes[index[first + 1]!]!
  const x2 = longitudes[index[first + 2]!]!
  const y0 = latitudes[index[first]!]!
  const y1 = latitudes[index[first + 1]!]!
  const y2 = latitudes[index[first + 2]!]!
  const determinant = Math.abs((y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2))
  const longestEdgeSquared = Math.max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2)

  if (determinant <= grid.minimumDeterminant || determinant <= WALL_SHAPE * longestEdgeSquared) return false

  if (Math.max(x0, x1, x2) - Math.min(x0, x1, x2) > Math.PI) return false

  cellRange[0] = Math.max(0, Math.floor((Math.min(x0, x1, x2) - grid.west) / grid.cellWidth))
  cellRange[1] = Math.min(GRID_SIZE - 1, Math.floor((Math.max(x0, x1, x2) - grid.west) / grid.cellWidth))
  cellRange[2] = Math.max(0, Math.floor((Math.min(y0, y1, y2) - grid.south) / grid.cellHeight))
  cellRange[3] = Math.min(GRID_SIZE - 1, Math.floor((Math.max(y0, y1, y2) - grid.south) / grid.cellHeight))

  return true
}

/** Walks every triangle's cells: counts them into `cellStarts`, or, with `cursors`, writes each triangle at its cell's cursor. */
const visitTriangleCells = (grid: TriangleGrid, index: Uint16Array | Uint32Array, cursors: Uint32Array | null): void => {
  for (let first = 0; first + 2 < index.length; first += 3) {
    if (!triangleCells(grid, index, first)) continue

    for (let row = cellRange[2]!; row <= cellRange[3]!; row++) {
      for (let column = cellRange[0]!; column <= cellRange[1]!; column++) {
        const cell = row * GRID_SIZE + column

        if (cursors === null) grid.cellStarts[cell + 1]!++
        else grid.cellTriangles[cursors[cell]!++] = first
      }
    }
  }
}

/**
 * Internal: a lookup of a tile's triangles by longitude and latitude (a 16 × 16 grid), or null for a mesh without triangles.
 * @example
 * // no-check
 * const grid = buildGrid(positions, index, matrixWorld, west, east)
 */
export const buildGrid = (
  positions: Float32Array,
  index: Uint16Array | Uint32Array,
  matrix: number[],
  ...longitudeRange: readonly [west: number, east: number]
): TriangleGrid | null => {
  if (positions.length / 3 === 0 || index.length < 3) return null

  const grid = projectVertices(positions, matrix, longitudeRange[0], longitudeRange[1])

  grid.cellStarts = new Uint32Array(GRID_SIZE * GRID_SIZE + 1)
  visitTriangleCells(grid, index, null)

  for (let cell = 0; cell < GRID_SIZE * GRID_SIZE; cell++) grid.cellStarts[cell + 1]! += grid.cellStarts[cell]!

  grid.cellTriangles = new Uint32Array(grid.cellStarts[GRID_SIZE * GRID_SIZE]!)
  visitTriangleCells(grid, index, grid.cellStarts.slice(0, GRID_SIZE * GRID_SIZE))

  return grid
}

/**
 * Internal: a point to find the triangle under, and where the answer goes (`vertices` and `weights`).
 * @internal
 */
export class PointQuery {
  index: Uint16Array | Uint32Array = new Uint16Array(0)
  longitude = 0
  latitude = 0
  /** The triangle's vertices found. */
  vertices: number[] = [0, 0, 0]
  /** The point's barycentric weights in it. */
  weights: number[] = [0, 0, 0]
  /** Of the triangles holding the point, take the one farthest out along the ground's up; null takes the first. */
  highest: HighestSurface | null = null
  protected readonly triangleWeights = new Float64Array(3)
  protected upX = 0
  protected upY = 0
  protected upZ = 0
  protected nearest = -1
  protected nearestWeight = 0
  protected found = false
  protected foundHeight = 0

  /** Writes the triangle under the point and its barycentric weights; false where none holds it. */
  locate(grid: TriangleGrid): boolean {
    const column = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((this.longitude - grid.west) / grid.cellWidth)))
    const row = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((this.latitude - grid.south) / grid.cellHeight)))
    const cell = row * GRID_SIZE + column
    const end = grid.cellStarts[cell + 1]!

    this.begin()
    for (let at = grid.cellStarts[cell]!; at < end; at++) {
      if (this.consider(grid, grid.cellTriangles[at]!)) return true
    }

    if (this.found) return true

    // Not for a surface's meshes: a point a hair off one mesh's edge belongs to the next mesh, which places it.
    if (this.nearest === -1 || this.highest !== null) return false

    this.vertices[0] = this.index[this.nearest]!
    this.vertices[1] = this.index[this.nearest + 1]!
    this.vertices[2] = this.index[this.nearest + 2]!

    return true
  }

  protected begin(): void {
    // On a tile's edge, float32 vertices can leave the point a hair outside every triangle: take the nearest one then.
    this.nearest = -1
    this.nearestWeight = -NEAREST_TOLERANCE
    this.found = false
    this.foundHeight = -Infinity
    if (this.highest === null) return

    const cosine = Math.cos(this.latitude)

    this.upX = cosine * Math.cos(this.longitude)
    this.upY = cosine * Math.sin(this.longitude)
    this.upZ = Math.sin(this.latitude)
  }

  /** Tests one triangle; true when the search ends on it (it holds the point and the first one is wanted). */
  protected consider(grid: TriangleGrid, first: number): boolean {
    const { index, longitude, latitude, triangleWeights } = this
    const { longitudes, latitudes } = grid
    const i0 = index[first]!
    const i1 = index[first + 1]!
    const i2 = index[first + 2]!
    const x0 = longitudes[i0]!
    const y0 = latitudes[i0]!
    const x1 = longitudes[i1]!
    const y1 = latitudes[i1]!
    const x2 = longitudes[i2]!
    const y2 = latitudes[i2]!
    const determinant = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)

    if (Math.abs(determinant) <= grid.minimumDeterminant) return false

    triangleWeights[0] = ((y1 - y2) * (longitude - x2) + (x2 - x1) * (latitude - y2)) / determinant
    triangleWeights[1] = ((y2 - y0) * (longitude - x2) + (x0 - x2) * (latitude - y2)) / determinant
    triangleWeights[2] = 1 - triangleWeights[0] - triangleWeights[1]
    const smallest = Math.min(triangleWeights[0], triangleWeights[1], triangleWeights[2])

    if (smallest < -1e-9) {
      this.keepNearest(first, smallest)

      return false
    }

    if (this.highest !== null && !this.isHigher(i0, i1, i2)) return false

    this.vertices[0] = i0
    this.vertices[1] = i1
    this.vertices[2] = i2
    this.weights[0] = triangleWeights[0]
    this.weights[1] = triangleWeights[1]
    this.weights[2] = triangleWeights[2]

    return this.highest === null
  }

  /** Remembers a triangle just missing the point, if nearer than the last. */
  protected keepNearest(first: number, smallest: number): void {
    // Only without `highest`: with it the nearest triangle is never used, and its weights would overwrite those of the
    // triangle found, whose vertices stay.
    if (this.highest !== null || smallest <= this.nearestWeight) return

    this.nearestWeight = smallest
    this.nearest = first
    this.weights[0] = this.triangleWeights[0]!
    this.weights[1] = this.triangleWeights[1]!
    this.weights[2] = this.triangleWeights[2]!
  }

  /** Whether the point on this triangle stands farther out along the ground's up than the one found so far. */
  protected isHigher(i0: number, i1: number, i2: number): boolean {
    const { positions, matrix } = this.highest!
    const w0 = this.triangleWeights[0]!
    const w1 = this.triangleWeights[1]!
    const w2 = this.triangleWeights[2]!
    const x = positions[i0 * 3]! * w0 + positions[i1 * 3]! * w1 + positions[i2 * 3]! * w2
    const y = positions[i0 * 3 + 1]! * w0 + positions[i1 * 3 + 1]! * w1 + positions[i2 * 3 + 1]! * w2
    const z = positions[i0 * 3 + 2]! * w0 + positions[i1 * 3 + 2]! * w1 + positions[i2 * 3 + 2]! * w2
    const height =
      (matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!) * this.upX +
      (matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!) * this.upY +
      (matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!) * this.upZ

    if (height <= this.foundHeight) return false

    this.foundHeight = height
    this.found = true

    return true
  }
}

const sharedQuery = new PointQuery()
const sharedHighest: HighestSurface = { positions: new Float32Array(0), matrix: [] }

/** The mesh `locate` picks the highest triangle of: its positions and its world matrix's elements (keyed `m`, as the tests pass it). */
type LocateHighest = { positions: Float32Array } & Record<'m', number[]>

/**
 * Internal: writes the triangle under a point and its barycentric weights; false where none holds it. With `highest`, of the
 * triangles holding it, the one farthest out along the ground's up. Placing reuses a `PointQuery` instead.
 * @example
 * // no-check
 * const found = locate(grid, index, longitude, latitude, vertices, weights, null)
 */
export const locate = (
  grid: TriangleGrid,
  index: Uint16Array | Uint32Array,
  ...point: readonly [longitude: number, latitude: number, vertices: number[], weights: number[], highest: LocateHighest | null]
): boolean => {
  sharedQuery.index = index
  sharedQuery.longitude = point[0]
  sharedQuery.latitude = point[1]
  sharedQuery.vertices = point[2]
  sharedQuery.weights = point[3]
  const highest = point[4]

  if (highest !== null) {
    sharedHighest.positions = highest.positions
    sharedHighest.matrix = highest.m
  }

  sharedQuery.highest = highest === null ? null : sharedHighest

  return sharedQuery.locate(grid)
}
