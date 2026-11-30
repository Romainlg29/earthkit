import { cellRandom, patchWeight, regionCandidates, startLevelForRegion } from './placement.js'

/** The settings placing reads (a subset of `ScatterSettings`). */
export interface PlacementSettings {
  spacingMeters: number
  density: number
  patchCoverage: number
  patchSizeMeters: number
  slopeDegrees: readonly [number, number]
  elevationMeters: readonly [number, number]
  scale: readonly [number, number]
  alignToSurface: number
  seed: number
}

/**
 * One terrain tile to place objects on: its mesh's attributes as plain arrays (copies: they are transferred), its
 * world matrix and its region. Posted to the scatter worker, or run on the main thread without one.
 */
export interface PlacementRequest {
  id: number
  /** The tile's bounding region, radians: west, south, east, north. */
  region: [number, number, number, number]
  /** The tile mesh's world matrix (ECEF metres), column-major as three's `Matrix4.elements`. */
  matrixWorld: number[]
  positions: Float32Array
  index: Uint16Array | Uint32Array
  /** Smooth normals in the mesh's frame; the ground's up when absent. */
  normals: Float32Array | null
  /** `terrainSurface`: elevation and the normal's east and north components; slopes from `normals` when absent. */
  surfaces: Float32Array | null
  /** `heightOffset`: each vertex's height as a vector, which exaggeration scales; none when absent. */
  lifts: Float32Array | null
  /**
   * Weights from a density map over the region, 0 to 1, on a `densitySize` × `densitySize` grid at cell centres (rows
   * from the south, columns from the west). They replace the procedural patches; null keeps the patches.
   */
  densityGrid: Float32Array | null
  densitySize: number
  /**
   * Where triangles overlap at a point (a mesh that is not a height field: roofs over ground, bridges), stand on the
   * highest. Terrain tiles leave it off: their only overlap is skirts, which are left out.
   */
  topmost: boolean
  settings: PlacementSettings
  /** The terrain's exaggeration the matrices are written for. */
  exaggeration: number
  maximumInstances: number
}

/** The objects placed on a tile, sorted by rank from high to low (the order distance thins them in). */
export interface PlacementResult {
  id: number
  /** Per object: its instance matrix, in the tile mesh's frame. */
  matrices: Float32Array
  /** Per object: its origin in the tile mesh's frame (xyz) and its rank (w), for the material's fade. */
  instances: Float32Array
  /** Per object: its height as a vector, to lift it when the exaggeration changes. */
  lifts: Float32Array
  /** Per object: its rank, sorted from high to low. */
  ranks: Float32Array
  /** The candidates the tile walked. */
  candidates: number
  /** The terrain's exaggeration the matrices are written for (the request's). */
  exaggeration: number
}

export type PlacementResponse = { id: number; result: PlacementResult } | { id: number; error: string }

const GRID_SIZE = 16
const SLOPE_SOFT_EDGE_DEGREES = 2.5
const PATCH_SEED_SALT = 0x2545f491
const WALL_SHAPE = 1e-3
const NEAREST_TOLERANCE = 1e-4

/** Places a tile's objects. Pure: the scatter worker and the main-thread path both run it. */
export function runPlacement(request: PlacementRequest): PlacementResult {
  const { region, matrixWorld: m, positions, index, normals, surfaces, lifts, densityGrid, densitySize, topmost, settings, exaggeration, maximumInstances } = request
  const [west, south, east, north] = region
  const { seed, density, patchCoverage, patchSizeMeters, slopeDegrees, elevationMeters, scale, alignToSurface, spacingMeters } = settings
  const grid = buildGrid(positions, index, m, west, east)
  // Directions are worked out in the world (ECEF), where slopes and sizes are true however the mesh is scaled; each
  // object's matrix is then taken into the mesh's frame by this inverse.
  const inverse = invertRotation(m)
  const world = [0, 0, 0]
  // The share of the ground the patches (or the density map) leave, to start at a level that fills the tile.
  const coverage = densityGrid === null ? patchCoverage : mean(densityGrid)
  const startLevel = startLevelForRegion(west, south, east, north, spacingMeters, maximumInstances / Math.max(0.05, density * coverage))
  const weights = [0, 0, 0]
  const vertices = [0, 0, 0]
  const placed: number[] = []
  let candidates = 0
  for (const { longitudeRadians, latitudeRadians, column, row, level } of regionCandidates(west, south, east, north, spacingMeters, startLevel, seed)) {
    candidates++
    const weight =
      densityGrid === null
        ? patchWeight(longitudeRadians, latitudeRadians, patchCoverage, patchSizeMeters, seed ^ PATCH_SEED_SALT)
        : sampleGrid(densityGrid, densitySize, (longitudeRadians - west) / (east - west), (latitudeRadians - south) / (north - south))
    if (cellRandom(column, row, seed, 4) >= density * weight) continue
    if (grid === null || !locate(grid, index, longitudeRadians, latitudeRadians, vertices, weights, topmost ? { positions, m } : null)) continue
    const interpolate = (values: Float32Array, size: number, component: number): number =>
      values[vertices[0]! * size + component]! * weights[0]! + values[vertices[1]! * size + component]! * weights[1]! + values[vertices[2]! * size + component]! * weights[2]!

    // The ground's up at the point, in the world.
    const cosine = Math.cos(latitudeRadians)
    const upX = cosine * Math.cos(longitudeRadians)
    const upY = cosine * Math.sin(longitudeRadians)
    const upZ = Math.sin(latitudeRadians)
    // The surface's normal in the world (normals go through the inverse transpose), turned to the side of up.
    const local = normals !== null ? [interpolate(normals, 3, 0), interpolate(normals, 3, 1), interpolate(normals, 3, 2)] : topmost ? faceNormal(positions, vertices) : null
    let [normalX, normalY, normalZ] = local === null ? [upX, upY, upZ] : normalize(rotateTransposed(inverse, local[0]!, local[1]!, local[2]!))
    if (topmost && normalX * upX + normalY * upY + normalZ * upZ < 0) [normalX, normalY, normalZ] = [-normalX, -normalY, -normalZ]
    let slope: number
    let elevation = Number.NaN
    if (surfaces === null) {
      slope = Math.acos(Math.min(1, Math.max(-1, normalX * upX + normalY * upY + normalZ * upZ)))
      if (topmost) {
        // The height above the ellipsoid of the point, from its position (a mesh with no terrain attributes).
        transform(m, interpolate(positions, 3, 0), interpolate(positions, 3, 1), interpolate(positions, 3, 2), world)
        elevation = ellipsoidHeight(world[0]!, world[1]!, world[2]!, latitudeRadians)
      }
    } else {
      elevation = interpolate(surfaces, 3, 0)
      const eastward = interpolate(surfaces, 3, 1)
      const northward = interpolate(surfaces, 3, 2)
      slope = Math.atan2(Math.hypot(eastward, northward), Math.sqrt(Math.max(0, 1 - eastward * eastward - northward * northward)))
    }
    // A soft edge where a limit cuts the slopes (not at 0° or 90°, which every slope is within).
    const jittered = (slope * 180) / Math.PI + (cellRandom(column, row, seed, 5) - 0.5) * 2 * SLOPE_SOFT_EDGE_DEGREES
    if ((slopeDegrees[0] > 0 && jittered < slopeDegrees[0]) || (slopeDegrees[1] < 90 && jittered > slopeDegrees[1])) continue
    if (elevation < elevationMeters[0] || elevation > elevationMeters[1]) continue

    const align = Math.min(1, Math.max(0, alignToSurface))
    const [directionX, directionY, directionZ] = normalize([upX + (normalX - upX) * align, upY + (normalY - upY) * align, upZ + (normalZ - upZ) * align])
    // Half the yaw angle (0 to π), as the quaternion takes it.
    const halfYaw = cellRandom(column, row, seed, 6) * Math.PI
    const size = scale[0] + (scale[1] - scale[0]) * cellRandom(column, row, seed, 7)
    placed.push(
      interpolate(positions, 3, 0),
      interpolate(positions, 3, 1),
      interpolate(positions, 3, 2),
      lifts === null ? 0 : interpolate(lifts, 3, 0),
      lifts === null ? 0 : interpolate(lifts, 3, 1),
      lifts === null ? 0 : interpolate(lifts, 3, 2),
      directionX,
      directionY,
      directionZ,
      halfYaw,
      size,
      level + cellRandom(column, row, seed, 8),
    )
  }
  return writeResult(request.id, placed, exaggeration, maximumInstances, candidates, inverse)
}

function mean(values: Float32Array): number {
  let sum = 0
  for (const value of values) sum += value
  return values.length === 0 ? 0 : sum / values.length
}

/** A grid's value at u, v (0 to 1 from the west and the south), bilinear between cell centres. */
export function sampleGrid(grid: Float32Array, size: number, u: number, v: number): number {
  if (size < 2) return grid[0] ?? 0
  const x = Math.min(size - 1, Math.max(0, u * size - 0.5))
  const y = Math.min(size - 1, Math.max(0, v * size - 0.5))
  const column = Math.min(size - 2, Math.floor(x))
  const row = Math.min(size - 2, Math.floor(y))
  const columnFraction = x - column
  const rowFraction = y - row
  const at = row * size + column
  const bottom = grid[at]! + (grid[at + 1]! - grid[at]!) * columnFraction
  const top = grid[at + size]! + (grid[at + size + 1]! - grid[at + size]!) * columnFraction
  return bottom + (top - bottom) * rowFraction
}

const STRIDE = 12

/** Sorts placed objects by rank, keeps the first `maximumInstances` and writes their matrices. */
function writeResult(id: number, placed: number[], exaggeration: number, maximumInstances: number, candidates: number, inverse: number[]): PlacementResult {
  const total = placed.length / STRIDE
  const order = Array.from({ length: total }, (_, at) => at).sort((first, second) => placed[second * STRIDE + 11]! - placed[first * STRIDE + 11]!)
  const count = Math.min(total, maximumInstances)
  const matrices = new Float32Array(count * 16)
  const instances = new Float32Array(count * 4)
  const lifts = new Float32Array(count * 3)
  const ranks = new Float32Array(count)
  const lifted = exaggeration - 1
  for (let at = 0; at < count; at++) {
    const from = order[at]! * STRIDE
    const x = placed[from]! + placed[from + 3]! * lifted
    const y = placed[from + 1]! + placed[from + 4]! * lifted
    const z = placed[from + 2]! + placed[from + 5]! * lifted
    // +y onto the direction (three's `setFromUnitVectors`), then turned about it by the yaw.
    const directionX = placed[from + 6]!
    const directionY = placed[from + 7]!
    const directionZ = placed[from + 8]!
    let ax = directionZ
    let ay = 0
    let az = -directionX
    let aw = 1 + directionY
    if (aw < 1e-6) [ax, ay, az, aw] = [0, 0, 1, 0]
    const length = Math.hypot(ax, ay, az, aw)
    ax /= length
    az /= length
    aw /= length
    const halfYaw = placed[from + 9]!
    const by = Math.sin(halfYaw)
    const bw = Math.cos(halfYaw)
    const qx = ax * bw - az * by
    const qy = ay * bw + aw * by
    const qz = az * bw + ax * by
    const qw = aw * bw - ay * by
    compose(matrices, at * 16, x, y, z, qx, qy, qz, qw, placed[from + 10]!)
    // From the world's axes into the mesh's frame: each column through the inverse of the mesh's 3 × 3.
    for (let column = 0; column < 3; column++) {
      const offset = at * 16 + column * 4
      const [axisX, axisY, axisZ] = rotate(inverse, matrices[offset]!, matrices[offset + 1]!, matrices[offset + 2]!)
      matrices[offset] = axisX
      matrices[offset + 1] = axisY
      matrices[offset + 2] = axisZ
    }
    instances[at * 4] = x
    instances[at * 4 + 1] = y
    instances[at * 4 + 2] = z
    instances[at * 4 + 3] = placed[from + 11]!
    lifts[at * 3] = placed[from + 3]!
    lifts[at * 3 + 1] = placed[from + 4]!
    lifts[at * 3 + 2] = placed[from + 5]!
    ranks[at] = placed[from + 11]!
  }
  return { id, matrices, instances, lifts, ranks, candidates, exaggeration }
}

/** three's `Matrix4.compose` with a uniform scale, into `target` at `offset`. */
function compose(target: Float32Array, offset: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number, scale: number): void {
  const x2 = qx + qx
  const y2 = qy + qy
  const z2 = qz + qz
  const xx = qx * x2
  const xy = qx * y2
  const xz = qx * z2
  const yy = qy * y2
  const yz = qy * z2
  const zz = qz * z2
  const wx = qw * x2
  const wy = qw * y2
  const wz = qw * z2
  target[offset] = (1 - (yy + zz)) * scale
  target[offset + 1] = (xy + wz) * scale
  target[offset + 2] = (xz - wy) * scale
  target[offset + 3] = 0
  target[offset + 4] = (xy - wz) * scale
  target[offset + 5] = (1 - (xx + zz)) * scale
  target[offset + 6] = (yz + wx) * scale
  target[offset + 7] = 0
  target[offset + 8] = (xz + wy) * scale
  target[offset + 9] = (yz - wx) * scale
  target[offset + 10] = (1 - (xx + yy)) * scale
  target[offset + 11] = 0
  target[offset + 12] = x
  target[offset + 13] = y
  target[offset + 14] = z
  target[offset + 15] = 1
}

/** Triangles bucketed in a grid over longitude and latitude, skirts left out (as the terrain's own height sampler). */
interface TriangleGrid {
  longitudes: Float64Array
  latitudes: Float64Array
  west: number
  south: number
  cellWidth: number
  cellHeight: number
  minimumDeterminant: number
  cells: number[][]
}

function buildGrid(positions: Float32Array, index: Uint16Array | Uint32Array, m: number[], west: number, east: number): TriangleGrid | null {
  const count = positions.length / 3
  if (count === 0 || index.length < 3) return null
  const longitudes = new Float64Array(count)
  const latitudes = new Float64Array(count)
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity
  const geodetic = [0, 0]
  for (let vertex = 0; vertex < count; vertex++) {
    const x = positions[vertex * 3]!
    const y = positions[vertex * 3 + 1]!
    const z = positions[vertex * 3 + 2]!
    toGeodetic(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!, geodetic)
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
  const cells: number[][] = Array.from({ length: GRID_SIZE * GRID_SIZE }, () => [])
  for (let first = 0; first + 2 < index.length; first += 3) {
    const i0 = index[first]!
    const i1 = index[first + 1]!
    const i2 = index[first + 2]!
    const x0 = longitudes[i0]!
    const x1 = longitudes[i1]!
    const x2 = longitudes[i2]!
    const y0 = latitudes[i0]!
    const y1 = latitudes[i1]!
    const y2 = latitudes[i2]!
    const determinant = Math.abs((y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2))
    const longestEdgeSquared = Math.max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2)
    if (determinant <= minimumDeterminant || determinant <= WALL_SHAPE * longestEdgeSquared) continue
    if (Math.max(x0, x1, x2) - Math.min(x0, x1, x2) > Math.PI) continue
    const fromColumn = Math.max(0, Math.floor((Math.min(x0, x1, x2) - minimumX) / cellWidth))
    const toColumn = Math.min(GRID_SIZE - 1, Math.floor((Math.max(x0, x1, x2) - minimumX) / cellWidth))
    const fromRow = Math.max(0, Math.floor((Math.min(y0, y1, y2) - minimumY) / cellHeight))
    const toRow = Math.min(GRID_SIZE - 1, Math.floor((Math.max(y0, y1, y2) - minimumY) / cellHeight))
    for (let row = fromRow; row <= toRow; row++) for (let column = fromColumn; column <= toColumn; column++) cells[row * GRID_SIZE + column]!.push(first)
  }
  return { longitudes, latitudes, west: minimumX, south: minimumY, cellWidth, cellHeight, minimumDeterminant, cells }
}

/**
 * Writes the triangle under a point and its barycentric weights; false where none holds it. With `highest`, of the
 * triangles holding it, the one farthest out along the ground's up.
 */
function locate(
  grid: TriangleGrid,
  index: Uint16Array | Uint32Array,
  longitude: number,
  latitude: number,
  vertices: number[],
  weights: number[],
  highest: { positions: Float32Array; m: number[] } | null,
): boolean {
  const column = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((longitude - grid.west) / grid.cellWidth)))
  const row = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((latitude - grid.south) / grid.cellHeight)))
  const { longitudes, latitudes } = grid
  // On a tile's edge, float32 vertices can leave the point a hair outside every triangle: take the nearest one then.
  let nearest = -1
  let nearestWeight = -NEAREST_TOLERANCE
  let found = false
  let foundHeight = -Infinity
  const cosine = Math.cos(latitude)
  const upX = cosine * Math.cos(longitude)
  const upY = cosine * Math.sin(longitude)
  const upZ = Math.sin(latitude)
  for (const first of grid.cells[row * GRID_SIZE + column]!) {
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
    if (Math.abs(determinant) <= grid.minimumDeterminant) continue
    const w0 = ((y1 - y2) * (longitude - x2) + (x2 - x1) * (latitude - y2)) / determinant
    const w1 = ((y2 - y0) * (longitude - x2) + (x0 - x2) * (latitude - y2)) / determinant
    const w2 = 1 - w0 - w1
    const smallest = Math.min(w0, w1, w2)
    if (smallest < -1e-9) {
      if (smallest > nearestWeight) {
        nearestWeight = smallest
        nearest = first
        weights[0] = w0
        weights[1] = w1
        weights[2] = w2
      }
      continue
    }
    if (highest !== null) {
      const { positions, m } = highest
      const x = positions[i0 * 3]! * w0 + positions[i1 * 3]! * w1 + positions[i2 * 3]! * w2
      const y = positions[i0 * 3 + 1]! * w0 + positions[i1 * 3 + 1]! * w1 + positions[i2 * 3 + 1]! * w2
      const z = positions[i0 * 3 + 2]! * w0 + positions[i1 * 3 + 2]! * w1 + positions[i2 * 3 + 2]! * w2
      const height = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) * upX + (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) * upY + (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) * upZ
      if (height <= foundHeight) continue
      foundHeight = height
      found = true
    }
    vertices[0] = i0
    vertices[1] = i1
    vertices[2] = i2
    weights[0] = w0
    weights[1] = w1
    weights[2] = w2
    if (highest === null) return true
  }
  if (found) return true
  // Not for a surface's meshes: a point a hair off one mesh's edge belongs to the next mesh, which places it.
  if (nearest === -1 || highest !== null) return false
  vertices[0] = index[nearest]!
  vertices[1] = index[nearest + 1]!
  vertices[2] = index[nearest + 2]!
  return true
}

const WGS84_A = 6_378_137
const WGS84_F = 1 / 298.257223563
const WGS84_B = WGS84_A * (1 - WGS84_F)
const WGS84_E2 = WGS84_F * (2 - WGS84_F)
const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2)

/** ECEF metres to longitude and latitude in radians (Bowring's formula, well under a millimetre near the surface). */
export function toGeodetic(x: number, y: number, z: number, target: number[]): number[] {
  const p = Math.hypot(x, y)
  const theta = Math.atan2(z * WGS84_A, p * WGS84_B)
  const sine = Math.sin(theta)
  const cosine = Math.cos(theta)
  target[0] = Math.atan2(y, x)
  target[1] = Math.atan2(z + WGS84_EP2 * WGS84_B * sine * sine * sine, p - WGS84_E2 * WGS84_A * cosine * cosine * cosine)
  return target
}

/** Height above the ellipsoid of an ECEF point (metres) at its geodetic latitude. */
function ellipsoidHeight(x: number, y: number, z: number, latitude: number): number {
  const sine = Math.sin(latitude)
  return Math.hypot(x, y) * Math.cos(latitude) + z * sine - WGS84_A * Math.sqrt(1 - WGS84_E2 * sine * sine)
}

/** A point of a mesh's frame in ECEF, into `target`. */
function transform(m: number[], x: number, y: number, z: number, target: number[]): void {
  target[0] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
  target[1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
  target[2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
}

/** A triangle's normal in the mesh's frame (either side). */
function faceNormal(positions: Float32Array, vertices: number[]): [number, number, number] {
  const [a, b, c] = [vertices[0]! * 3, vertices[1]! * 3, vertices[2]! * 3]
  const firstX = positions[b]! - positions[a]!
  const firstY = positions[b + 1]! - positions[a + 1]!
  const firstZ = positions[b + 2]! - positions[a + 2]!
  const secondX = positions[c]! - positions[a]!
  const secondY = positions[c + 1]! - positions[a + 1]!
  const secondZ = positions[c + 2]! - positions[a + 2]!
  return [firstY * secondZ - firstZ * secondY, firstZ * secondX - firstX * secondZ, firstX * secondY - firstY * secondX]
}

/** A row-major 3 × 3's transpose times a vector. */
function rotateTransposed(r: number[], x: number, y: number, z: number): [number, number, number] {
  return [r[0]! * x + r[3]! * y + r[6]! * z, r[1]! * x + r[4]! * y + r[7]! * z, r[2]! * x + r[5]! * y + r[8]! * z]
}

/** The inverse of a matrix's upper 3 × 3 (rotation and scale), row-major. */
function invertRotation(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[4]!, m[8]!, m[1]!, m[5]!, m[9]!, m[2]!, m[6]!, m[10]!]
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  const inverse = 1 / determinant
  return [
    (e * i - f * h) * inverse,
    (c * h - b * i) * inverse,
    (b * f - c * e) * inverse,
    (f * g - d * i) * inverse,
    (a * i - c * g) * inverse,
    (c * d - a * f) * inverse,
    (d * h - e * g) * inverse,
    (b * g - a * h) * inverse,
    (a * e - b * d) * inverse,
  ]
}

function rotate(r: number[], x: number, y: number, z: number): [number, number, number] {
  return [r[0]! * x + r[1]! * y + r[2]! * z, r[3]! * x + r[4]! * y + r[5]! * z, r[6]! * x + r[7]! * y + r[8]! * z]
}

function normalize([x, y, z]: readonly number[]): [number, number, number] {
  const length = Math.hypot(x!, y!, z!) || 1
  return [x! / length, y! / length, z! / length]
}

/** The buffers a request transfers (its copies of the mesh's attributes). */
export function placementRequestTransferables(request: PlacementRequest): Transferable[] {
  return [request.positions.buffer, request.index.buffer, request.normals?.buffer, request.surfaces?.buffer, request.lifts?.buffer, request.densityGrid?.buffer].filter(buffer => buffer !== undefined) as Transferable[]
}

/** The buffers a result transfers. */
export function placementTransferables(result: PlacementResult): Transferable[] {
  return [result.matrices.buffer, result.instances.buffer, result.lifts.buffer, result.ranks.buffer] as Transferable[]
}
